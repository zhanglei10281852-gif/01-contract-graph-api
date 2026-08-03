import { componentRootOf } from "./impact.mjs";
import { appendPointer, isPlainObject } from "./ref-resolver.mjs";

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function refOf(node) {
  return isPlainObject(node) && typeof node.$ref === "string" ? node.$ref : null;
}

function isSubset(smaller, larger) {
  for (const item of smaller) if (!larger.has(item)) return false;
  return true;
}

function setsEqual(left, right) {
  return left.size === right.size && isSubset(left, right);
}

function coreTypes(view) {
  return new Set([...view.types].filter((type) => type !== "null"));
}

function isNullable(view) {
  return view.nullable || view.types.has("null");
}

function typeLabel(set) {
  return [...set].sort().join(" | ");
}

// 语义约定：position = "request" 时 schema 描述调用方发给服务方的数据
// （收窄 = 不兼容），position = "response" 时描述服务方返回的数据
// （放宽 = 不兼容）。
export function createSchemaComparator({ baselineResolver, candidateResolver, emit, warn }) {
  function applyKeywords(view, node, pointer) {
    if (typeof node.type === "string") {
      view.hasType = true;
      view.types.add(node.type);
    } else if (Array.isArray(node.type)) {
      for (const entry of node.type) {
        if (typeof entry === "string") {
          view.hasType = true;
          view.types.add(entry);
        }
      }
    }
    if (node.nullable === true) view.nullable = true;
    if (Array.isArray(node.enum)) {
      const values = new Set(node.enum.map(canonicalize));
      if (view.enumValues === null) view.enumValues = values;
      else for (const item of [...view.enumValues]) if (!values.has(item)) view.enumValues.delete(item);
    }
    if (Array.isArray(node.required)) {
      for (const name of node.required) if (typeof name === "string") view.required.add(name);
    }
    if (isPlainObject(node.properties)) {
      for (const [name, child] of Object.entries(node.properties)) {
        if (!view.properties.has(name)) {
          view.properties.set(name, { node: child, pointer: appendPointer(pointer, "properties", name) });
        }
      }
    }
    if (view.items === null && isPlainObject(node.items)) {
      view.items = { node: node.items, pointer: appendPointer(pointer, "items") };
    }
    for (const kind of ["oneOf", "anyOf"]) {
      if (Array.isArray(node[kind])) {
        node[kind].forEach((option, index) => view[kind].push({ node: option, pointer: appendPointer(pointer, kind, index) }));
      }
    }
  }

  // 把 allOf 成员的当前层关键字合并进有效视图；成员可以是 $ref。
  // 组合内出现循环（A allOf B、B allOf A）时记录警告并跳过重复分支。
  function mergeInto(view, node, pointer, resolver, stack, side) {
    if (stack.has(node)) {
      warn("CIRCULAR_COMPOSITION", pointer, side);
      return;
    }
    stack.add(node);
    applyKeywords(view, node, pointer);
    if (Array.isArray(node.allOf)) {
      node.allOf.forEach((member, index) => {
        const memberPointer = appendPointer(pointer, "allOf", index);
        const resolved = resolver.dereference(member, memberPointer);
        if (!resolved.ok || !isPlainObject(resolved.node)) return;
        mergeInto(view, resolved.node, resolved.pointer, resolver, stack, side);
      });
    }
    stack.delete(node);
  }

  function effectiveView(node, pointer, resolver, side) {
    const view = {
      hasType: false,
      types: new Set(),
      nullable: false,
      enumValues: null,
      required: new Set(),
      properties: new Map(),
      items: null,
      oneOf: [],
      anyOf: [],
    };
    mergeInto(view, node, pointer, resolver, new Set(), side);
    return view;
  }

  function compareTypes(beforeView, afterView, position, report) {
    const beforeNullable = isNullable(beforeView);
    const afterNullable = isNullable(afterView);
    if (position === "request" && beforeNullable && !afterNullable) report("REQUEST_NULLABLE_REMOVED", "nullable -> non-null");
    if (position === "response" && !beforeNullable && afterNullable) report("RESPONSE_NULLABLE_ADDED", "non-null -> nullable");

    const beforeCore = coreTypes(beforeView);
    const afterCore = coreTypes(afterView);
    if (beforeView.hasType && !afterView.hasType) {
      // 候选文档移除了类型约束：请求侧是放宽（兼容），响应侧是不可预期（不兼容）
      if (beforeCore.size > 0) {
        if (position === "request") report("REQUEST_TYPE_WIDENED", `${typeLabel(beforeCore)} -> any`);
        else report("RESPONSE_PROPERTY_TYPE_CHANGED", `${typeLabel(beforeCore)} -> any`);
      }
      return;
    }
    if (!beforeView.hasType || !afterView.hasType) return;
    if (beforeCore.size === 0 && afterCore.size === 0) return;
    if (setsEqual(beforeCore, afterCore)) return;

    const label = `${typeLabel(beforeCore)} -> ${typeLabel(afterCore)}`;
    if (position === "request") {
      if (isSubset(beforeCore, afterCore)) report("REQUEST_TYPE_WIDENED", label);
      else report("REQUEST_PROPERTY_TYPE_CHANGED", label);
    } else if (isSubset(afterCore, beforeCore)) {
      report("RESPONSE_TYPE_NARROWED", label);
    } else {
      report("RESPONSE_PROPERTY_TYPE_CHANGED", label);
    }
  }

  function compareEnums(beforeView, afterView, position, report) {
    if (beforeView.enumValues === null || afterView.enumValues === null) return;
    const removed = [...beforeView.enumValues].filter((value) => !afterView.enumValues.has(value)).sort();
    const added = [...afterView.enumValues].filter((value) => !beforeView.enumValues.has(value)).sort();
    if (position === "request") {
      if (removed.length > 0) report("REQUEST_ENUM_VALUE_REMOVED", `removed: [${removed.join(", ")}]`);
      else if (added.length > 0) report("REQUEST_ENUM_VALUE_ADDED", `added: [${added.join(", ")}]`);
    } else if (added.length > 0) {
      report("RESPONSE_ENUM_VALUE_ADDED", `added: [${added.join(", ")}]`);
    } else if (removed.length > 0) {
      report("RESPONSE_ENUM_VALUE_REMOVED", `removed: [${removed.join(", ")}]`);
    }
  }

  function compareRequired(beforeView, afterView, position, report) {
    if (position === "request") {
      for (const name of [...afterView.required].sort()) {
        if (!beforeView.required.has(name)) {
          report("REQUEST_REQUIRED_PROPERTY_ADDED", name, undefined, afterView.properties.get(name)?.pointer);
        }
      }
    } else {
      for (const name of [...beforeView.required].sort()) {
        if (!afterView.required.has(name) && afterView.properties.has(name)) {
          report(
            "RESPONSE_REQUIRED_PROPERTY_REMOVED",
            name,
            beforeView.properties.get(name)?.pointer,
            afterView.properties.get(name)?.pointer,
          );
        }
      }
    }
  }

  function compareProperties(beforeView, afterView, position, report, recurse) {
    for (const [name, beforeProperty] of beforeView.properties) {
      const afterProperty = afterView.properties.get(name);
      if (!afterProperty) {
        if (position === "response") report("RESPONSE_PROPERTY_REMOVED", name, beforeProperty.pointer);
        continue;
      }
      recurse(beforeProperty.node, beforeProperty.pointer, afterProperty.node, afterProperty.pointer);
    }
    for (const [name, afterProperty] of afterView.properties) {
      if (beforeView.properties.has(name)) continue;
      if (position === "response") report("RESPONSE_PROPERTY_ADDED", name, undefined, afterProperty.pointer);
      else if (!afterView.required.has(name)) report("REQUEST_OPTIONAL_PROPERTY_ADDED", name, undefined, afterProperty.pointer);
    }
  }

  // oneOf / anyOf 按分支比较：$ref 相同的分支深入递归，
  // 内联分支按规范化指纹匹配；剩余分支判定为新增或删除。
  function compareComposition(kind, beforeList, afterList, position, report, recurse) {
    if (beforeList.length === 0 && afterList.length === 0) return;
    const afterByRef = new Map();
    const afterByFingerprint = new Map();
    for (const entry of afterList) {
      const ref = refOf(entry.node);
      if (ref !== null) {
        if (!afterByRef.has(ref)) afterByRef.set(ref, entry);
      } else {
        const fingerprint = canonicalize(entry.node);
        if (!afterByFingerprint.has(fingerprint)) afterByFingerprint.set(fingerprint, entry);
      }
    }

    const matched = new Set();
    for (const entry of beforeList) {
      const ref = refOf(entry.node);
      if (ref !== null && afterByRef.has(ref)) {
        const target = afterByRef.get(ref);
        matched.add(target);
        recurse(entry.node, entry.pointer, target.node, target.pointer);
        continue;
      }
      if (ref === null && afterByFingerprint.has(canonicalize(entry.node))) {
        matched.add(afterByFingerprint.get(canonicalize(entry.node)));
        continue;
      }
      if (position === "request") report("REQUEST_COMPOSITION_OPTION_REMOVED", kind, entry.pointer);
      else report("RESPONSE_COMPOSITION_OPTION_REMOVED", kind, entry.pointer);
    }
    for (const entry of afterList) {
      if (matched.has(entry)) continue;
      if (position === "response") report("RESPONSE_COMPOSITION_OPTION_ADDED", kind, undefined, entry.pointer);
      else report("REQUEST_COMPOSITION_OPTION_ADDED", kind, undefined, entry.pointer);
    }
  }

  // 单次「接口位置」内的 schema 比较入口。seen 以 (基准节点, 候选节点) 对象对去重，
  // 数据型循环引用（A.b 是 B、B.a 是 A）在第二次到访时停止，不会卡住。
  function compareAtSite({ beforeNode, beforePointer, afterNode, afterPointer, position, site }) {
    const seen = new WeakMap();
    const markSeen = (beforeTarget, afterTarget) => {
      if (seen.has(beforeTarget)) {
        const targets = seen.get(beforeTarget);
        if (targets.has(afterTarget)) return true;
        targets.add(afterTarget);
        return false;
      }
      seen.set(beforeTarget, new WeakSet([afterTarget]));
      return false;
    };

    const recurse = (rawBefore, pointerBefore, rawAfter, pointerAfter) => {
      const before = baselineResolver.dereference(rawBefore, pointerBefore);
      const after = candidateResolver.dereference(rawAfter, pointerAfter);
      if (!before.ok || !after.ok) return;
      if (!isPlainObject(before.node) || !isPlainObject(after.node)) return;
      if (markSeen(before.node, after.node)) return;

      const beforeView = effectiveView(before.node, before.pointer, baselineResolver, "baseline");
      const afterView = effectiveView(after.node, after.pointer, candidateResolver, "candidate");
      const componentRoot = componentRootOf(before.pointer) ?? componentRootOf(after.pointer);
      const report = (ruleCode, detail, beforeAt = before.pointer, afterAt = after.pointer) =>
        emit({ ruleCode, detail, beforePointer: beforeAt, afterPointer: afterAt, position, site, componentRoot });

      compareTypes(beforeView, afterView, position, report);
      compareEnums(beforeView, afterView, position, report);
      compareRequired(beforeView, afterView, position, report);
      compareProperties(beforeView, afterView, position, report, recurse);
      if (beforeView.items && afterView.items) {
        recurse(beforeView.items.node, beforeView.items.pointer, afterView.items.node, afterView.items.pointer);
      }
      for (const kind of ["oneOf", "anyOf"]) {
        compareComposition(kind, beforeView[kind], afterView[kind], position, report, recurse);
      }
    };

    recurse(beforeNode, beforePointer, afterNode, afterPointer);
  }

  return { compareAtSite };
}

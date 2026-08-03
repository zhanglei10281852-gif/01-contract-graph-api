import { joinPointer, appendPointer, isRef, REF_EXTERNAL, REF_UNRESOLVED } from "./resolver.mjs";

export const severityOrder = Object.freeze({ error: 0, warning: 1, info: 2 });

export const rules = Object.freeze({
  PATH_REMOVED: { severity: "error", message: "接口路径已被删除" },
  PATH_ADDED: { severity: "info", message: "新增了接口路径" },
  OPERATION_REMOVED: { severity: "error", message: "接口操作已被删除" },
  OPERATION_ADDED: { severity: "info", message: "新增了接口操作" },

  REQUIRED_PARAMETER_ADDED: { severity: "error", message: "新增了必填参数" },
  PARAMETER_BECAME_REQUIRED: { severity: "error", message: "参数由可选变为必填" },
  PARAMETER_REMOVED: { severity: "info", message: "参数已被删除" },

  REQUEST_BODY_ADDED: { severity: "error", message: "新增了必填请求体" },
  REQUEST_BODY_BECAME_REQUIRED: { severity: "error", message: "请求体由可选变为必填" },
  REQUEST_BODY_REMOVED: { severity: "info", message: "请求体已被删除" },
  REQUEST_MEDIA_TYPE_REMOVED: { severity: "error", message: "请求体媒体类型已被删除" },
  REQUEST_MEDIA_TYPE_ADDED: { severity: "info", message: "新增了请求体媒体类型" },

  RESPONSE_REMOVED: { severity: "warning", message: "响应状态码已被删除" },
  RESPONSE_ADDED: { severity: "info", message: "新增了响应状态码" },
  RESPONSE_MEDIA_TYPE_REMOVED: { severity: "error", message: "响应媒体类型已被删除" },
  RESPONSE_MEDIA_TYPE_ADDED: { severity: "info", message: "新增了响应媒体类型" },

  SCHEMA_TYPE_CHANGED: { severity: "error", message: "模式类型发生变化" },
  NULLABILITY_TIGHTENED: { severity: "error", message: "可空性被收紧" },
  NULLABILITY_RELAXED: { severity: "info", message: "可空性被放宽" },
  ENUM_VALUE_REMOVED: { severity: "error", message: "枚举值被删除" },
  ENUM_VALUE_ADDED: { severity: "info", message: "新增了枚举值" },
  REQUIRED_PROPERTY_ADDED: { severity: "error", message: "新增了必填属性" },
  REQUIRED_PROPERTY_REMOVED: { severity: "info", message: "必填属性被删除" },
  PROPERTY_REMOVED: { severity: "info", message: "属性已被删除" },
  PROPERTY_ADDED: { severity: "info", message: "新增了属性" },
  ITEM_SCHEMA_CHANGED: { severity: "error", message: "数组项模式发生变化" },
  ALLOF_SUBSCHEMA_REMOVED: { severity: "info", message: "allOf 子模式被删除" },
  ALLOF_SUBSCHEMA_ADDED: { severity: "error", message: "新增了 allOf 子模式" },
  ONEOF_SUBSCHEMA_REMOVED: { severity: "error", message: "oneOf 子模式被删除" },
  ONEOF_SUBSCHEMA_ADDED: { severity: "info", message: "新增了 oneOf 子模式" },
  ANYOF_SUBSCHEMA_REMOVED: { severity: "error", message: "anyOf 子模式被删除" },
  ANYOF_SUBSCHEMA_ADDED: { severity: "info", message: "新增了 anyOf 子模式" },

  REF_TARGET_CHANGED: { severity: "warning", message: "引用目标发生变化" },
  REF_BROKEN: { severity: "error", message: "引用无法解析" },
  REF_UNSUPPORTED: { severity: "warning", message: "引用无法在本地分析" },
  SCHEMA_NOT_ANALYZED: { severity: "warning", message: "局部节点无法分析" },
});

export const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined) return [];
  return [value];
}

function primaryTypes(schema) {
  const types = new Set(asArray(schema.type).filter((type) => type && type !== "null"));
  return types;
}

function isNullable(schema) {
  if (schema === null || typeof schema !== "object") return false;
  if (schema.nullable === true) return true;
  return asArray(schema.type).includes("null");
}

function resolveLocal(refResult, resolver, fromPointer) {
  if (refResult === REF_EXTERNAL) {
    resolver.warnings.push({ code: "REF_EXTERNAL_UNSUPPORTED", pointer: fromPointer, detail: "external" });
    return null;
  }
  if (refResult === REF_UNRESOLVED || refResult === undefined || refResult === null) return null;
  return refResult;
}

function schemaKind(schema) {
  if (schema === null) return "null";
  if (typeof schema === "boolean") return schema ? "true" : "false";
  if (typeof schema !== "object") return "invalid";
  if (isRef(schema)) return "ref";
  return "object";
}

function matchSubschemas(before, after) {
  const beforeList = Array.isArray(before) ? before : [];
  const afterList = Array.isArray(after) ? after : [];
  const beforeUsed = new Set();
  const afterUsed = new Set();
  const pairs = [];

  for (let bi = 0; bi < beforeList.length; bi++) {
    const b = beforeList[bi];
    if (!isRef(b)) continue;
    for (let ai = 0; ai < afterList.length; ai++) {
      if (afterUsed.has(ai)) continue;
      const a = afterList[ai];
      if (isRef(a) && a.$ref === b.$ref) {
        pairs.push([bi, ai]);
        beforeUsed.add(bi);
        afterUsed.add(ai);
        break;
      }
    }
  }

  for (let bi = 0; bi < beforeList.length; bi++) {
    if (beforeUsed.has(bi)) continue;
    const ai = afterList.findIndex((_, index) => !afterUsed.has(index));
    if (ai !== -1) {
      pairs.push([bi, ai]);
      beforeUsed.add(bi);
      afterUsed.add(ai);
    }
  }

  const removed = [];
  for (let bi = 0; bi < beforeList.length; bi++) {
    if (!beforeUsed.has(bi)) removed.push(bi);
  }
  const added = [];
  for (let ai = 0; ai < afterList.length; ai++) {
    if (!afterUsed.has(ai)) added.push(ai);
  }
  return { pairs, added, removed };
}

export function compareSchemas(beforePtr, afterPtr, ctx) {
  const { baselineResolver, candidateResolver, trace, direction, guard } = ctx;

  let beforeNode = baselineResolver.lookup(beforePtr);
  let afterNode = candidateResolver.lookup(afterPtr);

  if (typeof beforeNode === "undefined" || typeof afterNode === "undefined") return;

  let resolvedBeforePtr = beforePtr;
  let resolvedAfterPtr = afterPtr;
  let resolvedBefore = beforeNode;
  let resolvedAfter = afterNode;

  if (isRef(beforeNode)) {
    const result = baselineResolver.resolveRef(beforeNode.$ref, beforePtr);
    const resolved = resolveLocal(result, baselineResolver, beforePtr);
    if (!resolved) {
      if (result === REF_EXTERNAL) {
        trace.report("REF_UNSUPPORTED", { beforePointer: beforePtr, afterPointer: afterPtr, detail: beforeNode.$ref });
      } else {
        trace.report("REF_BROKEN", { beforePointer: beforePtr, afterPointer: afterPtr, detail: beforeNode.$ref });
      }
      return;
    }
    resolvedBeforePtr = resolved.pointer;
    resolvedBefore = resolved.node;
  }

  if (isRef(afterNode)) {
    const result = candidateResolver.resolveRef(afterNode.$ref, afterPtr);
    const resolved = resolveLocal(result, candidateResolver, afterPtr);
    if (!resolved) {
      if (result === REF_EXTERNAL) {
        trace.report("REF_UNSUPPORTED", { beforePointer: beforePtr, afterPointer: afterPtr, detail: afterNode.$ref });
      } else {
        trace.report("REF_BROKEN", { beforePointer: beforePtr, afterPointer: afterPtr, detail: afterNode.$ref });
      }
      return;
    }
    resolvedAfterPtr = resolved.pointer;
    resolvedAfter = resolved.node;
  }

  if (isRef(beforeNode) && isRef(afterNode) && beforeNode.$ref !== afterNode.$ref) {
    trace.report("REF_TARGET_CHANGED", {
      beforePointer: beforePtr,
      afterPointer: afterPtr,
      detail: { from: beforeNode.$ref, to: afterNode.$ref },
    });
  }

  const guardKey = `${resolvedBeforePtr}\u0000${resolvedAfterPtr}`;
  if (guard.has(guardKey)) return;
  guard.add(guardKey);
  try {
    compareResolved(resolvedBeforePtr, resolvedAfterPtr, resolvedBefore, resolvedAfter, ctx);
  } finally {
    guard.delete(guardKey);
  }
}

function compareResolved(resolvedBeforePtr, resolvedAfterPtr, resolvedBefore, resolvedAfter, ctx) {
  const { trace, direction } = ctx;

  const beforeKind = schemaKind(resolvedBefore);
  const afterKind = schemaKind(resolvedAfter);

  if (beforeKind === "invalid" || afterKind === "invalid") {
    trace.report("SCHEMA_NOT_ANALYZED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: "schema is not an object or boolean" });
    return;
  }

  if (beforeKind === "ref" || afterKind === "ref") return;

  if (beforeKind === "true" || afterKind === "true") return;

  if (beforeKind === "false" && afterKind === "false") return;

  if (beforeKind === "false" || afterKind === "false") {
    trace.report("SCHEMA_TYPE_CHANGED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeKind, after: afterKind } });
    return;
  }

  if (beforeKind === "null" || afterKind === "null") {
    if (beforeKind !== afterKind) {
      trace.report("SCHEMA_TYPE_CHANGED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeKind, after: afterKind } });
    }
    return;
  }

  const bTypes = primaryTypes(resolvedBefore);
  const aTypes = primaryTypes(resolvedAfter);

  if (bTypes.size > 0 && aTypes.size > 0) {
    const lost = [...bTypes].filter((type) => !aTypes.has(type));
    const gained = [...aTypes].filter((type) => !bTypes.has(type));
    if (lost.length > 0 || gained.length > 0) {
      const narrowing = lost.length > 0;
      const isBreaking = direction === "request" ? gained.length > 0 : narrowing;
      trace.report("SCHEMA_TYPE_CHANGED", {
        beforePointer: resolvedBeforePtr,
        afterPointer: resolvedAfterPtr,
        detail: { before: [...bTypes], after: [...aTypes] },
        severity: isBreaking ? "error" : "info",
      });
    }
  }

  const beforeNullable = isNullable(resolvedBefore);
  const afterNullable = isNullable(resolvedAfter);
  if (beforeNullable !== afterNullable) {
    if (direction === "request") {
      if (beforeNullable && !afterNullable) {
        trace.report("NULLABILITY_RELAXED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeNullable, after: afterNullable } });
      } else {
        trace.report("NULLABILITY_TIGHTENED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeNullable, after: afterNullable } });
      }
    } else {
      if (beforeNullable && !afterNullable) {
        trace.report("NULLABILITY_TIGHTENED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeNullable, after: afterNullable } });
      } else {
        trace.report("NULLABILITY_RELAXED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { before: beforeNullable, after: afterNullable } });
      }
    }
  }

  if (Array.isArray(resolvedBefore.enum) || Array.isArray(resolvedAfter.enum)) {
    const beforeEnum = new Set(resolvedBefore.enum ?? []);
    const afterEnum = new Set(resolvedAfter.enum ?? []);
    const removedValues = [...beforeEnum].filter((value) => !afterEnum.has(value));
    const addedValues = [...afterEnum].filter((value) => !beforeEnum.has(value));
    for (const value of removedValues) {
      const severity = direction === "request" ? "error" : "error";
      trace.report("ENUM_VALUE_REMOVED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { value }, severity });
    }
    for (const value of addedValues) {
      const severity = direction === "request" ? "info" : "error";
      trace.report("ENUM_VALUE_ADDED", { beforePointer: resolvedBeforePtr, afterPointer: resolvedAfterPtr, detail: { value }, severity });
    }
  }

  if (resolvedBefore.type === "object" || resolvedAfter.type === "object" || resolvedBefore.properties || resolvedAfter.properties || resolvedBefore.required || resolvedAfter.required) {
    compareObject(resolvedBeforePtr, resolvedAfterPtr, resolvedBefore, resolvedAfter, ctx);
  }

  if (resolvedBefore.items || resolvedAfter.items) {
    compareItems(resolvedBeforePtr, resolvedAfterPtr, resolvedBefore, resolvedAfter, ctx);
  }

  compareComposed("allOf", resolvedBefore, resolvedAfter, {
    removedRule: "ALLOF_SUBSCHEMA_REMOVED",
    addedRule: "ALLOF_SUBSCHEMA_ADDED",
  }, resolvedBeforePtr, resolvedAfterPtr, ctx);

  compareComposed("oneOf", resolvedBefore, resolvedAfter, {
    removedRule: "ONEOF_SUBSCHEMA_REMOVED",
    addedRule: "ONEOF_SUBSCHEMA_ADDED",
  }, resolvedBeforePtr, resolvedAfterPtr, ctx);

  compareComposed("anyOf", resolvedBefore, resolvedAfter, {
    removedRule: "ANYOF_SUBSCHEMA_REMOVED",
    addedRule: "ANYOF_SUBSCHEMA_ADDED",
  }, resolvedBeforePtr, resolvedAfterPtr, ctx);
}

function compareObject(beforePtr, afterPtr, before, after, ctx) {
  const { trace, direction } = ctx;
  const beforeRequired = new Set(Array.isArray(before.required) ? before.required : []);
  const afterRequired = new Set(Array.isArray(after.required) ? after.required : []);
  const beforeProps = before.properties ?? {};
  const afterProps = after.properties ?? {};

  const allNames = new Set([...Object.keys(beforeProps), ...Object.keys(afterProps)]);
  const sortedNames = [...allNames].sort();

  for (const name of sortedNames) {
    const inBefore = name in beforeProps;
    const inAfter = name in afterProps;
    const wasRequired = beforeRequired.has(name);
    const nowRequired = afterRequired.has(name);

    if (inBefore && !inAfter) {
      const severity = direction === "request" ? "info" : "error";
      trace.report("PROPERTY_REMOVED", {
        beforePointer: appendPointer(beforePtr, "properties", name),
        afterPointer: appendPointer(afterPtr, "properties", name),
        detail: { name },
        severity,
      });
      continue;
    }

    if (!inBefore && inAfter) {
      if (nowRequired && !wasRequired) {
        const severity = direction === "request" ? "error" : "info";
        trace.report("REQUIRED_PROPERTY_ADDED", {
          beforePointer: appendPointer(beforePtr, "properties", name),
          afterPointer: appendPointer(afterPtr, "properties", name),
          detail: { name },
          severity,
        });
      } else {
        trace.report("PROPERTY_ADDED", {
          beforePointer: appendPointer(beforePtr, "properties", name),
          afterPointer: appendPointer(afterPtr, "properties", name),
          detail: { name },
        });
      }
      continue;
    }

    if (wasRequired && !nowRequired) {
      trace.report("REQUIRED_PROPERTY_REMOVED", {
        beforePointer: appendPointer(beforePtr, "required"),
        afterPointer: appendPointer(afterPtr, "required"),
        detail: { name },
        severity: direction === "request" ? "info" : "error",
      });
    } else if (!wasRequired && nowRequired) {
      trace.report("REQUIRED_PROPERTY_ADDED", {
        beforePointer: appendPointer(beforePtr, "required"),
        afterPointer: appendPointer(afterPtr, "required"),
        detail: { name },
        severity: direction === "request" ? "error" : "info",
      });
    }

    if (inBefore && inAfter) {
      const propBeforePtr = appendPointer(beforePtr, "properties", name);
      const propAfterPtr = appendPointer(afterPtr, "properties", name);
      ctx.trace.enterComponent(propBeforePtr, propAfterPtr, () => {
        compareSchemas(propBeforePtr, propAfterPtr, ctx);
      });
    }
  }
}

function compareItems(beforePtr, afterPtr, before, after, ctx) {
  const beforeItems = before.items;
  const afterItems = after.items;
  if (beforeItems && afterItems) {
    if (Array.isArray(beforeItems) || Array.isArray(afterItems)) {
      const beforeList = Array.isArray(beforeItems) ? beforeItems : [beforeItems];
      const afterList = Array.isArray(afterItems) ? afterItems : [afterItems];
      const { pairs } = matchSubschemas(beforeList, afterList);
      for (const [bi, ai] of pairs) {
        const bp = appendPointer(beforePtr, "items", String(bi));
        const ap = appendPointer(afterPtr, "items", String(ai));
        ctx.trace.enterComponent(bp, ap, () => compareSchemas(bp, ap, ctx));
      }
    } else {
      const bp = appendPointer(beforePtr, "items");
      const ap = appendPointer(afterPtr, "items");
      ctx.trace.enterComponent(bp, ap, () => compareSchemas(bp, ap, ctx));
    }
  }
}

function compareComposed(keyword, before, after, ruleSet, beforePtr, afterPtr, ctx) {
  const beforeList = Array.isArray(before[keyword]) ? before[keyword] : [];
  const afterList = Array.isArray(after[keyword]) ? after[keyword] : [];
  if (beforeList.length === 0 && afterList.length === 0) return;

  const { pairs, added, removed } = matchSubschemas(beforeList, afterList);

  for (const index of removed) {
    const severity = keyword === "allOf" ? "info" : "error";
    ctx.trace.report(ruleSet.removedRule, {
      beforePointer: appendPointer(beforePtr, keyword, String(index)),
      afterPointer: appendPointer(afterPtr, keyword),
      detail: { index },
      severity,
    });
  }

  for (const index of added) {
    const severity = keyword === "allOf" ? "error" : "info";
    ctx.trace.report(ruleSet.addedRule, {
      beforePointer: appendPointer(beforePtr, keyword),
      afterPointer: appendPointer(afterPtr, keyword, String(index)),
      detail: { index },
      severity,
    });
  }

  for (const [bi, ai] of pairs) {
    const bp = appendPointer(beforePtr, keyword, String(bi));
    const ap = appendPointer(afterPtr, keyword, String(ai));
    ctx.trace.enterComponent(bp, ap, () => compareSchemas(bp, ap, ctx));
  }
}

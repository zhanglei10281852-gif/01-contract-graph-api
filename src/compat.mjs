// 模式（schema）兼容性规则。
// 以“取值空间”为判定核心（见 catalog.mjs 说明），按方向（请求/响应）落级。
// 递归解析 $ref，遇到循环引用即安全停止；无法在本地解析的引用作为警告保留，
// 其余可确认的差异照常输出。
//
// 返回 { findings, warnings }：
//   findings —— 已确认的兼容/不兼容结论；
//   warnings —— 引用无法解析等无法判定的问题。
// 每条结论都带 before/after 定位与 chain（模式内部从 ref 到具体字段的定位链），
// 由 impact 模块在前面拼接接口操作层级，形成完整影响链。

import { DIRECTION, makeFinding } from "./catalog.mjs";
import { derefNode, toPointer } from "./refs.mjs";

const COMBINATORS = ["allOf", "oneOf", "anyOf"];

function combinatorKind(schema) {
  if (!schema || typeof schema !== "object") return null;
  return COMBINATORS.find((key) => Array.isArray(schema[key])) ?? null;
}

function typeSet(schema) {
  const type = schema?.type;
  if (type === undefined) return null;
  return new Set(Array.isArray(type) ? type : [type]);
}

// nullable：兼容 3.0 的 `nullable: true` 与 3.1 的 type 数组含 "null"。
function isNullable(schema) {
  if (!schema || typeof schema !== "object") return false;
  if (schema.nullable === true) return true;
  const types = typeSet(schema);
  return types ? types.has("null") : false;
}

function nonNullTypes(schema) {
  const types = typeSet(schema);
  if (!types) return null;
  const filtered = [...types].filter((t) => t !== "null");
  return new Set(filtered);
}

function sameTypeSet(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

export function compareSchemas(beforeRef, afterRef, { direction, resolverBefore, resolverAfter, beforePointer, afterPointer }) {
  const findings = [];
  const warnings = [];
  const visited = new Set();

  function warnUnresolved(result, side, pointer, chain) {
    warnings.push(
      makeFinding("REFERENCE_UNRESOLVED", {
        before: side === "before" ? (result.ref ?? pointer) : null,
        after: side === "after" ? (result.ref ?? pointer) : null,
        detail: { side, status: result.status, ref: result.ref ?? pointer },
        direction,
        impact: chain,
      }),
    );
  }

  // node/pointer 为当前（可能未解引用的）节点与定位；chain 为已跨越的组件定位链。
  function walk(before, beforePtr, after, afterPtr, chain) {
    const db = derefNode(before, resolverBefore, beforePtr);
    const da = derefNode(after, resolverAfter, afterPtr);

    if (db.status !== "ok") { warnUnresolved(db, "before", beforePtr, chain); return; }
    if (da.status !== "ok") { warnUnresolved(da, "after", afterPtr, chain); return; }

    const bPtr = db.pointer;
    const aPtr = da.pointer;
    const key = `${bPtr}|${aPtr}`;
    if (visited.has(key)) return; // 循环引用：安全停止，不再深入。
    visited.add(key);

    // 记录跨越的组件定位，形成影响链的中间节点。
    const nextChain = chain.concat(db.refs.length || da.refs.length ? [{ before: bPtr, after: aPtr }] : []);

    const bs = db.node;
    const as = da.node;
    if (!bs || !as || typeof bs !== "object" || typeof as !== "object") return;

    compareNode(bs, bPtr, as, aPtr, nextChain);
    visited.delete(key); // 允许同一节点在不同分支路径下再次出现，仅阻断真正的环。
  }

  function report(ruleCode, before, after, detail, chain) {
    findings.push(makeFinding(ruleCode, { before, after, detail, direction, impact: chain }));
  }

  function compareNode(bs, bPtr, as, aPtr, chain) {
    const bKind = combinatorKind(bs);
    const aKind = combinatorKind(as);

    if (bKind || aKind) {
      if (bKind !== aKind) {
        report("SCHEMA_COMBINATOR_KIND_CHANGED", bPtr, aPtr, { before: bKind, after: aKind }, chain);
        return;
      }
      compareCombinator(bKind, bs, bPtr, as, aPtr, chain);
      return;
    }

    compareType(bs, bPtr, as, aPtr, chain);
    compareNullable(bs, bPtr, as, aPtr, chain);
    compareEnum(bs, bPtr, as, aPtr, chain);
    compareRequired(bs, bPtr, as, aPtr, chain);
    compareProperties(bs, bPtr, as, aPtr, chain);
    compareItems(bs, bPtr, as, aPtr, chain);
  }

  function compareCombinator(kind, bs, bPtr, as, aPtr, chain) {
    const bBranches = bs[kind];
    const aBranches = as[kind];
    if (kind === "allOf") {
      if (aBranches.length > bBranches.length) {
        report("SCHEMA_ALLOF_ADDED", `${bPtr}/allOf`, `${aPtr}/allOf`, { before: bBranches.length, after: aBranches.length }, chain);
      } else if (aBranches.length < bBranches.length) {
        report("SCHEMA_ALLOF_REMOVED", `${bPtr}/allOf`, `${aPtr}/allOf`, { before: bBranches.length, after: aBranches.length }, chain);
      }
    } else {
      // oneOf / anyOf
      if (aBranches.length > bBranches.length) {
        report("SCHEMA_COMBINATOR_BRANCH_ADDED", `${bPtr}/${kind}`, `${aPtr}/${kind}`, { kind, before: bBranches.length, after: aBranches.length }, chain);
      } else if (aBranches.length < bBranches.length) {
        report("SCHEMA_COMBINATOR_BRANCH_REMOVED", `${bPtr}/${kind}`, `${aPtr}/${kind}`, { kind, before: bBranches.length, after: aBranches.length }, chain);
      }
    }
    const shared = Math.min(bBranches.length, aBranches.length);
    for (let i = 0; i < shared; i += 1) {
      walk(bBranches[i], `${bPtr}/${kind}/${i}`, aBranches[i], `${aPtr}/${kind}/${i}`, chain);
    }
  }

  function compareType(bs, bPtr, as, aPtr, chain) {
    const bTypes = nonNullTypes(bs);
    const aTypes = nonNullTypes(as);
    if (!sameTypeSet(bTypes, aTypes)) {
      report("SCHEMA_TYPE_CHANGED", bPtr, aPtr, {
        before: bTypes ? [...bTypes] : null,
        after: aTypes ? [...aTypes] : null,
      }, chain);
    }
  }

  function compareNullable(bs, bPtr, as, aPtr, chain) {
    const bNull = isNullable(bs);
    const aNull = isNullable(as);
    if (!bNull && aNull) report("SCHEMA_NULLABLE_ADDED", bPtr, aPtr, {}, chain);
    else if (bNull && !aNull) report("SCHEMA_NULLABLE_REMOVED", bPtr, aPtr, {}, chain);
  }

  function compareEnum(bs, bPtr, as, aPtr, chain) {
    const bEnum = Array.isArray(bs.enum) ? bs.enum : null;
    const aEnum = Array.isArray(as.enum) ? as.enum : null;
    if (!bEnum && !aEnum) return;
    if (!bEnum && aEnum) { report("SCHEMA_ENUM_ADDED", bPtr, aPtr, { after: aEnum }, chain); return; }
    if (bEnum && !aEnum) { report("SCHEMA_ENUM_REMOVED", bPtr, aPtr, { before: bEnum }, chain); return; }
    const bSet = new Set(bEnum.map((v) => JSON.stringify(v)));
    const aSet = new Set(aEnum.map((v) => JSON.stringify(v)));
    const removed = [...bSet].filter((v) => !aSet.has(v));
    const added = [...aSet].filter((v) => !bSet.has(v));
    if (removed.length) report("SCHEMA_ENUM_VALUE_REMOVED", `${bPtr}/enum`, `${aPtr}/enum`, { removed: removed.map((v) => JSON.parse(v)) }, chain);
    if (added.length) report("SCHEMA_ENUM_VALUE_ADDED", `${bPtr}/enum`, `${aPtr}/enum`, { added: added.map((v) => JSON.parse(v)) }, chain);
  }

  function compareRequired(bs, bPtr, as, aPtr, chain) {
    const bReq = new Set(Array.isArray(bs.required) ? bs.required : []);
    const aReq = new Set(Array.isArray(as.required) ? as.required : []);
    for (const name of aReq) {
      if (!bReq.has(name)) report("SCHEMA_REQUIRED_ADDED", `${bPtr}/required`, `${aPtr}/required/${name}`, { property: name }, chain);
    }
    for (const name of bReq) {
      if (!aReq.has(name)) report("SCHEMA_REQUIRED_REMOVED", `${bPtr}/required/${name}`, `${aPtr}/required`, { property: name }, chain);
    }
  }

  function compareProperties(bs, bPtr, as, aPtr, chain) {
    const bProps = bs.properties && typeof bs.properties === "object" ? bs.properties : {};
    const aProps = as.properties && typeof as.properties === "object" ? as.properties : {};
    const names = new Set([...Object.keys(bProps), ...Object.keys(aProps)]);
    for (const name of [...names].sort()) {
      const inB = name in bProps;
      const inA = name in aProps;
      const childBPtr = `${bPtr}/properties/${name}`;
      const childAPtr = `${aPtr}/properties/${name}`;
      if (inB && !inA) report("SCHEMA_PROPERTY_REMOVED", childBPtr, `${aPtr}/properties`, { property: name }, chain);
      else if (!inB && inA) report("SCHEMA_PROPERTY_ADDED", `${bPtr}/properties`, childAPtr, { property: name }, chain);
      else walk(bProps[name], childBPtr, aProps[name], childAPtr, chain);
    }
  }

  function compareItems(bs, bPtr, as, aPtr, chain) {
    if (bs.items && as.items && typeof bs.items === "object" && typeof as.items === "object") {
      walk(bs.items, `${bPtr}/items`, as.items, `${aPtr}/items`, chain);
    }
  }

  walk(beforeRef, beforePointer, afterRef, afterPointer, []);
  return { findings, warnings };
}

export { toPointer, DIRECTION };

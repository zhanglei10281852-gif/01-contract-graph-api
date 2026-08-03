// 影响传播。
// 对基准/候选文档中路径与方法都匹配上的接口操作，枚举其所有承载 schema 的入口：
//   · 参数（parameter.schema）—— 请求方向
//   · 请求体（requestBody.content[*].schema）—— 请求方向
//   · 响应（responses[*].content[*].schema）—— 响应方向
// 对每个入口调用 compat 比较，并在结论前拼接“接口操作 → 入口”的链头，
// 使每条结论都能呈现从组件变化回溯到具体接口操作的完整影响链。

import { httpMethods } from "./catalog.mjs";
import { createResolver, derefNode, toPointer } from "./refs.mjs";
import { compareSchemas } from "./compat.mjs";

const DIRECTION_REQUEST = "request";
const DIRECTION_RESPONSE = "response";

// 组装操作层影响链头：从接口操作定位到具体入口。
function head(method, pathName, direction, entry, beforePtr, afterPtr) {
  return {
    operation: `${method.toUpperCase()} ${pathName}`,
    direction,
    entry,
    before: beforePtr,
    after: afterPtr,
  };
}

function opPointer(pathName, method, ...rest) {
  return toPointer(["paths", pathName, method, ...rest]);
}

// 收集一个 operation 内所有 schema 入口：返回 { direction, entry, schema, pointer } 列表。
function collectEntries(operation, resolver, basePointerSegments) {
  const entries = [];
  if (!operation || typeof operation !== "object") return entries;

  // 参数
  const params = Array.isArray(operation.parameters) ? operation.parameters : [];
  params.forEach((param, index) => {
    const paramPtr = toPointer([...basePointerSegments, "parameters", index]);
    const deref = derefNode(param, resolver, paramPtr);
    const resolved = deref.status === "ok" ? deref.node : param;
    if (resolved && typeof resolved === "object" && resolved.schema) {
      const name = resolved.name ?? index;
      const location = resolved.in ?? "?";
      entries.push({
        direction: DIRECTION_REQUEST,
        entry: `parameter:${location}:${name}`,
        key: `param:${location}:${name}`,
        schema: resolved.schema,
        pointer: `${deref.status === "ok" ? deref.pointer : paramPtr}/schema`,
      });
    }
  });

  // 请求体
  if (operation.requestBody) {
    const rbPtr = toPointer([...basePointerSegments, "requestBody"]);
    const deref = derefNode(operation.requestBody, resolver, rbPtr);
    const body = deref.status === "ok" ? deref.node : operation.requestBody;
    const basePtr = deref.status === "ok" ? deref.pointer : rbPtr;
    const content = body && typeof body === "object" ? body.content : undefined;
    if (content && typeof content === "object") {
      for (const mediaType of Object.keys(content).sort()) {
        const media = content[mediaType];
        if (media && typeof media === "object" && media.schema) {
          entries.push({
            direction: DIRECTION_REQUEST,
            entry: `requestBody:${mediaType}`,
            key: `body:${mediaType}`,
            schema: media.schema,
            pointer: `${basePtr}/content/${mediaType.replaceAll("/", "~1")}/schema`,
          });
        }
      }
    }
  }

  // 响应
  const responses = operation.responses && typeof operation.responses === "object" ? operation.responses : {};
  for (const status of Object.keys(responses).sort()) {
    const respPtr = toPointer([...basePointerSegments, "responses", status]);
    const deref = derefNode(responses[status], resolver, respPtr);
    const response = deref.status === "ok" ? deref.node : responses[status];
    const basePtr = deref.status === "ok" ? deref.pointer : respPtr;
    const content = response && typeof response === "object" ? response.content : undefined;
    if (content && typeof content === "object") {
      for (const mediaType of Object.keys(content).sort()) {
        const media = content[mediaType];
        if (media && typeof media === "object" && media.schema) {
          entries.push({
            direction: DIRECTION_RESPONSE,
            entry: `response:${status}:${mediaType}`,
            key: `resp:${status}:${mediaType}`,
            schema: media.schema,
            pointer: `${basePtr}/content/${mediaType.replaceAll("/", "~1")}/schema`,
          });
        }
      }
    }
  }

  return entries;
}

// 对单个匹配操作运行 schema 层比较，返回带完整影响链的结论与警告。
export function analyzeOperation(pathName, method, beforeOp, afterOp, resolverBefore, resolverAfter) {
  const findings = [];
  const warnings = [];

  const beforeEntries = collectEntries(beforeOp, resolverBefore, ["paths", pathName, method]);
  const afterEntries = collectEntries(afterOp, resolverAfter, ["paths", pathName, method]);
  const afterByKey = new Map(afterEntries.map((entry) => [entry.key, entry]));

  for (const before of beforeEntries) {
    const after = afterByKey.get(before.key);
    if (!after) continue; // 入口新增/删除交由结构层与 schema 属性规则覆盖；此处仅比较共有入口。
    const result = compareSchemas(before.schema, after.schema, {
      direction: before.direction,
      resolverBefore,
      resolverAfter,
      beforePointer: before.pointer,
      afterPointer: after.pointer,
    });
    const link = head(method, pathName, before.direction, before.entry, before.pointer, after.pointer);
    for (const finding of result.findings) {
      findings.push({ ...finding, impact: [link, ...finding.impact] });
    }
    for (const warning of result.warnings) {
      warnings.push({ ...warning, impact: [link, ...warning.impact] });
    }
  }

  return { findings, warnings };
}

// 遍历所有路径 × 方法的匹配操作。
export function propagate(baseline, candidate) {
  const resolverBefore = createResolver(baseline);
  const resolverAfter = createResolver(candidate);
  const findings = [];
  const warnings = [];

  const oldPaths = baseline?.paths ?? {};
  const newPaths = candidate?.paths ?? {};

  for (const pathName of Object.keys(oldPaths).sort()) {
    if (!(pathName in newPaths)) continue;
    for (const method of httpMethods) {
      const beforeOp = oldPaths[pathName]?.[method];
      const afterOp = newPaths[pathName]?.[method];
      if (!beforeOp || !afterOp) continue;
      const result = analyzeOperation(pathName, method, beforeOp, afterOp, resolverBefore, resolverAfter);
      findings.push(...result.findings);
      warnings.push(...result.warnings);
    }
  }

  return { findings, warnings };
}

export { opPointer };

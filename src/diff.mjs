// 编排器：结构性差异 + 模式（schema）影响传播，合并为稳定输出。
// 对外契约不变：POST /api/diff 返回 { breaking, nonBreaking, warnings, stats }。
// breaking = 严重级别 error 的结论；nonBreaking = warning/info 的结论；
// warnings = 引用无法解析等无法判定的问题（保留而不阻断其余分析）。
// 排序完全确定，同一份输入重复分析结果顺序稳定。

import { httpMethods, makeFinding, severityOrder } from "./catalog.mjs";
import { toPointer } from "./refs.mjs";
import { propagate } from "./impact.mjs";

function parametersOf(pathItem, operation) {
  return [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])]
    .filter((item) => item && typeof item === "object" && !item.$ref);
}

// 结构层：路径/方法/顶层参数/响应状态码（沿用原有语义）。
function structuralDiff(baseline, candidate) {
  const findings = [];
  const oldPaths = baseline?.paths ?? {};
  const newPaths = candidate?.paths ?? {};

  for (const pathName of Object.keys(oldPaths).sort()) {
    if (!(pathName in newPaths)) {
      findings.push(makeFinding("PATH_REMOVED", { before: toPointer(["paths", pathName]), detail: { path: pathName } }));
      continue;
    }
    for (const method of httpMethods) {
      const before = oldPaths[pathName]?.[method];
      const after = newPaths[pathName]?.[method];
      if (before && !after) {
        findings.push(makeFinding("OPERATION_REMOVED", {
          before: toPointer(["paths", pathName, method]),
          detail: { operation: `${method.toUpperCase()} ${pathName}` },
        }));
        continue;
      }
      if (!before || !after) continue;

      const previousParameters = new Set(parametersOf(oldPaths[pathName], before).map((item) => `${item.in}:${item.name}`));
      for (const parameter of parametersOf(newPaths[pathName], after)) {
        const key = `${parameter.in}:${parameter.name}`;
        if (parameter.required === true && !previousParameters.has(key)) {
          findings.push(makeFinding("REQUIRED_PARAMETER_ADDED", {
            after: toPointer(["paths", pathName, method, "parameters"]),
            detail: { parameter: key },
          }));
        }
      }

      const oldResponses = Object.keys(before.responses ?? {});
      const newResponses = new Set(Object.keys(after.responses ?? {}));
      for (const status of oldResponses) {
        if (!newResponses.has(status)) {
          findings.push(makeFinding("RESPONSE_REMOVED", {
            before: toPointer(["paths", pathName, method, "responses", status]),
            detail: { status },
          }));
        }
      }
    }
  }

  for (const pathName of Object.keys(newPaths).sort()) {
    if (!(pathName in oldPaths)) {
      findings.push(makeFinding("PATH_ADDED", { after: toPointer(["paths", pathName]), detail: { path: pathName } }));
    }
  }

  return findings;
}

// 确定性排序键：严重级别 → 定位 → 规则编号 → 影响链 → 明细。
// 以定位优先，保持与历史输出一致；后续键保证完全确定的顺序，
// 同一份输入重复分析结果顺序稳定。
function sortKey(finding) {
  return [
    severityOrder[finding.severity],
    finding.pointer ?? "",
    finding.ruleNumber,
    JSON.stringify(finding.impact ?? []),
    JSON.stringify(finding.detail ?? null),
  ];
}

function compareFindings(a, b) {
  const ka = sortKey(a);
  const kb = sortKey(b);
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

export function diffSpecifications(baseline, candidate) {
  const structural = structuralDiff(baseline, candidate);
  const { findings: schemaFindings, warnings: schemaWarnings } = propagate(baseline, candidate);

  const all = [...structural, ...schemaFindings].sort(compareFindings);
  const warnings = [...schemaWarnings].sort(compareFindings);

  const breaking = all.filter((item) => item.severity === "error");
  const nonBreaking = all.filter((item) => item.severity !== "error");

  return {
    breaking,
    nonBreaking,
    warnings,
    stats: { breaking: breaking.length, nonBreaking: nonBreaking.length, warnings: warnings.length },
  };
}

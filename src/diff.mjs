import { httpMethods, rules, severityOrder } from "./catalog.mjs";
import {
  buildRefGraph,
  listComponentPointers,
  resolveInlineRef,
  resolveLocalPointer,
  toHashPointer,
} from "./resolver.mjs";
import { compareSchemas, materializeFinding } from "./rules.mjs";
import { findAffectedOperations, buildUnitReverse } from "./impact.mjs";

function pointer(...segments) {
  return toHashPointer(segments);
}

function makeIssue(ruleCode, location, detail, extra = {}) {
  const rule = rules[ruleCode];
  return {
    ruleCode,
    ruleNumber: rule.number,
    severity: rule.severity,
    message: rule.message,
    pointer: location,
    pointerBefore: extra.pointerBefore ?? location,
    pointerAfter: extra.pointerAfter ?? location,
    detail,
    operation: extra.operation ?? null,
    direction: extra.direction ?? null,
    impactChain: extra.impactChain ?? [],
    impactChainPointers: extra.impactChainPointers ?? [],
  };
}

function mergeParameters(spec, pathItem, operation, pathName, method) {
  const map = new Map();
  const collect = (rawList, basePointer) => {
    if (!Array.isArray(rawList)) return;
    rawList.forEach((raw, index) => {
      if (!raw || typeof raw !== "object") return;
      const wasRef = typeof raw.$ref === "string";
      const resolved = resolveInlineRef(spec, raw);
      const param = resolved.node;
      if (!param || typeof param.name !== "string" || typeof param.in !== "string") return;
      const key = `${param.in}:${param.name}`;
      const paramPointer = wasRef && resolved.pointer ? resolved.pointer : `${basePointer}/${index}`;
      map.set(key, { raw, param, wasRef, pointer: paramPointer });
    });
  };
  collect(pathItem?.parameters, pointer("paths", pathName, "parameters"));
  collect(operation?.parameters, pointer("paths", pathName, method, "parameters"));
  return map;
}

function referenceChanged(before, after) {
  const beforeRef = before && typeof before === "object" ? before.$ref : undefined;
  const afterRef = after && typeof after === "object" ? after.$ref : undefined;
  if (beforeRef && afterRef) return beforeRef !== afterRef;
  return Boolean(beforeRef) !== Boolean(afterRef);
}

function compareContentSchemas(beforeContent, afterContent, pointerBefore, pointerAfter, direction, issues, operation) {
  if (!beforeContent || !afterContent) return;
  const mediaTypes = new Set([...Object.keys(beforeContent), ...Object.keys(afterContent)]);
  for (const mediaType of [...mediaTypes].sort()) {
    const beforeBody = beforeContent[mediaType];
    const afterBody = afterContent[mediaType];
    if (!beforeBody?.schema || !afterBody?.schema) continue;
    if (beforeBody.schema.$ref && afterBody.schema.$ref && beforeBody.schema.$ref === afterBody.schema.$ref) {
      continue;
    }
    const findings = compareSchemas(beforeBody.schema, afterBody.schema, {
      pointerBefore: `${pointerBefore}/${encodeURIComponent(mediaType)}/schema`,
      pointerAfter: `${pointerAfter}/${encodeURIComponent(mediaType)}/schema`,
    });
    for (const finding of findings) {
      issues.push(materializeOperationIssue(finding, direction, operation));
    }
  }
}

function materializeOperationIssue(finding, direction, operation) {
  const issue = materializeFinding(finding, direction);
  return {
    ...issue,
    pointer: issue.pointerAfter,
    operation,
    direction,
    impactChain: operation ? [`${operation.method.toUpperCase()} ${operation.path} (${direction})`] : [],
    impactChainPointers: operation ? [operation.pointer] : [],
  };
}

function compareOperation(beforeSpec, afterSpec, pathName, method, beforePathItem, afterPathItem, beforeOp, afterOp, issues) {
  const operation = { method, path: pathName, pointer: pointer("paths", pathName, method) };

  const beforeParams = mergeParameters(beforeSpec, beforePathItem, beforeOp, pathName, method);
  const afterParams = mergeParameters(afterSpec, afterPathItem, afterOp, pathName, method);

  for (const [key, afterEntry] of afterParams) {
    const beforeEntry = beforeParams.get(key);
    if (!beforeEntry) {
      if (afterEntry.param.required === true) {
        issues.push(makeIssue("REQUIRED_PARAMETER_ADDED", pointer("paths", pathName, method, "parameters"), key, { operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
      }
      continue;
    }
    if (referenceChanged(beforeEntry.raw, afterEntry.raw)) {
      issues.push(makeIssue("SCHEMA_REFERENCE_CHANGED", afterEntry.pointer, { before: beforeEntry.raw.$ref ?? null, after: afterEntry.raw.$ref ?? null }, { pointerBefore: beforeEntry.pointer, pointerAfter: afterEntry.pointer, operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
      continue;
    }
    if (!beforeEntry.wasRef && !afterEntry.wasRef) {
      if (beforeEntry.param.required !== true && afterEntry.param.required === true) {
        issues.push(makeIssue("PARAMETER_BECAME_REQUIRED", afterEntry.pointer, key, { pointerBefore: beforeEntry.pointer, pointerAfter: afterEntry.pointer, operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
      }
      if (beforeEntry.param.schema && afterEntry.param.schema && !referenceChanged(beforeEntry.param.schema, afterEntry.param.schema)) {
        const findings = compareSchemas(beforeEntry.param.schema, afterEntry.param.schema, {
          pointerBefore: `${beforeEntry.pointer}/schema`,
          pointerAfter: `${afterEntry.pointer}/schema`,
        });
        for (const finding of findings) issues.push(materializeOperationIssue(finding, "request", operation));
      } else if (referenceChanged(beforeEntry.param.schema, afterEntry.param.schema)) {
        issues.push(makeIssue("SCHEMA_REFERENCE_CHANGED", `${afterEntry.pointer}/schema`, { before: beforeEntry.param.schema?.$ref ?? null, after: afterEntry.param.schema?.$ref ?? null }, { pointerBefore: `${beforeEntry.pointer}/schema`, pointerAfter: `${afterEntry.pointer}/schema`, operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
      }
    }
  }

  const beforeBody = beforeOp.requestBody;
  const afterBody = afterOp.requestBody;
  if (beforeBody && afterBody) {
    if (referenceChanged(beforeBody, afterBody)) {
      issues.push(makeIssue("SCHEMA_REFERENCE_CHANGED", pointer("paths", pathName, method, "requestBody"), { before: beforeBody.$ref ?? null, after: afterBody.$ref ?? null }, { operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
    } else if (!beforeBody.$ref && !afterBody.$ref) {
      if (beforeBody.required !== true && afterBody.required === true) {
        issues.push(makeIssue("REQUEST_BODY_BECAME_REQUIRED", pointer("paths", pathName, method, "requestBody", "required"), `${method.toUpperCase()} ${pathName}`, { operation, direction: "request", impactChain: [`${method.toUpperCase()} ${pathName} (request)`], impactChainPointers: [operation.pointer] }));
      }
      compareContentSchemas(beforeBody.content, afterBody.content, pointer("paths", pathName, method, "requestBody", "content"), pointer("paths", pathName, method, "requestBody", "content"), "request", issues, operation);
    }
  }

  const beforeResponses = beforeOp.responses ?? {};
  const afterResponses = afterOp.responses ?? {};
  for (const status of Object.keys(beforeResponses)) {
    if (!(status in afterResponses)) {
      issues.push(makeIssue("RESPONSE_REMOVED", pointer("paths", pathName, method, "responses", status), status, { operation, direction: "response", impactChain: [`${method.toUpperCase()} ${pathName} (response ${status})`], impactChainPointers: [operation.pointer] }));
      continue;
    }
    const beforeResponse = beforeResponses[status];
    const afterResponse = afterResponses[status];
    if (referenceChanged(beforeResponse, afterResponse)) {
      issues.push(makeIssue("SCHEMA_REFERENCE_CHANGED", pointer("paths", pathName, method, "responses", status), { before: beforeResponse.$ref ?? null, after: afterResponse.$ref ?? null }, { operation, direction: "response", impactChain: [`${method.toUpperCase()} ${pathName} (response ${status})`], impactChainPointers: [operation.pointer] }));
      continue;
    }
    if (!beforeResponse.$ref && !afterResponse.$ref) {
      compareContentSchemas(beforeResponse.content, afterResponse.content, pointer("paths", pathName, method, "responses", status, "content"), pointer("paths", pathName, method, "responses", status, "content"), "response", issues, { ...operation, status });
    }
  }
}

function componentNode(spec, componentPointer) {
  const result = resolveLocalPointer(spec, componentPointer);
  return result.found ? result.node : null;
}

function propagateComponentFindings(findings, componentPointer, reverseGraph, issues) {
  const affected = findAffectedOperations(componentPointer, reverseGraph);
  if (affected.length === 0) {
    for (const finding of findings) {
      const direction = pickConservativeDirection(finding);
      const issue = materializeFinding(finding, direction);
      issues.push({
        ...issue,
        pointer: issue.pointerAfter,
        operation: null,
        direction,
        impactChain: [componentPointer],
        impactChainPointers: [componentPointer],
      });
    }
    return;
  }
  for (const operation of affected) {
    for (const finding of findings) {
      const issue = materializeFinding(finding, operation.direction === "unknown" ? "request" : operation.direction);
      issues.push({
        ...issue,
        pointer: issue.pointerAfter,
        operation: { method: operation.method, path: operation.path, pointer: operation.pointer, status: operation.status ?? null },
        direction: operation.direction,
        impactChain: operation.chainLabels,
        impactChainPointers: operation.chain,
      });
    }
  }
}

function pickConservativeDirection(finding) {
  const requestRule = rules[finding.ruleCodeRequest];
  const responseRule = rules[finding.ruleCodeResponse];
  if (severityOrder[responseRule.severity] < severityOrder[requestRule.severity]) return "response";
  return "request";
}

function compareComponents(beforeSpec, afterSpec, beforeReverse, issues) {
  const beforeComponents = new Set(listComponentPointers(beforeSpec));
  const afterComponents = new Set(listComponentPointers(afterSpec));

  for (const componentPointer of [...beforeComponents].sort()) {
    if (!afterComponents.has(componentPointer)) {
      propagateComponentFindings(
        [
          {
            ruleCodeRequest: "COMPONENT_REMOVED",
            ruleCodeResponse: "COMPONENT_REMOVED",
            pointerBefore: componentPointer,
            pointerAfter: componentPointer,
            detail: { component: componentPointer },
          },
        ],
        componentPointer,
        beforeReverse,
        issues,
      );
      continue;
    }
    const beforeNode = componentNode(beforeSpec, componentPointer);
    const afterNode = componentNode(afterSpec, componentPointer);
    if (beforeNode && afterNode && typeof beforeNode === "object" && typeof afterNode === "object") {
      const isSchema = componentPointer.includes("/schemas/");
      const findings = isSchema
        ? compareSchemas(beforeNode, afterNode, { pointerBefore: componentPointer, pointerAfter: componentPointer })
        : compareParameterLike(beforeNode, afterNode, componentPointer);
      if (findings.length > 0) propagateComponentFindings(findings, componentPointer, beforeReverse, issues);
    }
  }

  for (const componentPointer of [...afterComponents].sort()) {
    if (!beforeComponents.has(componentPointer)) {
      issues.push(makeIssue("COMPONENT_ADDED", componentPointer, { component: componentPointer }));
    }
  }
}

function compareParameterLike(beforeNode, afterNode, componentPointer) {
  const findings = [];
  if (beforeNode.schema && afterNode.schema) {
    findings.push(...compareSchemas(beforeNode.schema, afterNode.schema, {
      pointerBefore: `${componentPointer}/schema`,
      pointerAfter: `${componentPointer}/schema`,
    }));
  }
  if (beforeNode.required !== true && afterNode.required === true) {
    findings.push({
      ruleCodeRequest: "PARAMETER_BECAME_REQUIRED",
      ruleCodeResponse: "PARAMETER_BECAME_REQUIRED",
      pointerBefore: `${componentPointer}/required`,
      pointerAfter: `${componentPointer}/required`,
      detail: { component: componentPointer },
    });
  }
  if (referenceChanged(beforeNode, afterNode)) {
    findings.push({
      ruleCodeRequest: "SCHEMA_REFERENCE_CHANGED",
      ruleCodeResponse: "SCHEMA_REFERENCE_CHANGED",
      pointerBefore: componentPointer,
      pointerAfter: componentPointer,
      detail: { before: beforeNode.$ref ?? null, after: afterNode.$ref ?? null },
    });
  }
  if (beforeNode.content && afterNode.content) {
    const mediaTypes = new Set([...Object.keys(beforeNode.content), ...Object.keys(afterNode.content)]);
    for (const mediaType of [...mediaTypes].sort()) {
      const beforeSchema = beforeNode.content[mediaType]?.schema;
      const afterSchema = afterNode.content[mediaType]?.schema;
      if (beforeSchema && afterSchema) {
        findings.push(...compareSchemas(beforeSchema, afterSchema, {
          pointerBefore: `${componentPointer}/content/${encodeURIComponent(mediaType)}/schema`,
          pointerAfter: `${componentPointer}/content/${encodeURIComponent(mediaType)}/schema`,
        }));
      }
    }
  }
  return findings;
}

function graphWarningsToIssues(graphWarnings) {
  return graphWarnings.map((warning) => {
    const rule = rules[warning.code] ?? rules.INVALID_REFERENCE;
    return {
      ruleCode: warning.code,
      ruleNumber: rule.number,
      severity: rule.severity,
      message: warning.message,
      pointer: warning.pointer,
      pointerBefore: warning.pointer,
      pointerAfter: warning.pointer,
      detail: { ref: warning.ref },
      operation: null,
      direction: null,
      impactChain: [],
      impactChainPointers: [],
    };
  });
}

function stableSort(issues) {
  return issues.sort((a, b) => {
    const bySeverity = severityOrder[a.severity] - severityOrder[b.severity];
    if (bySeverity !== 0) return bySeverity;
    const byPointer = (a.pointerBefore ?? "").localeCompare(b.pointerBefore ?? "");
    if (byPointer !== 0) return byPointer;
    const byAfter = (a.pointerAfter ?? "").localeCompare(b.pointerAfter ?? "");
    if (byAfter !== 0) return byAfter;
    const byRule = a.ruleCode.localeCompare(b.ruleCode);
    if (byRule !== 0) return byRule;
    const byOp = (a.operation?.pointer ?? "").localeCompare(b.operation?.pointer ?? "");
    if (byOp !== 0) return byOp;
    return (a.impactChainPointers.join("->") ?? "").localeCompare(b.impactChainPointers.join("->") ?? "");
  });
}

export function diffSpecifications(baseline, candidate) {
  const issues = [];

  const beforeGraph = buildRefGraph(baseline ?? {});
  const afterGraph = buildRefGraph(candidate ?? {});
  const beforeReverse = buildUnitReverse(beforeGraph.edges);

  const oldPaths = baseline?.paths ?? {};
  const newPaths = candidate?.paths ?? {};

  for (const pathName of Object.keys(oldPaths).sort()) {
    if (!(pathName in newPaths)) {
      issues.push(makeIssue("PATH_REMOVED", pointer("paths", pathName), pathName, { impactChain: [pathName], impactChainPointers: [pointer("paths", pathName)] }));
      continue;
    }
    for (const method of httpMethods) {
      const before = oldPaths[pathName]?.[method];
      const after = newPaths[pathName]?.[method];
      if (before && !after) {
        issues.push(makeIssue("OPERATION_REMOVED", pointer("paths", pathName, method), `${method.toUpperCase()} ${pathName}`, { operation: { method, path: pathName, pointer: pointer("paths", pathName, method) }, impactChain: [`${method.toUpperCase()} ${pathName}`], impactChainPointers: [pointer("paths", pathName, method)] }));
        continue;
      }
      if (!before || !after) continue;
      compareOperation(baseline, candidate, pathName, method, oldPaths[pathName], newPaths[pathName], before, after, issues);
    }
  }

  for (const pathName of Object.keys(newPaths).sort()) {
    if (!(pathName in oldPaths)) issues.push(makeIssue("PATH_ADDED", pointer("paths", pathName), pathName, { impactChain: [pathName], impactChainPointers: [pointer("paths", pathName)] }));
  }

  compareComponents(baseline ?? {}, candidate ?? {}, beforeReverse, issues);

  const warningMap = new Map();
  for (const warning of [...beforeGraph.warnings, ...afterGraph.warnings]) {
    const key = `${warning.code}|${warning.pointer}|${warning.ref ?? ""}`;
    if (!warningMap.has(key)) warningMap.set(key, warning);
  }
  const warnings = stableSort(graphWarningsToIssues([...warningMap.values()]));

  const sorted = stableSort(issues);
  const breaking = sorted.filter((item) => item.severity === "error");
  const nonBreaking = sorted.filter((item) => item.severity !== "error");

  return {
    breaking,
    nonBreaking,
    warnings,
    stats: { breaking: breaking.length, nonBreaking: nonBreaking.length, warnings: warnings.length },
  };
}

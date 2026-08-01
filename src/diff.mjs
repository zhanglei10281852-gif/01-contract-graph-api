import { httpMethods, rules, severityOrder } from "./catalog.mjs";

const pointer = (...segments) => `/${segments.map((part) => String(part).replaceAll("~", "~0").replaceAll("/", "~1")).join("/")}`;

function issue(ruleCode, location, detail) {
  const rule = rules[ruleCode];
  return { ruleCode, severity: rule.severity, message: rule.message, pointer: location, detail };
}

function parametersOf(pathItem, operation) {
  return [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])]
    .filter((item) => item && typeof item === "object" && !item.$ref);
}

export function diffSpecifications(baseline, candidate) {
  const changes = [];
  const warnings = [];
  const oldPaths = baseline?.paths ?? {};
  const newPaths = candidate?.paths ?? {};

  for (const pathName of Object.keys(oldPaths)) {
    if (!(pathName in newPaths)) {
      changes.push(issue("PATH_REMOVED", pointer("paths", pathName), pathName));
      continue;
    }

    for (const method of httpMethods) {
      const before = oldPaths[pathName]?.[method];
      const after = newPaths[pathName]?.[method];
      if (before && !after) {
        changes.push(issue("OPERATION_REMOVED", pointer("paths", pathName, method), `${method.toUpperCase()} ${pathName}`));
        continue;
      }
      if (!before || !after) continue;

      const previousParameters = new Set(parametersOf(oldPaths[pathName], before).map((item) => `${item.in}:${item.name}`));
      for (const parameter of parametersOf(newPaths[pathName], after)) {
        const key = `${parameter.in}:${parameter.name}`;
        if (parameter.required === true && !previousParameters.has(key)) {
          changes.push(issue("REQUIRED_PARAMETER_ADDED", pointer("paths", pathName, method, "parameters"), key));
        }
      }

      const oldResponses = Object.keys(before.responses ?? {});
      const newResponses = new Set(Object.keys(after.responses ?? {}));
      for (const status of oldResponses) {
        if (!newResponses.has(status)) {
          changes.push(issue("RESPONSE_REMOVED", pointer("paths", pathName, method, "responses", status), status));
        }
      }
    }
  }

  for (const pathName of Object.keys(newPaths)) {
    if (!(pathName in oldPaths)) changes.push(issue("PATH_ADDED", pointer("paths", pathName), pathName));
  }

  changes.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity] || a.pointer.localeCompare(b.pointer) || a.ruleCode.localeCompare(b.ruleCode));
  const breaking = changes.filter((item) => item.severity === "error");
  const nonBreaking = changes.filter((item) => item.severity !== "error");

  return {
    breaking,
    nonBreaking,
    warnings,
    stats: { breaking: breaking.length, nonBreaking: nonBreaking.length, warnings: warnings.length },
  };
}

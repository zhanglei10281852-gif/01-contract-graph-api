import { httpMethods, compareSchemas } from "./rules.mjs";
import { Resolver, isRef, REF_EXTERNAL, REF_UNRESOLVED, joinPointer, appendPointer } from "./resolver.mjs";
import { ImpactTrace, sortIssues, sortWarnings } from "./impact.mjs";

function operationLabel(pathName, method) {
  return `${method.toUpperCase()} ${pathName}`;
}

function reportOperationIssue(trace, ruleCode, beforePointer, afterPointer, detail, severity) {
  trace.report(ruleCode, { beforePointer, afterPointer, detail, severity });
}

function collectParameters(resolver, pathItem, operation, pathName, method) {
  const pathParameters = Array.isArray(pathItem?.parameters) ? pathItem.parameters : [];
  const operationParameters = Array.isArray(operation?.parameters) ? operation.parameters : [];
  const resolved = [];

  for (const [index, parameter] of pathParameters.entries()) {
    const ptr = joinPointer("paths", pathName, "parameters", String(index));
    resolved.push(resolveParameter(resolver, parameter, ptr));
  }
  for (const [index, parameter] of operationParameters.entries()) {
    const ptr = joinPointer("paths", pathName, method, "parameters", String(index));
    resolved.push(resolveParameter(resolver, parameter, ptr));
  }

  const byKey = new Map();
  for (const item of resolved) {
    byKey.set(item.key, item);
  }
  return [...byKey.values()];
}

function resolveParameter(resolver, parameter, pointer) {
  if (isRef(parameter)) {
    const result = resolver.resolveRef(parameter.$ref, pointer);
    if (result === REF_EXTERNAL || result === REF_UNRESOLVED) {
      return { key: `${pointer}`, pointer, node: null, ref: parameter.$ref, unresolved: true };
    }
    const node = result.node;
    return {
      key: `${node?.in ?? "unknown"}:${node?.name ?? pointer}`,
      pointer: result.pointer,
      node,
      ref: parameter.$ref,
    };
  }
  if (parameter && typeof parameter === "object") {
    return {
      key: `${parameter.in ?? "unknown"}:${parameter.name ?? pointer}`,
      pointer,
      node: parameter,
    };
  }
  return { key: pointer, pointer, node: null, unresolved: true };
}

function compareParameters(beforeParams, afterParams, trace, ctx) {
  const beforeMap = new Map(beforeParams.map((item) => [item.key, item]));
  const afterMap = new Map(afterParams.map((item) => [item.key, item]));

  for (const key of [...beforeMap.keys()].sort()) {
    if (!afterMap.has(key)) {
      const before = beforeMap.get(key);
      reportOperationIssue(trace, "PARAMETER_REMOVED", before.pointer, null, key, "info");
    }
  }

  for (const key of [...afterMap.keys()].sort()) {
    const after = afterMap.get(key);
    const before = beforeMap.get(key);
    if (!before) {
      if (after.node?.required === true) {
        reportOperationIssue(trace, "REQUIRED_PARAMETER_ADDED", null, after.pointer, key, "error");
      }
      continue;
    }
    if (before.node && after.node) {
      if (!before.node.required && after.node.required) {
        reportOperationIssue(trace, "PARAMETER_BECAME_REQUIRED", before.pointer, after.pointer, key, "error");
      }
      if (before.node.schema && after.node.schema) {
        trace.enterComponent(before.pointer, after.pointer, () => {
          compareSchemas(
            appendPointer(before.pointer, "schema"),
            appendPointer(after.pointer, "schema"),
            { ...ctx, direction: "request" },
          );
        });
      }
    }
  }
}

function compareRequestBody(before, after, pathName, method, trace, ctx) {
  const beforePointer = joinPointer("paths", pathName, method, "requestBody");
  const afterPointer = joinPointer("paths", pathName, method, "requestBody");
  if (!before && after) {
    if (after.required === true) {
      reportOperationIssue(trace, "REQUEST_BODY_ADDED", null, afterPointer, "request body required", "error");
    }
    return;
  }
  if (before && !after) {
    reportOperationIssue(trace, "REQUEST_BODY_REMOVED", beforePointer, null, "request body removed", "info");
    return;
  }
  if (!before || !after) return;

  if (!before.required && after.required) {
    reportOperationIssue(trace, "REQUEST_BODY_BECAME_REQUIRED", beforePointer, afterPointer, { before: before.required, after: after.required }, "error");
  }

  compareContent(before.content, after.content, beforePointer, afterPointer, "request", trace, ctx);
}

function compareResponses(beforeResponses, afterResponses, pathName, method, trace, ctx) {
  const beforeStatuses = Object.keys(beforeResponses ?? {}).sort();
  const afterStatuses = new Set(Object.keys(afterResponses ?? {}));

  for (const status of beforeStatuses) {
    const beforePointer = joinPointer("paths", pathName, method, "responses", status);
    if (!afterStatuses.has(status)) {
      reportOperationIssue(trace, "RESPONSE_REMOVED", beforePointer, null, status, "warning");
      continue;
    }
    const afterPointer = joinPointer("paths", pathName, method, "responses", status);
    const beforeResponse = beforeResponses[status];
    const afterResponse = afterResponses[status];
    if (!beforeResponse || !afterResponse) continue;

    const resolvedBefore = resolveMaybeRef(ctx.baselineResolver, beforeResponse, beforePointer);
    const resolvedAfter = resolveMaybeRef(ctx.candidateResolver, afterResponse, afterPointer);
    if (!resolvedBefore.node || !resolvedAfter.node) continue;

    compareContent(
      resolvedBefore.node.content,
      resolvedAfter.node.content,
      resolvedBefore.pointer,
      resolvedAfter.pointer,
      "response",
      trace,
      ctx,
    );

    if (resolvedBefore.node.headers || resolvedAfter.node.headers) {
      compareHeaders(
        resolvedBefore.node.headers,
        resolvedAfter.node.headers,
        resolvedBefore.pointer,
        resolvedAfter.pointer,
        trace,
        ctx,
      );
    }
  }

  for (const status of Object.keys(afterResponses ?? {}).sort()) {
    if (!beforeStatuses.includes(status)) {
      const afterPointer = joinPointer("paths", pathName, method, "responses", status);
      reportOperationIssue(trace, "RESPONSE_ADDED", null, afterPointer, status, "info");
    }
  }
}

function compareContent(beforeContent, afterContent, beforeBasePointer, afterBasePointer, direction, trace, ctx) {
  const beforeMedia = beforeContent ?? {};
  const afterMedia = afterContent ?? {};
  const beforeTypes = Object.keys(beforeMedia).sort();
  const afterTypesSet = new Set(Object.keys(afterMedia));

  for (const mediaType of beforeTypes) {
    const beforePointer = appendPointer(beforeBasePointer, "content", mediaType);
    if (!afterTypesSet.has(mediaType)) {
      const ruleCode = direction === "request" ? "REQUEST_MEDIA_TYPE_REMOVED" : "RESPONSE_MEDIA_TYPE_REMOVED";
      reportOperationIssue(trace, ruleCode, beforePointer, null, mediaType, "error");
      continue;
    }
    const afterPointer = appendPointer(afterBasePointer, "content", mediaType);
    const beforeSchemaPtr = appendPointer(beforePointer, "schema");
    const afterSchemaPtr = appendPointer(afterPointer, "schema");
    if (beforeMedia[mediaType]?.schema && afterMedia[mediaType]?.schema) {
      trace.enterComponent(beforePointer, afterPointer, () => {
        compareSchemas(beforeSchemaPtr, afterSchemaPtr, { ...ctx, direction });
      });
    }
  }

  for (const mediaType of Object.keys(afterMedia).sort()) {
    if (!beforeTypes.includes(mediaType)) {
      const afterPointer = appendPointer(afterBasePointer, "content", mediaType);
      const ruleCode = direction === "request" ? "REQUEST_MEDIA_TYPE_ADDED" : "RESPONSE_MEDIA_TYPE_ADDED";
      reportOperationIssue(trace, ruleCode, null, afterPointer, mediaType, "info");
    }
  }
}

function compareHeaders(beforeHeaders, afterHeaders, beforeBasePointer, afterBasePointer, trace, ctx) {
  const before = beforeHeaders ?? {};
  const after = afterHeaders ?? {};
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of [...names].sort()) {
    const b = before[name];
    const a = after[name];
    const beforePointer = appendPointer(beforeBasePointer, "headers", name);
    const afterPointer = appendPointer(afterBasePointer, "headers", name);
    if (b && !a) continue;
    if (!b && a) continue;
    const rb = resolveMaybeRef(ctx.baselineResolver, b, beforePointer);
    const ra = resolveMaybeRef(ctx.candidateResolver, a, afterPointer);
    if (rb.node?.schema && ra.node?.schema) {
      trace.enterComponent(rb.pointer, ra.pointer, () => {
        compareSchemas(
          appendPointer(rb.pointer, "schema"),
          appendPointer(ra.pointer, "schema"),
          { ...ctx, direction: "response" },
        );
      });
    }
  }
}

function resolveMaybeRef(resolver, value, pointer) {
  if (isRef(value)) {
    const result = resolver.resolveRef(value.$ref, pointer);
    if (result === REF_EXTERNAL || result === REF_UNRESOLVED) return { node: null, pointer };
    return { node: result.node, pointer: result.pointer };
  }
  return { node: value, pointer };
}

export function diffSpecifications(baseline, candidate) {
  const baselineResolver = new Resolver(baseline ?? {});
  const candidateResolver = new Resolver(candidate ?? {});
  const allIssues = [];
  const oldPaths = baseline?.paths ?? {};
  const newPaths = candidate?.paths ?? {};
  const oldPathNames = Object.keys(oldPaths).sort();
  const newPathNamesSet = new Set(Object.keys(newPaths));

  for (const pathName of oldPathNames) {
    if (!newPathNamesSet.has(pathName)) {
      const trace = new ImpactTrace({ pointer: joinPointer("paths", pathName), label: pathName, method: null, path: pathName });
      trace.report("PATH_REMOVED", { beforePointer: joinPointer("paths", pathName), afterPointer: null, detail: pathName });
      allIssues.push(...trace.issues);
      continue;
    }

    const oldPathItem = oldPaths[pathName];
    const newPathItem = newPaths[pathName];

    for (const method of httpMethods) {
      const before = oldPathItem?.[method];
      const after = newPathItem?.[method];
      const operationPointer = joinPointer("paths", pathName, method);

      if (before && !after) {
        const trace = new ImpactTrace({ pointer: operationPointer, label: operationLabel(pathName, method), method, path: pathName });
        trace.report("OPERATION_REMOVED", { beforePointer: operationPointer, afterPointer: null, detail: operationLabel(pathName, method) });
        allIssues.push(...trace.issues);
        continue;
      }
      if (!before || !after) continue;

      const trace = new ImpactTrace({ pointer: operationPointer, label: operationLabel(pathName, method), method, path: pathName });
      const ctx = {
        baselineResolver,
        candidateResolver,
        trace,
        direction: "response",
        guard: new Set(),
      };

      const beforeParameters = collectParameters(baselineResolver, oldPathItem, before, pathName, method);
      const afterParameters = collectParameters(candidateResolver, newPathItem, after, pathName, method);
      compareParameters(beforeParameters, afterParameters, trace, ctx);

      const resolvedBeforeBody = resolveMaybeRef(baselineResolver, before.requestBody, joinPointer("paths", pathName, method, "requestBody"));
      const resolvedAfterBody = resolveMaybeRef(candidateResolver, after.requestBody, joinPointer("paths", pathName, method, "requestBody"));
      compareRequestBody(resolvedBeforeBody.node, resolvedAfterBody.node, pathName, method, trace, ctx);

      compareResponses(before.responses, after.responses, pathName, method, trace, ctx);

      allIssues.push(...trace.issues);
    }
  }

  for (const pathName of Object.keys(newPaths).sort()) {
    if (!(pathName in oldPaths)) {
      const trace = new ImpactTrace({ pointer: joinPointer("paths", pathName), label: pathName, method: null, path: pathName });
      trace.report("PATH_ADDED", { beforePointer: null, afterPointer: joinPointer("paths", pathName), detail: pathName });
      allIssues.push(...trace.issues);
      continue;
    }
    const oldPathItem = oldPaths[pathName];
    const newPathItem = newPaths[pathName];
    for (const method of httpMethods) {
      if (!oldPathItem?.[method] && newPathItem?.[method]) {
        const operationPointer = joinPointer("paths", pathName, method);
        const trace = new ImpactTrace({ pointer: operationPointer, label: operationLabel(pathName, method), method, path: pathName });
        trace.report("OPERATION_ADDED", { beforePointer: null, afterPointer: operationPointer, detail: operationLabel(pathName, method) });
        allIssues.push(...trace.issues);
      }
    }
  }

  const warnings = [
    ...baselineResolver.warnings.map((warning) => ({ ...warning, spec: "baseline" })),
    ...candidateResolver.warnings.map((warning) => ({ ...warning, spec: "candidate" })),
  ];

  const sortedIssues = sortIssues(allIssues);
  const sortedWarnings = sortWarnings(warnings);

  const breaking = sortedIssues.filter((item) => item.severity === "error");
  const nonBreaking = sortedIssues.filter((item) => item.severity !== "error");

  return {
    breaking,
    nonBreaking,
    warnings: sortedWarnings,
    stats: { breaking: breaking.length, nonBreaking: nonBreaking.length, warnings: sortedWarnings.length },
  };
}

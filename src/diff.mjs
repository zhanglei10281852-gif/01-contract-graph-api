import { httpMethods, rules, severityOrder, warningCatalog } from "./catalog.mjs";
import { buildReferenceIndex, impactChain } from "./impact.mjs";
import { appendPointer, createRefResolver, isPlainObject, joinPointer } from "./ref-resolver.mjs";
import { createSchemaComparator } from "./schema-rules.mjs";

function issue(ruleCode, location, detail) {
  const rule = rules[ruleCode];
  return { ruleCode, severity: rule.severity, message: rule.message, pointer: location, detail };
}

// 合并路径级与操作级参数（操作级优先），并解析 $ref 参数。
function collectParameters(document, pathName, method, resolver) {
  const pathItem = document?.paths?.[pathName];
  const operation = isPlainObject(pathItem) ? pathItem[method] : undefined;
  const entries = [];
  const pushAll = (list, basePointer) => {
    if (!Array.isArray(list)) return;
    list.forEach((item, index) => {
      const at = appendPointer(basePointer, index);
      const resolved = resolver.dereference(item, at);
      if (resolved.ok && isPlainObject(resolved.node)) {
        entries.push({ node: resolved.node, pointer: resolved.pointer, site: at });
      }
    });
  };
  if (isPlainObject(operation)) pushAll(operation.parameters, joinPointer("paths", pathName, method, "parameters"));
  if (isPlainObject(pathItem)) pushAll(pathItem.parameters, joinPointer("paths", pathName, "parameters"));
  const seen = new Set();
  return entries.filter((entry) => {
    const key = `${entry.node.in}:${entry.node.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function compareMediaTypes({ beforeContent, beforePointer, afterContent, afterPointer, sitePointer, position, comparator }) {
  if (!isPlainObject(beforeContent) || !isPlainObject(afterContent)) return;
  for (const mediaType of Object.keys(beforeContent)) {
    const beforeMedia = beforeContent[mediaType];
    const afterMedia = afterContent[mediaType];
    if (!isPlainObject(beforeMedia) || !isPlainObject(afterMedia)) continue;
    if (!isPlainObject(beforeMedia.schema) || !isPlainObject(afterMedia.schema)) continue;
    comparator.compareAtSite({
      beforeNode: beforeMedia.schema,
      beforePointer: appendPointer(beforePointer, "content", mediaType, "schema"),
      afterNode: afterMedia.schema,
      afterPointer: appendPointer(afterPointer, "content", mediaType, "schema"),
      position,
      site: appendPointer(sitePointer, "content", mediaType, "schema"),
    });
  }
}

export function diffSpecifications(baseline, candidate) {
  const changes = [];
  const baselineResolver = createRefResolver(baseline, "baseline");
  const candidateResolver = createRefResolver(candidate, "candidate");
  const referenceIndex = buildReferenceIndex(isPlainObject(baseline) ? baseline : {});

  const schemaFindings = [];
  const compositionWarnings = [];
  const compositionWarningKeys = new Set();
  const comparator = createSchemaComparator({
    baselineResolver,
    candidateResolver,
    emit: (finding) => schemaFindings.push(finding),
    warn: (code, pointer, source) => {
      const key = `${code}|${pointer}|${source}`;
      if (compositionWarningKeys.has(key)) return;
      compositionWarningKeys.add(key);
      compositionWarnings.push({ code, message: warningCatalog[code] ?? code, pointer, source });
    },
  });

  const oldPaths = isPlainObject(baseline?.paths) ? baseline.paths : {};
  const newPaths = isPlainObject(candidate?.paths) ? candidate.paths : {};

  for (const pathName of Object.keys(oldPaths)) {
    if (!(pathName in newPaths)) {
      changes.push(issue("PATH_REMOVED", joinPointer("paths", pathName), pathName));
      continue;
    }

    for (const method of httpMethods) {
      const before = oldPaths[pathName]?.[method];
      const after = newPaths[pathName]?.[method];
      if (before && !after) {
        changes.push(issue("OPERATION_REMOVED", joinPointer("paths", pathName, method), `${method.toUpperCase()} ${pathName}`));
        continue;
      }
      if (!isPlainObject(before) || !isPlainObject(after)) continue;

      const beforeParameters = collectParameters(baseline, pathName, method, baselineResolver);
      const afterParameters = collectParameters(candidate, pathName, method, candidateResolver);
      const beforeKeys = new Set(beforeParameters.map((item) => `${item.node.in}:${item.node.name}`));
      for (const parameter of afterParameters) {
        const key = `${parameter.node.in}:${parameter.node.name}`;
        if (parameter.node.required === true && !beforeKeys.has(key)) {
          changes.push(issue("REQUIRED_PARAMETER_ADDED", joinPointer("paths", pathName, method, "parameters"), key));
        }
      }
      const afterByKey = new Map(afterParameters.map((item) => [`${item.node.in}:${item.node.name}`, item]));
      for (const beforeParameter of beforeParameters) {
        const afterParameter = afterByKey.get(`${beforeParameter.node.in}:${beforeParameter.node.name}`);
        if (!afterParameter) continue;
        if (!isPlainObject(beforeParameter.node.schema) || !isPlainObject(afterParameter.node.schema)) continue;
        comparator.compareAtSite({
          beforeNode: beforeParameter.node.schema,
          beforePointer: appendPointer(beforeParameter.pointer, "schema"),
          afterNode: afterParameter.node.schema,
          afterPointer: appendPointer(afterParameter.pointer, "schema"),
          position: "request",
          site: appendPointer(beforeParameter.site, "schema"),
        });
      }

      if (before.requestBody !== undefined && after.requestBody !== undefined) {
        const beforeBody = baselineResolver.dereference(before.requestBody, joinPointer("paths", pathName, method, "requestBody"));
        const afterBody = candidateResolver.dereference(after.requestBody, joinPointer("paths", pathName, method, "requestBody"));
        if (beforeBody.ok && afterBody.ok && isPlainObject(beforeBody.node) && isPlainObject(afterBody.node)) {
          compareMediaTypes({
            beforeContent: beforeBody.node.content,
            beforePointer: beforeBody.pointer,
            afterContent: afterBody.node.content,
            afterPointer: afterBody.pointer,
            sitePointer: joinPointer("paths", pathName, method, "requestBody"),
            position: "request",
            comparator,
          });
        }
      }

      const beforeResponses = isPlainObject(before.responses) ? before.responses : {};
      const afterResponses = isPlainObject(after.responses) ? after.responses : {};
      for (const status of Object.keys(beforeResponses)) {
        if (!(status in afterResponses)) {
          changes.push(issue("RESPONSE_REMOVED", joinPointer("paths", pathName, method, "responses", status), status));
          continue;
        }
        const beforeResponse = baselineResolver.dereference(
          beforeResponses[status],
          joinPointer("paths", pathName, method, "responses", status),
        );
        const afterResponse = candidateResolver.dereference(
          afterResponses[status],
          joinPointer("paths", pathName, method, "responses", status),
        );
        if (!beforeResponse.ok || !afterResponse.ok || !isPlainObject(beforeResponse.node) || !isPlainObject(afterResponse.node)) {
          continue;
        }
        compareMediaTypes({
          beforeContent: beforeResponse.node.content,
          beforePointer: beforeResponse.pointer,
          afterContent: afterResponse.node.content,
          afterPointer: afterResponse.pointer,
          sitePointer: joinPointer("paths", pathName, method, "responses", status),
          position: "response",
          comparator,
        });
      }
    }
  }

  for (const pathName of Object.keys(newPaths)) {
    if (!(pathName in oldPaths)) changes.push(issue("PATH_ADDED", joinPointer("paths", pathName), pathName));
  }

  for (const finding of schemaFindings) {
    const entry = issue(finding.ruleCode, finding.site, finding.detail);
    entry.beforePointer = finding.beforePointer;
    entry.afterPointer = finding.afterPointer;
    entry.impact = finding.componentRoot ? impactChain(referenceIndex, finding.componentRoot, finding.site) : [finding.site];
    changes.push(entry);
  }

  changes.sort(
    (left, right) =>
      severityOrder[left.severity] - severityOrder[right.severity] ||
      left.pointer.localeCompare(right.pointer) ||
      left.ruleCode.localeCompare(right.ruleCode) ||
      String(left.beforePointer ?? "").localeCompare(String(right.beforePointer ?? "")) ||
      String(left.detail ?? "").localeCompare(String(right.detail ?? "")),
  );

  const warnings = [...baselineResolver.warnings, ...candidateResolver.warnings, ...compositionWarnings].sort(
    (left, right) =>
      left.pointer.localeCompare(right.pointer) || left.code.localeCompare(right.code) || left.source.localeCompare(right.source),
  );

  const breaking = changes.filter((item) => item.severity === "error");
  const nonBreaking = changes.filter((item) => item.severity !== "error");

  return {
    breaking,
    nonBreaking,
    warnings,
    stats: { breaking: breaking.length, nonBreaking: nonBreaking.length, warnings: warnings.length },
  };
}

// 批量分析：baseline 可直接提供，也可通过 baselineFrom 复用本批次其他 item 的基准。
// 先解析全部基准依赖（含环检测与失败传播），再逐组调用 diffSpecifications；
// 单组失败不影响其他组，结果顺序与输入顺序一致，每组保留稳定标识。
export function diffSpecificationBatch(items) {
  const entries = items.map((item, index) => ({
    id: isPlainObject(item) && typeof item.id === "string" ? item.id : `item-${index}`,
    index,
    item,
  }));
  const idToIndex = new Map();
  for (const entry of entries) if (!idToIndex.has(entry.id)) idToIndex.set(entry.id, entry.index);

  const makeError = (code, message, detail) => (detail === undefined ? { code, message } : { code, message, detail });

  // 基准来源校验：与候选文档校验分离，引用方只依赖目标的基准是否可解析
  const sources = entries.map(({ item }) => {
    if (!isPlainObject(item)) {
      return { failure: makeError("MISSING_BASELINE", "每组输入必须通过 baseline 或 baselineFrom 提供基准文档") };
    }
    const hasBaseline = Boolean(item.baseline);
    const hasFrom = item.baselineFrom !== undefined && item.baselineFrom !== null;
    if (hasBaseline && hasFrom) return { failure: makeError("BASELINE_CONFLICT", "baseline 与 baselineFrom 不能同时提供") };
    if (!hasBaseline && !hasFrom) {
      return { failure: makeError("MISSING_BASELINE", "每组输入必须通过 baseline 或 baselineFrom 提供基准文档") };
    }
    return hasBaseline ? { baseline: item.baseline } : { from: item.baselineFrom };
  });

  const resolutions = new Array(entries.length);
  const state = new Array(entries.length).fill(0); // 0 未访问，1 解析中，2 已完成
  const resolveBaseline = (index) => {
    if (state[index] === 2) return resolutions[index];
    if (state[index] === 1) return { ok: false, cycle: true }; // 重入即环，由调用方落成稳定错误
    state[index] = 1;
    const finish = (resolution) => {
      state[index] = 2;
      resolutions[index] = resolution;
      return resolution;
    };
    const source = sources[index];
    if (source.failure) return finish({ ok: false, error: source.failure });
    if (source.baseline !== undefined) return finish({ ok: true, baseline: source.baseline });
    const targetIndex = typeof source.from === "string" ? idToIndex.get(source.from) : undefined;
    if (targetIndex === undefined) {
      return finish({
        ok: false,
        error: makeError("BASELINE_REF_NOT_FOUND", "baselineFrom 引用的基准不存在于本批次", String(source.from)),
      });
    }
    const target = resolveBaseline(targetIndex);
    if (target.ok) return finish({ ok: true, baseline: target.baseline });
    if (target.cycle) {
      return finish({ ok: false, cycle: true, error: makeError("BASELINE_CYCLE", "基准复用形成循环依赖", entries[targetIndex].id) });
    }
    return finish({ ok: false, error: makeError("BASELINE_REF_FAILED", "baselineFrom 引用的基准解析失败", entries[targetIndex].id) });
  };

  const results = entries.map((entry, index) => {
    const resolution = resolveBaseline(index);
    if (!resolution.ok) return { id: entry.id, index, ok: false, error: resolution.error };
    if (!isPlainObject(entry.item) || !entry.item.candidate) {
      return { id: entry.id, index, ok: false, error: makeError("MISSING_CANDIDATE", "每组输入必须提供候选文档") };
    }
    try {
      return { id: entry.id, index, ok: true, result: diffSpecifications(resolution.baseline, entry.item.candidate) };
    } catch (error) {
      return { id: entry.id, index, ok: false, error: makeError("ANALYSIS_FAILED", error instanceof Error ? error.message : "分析失败") };
    }
  });

  const summary = { total: results.length, succeeded: 0, failed: 0, breaking: 0, nonBreaking: 0, warnings: 0 };
  for (const entry of results) {
    if (!entry.ok) {
      summary.failed += 1;
      continue;
    }
    summary.succeeded += 1;
    summary.breaking += entry.result.stats.breaking;
    summary.nonBreaking += entry.result.stats.nonBreaking;
    summary.warnings += entry.result.stats.warnings;
  }

  return { results, summary };
}

import { diffSpecifications } from "./diff.mjs";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveJobId(job, index) {
  if (isPlainObject(job) && (typeof job.id === "string" || typeof job.id === "number")) {
    return String(job.id);
  }
  return String(index);
}

export const errorCodes = Object.freeze({
  INVALID_JOB: "INVALID_JOB",
  DUPLICATE_ID: "DUPLICATE_ID",
  BASELINE_CONFLICT: "BASELINE_CONFLICT",
  BASELINE_MISSING: "BASELINE_MISSING",
  CANDIDATE_MISSING: "CANDIDATE_MISSING",
  BASELINE_REF_NOT_FOUND: "BASELINE_REF_NOT_FOUND",
  BASELINE_CIRCULAR: "BASELINE_CIRCULAR",
  BASELINE_REF_FAILED: "BASELINE_REF_FAILED",
  DIFF_FAILED: "DIFF_FAILED",
});

const errorMessages = Object.freeze({
  INVALID_JOB: "任务项必须是对象",
  DUPLICATE_ID: "批次内存在重复的 id",
  BASELINE_CONFLICT: "不能同时提供 baseline 和 baselineFrom",
  BASELINE_MISSING: "必须提供 baseline 或 baselineFrom 之一",
  CANDIDATE_MISSING: "必须提供候选文档 candidate",
  BASELINE_REF_NOT_FOUND: "baselineFrom 指向的 id 不存在",
  BASELINE_CIRCULAR: "baselineFrom 依赖形成了环",
  BASELINE_REF_FAILED: "baselineFrom 引用的目标未能解析基准",
  DIFF_FAILED: "分析失败",
});

function makeError(id, code, extra = {}) {
  const result = { id, status: "error", errorCode: code, error: errorMessages[code] ?? code };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function buildIdIndex(jobs) {
  const indexById = new Map();
  for (let i = 0; i < jobs.length; i += 1) {
    const id = resolveJobId(jobs[i], i);
    if (indexById.has(id)) return { error: { index: i, id } };
    indexById.set(id, i);
  }
  return { indexById };
}

function structuralValidation(jobs, indexById) {
  const outcomes = new Array(jobs.length);
  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    const id = resolveJobId(job, i);
    if (!isPlainObject(job)) {
      outcomes[i] = { kind: "error", code: errorCodes.INVALID_JOB };
      continue;
    }
    const hasBaseline = "baseline" in job;
    const hasFrom = "baselineFrom" in job;
    if (hasBaseline && hasFrom) {
      outcomes[i] = { kind: "error", code: errorCodes.BASELINE_CONFLICT };
      continue;
    }
    if (!hasBaseline && !hasFrom) {
      outcomes[i] = { kind: "error", code: errorCodes.BASELINE_MISSING };
      continue;
    }
    if (hasBaseline && !isPlainObject(job.baseline)) {
      outcomes[i] = { kind: "error", code: errorCodes.BASELINE_MISSING, detail: "baseline 必须是对象" };
      continue;
    }
    if (hasFrom) {
      if (typeof job.baselineFrom !== "string" && typeof job.baselineFrom !== "number") {
        outcomes[i] = { kind: "error", code: errorCodes.BASELINE_REF_NOT_FOUND, detail: "baselineFrom 必须是字符串或数字" };
        continue;
      }
      const targetId = String(job.baselineFrom);
      if (!indexById.has(targetId)) {
        outcomes[i] = { kind: "error", code: errorCodes.BASELINE_REF_NOT_FOUND, ref: targetId };
        continue;
      }
    }
    if (!isPlainObject(job.candidate)) {
      outcomes[i] = { kind: "error", code: errorCodes.CANDIDATE_MISSING };
      continue;
    }
    outcomes[i] = { kind: "valid" };
  }
  return outcomes;
}

function resolveBaselines(jobs, outcomes, indexById) {
  const baselineByIndex = new Array(jobs.length);
  const statusByIndex = new Array(jobs.length);

  function resolve(index, stack) {
    if (statusByIndex[index] !== undefined) return statusByIndex[index];
    const outcome = outcomes[index];
    if (outcome.kind === "error") {
      statusByIndex[index] = { kind: "error", code: outcome.code, detail: outcome.detail, ref: outcome.ref };
      return statusByIndex[index];
    }
    const job = jobs[index];
    if ("baseline" in job) {
      baselineByIndex[index] = job.baseline;
      statusByIndex[index] = { kind: "resolved" };
      return statusByIndex[index];
    }
    if (stack.has(index)) {
      const chain = [...stack, index].map((i) => resolveJobId(jobs[i], i));
      statusByIndex[index] = { kind: "error", code: errorCodes.BASELINE_CIRCULAR, chain };
      return statusByIndex[index];
    }
    const targetId = String(job.baselineFrom);
    const nextStack = new Set(stack);
    nextStack.add(index);
    const targetIndex = indexById.get(targetId);
    const targetStatus = resolve(targetIndex, nextStack);
    if (statusByIndex[index] !== undefined) return statusByIndex[index];
    if (targetStatus.kind === "resolved") {
      baselineByIndex[index] = baselineByIndex[targetIndex];
      statusByIndex[index] = { kind: "resolved" };
    } else {
      baselineByIndex[index] = undefined;
      statusByIndex[index] = {
        kind: "error",
        code: errorCodes.BASELINE_REF_FAILED,
        ref: targetId,
        cause: targetStatus.code,
      };
    }
    return statusByIndex[index];
  }

  for (let i = 0; i < jobs.length; i += 1) resolve(i, new Set());
  return { baselineByIndex, statusByIndex };
}

export function diffBatch(input) {
  if (!isPlainObject(input) || !Array.isArray(input.jobs)) {
    throw Object.assign(new Error("请求体必须包含 jobs 数组"), { statusCode: 422 });
  }

  const jobs = input.jobs;
  const results = new Array(jobs.length);
  const summary = {
    total: jobs.length,
    succeeded: 0,
    failed: 0,
    breaking: 0,
    nonBreaking: 0,
    warnings: 0,
  };

  const idResult = buildIdIndex(jobs);
  if (idResult.error) {
    for (let i = 0; i < jobs.length; i += 1) {
      results[i] = makeError(resolveJobId(jobs[i], i), errorCodes.DUPLICATE_ID);
      summary.failed += 1;
    }
    return { results, summary };
  }
  const { indexById } = idResult;

  const outcomes = structuralValidation(jobs, indexById);
  const { baselineByIndex, statusByIndex } = resolveBaselines(jobs, outcomes, indexById);

  for (let i = 0; i < jobs.length; i += 1) {
    const id = resolveJobId(jobs[i], i);
    const outcome = outcomes[i];
    if (outcome.kind === "error") {
      results[i] = makeError(id, outcome.code, { detail: outcome.detail, ref: outcome.ref });
      summary.failed += 1;
      continue;
    }
    const status = statusByIndex[i];
    if (status.kind === "error") {
      results[i] = makeError(id, status.code, { ref: status.ref, cause: status.cause, chain: status.chain });
      summary.failed += 1;
      continue;
    }

    try {
      const result = diffSpecifications(baselineByIndex[i], jobs[i].candidate);
      results[i] = { id, status: "success", ...result };
      summary.succeeded += 1;
      summary.breaking += result.stats.breaking;
      summary.nonBreaking += result.stats.nonBreaking;
      summary.warnings += result.stats.warnings;
    } catch (error) {
      const message = error && error.message ? error.message : undefined;
      results[i] = makeError(id, errorCodes.DIFF_FAILED, message ? { detail: message } : undefined);
      summary.failed += 1;
    }
  }

  return { results, summary };
}

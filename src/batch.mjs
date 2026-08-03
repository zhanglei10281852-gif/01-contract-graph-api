import { diffSpecifications } from "./diff.mjs";

export const BATCH_LIMIT = 100;

export const BATCH_ERROR_CODES = Object.freeze({
  INVALID_ITEM: "INVALID_ITEM",
  MISSING_CANDIDATE: "MISSING_CANDIDATE",
  BASELINE_CONFLICT: "BASELINE_CONFLICT",
  BASELINE_MISSING: "BASELINE_MISSING",
  BASELINE_FROM_NOT_FOUND: "BASELINE_FROM_NOT_FOUND",
  BASELINE_FROM_SELF: "BASELINE_FROM_SELF",
  BASELINE_FROM_CYCLE: "BASELINE_FROM_CYCLE",
  BASELINE_FROM_TARGET_FAILED: "BASELINE_FROM_TARGET_FAILED",
  DUPLICATE_ID: "DUPLICATE_ID",
  ANALYSIS_FAILED: "ANALYSIS_FAILED",
});

const ERROR_MESSAGES = Object.freeze({
  INVALID_ITEM: "每组输入必须是包含 baseline 或 baselineFrom 以及 candidate 的对象",
  MISSING_CANDIDATE: "必须提供候选文档 candidate",
  BASELINE_CONFLICT: "不能同时提供 baseline 和 baselineFrom",
  BASELINE_MISSING: "必须提供 baseline 或 baselineFrom 之一",
  BASELINE_FROM_NOT_FOUND: "baselineFrom 指向的 item 不存在",
  BASELINE_FROM_SELF: "baselineFrom 不能指向当前 item 自身",
  BASELINE_FROM_CYCLE: "baselineFrom 引用形成了环",
  BASELINE_FROM_TARGET_FAILED: "baselineFrom 指向的 item 未能成功解析基准",
  DUPLICATE_ID: "批次内存在重复的 item id",
  ANALYSIS_FAILED: "分析过程中发生未知错误",
});

function stableItemId(item, index) {
  if (item && typeof item === "object" && (typeof item.id === "string" || typeof item.id === "number")) {
    return String(item.id);
  }
  return String(index);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function emptyStats() {
  return { breaking: 0, nonBreaking: 0, warnings: 0 };
}

function failure(id, index, errorCode, detail) {
  return {
    id,
    index,
    status: "failed",
    errorCode,
    error: ERROR_MESSAGES[errorCode],
    ...(detail === undefined ? {} : { detail }),
  };
}

function resolveBaseline(index, items, idToIndex, baselines, states, errorCodes, stack) {
  if (states[index] === "resolved") return baselines[index];
  if (states[index] === "failed") return null;
  if (states[index] === "resolving") {
    const cycleStart = stack.indexOf(index);
    for (let i = cycleStart; i < stack.length; i += 1) {
      states[stack[i]] = "failed";
      errorCodes[stack[i]] = BATCH_ERROR_CODES.BASELINE_FROM_CYCLE;
      baselines[stack[i]] = null;
    }
    return null;
  }

  states[index] = "resolving";
  stack.push(index);
  const item = items[index];
  const ref = item.baselineFrom;
  const targetIndex = idToIndex.get(ref);

  if (targetIndex === undefined) {
    states[index] = "failed";
    errorCodes[index] = BATCH_ERROR_CODES.BASELINE_FROM_NOT_FOUND;
    stack.pop();
    return null;
  }
  if (targetIndex === index) {
    states[index] = "failed";
    errorCodes[index] = BATCH_ERROR_CODES.BASELINE_FROM_SELF;
    stack.pop();
    return null;
  }

  const targetBaseline = resolveBaseline(targetIndex, items, idToIndex, baselines, states, errorCodes, stack);
  stack.pop();

  if (states[index] === "failed") {
    return null;
  }
  if (targetBaseline === null || states[targetIndex] === "failed") {
    states[index] = "failed";
    errorCodes[index] = BATCH_ERROR_CODES.BASELINE_FROM_TARGET_FAILED;
    return null;
  }

  baselines[index] = targetBaseline;
  states[index] = "resolved";
  return targetBaseline;
}

export function diffBatch(items) {
  if (!Array.isArray(items)) {
    const error = new Error("请求体必须包含 items 数组");
    error.statusCode = 422;
    throw error;
  }
  if (items.length > BATCH_LIMIT) {
    const error = new Error(`批量任务最多支持 ${BATCH_LIMIT} 组文档`);
    error.statusCode = 422;
    throw error;
  }

  const results = [];
  const idToIndex = new Map();
  const duplicateIds = new Set();

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const id = stableItemId(item, index);
    if (idToIndex.has(id)) {
      duplicateIds.add(id);
    } else {
      idToIndex.set(id, index);
    }
  }

  const structuralErrors = new Map();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const id = stableItemId(item, index);

    if (!isPlainObject(item)) {
      structuralErrors.set(index, BATCH_ERROR_CODES.INVALID_ITEM);
      continue;
    }
    if (duplicateIds.has(id)) {
      structuralErrors.set(index, BATCH_ERROR_CODES.DUPLICATE_ID);
      continue;
    }

    const hasBaseline = "baseline" in item;
    const hasFrom = "baselineFrom" in item && item.baselineFrom !== undefined && item.baselineFrom !== null && item.baselineFrom !== "";

    if (hasBaseline && hasFrom) {
      structuralErrors.set(index, BATCH_ERROR_CODES.BASELINE_CONFLICT);
      continue;
    }
    if (!hasBaseline && !hasFrom) {
      structuralErrors.set(index, BATCH_ERROR_CODES.BASELINE_MISSING);
      continue;
    }
    if (!("candidate" in item) || item.candidate === undefined || item.candidate === null) {
      structuralErrors.set(index, BATCH_ERROR_CODES.MISSING_CANDIDATE);
      continue;
    }
  }

  const baselines = new Array(items.length).fill(null);
  const states = new Array(items.length).fill("pending");
  const errorCodes = new Array(items.length).fill(null);

  for (let index = 0; index < items.length; index += 1) {
    if (structuralErrors.has(index)) {
      states[index] = "failed";
      errorCodes[index] = structuralErrors.get(index);
      continue;
    }
    const item = items[index];
    if ("baseline" in item) {
      baselines[index] = item.baseline;
      states[index] = "resolved";
    }
  }

  for (let index = 0; index < items.length; index += 1) {
    if (states[index] === "pending") {
      resolveBaseline(index, items, idToIndex, baselines, states, errorCodes, []);
    }
  }

  const totals = emptyStats();
  let succeeded = 0;
  let failed = 0;

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const id = stableItemId(item, index);

    if (states[index] === "failed") {
      failed += 1;
      const code = errorCodes[index];
      let detail;
      if (code === BATCH_ERROR_CODES.BASELINE_FROM_NOT_FOUND) detail = { baselineFrom: item.baselineFrom };
      else if (code === BATCH_ERROR_CODES.BASELINE_FROM_CYCLE) detail = { baselineFrom: item.baselineFrom };
      else if (code === BATCH_ERROR_CODES.BASELINE_FROM_SELF) detail = { baselineFrom: item.baselineFrom };
      else if (code === BATCH_ERROR_CODES.BASELINE_FROM_TARGET_FAILED) detail = { baselineFrom: item.baselineFrom };
      results.push(failure(id, index, code, detail));
      continue;
    }

    let candidate;
    try {
      candidate = isPlainObject(item) ? item.candidate : undefined;
    } catch {
      candidate = undefined;
    }
    if (candidate === undefined || candidate === null) {
      failed += 1;
      results.push(failure(id, index, BATCH_ERROR_CODES.MISSING_CANDIDATE));
      continue;
    }

    try {
      const diff = diffSpecifications(baselines[index], candidate);
      succeeded += 1;
      totals.breaking += diff.stats.breaking;
      totals.nonBreaking += diff.stats.nonBreaking;
      totals.warnings += diff.stats.warnings;
      results.push({
        id,
        index,
        status: "succeeded",
        baselineFrom: item.baselineFrom ?? null,
        breaking: diff.breaking,
        nonBreaking: diff.nonBreaking,
        warnings: diff.warnings,
        stats: diff.stats,
      });
    } catch (error) {
      failed += 1;
      results.push(failure(id, index, BATCH_ERROR_CODES.ANALYSIS_FAILED, error && error.message ? { message: error.message } : undefined));
    }
  }

  return {
    results,
    summary: {
      total: items.length,
      succeeded,
      failed,
      totals,
    },
  };
}

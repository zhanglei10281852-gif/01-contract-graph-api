import { diffSpecifications } from "./diff.mjs";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function emptyResult() {
  return { breaking: [], nonBreaking: [], warnings: [], stats: { breaking: 0, nonBreaking: 0, warnings: 0 } };
}

function makeError(code, message, detail) {
  return detail ? { code, message, detail } : { code, message };
}

function stableId(item, index) {
  if (item && (typeof item.id === "string" || typeof item.id === "number")) return String(item.id);
  return String(index);
}

function referenceKey(value) {
  if (typeof value === "string" || typeof value === "number") return String(value);
  return null;
}

function resolveBaselineGraph(rawItems, ids, idIndices) {
  const n = rawItems.length;
  const directError = new Array(n).fill(null);
  const hasCandidate = new Array(n).fill(false);
  const targetIndex = new Array(n).fill(-1);

  for (let i = 0; i < n; i += 1) {
    const item = rawItems[i];
    if (!isObject(item)) {
      directError[i] = makeError("BASELINE_MISSING", "该组缺少可解析的基准文档");
      continue;
    }

    const hasBaseline = isObject(item.baseline);
    const fromKey = referenceKey(item.baselineFrom);
    hasCandidate[i] = isObject(item.candidate);

    if (hasBaseline && fromKey !== null) {
      directError[i] = makeError("BASELINE_CONFLICT", "不能同时提供 baseline 与 baselineFrom", {
        baselineFrom: item.baselineFrom,
      });
      continue;
    }
    if (!hasBaseline && fromKey === null) {
      directError[i] = makeError("BASELINE_MISSING", "必须提供 baseline 或 baselineFrom 之一");
      continue;
    }
    if (fromKey !== null) {
      const indices = idIndices.get(fromKey);
      if (!indices) {
        directError[i] = makeError("BASELINE_REFERENCE_NOT_FOUND", "baselineFrom 指向的 item 不存在", {
          baselineFrom: fromKey,
        });
        continue;
      }
      if (indices.length > 1) {
        directError[i] = makeError("BASELINE_REFERENCE_AMBIGUOUS", "baselineFrom 指向的 id 不唯一", {
          baselineFrom: fromKey,
        });
        continue;
      }
      if (indices[0] === i) {
        directError[i] = makeError("BASELINE_REFERENCE_CYCLE", "baselineFrom 不能引用自身", {
          cycle: [ids[i], ids[i]],
        });
        continue;
      }
      targetIndex[i] = indices[0];
    }
  }

  const baselineError = new Array(n).fill(null);
  const baselineValue = new Array(n).fill(undefined);
  const state = new Array(n).fill(0);

  function resolve(index, stack) {
    if (state[index] === 2) return;
    if (state[index] === 1) {
      const cycleStart = stack.indexOf(index);
      const cycle = stack.slice(cycleStart).map((itemIndex) => ids[itemIndex]);
      cycle.push(ids[index]);
      for (let k = cycleStart; k < stack.length; k += 1) {
        const member = stack[k];
        baselineError[member] = makeError("BASELINE_REFERENCE_CYCLE", "baselineFrom 引用形成了环", { cycle });
        state[member] = 2;
      }
      return;
    }

    if (directError[index]) {
      baselineError[index] = directError[index];
      state[index] = 2;
      return;
    }

    const item = rawItems[index];
    if (isObject(item.baseline)) {
      baselineValue[index] = item.baseline;
      state[index] = 2;
      return;
    }

    const target = targetIndex[index];
    state[index] = 1;
    stack.push(index);
    resolve(target, stack);
    stack.pop();

    if (baselineError[index]) {
      state[index] = 2;
      return;
    }
    if (baselineError[target]) {
      baselineError[index] = makeError("BASELINE_DEPENDENCY_FAILED", "baselineFrom 引用的目标组无法提供基准", {
        baselineFrom: ids[target],
        reason: baselineError[target].code,
      });
    } else {
      baselineValue[index] = baselineValue[target];
    }
    state[index] = 2;
  }

  for (let i = 0; i < n; i += 1) resolve(i, []);

  return { baselineError, baselineValue, hasCandidate };
}

export function diffBatch(payload) {
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  const n = rawItems.length;
  const ids = rawItems.map(stableId);

  const idIndices = new Map();
  for (let i = 0; i < n; i += 1) {
    const id = ids[i];
    if (!idIndices.has(id)) idIndices.set(id, []);
    idIndices.get(id).push(i);
  }

  const { baselineError, baselineValue, hasCandidate } = resolveBaselineGraph(rawItems, ids, idIndices);

  const results = [];
  let succeeded = 0;
  let failed = 0;
  let totalBreaking = 0;
  let totalNonBreaking = 0;
  let totalWarnings = 0;

  for (let i = 0; i < n; i += 1) {
    const id = ids[i];

    if (baselineError[i]) {
      failed += 1;
      results.push({ id, status: "error", error: baselineError[i], result: emptyResult() });
      continue;
    }
    if (!hasCandidate[i]) {
      failed += 1;
      results.push({
        id,
        status: "error",
        error: makeError("CANDIDATE_MISSING", "该组缺少 candidate 文档对象"),
        result: emptyResult(),
      });
      continue;
    }

    try {
      const result = diffSpecifications(baselineValue[i], rawItems[i].candidate);
      succeeded += 1;
      totalBreaking += result.stats.breaking;
      totalNonBreaking += result.stats.nonBreaking;
      totalWarnings += result.stats.warnings;
      results.push({ id, status: "success", result });
    } catch (error) {
      failed += 1;
      results.push({
        id,
        status: "error",
        error: makeError("ANALYSIS_FAILED", error?.message ?? "分析过程中发生错误"),
        result: emptyResult(),
      });
    }
  }

  return {
    results,
    summary: {
      total: n,
      succeeded,
      failed,
      breaking: totalBreaking,
      nonBreaking: totalNonBreaking,
      warnings: totalWarnings,
    },
  };
}

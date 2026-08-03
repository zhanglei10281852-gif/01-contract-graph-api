// 批量兼容性分析。
// 复用单组分析管线（diffSpecifications），一次处理多组基准/候选文档。
// 每组之间相互隔离：某组输入无效、依赖解析失败或分析出错只影响该组，其余组照常完成。
// 结果顺序与请求顺序严格一致，并为每组保留稳定标识（id）。
// 不复制引用解析与兼容性规则，仅编排调用；不修改输入文档。
//
// 批次内基准复用：每个 item 可直接提供 baseline，或通过 baselineFrom 指向本批次
// 另一个带有可解析基准的 item（仅提交 candidate）。baselineFrom 链会先被解析，
// 复用得到的基准与直接传入时产生逐字一致的单组 diff 结果。

import { diffSpecifications } from "./diff.mjs";

// 结构化错误码与稳定描述。
const ERRORS = Object.freeze({
  INVALID_ITEM: "每组必须是包含 baseline/baselineFrom 与 candidate 的对象",
  BASELINE_CONFLICT: "不能同时提供 baseline 和 baselineFrom",
  BASELINE_MISSING: "必须提供 baseline 或 baselineFrom",
  BASELINE_REF_NOT_FOUND: "baselineFrom 指向的 item 不存在",
  BASELINE_TARGET_FAILED: "baselineFrom 指向的 item 未能解析出可用基准",
  BASELINE_CYCLE: "baselineFrom 形成循环依赖",
  CANDIDATE_MISSING: "必须提供候选文档",
  ANALYSIS_ERROR: "分析该组时发生错误",
});

function fail(errorCode, message) {
  return { ok: false, errorCode, error: message ?? ERRORS[errorCode] };
}

// 为某组生成稳定标识：优先使用调用方提供的 id，否则用其在请求中的位置。
function stableId(item, index) {
  if (item && typeof item === "object" && item.id !== undefined && item.id !== null) {
    return String(item.id);
  }
  return `item-${index}`;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasBaseline(item) {
  return Boolean(item.baseline);
}

function hasBaselineFrom(item) {
  return typeof item.baselineFrom === "string" && item.baselineFrom.length > 0;
}

// 仅针对基准来源（baseline / baselineFrom）的单项结构校验，与 candidate 无关。
function baselineIssue(item) {
  if (!isObject(item)) return "INVALID_ITEM";
  const baseline = hasBaseline(item);
  const from = hasBaselineFrom(item);
  if (baseline && from) return "BASELINE_CONFLICT";
  if (!baseline && !from) return "BASELINE_MISSING";
  return null;
}

// 分析一批比较任务。items 为数组，每项形如 { id?, baseline, candidate } 或
// { id?, baselineFrom, candidate }。返回 { results, summary }，顺序与 items 一致。
export function diffBatch(items) {
  if (!Array.isArray(items)) {
    throw Object.assign(new Error("items 必须是数组"), { statusCode: 422 });
  }

  const ids = items.map((item, index) => stableId(item, index));
  const idToIndex = new Map();
  ids.forEach((id, index) => {
    if (!idToIndex.has(id)) idToIndex.set(id, index); // 重复 id 以首个为准，保证确定性。
  });

  // 成功解析的基准可安全缓存（与调用起点无关）；失败结果不缓存，以保持环/依赖
  // 判定对起点的敏感性（起点在环内报 CYCLE，仅依赖环的起点报 TARGET_FAILED）。
  const baselineCache = new Map();

  // 沿 baselineFrom 链解析出起点 item 的有效基准。baselineFrom 构成函数式图
  // （每个 item 至多指向一个目标），因此顺链行走并用局部 visited 检测环即可。
  function resolveBaseline(startIndex) {
    if (baselineCache.has(startIndex)) return baselineCache.get(startIndex);
    const visited = new Set();
    let index = startIndex;
    while (true) {
      if (visited.has(index)) {
        // 起点自身在环内报 CYCLE；仅依赖环链的起点报 TARGET_FAILED。
        return fail(index === startIndex ? "BASELINE_CYCLE" : "BASELINE_TARGET_FAILED");
      }
      visited.add(index);
      const item = items[index];
      const issue = baselineIssue(item);
      if (issue) return fail(index === startIndex ? issue : "BASELINE_TARGET_FAILED");
      if (hasBaseline(item)) {
        const resolved = { ok: true, baseline: item.baseline };
        baselineCache.set(startIndex, resolved);
        return resolved;
      }
      const target = idToIndex.get(item.baselineFrom);
      if (target === undefined) {
        return fail(index === startIndex ? "BASELINE_REF_NOT_FOUND" : "BASELINE_TARGET_FAILED");
      }
      index = target;
    }
  }

  const results = items.map((item, index) => {
    const id = ids[index];
    const resolved = resolveBaseline(index);
    if (!resolved.ok) {
      return { id, status: "failed", errorCode: resolved.errorCode, error: resolved.error };
    }
    if (!isObject(item) || !item.candidate) {
      return { id, status: "failed", errorCode: "CANDIDATE_MISSING", error: ERRORS.CANDIDATE_MISSING };
    }
    try {
      // 直接复用解析得到的基准对象，不做拷贝或改写，保证与直接传入逐字一致。
      const result = diffSpecifications(resolved.baseline, item.candidate);
      return { id, status: "ok", result };
    } catch (error) {
      // 单组分析异常不应中断整批；作为该组的失败保留下来。
      return { id, status: "failed", errorCode: "ANALYSIS_ERROR", error: error.message };
    }
  });

  const summary = results.reduce(
    (acc, entry) => {
      acc.total += 1;
      if (entry.status === "ok") {
        acc.succeeded += 1;
        acc.breaking += entry.result.stats.breaking;
        acc.nonBreaking += entry.result.stats.nonBreaking;
        acc.warnings += entry.result.stats.warnings;
      } else {
        acc.failed += 1;
      }
      return acc;
    },
    { total: 0, succeeded: 0, failed: 0, breaking: 0, nonBreaking: 0, warnings: 0 },
  );

  return { results, summary };
}

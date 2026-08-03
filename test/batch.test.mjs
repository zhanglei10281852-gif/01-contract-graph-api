import test from "node:test";
import assert from "node:assert/strict";
import { diffBatch } from "../src/batch.mjs";
import { diffSpecifications } from "../src/diff.mjs";

const base = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
const candidateAdded = { paths: { "/pets": { get: { responses: { 200: {} } } }, "/new": { get: { responses: { 200: {} } } } } };
const candidateRemovedOp = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
const breakingBase = { paths: { "/pets": { get: { responses: { 200: {} } }, post: { responses: { 201: {} } } } } };

function directItem(id, baseline, candidate) {
  return { id, baseline, candidate };
}

test("direct baseline works exactly like the single-group API", () => {
  const batch = diffBatch({ items: [directItem("a", base, candidateAdded)] });
  const single = diffSpecifications(base, candidateAdded);
  assert.equal(batch.results[0].status, "success");
  assert.deepEqual(batch.results[0].result, single);
  assert.deepEqual(Object.keys(batch.results[0].result).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
});

test("one-level baselineFrom reuse produces a byte-identical result to passing baseline directly", () => {
  const direct = diffBatch({ items: [directItem("a", base, candidateAdded)] });
  const reused = diffBatch({
    items: [
      directItem("base", base, candidateAdded),
      { id: "b", baselineFrom: "base", candidate: candidateAdded },
    ],
  });
  assert.equal(reused.results[1].status, "success");
  assert.deepEqual(reused.results[1].result, direct.results[0].result);
  assert.equal(JSON.stringify(reused.results[1].result), JSON.stringify(direct.results[0].result));
});

test("multi-level baselineFrom resolves transitively", () => {
  const batch = diffBatch({
    items: [
      { id: "leaf", baselineFrom: "mid", candidate: candidateAdded },
      { id: "mid", baselineFrom: "root", candidate: candidateAdded },
      { id: "root", baseline: base, candidate: candidateAdded },
    ],
  });
  const expected = diffSpecifications(base, candidateAdded);
  for (const result of batch.results) {
    assert.equal(result.status, "success");
    assert.deepEqual(result.result, expected);
  }
  assert.equal(batch.summary.failed, 0);
  assert.equal(batch.summary.succeeded, 3);
});

test("forward references are resolved regardless of item order", () => {
  const batch = diffBatch({
    items: [
      { id: "first", baselineFrom: "later", candidate: candidateAdded },
      directItem("later", base, candidateAdded),
    ],
  });
  assert.deepEqual(batch.results.map((r) => r.id), ["first", "later"]);
  assert.equal(batch.results[0].status, "success");
  assert.deepEqual(batch.results[0].result, batch.results[1].result);
});

test("baselineFrom self-reference is a cycle error", () => {
  const batch = diffBatch({
    items: [{ id: "a", baselineFrom: "a", candidate: candidateAdded }],
  });
  assert.equal(batch.results[0].status, "error");
  assert.equal(batch.results[0].error.code, "BASELINE_REFERENCE_CYCLE");
  assert.deepEqual(batch.results[0].error.detail.cycle, ["a", "a"]);
});

test("two-node baseline reuse cycle is reported on both members without blocking others", () => {
  const batch = diffBatch({
    items: [
      { id: "a", baselineFrom: "b", candidate: candidateAdded },
      { id: "b", baselineFrom: "a", candidate: candidateAdded },
      directItem("ok", base, candidateAdded),
    ],
  });
  assert.equal(batch.results[0].error.code, "BASELINE_REFERENCE_CYCLE");
  assert.equal(batch.results[1].error.code, "BASELINE_REFERENCE_CYCLE");
  assert.deepEqual(batch.results[0].error.detail.cycle, ["a", "b", "a"]);
  assert.equal(batch.results[2].status, "success");
  assert.equal(batch.summary.failed, 2);
  assert.equal(batch.summary.succeeded, 1);
});

test("items depending on a cycle member fail with BASELINE_DEPENDENCY_FAILED", () => {
  const batch = diffBatch({
    items: [
      { id: "a", baselineFrom: "b", candidate: candidateAdded },
      { id: "b", baselineFrom: "a", candidate: candidateAdded },
      { id: "c", baselineFrom: "b", candidate: candidateAdded },
    ],
  });
  assert.equal(batch.results[2].status, "error");
  assert.equal(batch.results[2].error.code, "BASELINE_DEPENDENCY_FAILED");
  assert.equal(batch.results[2].error.detail.baselineFrom, "b");
  assert.equal(batch.results[2].error.detail.reason, "BASELINE_REFERENCE_CYCLE");
});

test("baselineFrom pointing to a missing id is a not-found error", () => {
  const batch = diffBatch({
    items: [{ id: "a", baselineFrom: "ghost", candidate: candidateAdded }],
  });
  assert.equal(batch.results[0].error.code, "BASELINE_REFERENCE_NOT_FOUND");
  assert.equal(batch.results[0].error.detail.baselineFrom, "ghost");
});

test("baselineFrom pointing to a duplicate id is an ambiguous-reference error", () => {
  const batch = diffBatch({
    items: [
      directItem("dup", base, candidateAdded),
      directItem("dup", base, candidateAdded),
      { id: "ref", baselineFrom: "dup", candidate: candidateAdded },
    ],
  });
  assert.equal(batch.results[2].status, "error");
  assert.equal(batch.results[2].error.code, "BASELINE_REFERENCE_AMBIGUOUS");
  assert.equal(batch.results[0].status, "success");
  assert.equal(batch.results[1].status, "success");
});

test("providing both baseline and baselineFrom is a conflict", () => {
  const batch = diffBatch({
    items: [{ id: "a", baseline: base, baselineFrom: "b", candidate: candidateAdded }, directItem("b", base, candidateAdded)],
  });
  assert.equal(batch.results[0].error.code, "BASELINE_CONFLICT");
  assert.equal(batch.results[1].status, "success");
});

test("missing both baseline and baselineFrom is an error", () => {
  const batch = diffBatch({ items: [{ id: "a", candidate: candidateAdded }] });
  assert.equal(batch.results[0].error.code, "BASELINE_MISSING");
});

test("missing candidate is isolated as CANDIDATE_MISSING while its baseline still serves dependents", () => {
  const batch = diffBatch({
    items: [
      { id: "provider", baseline: base },
      { id: "dependent", baselineFrom: "provider", candidate: candidateAdded },
    ],
  });
  assert.equal(batch.results[0].status, "error");
  assert.equal(batch.results[0].error.code, "CANDIDATE_MISSING");
  assert.equal(batch.results[1].status, "success");
  assert.deepEqual(batch.results[1].result, diffSpecifications(base, candidateAdded));
});

test("a target with an unresolvable baseline propagates BASELINE_DEPENDENCY_FAILED only to its dependents", () => {
  const batch = diffBatch({
    items: [
      { id: "broken", baselineFrom: "nowhere", candidate: candidateAdded },
      { id: "dependent", baselineFrom: "broken", candidate: candidateAdded },
      directItem("unrelated", base, candidateAdded),
    ],
  });
  assert.equal(batch.results[0].error.code, "BASELINE_REFERENCE_NOT_FOUND");
  assert.equal(batch.results[1].error.code, "BASELINE_DEPENDENCY_FAILED");
  assert.equal(batch.results[1].error.detail.reason, "BASELINE_REFERENCE_NOT_FOUND");
  assert.equal(batch.results[2].status, "success");
});

test("results are returned in request order and ids are stable", () => {
  const batch = diffBatch({
    items: [
      directItem("z", base, candidateAdded),
      { id: "a", baselineFrom: "z", candidate: candidateRemovedOp },
      directItem("m", breakingBase, candidateRemovedOp),
    ],
  });
  assert.deepEqual(batch.results.map((r) => r.id), ["z", "a", "m"]);
});

test("summary aggregates only successful groups", () => {
  const batch = diffBatch({
    items: [
      directItem("ok", breakingBase, candidateRemovedOp),
      { id: "bad", baselineFrom: "missing", candidate: candidateAdded },
      directItem("added", base, candidateAdded),
    ],
  });
  assert.equal(batch.summary.total, 3);
  assert.equal(batch.summary.succeeded, 2);
  assert.equal(batch.summary.failed, 1);
  const expectedBreak = diffSpecifications(breakingBase, candidateRemovedOp).stats.breaking;
  const expectedNonBreak = diffSpecifications(base, candidateAdded).stats.nonBreaking;
  assert.equal(batch.summary.breaking, expectedBreak);
  assert.equal(batch.summary.nonBreaking, expectedNonBreak);
});

test("repeated batch analysis yields identical output", () => {
  const payload = {
    items: [
      directItem("z", base, candidateAdded),
      { id: "a", baselineFrom: "z", candidate: candidateRemovedOp },
      directItem("m", breakingBase, candidateRemovedOp),
    ],
  };
  assert.equal(JSON.stringify(diffBatch(payload)), JSON.stringify(diffBatch(payload)));
});

test("input items and documents are not mutated", () => {
  const item = directItem("a", base, candidateAdded);
  const reuse = { id: "b", baselineFrom: "a", candidate: candidateAdded };
  const payload = { items: [item, reuse] };
  const snapshot = structuredClone(payload);
  diffBatch(payload);
  assert.deepEqual(payload, snapshot);
});

test("items without an explicit id fall back to their index and can be referenced", () => {
  const batch = diffBatch({
    items: [
      directItem(0, base, candidateAdded),
      { baselineFrom: "0", candidate: candidateAdded },
    ],
  });
  assert.deepEqual(batch.results.map((r) => r.id), ["0", "1"]);
  assert.equal(batch.results[1].status, "success");
});

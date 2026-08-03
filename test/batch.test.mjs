import test from "node:test";
import assert from "node:assert/strict";
import { diffSpecifications } from "../src/diff.mjs";
import { diffBatch, BATCH_LIMIT, BATCH_ERROR_CODES } from "../src/batch.mjs";

const baselineSpec = {
  paths: { "/pets": { get: { responses: { 200: {} } }, post: { responses: { 201: {} } } } },
};

function candidateWith(operationRemoved = false) {
  const paths = { "/pets": { get: { responses: { 200: {} } } } };
  if (!operationRemoved) paths["/pets"].post = { responses: { 201: {} } };
  return { paths };
}

test("explicit baseline keeps working exactly like single diff", () => {
  const result = diffBatch([
    { id: "a", baseline: baselineSpec, candidate: candidateWith(true) },
  ]);

  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.results[0].status, "succeeded");
  assert.equal(result.results[0].baselineFrom, null);

  const single = diffSpecifications(baselineSpec, candidateWith(true));
  assert.deepEqual(result.results[0].breaking, single.breaking);
  assert.deepEqual(result.results[0].nonBreaking, single.nonBreaking);
  assert.deepEqual(result.results[0].warnings, single.warnings);
  assert.deepEqual(result.results[0].stats, single.stats);
});

test("single-level baselineFrom reuses another item's baseline and produces identical diff", () => {
  const direct = diffSpecifications(baselineSpec, candidateWith(true));

  const result = diffBatch([
    { id: "base", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "reuse", baselineFrom: "base", candidate: candidateWith(true) },
  ]);

  assert.equal(result.summary.succeeded, 2);
  assert.equal(result.summary.failed, 0);
  const reused = result.results.find((item) => item.id === "reuse");
  assert.equal(reused.baselineFrom, "base");
  assert.deepEqual(reused.breaking, direct.breaking);
  assert.deepEqual(reused.nonBreaking, direct.nonBreaking);
  assert.deepEqual(reused.warnings, direct.warnings);
});

test("multi-level baselineFrom chain resolves through intermediate items", () => {
  const direct = diffSpecifications(baselineSpec, candidateWith(true));

  const result = diffBatch([
    { id: "root", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "mid", baselineFrom: "root", candidate: candidateWith(false) },
    { id: "leaf", baselineFrom: "mid", candidate: candidateWith(true) },
  ]);

  assert.equal(result.summary.failed, 0);
  const leaf = result.results.find((item) => item.id === "leaf");
  assert.deepEqual(leaf.breaking, direct.breaking);
  assert.deepEqual(leaf.stats, direct.stats);
});

test("forward reference to a later item with explicit baseline resolves successfully", () => {
  const result = diffBatch([
    { id: "later-reuse", baselineFrom: "anchor", candidate: candidateWith(true) },
    { id: "anchor", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);

  assert.deepEqual(
    result.results.map((item) => [item.id, item.status]),
    [["later-reuse", "succeeded"], ["anchor", "succeeded"]],
  );
  assert.equal(result.results[0].baselineFrom, "anchor");
  assert.ok(result.results[0].breaking.some((issue) => issue.ruleCode === "OPERATION_REMOVED"));
});

test("cycle of baselineFrom references marks every member as failed without blocking unrelated items", () => {
  const result = diffBatch([
    { id: "a", baselineFrom: "b", candidate: candidateWith(false) },
    { id: "b", baselineFrom: "c", candidate: candidateWith(false) },
    { id: "c", baselineFrom: "a", candidate: candidateWith(false) },
    { id: "ok", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);

  for (const id of ["a", "b", "c"]) {
    const item = result.results.find((entry) => entry.id === id);
    assert.equal(item.status, "failed");
    assert.equal(item.errorCode, BATCH_ERROR_CODES.BASELINE_FROM_CYCLE);
    assert.ok(item.detail && typeof item.detail.baselineFrom === "string");
  }
  assert.equal(result.results.find((item) => item.id === "ok").status, "succeeded");
  assert.equal(result.summary.failed, 3);
  assert.equal(result.summary.succeeded, 1);
});

test("self reference via baselineFrom returns BASELINE_FROM_SELF", () => {
  const result = diffBatch([
    { id: "self", baselineFrom: "self", candidate: candidateWith(false) },
  ]);
  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.BASELINE_FROM_SELF);
});

test("baselineFrom pointing to a non-existent id returns BASELINE_FROM_NOT_FOUND", () => {
  const result = diffBatch([
    { id: "x", baselineFrom: "missing", candidate: candidateWith(false) },
  ]);
  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.BASELINE_FROM_NOT_FOUND);
  assert.deepEqual(result.results[0].detail, { baselineFrom: "missing" });
});

test("conflicting baseline and baselineFrom returns BASELINE_CONFLICT", () => {
  const result = diffBatch([
    { id: "conflict", baseline: baselineSpec, baselineFrom: "other", candidate: candidateWith(false) },
    { id: "other", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);
  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.BASELINE_CONFLICT);
  assert.equal(result.results[1].status, "succeeded");
});

test("missing both baseline and baselineFrom returns BASELINE_MISSING", () => {
  const result = diffBatch([{ id: "x", candidate: candidateWith(false) }]);
  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.BASELINE_MISSING);
});

test("target item failure propagates as BASELINE_FROM_TARGET_FAILED while other items continue", () => {
  const result = diffBatch([
    { id: "broken", baselineFrom: "nowhere", candidate: candidateWith(false) },
    { id: "dependent", baselineFrom: "broken", candidate: candidateWith(true) },
    { id: "healthy", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);

  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.BASELINE_FROM_NOT_FOUND);
  assert.equal(result.results[1].errorCode, BATCH_ERROR_CODES.BASELINE_FROM_TARGET_FAILED);
  assert.equal(result.results[2].status, "succeeded");
  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.summary.failed, 2);
});

test("duplicate explicit ids fail with DUPLICATE_ID but do not affect unique-id items", () => {
  const result = diffBatch([
    { id: "dup", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "dup", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "unique", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);
  const dupItems = result.results.filter((item) => item.id === "dup");
  assert.equal(dupItems.length, 2);
  assert.ok(dupItems.some((item) => item.errorCode === BATCH_ERROR_CODES.DUPLICATE_ID));
  assert.equal(result.results.find((item) => item.id === "unique").status, "succeeded");
});

test("invalid non-object items and missing candidate are isolated", () => {
  const result = diffBatch([
    null,
    { id: "no-candidate", baseline: baselineSpec },
    { id: "good", baseline: baselineSpec, candidate: candidateWith(false) },
  ]);
  assert.equal(result.results[0].errorCode, BATCH_ERROR_CODES.INVALID_ITEM);
  assert.equal(result.results[1].errorCode, BATCH_ERROR_CODES.MISSING_CANDIDATE);
  assert.equal(result.results[2].status, "succeeded");
  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.summary.failed, 2);
});

test("reused baseline produces byte-for-byte identical arrays as direct baseline for the same candidate", () => {
  const candidate = candidateWith(true);
  const direct = diffSpecifications(baselineSpec, candidate);

  const result = diffBatch([
    { id: "b", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "r", baselineFrom: "b", candidate },
  ]);
  const reused = result.results[1];
  assert.equal(JSON.stringify(reused.breaking), JSON.stringify(direct.breaking));
  assert.equal(JSON.stringify(reused.nonBreaking), JSON.stringify(direct.nonBreaking));
  assert.equal(JSON.stringify(reused.warnings), JSON.stringify(direct.warnings));
});

test("results preserve request order and repeated runs are stable", () => {
  const items = [
    { id: "z", baselineFrom: "a", candidate: candidateWith(true) },
    { id: "a", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "m", baselineFrom: "z", candidate: candidateWith(true) },
  ];
  const first = diffBatch(items);
  const second = diffBatch(items);

  assert.deepEqual(
    first.results.map((item) => [item.id, item.status, item.errorCode ?? null]),
    [["z", "succeeded", null], ["a", "succeeded", null], ["m", "succeeded", null]],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(first.results)),
    JSON.parse(JSON.stringify(second.results)),
  );
});

test("totals aggregate breaking/nonBreaking/warnings across succeeded groups only", () => {
  const result = diffBatch([
    { id: "breaking", baseline: baselineSpec, candidate: candidateWith(true) },
    { id: "broken", baselineFrom: "missing", candidate: candidateWith(false) },
    { id: "added", baseline: { paths: {} }, candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } } },
  ]);
  assert.deepEqual(result.summary.totals, { breaking: 1, nonBreaking: 1, warnings: 0 });
});

test("non-array and oversized batches are rejected with 422-style errors", () => {
  assert.throws(() => diffBatch(null), /items 数组/);
  assert.throws(() => diffBatch({}), /items 数组/);
  const oversized = Array.from({ length: BATCH_LIMIT + 1 }, (_, index) => ({
    id: `item-${index}`,
    baseline: { paths: {} },
    candidate: { paths: {} },
  }));
  assert.throws(() => diffBatch(oversized), new RegExp(`${BATCH_LIMIT}`));
});

test("warnings from unresolved references are preserved in reused baseline groups", () => {
  const baselineWithRef = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "./external.yaml#/Pet" } } } } } } } },
  };
  const result = diffBatch([
    { id: "base", baseline: baselineWithRef, candidate: baselineWithRef },
    { id: "reuse", baselineFrom: "base", candidate: baselineWithRef },
  ]);
  assert.equal(result.summary.failed, 0);
  assert.ok(result.summary.totals.warnings >= 2);
  for (const item of result.results) {
    assert.equal(item.warnings.length, item.stats.warnings);
  }
});

test("does not mutate input items", () => {
  const items = [
    { id: "base", baseline: baselineSpec, candidate: candidateWith(false) },
    { id: "reuse", baselineFrom: "base", candidate: candidateWith(true) },
  ];
  const snapshot = JSON.parse(JSON.stringify(items));
  diffBatch(items);
  assert.deepEqual(items, snapshot);
});

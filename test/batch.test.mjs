import test from "node:test";
import assert from "node:assert/strict";
import { diffBatch } from "../src/batch.mjs";
import { diffSpecifications } from "../src/diff.mjs";

const petDoc = (type) => ({
  components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
  paths: { "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } } },
});

test("each group result matches single-endpoint diff exactly", () => {
  const baseline = petDoc("integer");
  const candidate = petDoc("string");
  const { results } = diffBatch([{ id: "a", baseline, candidate }]);
  assert.equal(results[0].status, "ok");
  assert.deepEqual(results[0].result, diffSpecifications(baseline, candidate));
});

test("results preserve request order and stable ids", () => {
  const items = [
    { id: "first", baseline: petDoc("integer"), candidate: petDoc("string") },
    { baseline: { paths: {} }, candidate: { paths: {} } },
    { id: "third", baseline: petDoc("string"), candidate: petDoc("integer") },
  ];
  const { results } = diffBatch(items);
  assert.deepEqual(results.map((r) => r.id), ["first", "item-1", "third"]);
});

test("invalid group fails in isolation while others complete", () => {
  const items = [
    { id: "ok1", baseline: petDoc("integer"), candidate: petDoc("string") },
    { id: "bad", baseline: { paths: {} } }, // 缺少 candidate
    { id: "ok2", baseline: { paths: {} }, candidate: { paths: {} } },
  ];
  const { results, summary } = diffBatch(items);
  assert.equal(results[0].status, "ok");
  assert.equal(results[1].status, "failed");
  assert.ok(results[1].error);
  assert.equal(results[2].status, "ok");
  assert.deepEqual(summary, { total: 3, succeeded: 2, failed: 1, breaking: 1, nonBreaking: 0, warnings: 0 });
});

test("unresolved reference in one group stays a warning, does not fail group or batch", () => {
  const withMissing = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Gone" } } } } } } } },
  };
  const items = [
    { id: "unresolved", baseline: withMissing, candidate: withMissing },
    { id: "clean", baseline: petDoc("integer"), candidate: petDoc("string") },
  ];
  const { results, summary } = diffBatch(items);
  assert.equal(results[0].status, "ok");
  assert.ok(results[0].result.warnings.some((w) => w.ruleCode === "REFERENCE_UNRESOLVED"));
  assert.equal(results[1].status, "ok");
  assert.equal(summary.failed, 0);
  assert.equal(summary.warnings, results[0].result.stats.warnings);
});

test("repeated batch analysis of same input is deterministic", () => {
  const items = [
    { id: "a", baseline: petDoc("integer"), candidate: petDoc("string") },
    { id: "b", baseline: petDoc("string"), candidate: petDoc("integer") },
  ];
  assert.deepEqual(diffBatch(items), diffBatch(items));
});

test("non-array items throws 422-tagged error", () => {
  assert.throws(() => diffBatch({}), (err) => err.statusCode === 422);
});

test("empty batch yields zeroed summary", () => {
  const { results, summary } = diffBatch([]);
  assert.deepEqual(results, []);
  assert.deepEqual(summary, { total: 0, succeeded: 0, failed: 0, breaking: 0, nonBreaking: 0, warnings: 0 });
});

test("baselineFrom reuse produces byte-identical result to inline baseline", () => {
  const baseline = petDoc("integer");
  const candidate = petDoc("string");
  const direct = diffBatch([{ id: "direct", baseline, candidate }]);
  const reused = diffBatch([
    { id: "src", baseline, candidate: petDoc("integer") },
    { id: "dep", baselineFrom: "src", candidate },
  ]);
  assert.equal(reused.results[1].status, "ok");
  assert.deepEqual(reused.results[1].result, direct.results[0].result);
});

test("multi-level baseline reuse resolves through the chain", () => {
  const baseline = petDoc("integer");
  const items = [
    { id: "root", baseline, candidate: petDoc("integer") },
    { id: "mid", baselineFrom: "root", candidate: petDoc("integer") },
    { id: "leaf", baselineFrom: "mid", candidate: petDoc("string") },
  ];
  const { results } = diffBatch(items);
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok", "ok"]);
  const expected = diffSpecifications(baseline, petDoc("string"));
  assert.deepEqual(results[2].result, expected);
});

test("forward baselineFrom reference (target defined later) resolves", () => {
  const baseline = petDoc("integer");
  const items = [
    { id: "early", baselineFrom: "late", candidate: petDoc("string") },
    { id: "late", baseline, candidate: petDoc("integer") },
  ];
  const { results } = diffBatch(items);
  assert.equal(results[0].status, "ok");
  assert.deepEqual(results[0].result, diffSpecifications(baseline, petDoc("string")));
});

test("baseline and baselineFrom together -> BASELINE_CONFLICT", () => {
  const { results } = diffBatch([{ id: "x", baseline: petDoc("integer"), baselineFrom: "y", candidate: petDoc("string") }]);
  assert.equal(results[0].status, "failed");
  assert.equal(results[0].errorCode, "BASELINE_CONFLICT");
});

test("neither baseline nor baselineFrom -> BASELINE_MISSING", () => {
  const { results } = diffBatch([{ id: "x", candidate: petDoc("string") }]);
  assert.equal(results[0].status, "failed");
  assert.equal(results[0].errorCode, "BASELINE_MISSING");
});

test("baselineFrom pointing to unknown id -> BASELINE_REF_NOT_FOUND", () => {
  const { results } = diffBatch([{ id: "x", baselineFrom: "nope", candidate: petDoc("string") }]);
  assert.equal(results[0].status, "failed");
  assert.equal(results[0].errorCode, "BASELINE_REF_NOT_FOUND");
});

test("baselineFrom target that itself fails -> BASELINE_TARGET_FAILED", () => {
  const items = [
    { id: "broken", candidate: petDoc("integer") }, // BASELINE_MISSING
    { id: "dependent", baselineFrom: "broken", candidate: petDoc("string") },
  ];
  const { results } = diffBatch(items);
  assert.equal(results[0].errorCode, "BASELINE_MISSING");
  assert.equal(results[1].status, "failed");
  assert.equal(results[1].errorCode, "BASELINE_TARGET_FAILED");
});

test("cyclic baselineFrom dependency -> stable BASELINE_CYCLE", () => {
  const items = [
    { id: "a", baselineFrom: "b", candidate: petDoc("string") },
    { id: "b", baselineFrom: "a", candidate: petDoc("string") },
  ];
  const { results } = diffBatch(items);
  assert.deepEqual(results.map((r) => r.status), ["failed", "failed"]);
  assert.equal(results[0].errorCode, "BASELINE_CYCLE");
  assert.equal(results[1].errorCode, "BASELINE_CYCLE");
});

test("dependency failures stay isolated; unrelated items still complete", () => {
  const items = [
    { id: "good", baseline: petDoc("integer"), candidate: petDoc("string") },
    { id: "cyc1", baselineFrom: "cyc2", candidate: petDoc("string") },
    { id: "cyc2", baselineFrom: "cyc1", candidate: petDoc("string") },
    { id: "reuse", baselineFrom: "good", candidate: petDoc("integer") },
  ];
  const { results, summary } = diffBatch(items);
  assert.equal(results[0].status, "ok");
  assert.equal(results[1].status, "failed");
  assert.equal(results[3].status, "ok");
  assert.equal(summary.total, 4);
  assert.equal(summary.failed, 2);
  assert.equal(summary.succeeded, 2);
});

test("baseline reuse batch is deterministic across repeated runs", () => {
  const items = [
    { id: "root", baseline: petDoc("integer"), candidate: petDoc("integer") },
    { id: "dep", baselineFrom: "root", candidate: petDoc("string") },
    { id: "cyc", baselineFrom: "cyc", candidate: petDoc("string") },
  ];
  assert.deepEqual(diffBatch(items), diffBatch(items));
});

import test from "node:test";
import assert from "node:assert/strict";
import { diffBatch, errorCodes } from "../src/batch.mjs";

function simplePair(baselinePaths = {}, candidatePaths = {}) {
  return { baseline: { paths: baselinePaths }, candidate: { paths: candidatePaths } };
}

function baselineDoc(paths = {}) {
  return { paths };
}
function candidateDoc(paths = {}) {
  return { paths };
}

test("rejects a request body without a jobs array", () => {
  assert.throws(() => diffBatch({}), /jobs 数组/);
  assert.throws(() => diffBatch(null), /jobs 数组/);
  assert.throws(() => diffBatch({ jobs: {} }), /jobs 数组/);
});

test("returns an empty summary for an empty job list", () => {
  const result = diffBatch({ jobs: [] });
  assert.deepEqual(result.results, []);
  assert.deepEqual(result.summary, { total: 0, succeeded: 0, failed: 0, breaking: 0, nonBreaking: 0, warnings: 0 });
});

test("each successful group returns the same shape as POST /api/diff", () => {
  const result = diffBatch({
    jobs: [
      simplePair(
        { "/pets": { get: { responses: { 200: {} } } } },
        { "/pets": { get: { responses: { 200: {} } } } },
      ),
    ],
  });
  assert.equal(result.results.length, 1);
  const group = result.results[0];
  assert.equal(group.status, "success");
  assert.deepEqual(Object.keys(group).sort(), ["breaking", "id", "nonBreaking", "stats", "status", "warnings"]);
  assert.deepEqual(Object.keys(group.stats).sort(), ["breaking", "nonBreaking", "warnings"]);
  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.summary.failed, 0);
});

test("preserves request order and assigns stable ids from the id field", () => {
  const result = diffBatch({
    jobs: [
      { id: "zebra", ...simplePair({ "/a": {} }, {}) },
      { id: "alpha", ...simplePair({}, { "/b": { get: { responses: { 200: {} } } } }) },
      { id: "middle", ...simplePair() },
    ],
  });
  assert.deepEqual(result.results.map((g) => g.id), ["zebra", "alpha", "middle"]);
  assert.deepEqual(result.results.map((g) => g.status), ["success", "success", "success"]);
});

test("falls back to the array index as a stable id when id is absent", () => {
  const result = diffBatch({
    jobs: [simplePair(), simplePair()],
  });
  assert.deepEqual(result.results.map((g) => g.id), ["0", "1"]);
});

test("isolates a single invalid group while other groups still complete", () => {
  const result = diffBatch({
    jobs: [
      simplePair({ "/pets": { get: { responses: { 200: {} } } } }, {}),
      { id: "broken" },
      "not-an-object",
      { id: "good", ...simplePair() },
    ],
  });
  assert.equal(result.summary.total, 4);
  assert.equal(result.summary.succeeded, 2);
  assert.equal(result.summary.failed, 2);

  const broken = result.results.find((g) => g.id === "broken");
  assert.equal(broken.status, "error");
  assert.ok(typeof broken.error === "string");

  const indexed = result.results[2];
  assert.equal(indexed.id, "2");
  assert.equal(indexed.status, "error");

  const good = result.results.find((g) => g.id === "good");
  assert.equal(good.status, "success");

  const first = result.results[0];
  assert.equal(first.status, "success");
  assert.ok(first.breaking.some((issue) => issue.ruleCode === "PATH_REMOVED"));
});

test("a thrown error inside one group is captured and does not abort the batch", () => {
  const ok1 = { id: "ok-1", ...simplePair() };
  const ok2 = { id: "ok-2", ...simplePair() };
  const throwing = {
    get paths() {
      throw new Error("boom");
    },
  };
  const result = diffBatch({
    jobs: [
      ok1,
      { id: "throws", baseline: throwing, candidate: { paths: {} } },
      ok2,
    ],
  });
  assert.equal(result.summary.failed, 1);
  assert.equal(result.summary.succeeded, 2);
  assert.equal(result.results[1].status, "error");
  assert.equal(result.results[1].errorCode, errorCodes.DIFF_FAILED);
  assert.equal(result.results[1].detail, "boom");
  assert.equal(result.results[0].status, "success");
  assert.equal(result.results[2].status, "success");
});

test("summary aggregates breaking, nonBreaking and warning counts across groups", () => {
  const baseline = {
    components: { schemas: { Pet: { type: "object", properties: { id: { type: "integer" } } } } },
    paths: {
      "/pets": {
        get: { responses: { 200: { content: { "application/json": { schema: { $ref: "https://example.com/x.json" } } } } } },
      },
    },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Pet.properties.id.type = "string";
  const result = diffBatch({
    jobs: [
      { id: "a", baseline, candidate },
      { id: "b", ...simplePair() },
    ],
  });
  const groupA = result.results[0];
  assert.ok(groupA.stats.breaking >= 1);
  assert.ok(groupA.stats.warnings >= 1);
  assert.equal(result.summary.breaking, groupA.stats.breaking);
  assert.equal(result.summary.warnings, groupA.stats.warnings);
  assert.equal(result.summary.nonBreaking, groupA.stats.nonBreaking);
});

test("produces identical output for repeated identical batch requests", () => {
  const input = {
    jobs: [
      { id: "one", ...simplePair({ "/pets": { get: { responses: { 200: {} } } } }, {}) },
      { id: "two", ...simplePair() },
      { id: "three", ...simplePair({}, { "/new": { get: { responses: { 200: {} } } } }) },
    ],
  };
  const first = JSON.stringify(diffBatch(input));
  const second = JSON.stringify(diffBatch(input));
  assert.equal(first, second);
});

test("does not mutate the input jobs", () => {
  const input = { jobs: [{ id: "keep", ...simplePair() }] };
  const snapshot = structuredClone(input);
  diffBatch(input);
  assert.deepEqual(input, snapshot);
});

test("baselineFrom single-level reuse produces identical result to direct baseline", () => {
  const baseline = baselineDoc({ "/pets": { get: { responses: { 200: {} } } } });
  const candidate = candidateDoc({ "/pets": { get: { responses: { 200: {} } } } });
  const direct = diffBatch({ jobs: [{ id: "direct", baseline, candidate }] });
  const reused = diffBatch({
    jobs: [
      { id: "base", baseline, candidate: candidateDoc({}) },
      { id: "reused", baselineFrom: "base", candidate },
    ],
  });
  const directGroup = direct.results[0];
  const reusedGroup = reused.results.find((g) => g.id === "reused");
  assert.equal(reusedGroup.status, "success");
  assert.equal(JSON.stringify(directGroup.breaking), JSON.stringify(reusedGroup.breaking));
  assert.equal(JSON.stringify(directGroup.nonBreaking), JSON.stringify(reusedGroup.nonBreaking));
  assert.equal(JSON.stringify(directGroup.warnings), JSON.stringify(reusedGroup.warnings));
  assert.deepEqual(directGroup.stats, reusedGroup.stats);
});

test("baselineFrom supports multi-level transitive reuse", () => {
  const baseline = baselineDoc({ "/old": { get: { responses: { 200: {} } } } });
  const candidate = candidateDoc({});
  const result = diffBatch({
    jobs: [
      { id: "root", baseline, candidate: candidateDoc({}) },
      { id: "mid", baselineFrom: "root", candidate: candidateDoc({}) },
      { id: "leaf", baselineFrom: "mid", candidate },
    ],
  });
  const leaf = result.results.find((g) => g.id === "leaf");
  assert.equal(leaf.status, "success");
  assert.ok(leaf.breaking.some((i) => i.ruleCode === "PATH_REMOVED"));
  assert.equal(result.summary.succeeded, 3);
});

test("baselineFrom resolves forward references", () => {
  const baseline = baselineDoc({ "/x": { get: { responses: { 200: {} } } } });
  const candidate = candidateDoc({});
  const result = diffBatch({
    jobs: [
      { id: "forward", baselineFrom: "later", candidate },
      { id: "later", baseline, candidate: candidateDoc({}) },
    ],
  });
  assert.equal(result.results[0].id, "forward");
  assert.equal(result.results[0].status, "success");
  assert.ok(result.results[0].breaking.some((i) => i.ruleCode === "PATH_REMOVED"));
});

test("baselineFrom reports BASELINE_CONFLICT when both baseline and baselineFrom are present", () => {
  const result = diffBatch({
    jobs: [{ id: "x", baseline: baselineDoc(), baselineFrom: "y", candidate: candidateDoc() }],
  });
  assert.equal(result.results[0].status, "error");
  assert.equal(result.results[0].errorCode, errorCodes.BASELINE_CONFLICT);
  assert.equal(result.summary.failed, 1);
});

test("baselineFrom reports BASELINE_MISSING when neither is present", () => {
  const result = diffBatch({ jobs: [{ id: "x", candidate: candidateDoc() }] });
  assert.equal(result.results[0].status, "error");
  assert.equal(result.results[0].errorCode, errorCodes.BASELINE_MISSING);
});

test("baselineFrom reports BASELINE_REF_NOT_FOUND for missing target id", () => {
  const result = diffBatch({
    jobs: [{ id: "x", baselineFrom: "nonexistent", candidate: candidateDoc() }],
  });
  assert.equal(result.results[0].errorCode, errorCodes.BASELINE_REF_NOT_FOUND);
  assert.equal(result.results[0].ref, "nonexistent");
});

test("baselineFrom reports BASELINE_CIRCULAR for direct cycles", () => {
  const result = diffBatch({
    jobs: [
      { id: "a", baselineFrom: "b", candidate: candidateDoc() },
      { id: "b", baselineFrom: "a", candidate: candidateDoc() },
    ],
  });
  const codes = result.results.map((g) => g.errorCode);
  assert.ok(codes.includes(errorCodes.BASELINE_CIRCULAR));
  assert.ok(result.results.every((g) => g.status === "error"));
  const cycleNode = result.results.find((g) => g.errorCode === errorCodes.BASELINE_CIRCULAR);
  assert.ok(Array.isArray(cycleNode.chain));
});

test("baselineFrom reports BASELINE_CIRCULAR for multi-node cycles", () => {
  const result = diffBatch({
    jobs: [
      { id: "a", baselineFrom: "b", candidate: candidateDoc() },
      { id: "b", baselineFrom: "c", candidate: candidateDoc() },
      { id: "c", baselineFrom: "a", candidate: candidateDoc() },
    ],
  });
  assert.ok(result.results.some((g) => g.errorCode === errorCodes.BASELINE_CIRCULAR));
  assert.equal(result.summary.succeeded, 0);
  assert.equal(result.summary.failed, 3);
});

test("baselineFrom propagates BASELINE_REF_FAILED when the target itself fails structurally", () => {
  const result = diffBatch({
    jobs: [
      { id: "broken" },
      { id: "dependent", baselineFrom: "broken", candidate: candidateDoc() },
      { id: "ok", baseline: baselineDoc(), candidate: candidateDoc() },
    ],
  });
  const dep = result.results.find((g) => g.id === "dependent");
  assert.equal(dep.status, "error");
  assert.equal(dep.errorCode, errorCodes.BASELINE_REF_FAILED);
  assert.equal(dep.cause, errorCodes.BASELINE_MISSING);
  assert.equal(result.results.find((g) => g.id === "ok").status, "success");
  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.summary.failed, 2);
});

test("baselineRef_FAILED propagates through multi-level dependency chains", () => {
  const result = diffBatch({
    jobs: [
      { id: "broken" },
      { id: "mid", baselineFrom: "broken", candidate: candidateDoc() },
      { id: "leaf", baselineFrom: "mid", candidate: candidateDoc() },
    ],
  });
  const leaf = result.results.find((g) => g.id === "leaf");
  assert.equal(leaf.errorCode, errorCodes.BASELINE_REF_FAILED);
  assert.equal(result.summary.failed, 3);
});

test("cycle does not block unrelated items in the same batch", () => {
  const result = diffBatch({
    jobs: [
      { id: "a", baselineFrom: "b", candidate: candidateDoc() },
      { id: "b", baselineFrom: "a", candidate: candidateDoc() },
      { id: "independent", baseline: baselineDoc({ "/x": {} }), candidate: candidateDoc({}) },
    ],
  });
  assert.equal(result.summary.failed, 2);
  assert.equal(result.summary.succeeded, 1);
  assert.equal(result.results[2].status, "success");
});

test("duplicate id in batch fails all groups with DUPLICATE_ID", () => {
  const result = diffBatch({
    jobs: [
      { id: "same", baseline: baselineDoc(), candidate: candidateDoc() },
      { id: "same", baseline: baselineDoc(), candidate: candidateDoc() },
    ],
  });
  assert.ok(result.results.every((g) => g.errorCode === errorCodes.DUPLICATE_ID));
  assert.equal(result.summary.failed, 2);
});

test("missing candidate returns CANDIDATE_MISSING", () => {
  const result = diffBatch({ jobs: [{ id: "x", baseline: baselineDoc() }] });
  assert.equal(result.results[0].errorCode, errorCodes.CANDIDATE_MISSING);
});

test("reused baseline does not mutate the source document", () => {
  const baseline = baselineDoc({ "/pets": { get: { responses: { 200: {} } } } });
  const input = {
    jobs: [
      { id: "base", baseline, candidate: candidateDoc({}) },
      { id: "reused", baselineFrom: "base", candidate: candidateDoc({}) },
    ],
  };
  const snapshot = structuredClone(input);
  diffBatch(input);
  assert.deepEqual(input, snapshot);
});

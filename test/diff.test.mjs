import test from "node:test";
import assert from "node:assert/strict";
import { diffSpecificationBatch, diffSpecifications } from "../src/diff.mjs";

test("reports removed operations and required parameters in stable order", () => {
  const baseline = { paths: { "/pets": { get: { parameters: [], responses: { 200: {} } }, post: { responses: { 201: {} } } } } };
  const candidate = { paths: { "/pets": { get: { parameters: [{ in: "query", name: "tenant", required: true }], responses: { 200: {} } } } } };
  const result = diffSpecifications(baseline, candidate);
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["REQUIRED_PARAMETER_ADDED", "OPERATION_REMOVED"]);
  assert.equal(result.stats.breaking, 2);
});

test("does not mutate source documents", () => {
  const baseline = { paths: {} };
  const candidate = { paths: { "/new": { get: { responses: { 200: {} } } } } };
  const copy = structuredClone(candidate);
  diffSpecifications(baseline, candidate);
  assert.deepEqual(candidate, copy);
});

const petDocs = () => {
  const baseline = {
    components: { schemas: { PetStatus: { type: "string", enum: ["available", "pending"] } } },
    paths: {
      "/pets": {
        get: {
          responses: {
            200: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { status: { $ref: "#/components/schemas/PetStatus" } } },
                },
              },
            },
          },
        },
        post: {
          responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/PetStatus" } } } } },
        },
      },
    },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.PetStatus.enum = ["available", "pending", "sold"];
  return { baseline, candidate };
};

test("propagates shared component changes to every affected operation with impact chains", () => {
  const { baseline, candidate } = petDocs();
  const result = diffSpecifications(baseline, candidate);

  assert.deepEqual(
    result.breaking.map((item) => item.ruleCode),
    ["RESPONSE_ENUM_VALUE_ADDED", "RESPONSE_ENUM_VALUE_ADDED"],
  );

  const [getFinding, postFinding] = result.breaking;
  assert.equal(getFinding.pointer, "/paths/~1pets/get/responses/200/content/application~1json/schema");
  assert.equal(getFinding.beforePointer, "/components/schemas/PetStatus");
  assert.equal(getFinding.afterPointer, "/components/schemas/PetStatus");
  assert.deepEqual(getFinding.impact, [
    "/components/schemas/PetStatus",
    "/paths/~1pets/get/responses/200/content/application~1json/schema/properties/status",
  ]);
  assert.equal(postFinding.pointer, "/paths/~1pets/post/responses/200/content/application~1json/schema");
  assert.deepEqual(postFinding.impact, [
    "/components/schemas/PetStatus",
    "/paths/~1pets/post/responses/200/content/application~1json/schema",
  ]);
});

test("repeated analysis of the same input is deterministic", () => {
  const { baseline, candidate } = petDocs();
  assert.deepEqual(diffSpecifications(baseline, candidate), diffSpecifications(baseline, candidate));
});

test("handles circular component references without hanging", () => {
  const doc = (nameType) => ({
    components: {
      schemas: {
        Person: {
          type: "object",
          properties: { name: { type: nameType }, bestFriend: { $ref: "#/components/schemas/Person" } },
        },
      },
    },
    paths: {
      "/people": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Person" } } } } } } },
    },
  });
  const result = diffSpecifications(doc("string"), doc("integer"));
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["RESPONSE_PROPERTY_TYPE_CHANGED"]);
  assert.equal(result.breaking[0].beforePointer, "/components/schemas/Person/properties/name");
});

test("keeps confirmed results while unresolvable references become warnings", () => {
  const doc = (statusEnum) => ({
    paths: {
      "/a": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } } } } },
      "/b": { get: { responses: { 200: { content: { "application/json": { schema: { type: "string", enum: statusEnum } } } } } } },
    },
  });
  const result = diffSpecifications(doc(["x", "y"]), doc(["x", "y", "z"]));
  assert.equal(result.warnings.length, 2);
  assert.ok(result.warnings.every((warning) => warning.code === "UNRESOLVED_REF"));
  assert.deepEqual(new Set(result.warnings.map((warning) => warning.source)), new Set(["baseline", "candidate"]));
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["RESPONSE_ENUM_VALUE_ADDED"]);
  assert.equal(result.stats.warnings, 2);
});

test("flags newly required request body fields introduced through allOf", () => {
  const doc = (extraMember) => ({
    paths: {
      "/pets": {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: { allOf: [{ type: "object", properties: { name: { type: "string" } } }, ...(extraMember ? [extraMember] : [])] },
              },
            },
          },
          responses: { 200: {} },
        },
      },
    },
  });
  const result = diffSpecifications(
    doc(false),
    doc({ type: "object", required: ["chip"], properties: { chip: { type: "string" } } }),
  );
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["REQUEST_REQUIRED_PROPERTY_ADDED"]);
  assert.equal(result.breaking[0].detail, "chip");
  assert.deepEqual(result.breaking[0].impact, ["/paths/~1pets/post/requestBody/content/application~1json/schema"]);
});

test("compares parameter schemas resolved through references", () => {
  const doc = (type) => ({
    components: { parameters: { Limit: { in: "query", name: "limit", schema: { type } } } },
    paths: { "/pets": { get: { parameters: [{ $ref: "#/components/parameters/Limit" }], responses: { 200: {} } } } },
  });
  const result = diffSpecifications(doc("integer"), doc("string"));
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["REQUEST_PROPERTY_TYPE_CHANGED"]);
  assert.equal(result.breaking[0].beforePointer, "/components/parameters/Limit/schema");
  assert.deepEqual(result.breaking[0].impact, ["/components/parameters/Limit", "/paths/~1pets/get/parameters/0"]);
});

test("batch analysis preserves order and stable identifiers", () => {
  const { baseline, candidate } = petDocs();
  const items = [
    { id: "pets-api", baseline, candidate },
    { baseline: { paths: {} }, candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } } },
  ];
  const { results, summary } = diffSpecificationBatch(items);

  assert.deepEqual(
    results.map((entry) => [entry.id, entry.index, entry.ok]),
    [
      ["pets-api", 0, true],
      ["item-1", 1, true],
    ],
  );
  assert.deepEqual(results[0].result, diffSpecifications(baseline, candidate));
  assert.deepEqual(results[1].result.breaking, []);
  assert.equal(results[1].result.nonBreaking[0]?.ruleCode, "PATH_ADDED");
  assert.deepEqual(summary, { total: 2, succeeded: 2, failed: 0, breaking: 2, nonBreaking: 1, warnings: 0 });
});

test("batch analysis isolates invalid or failing groups", () => {
  const { baseline, candidate } = petDocs();
  const missingRefDoc = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } } } } } },
  };
  const items = [
    { id: "broken", baseline },
    null,
    { id: "healthy", baseline, candidate },
    { id: "unresolvable", baseline: missingRefDoc, candidate: missingRefDoc },
  ];
  const { results, summary } = diffSpecificationBatch(items);

  assert.equal(results.length, 4);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].id, "broken");
  assert.equal(results[0].error.code, "MISSING_CANDIDATE");
  assert.equal(results[1].ok, false);
  assert.equal(results[1].id, "item-1");
  assert.equal(results[1].error.code, "MISSING_BASELINE");
  assert.equal(results[2].ok, true);
  assert.equal(results[2].result.breaking.length, 2);
  // 引用无法解析只表现为该组 warnings，不影响整批
  assert.equal(results[3].ok, true);
  assert.ok(results[3].result.warnings.every((warning) => warning.code === "UNRESOLVED_REF"));
  assert.deepEqual(summary, { total: 4, succeeded: 2, failed: 2, breaking: 2, nonBreaking: 0, warnings: 2 });
});

test("batch analysis is deterministic across runs", () => {
  const { baseline, candidate } = petDocs();
  const items = [
    { id: "a", baseline, candidate },
    { baseline },
    { id: "b", baseline: candidate, candidate: baseline },
    { id: "c", baselineFrom: "a", candidate: baseline },
  ];
  assert.deepEqual(diffSpecificationBatch(items), diffSpecificationBatch(items));
});

test("batch reuses baselines across levels and forward references", () => {
  const { baseline, candidate } = petDocs();
  const items = [
    { id: "v3", baselineFrom: "v2", candidate },
    { id: "v1", baseline, candidate: { paths: {} } },
    { id: "v2", baselineFrom: "v1", candidate: baseline },
  ];
  const { results, summary } = diffSpecificationBatch(items);

  assert.deepEqual(results.map((entry) => [entry.id, entry.ok]), [
    ["v3", true],
    ["v1", true],
    ["v2", true],
  ]);
  // 复用得到的基准与直接传入产生逐字一致的单组结果
  assert.deepEqual(results[0].result, diffSpecifications(baseline, candidate));
  assert.deepEqual(results[1].result, diffSpecifications(baseline, { paths: {} }));
  assert.deepEqual(results[2].result, diffSpecifications(baseline, baseline));
  assert.deepEqual(summary, { total: 3, succeeded: 3, failed: 0, breaking: 3, nonBreaking: 0, warnings: 0 });
});

test("batch validates reuse dependencies with structured errors", () => {
  const { baseline, candidate } = petDocs();
  const items = [
    { id: "conflict", baseline, baselineFrom: "ok", candidate },
    { id: "no-source", candidate },
    { id: "dangling", baselineFrom: "ghost", candidate },
    { id: "loop-a", baselineFrom: "loop-b", candidate },
    { id: "loop-b", baselineFrom: "loop-a", candidate },
    { id: "self-loop", baselineFrom: "self-loop", candidate },
    { id: "after-loop", baselineFrom: "loop-a", candidate },
    { id: "uses-conflict", baselineFrom: "conflict", candidate },
    { id: "ok", baseline, candidate },
  ];
  const { results, summary } = diffSpecificationBatch(items);
  const byId = Object.fromEntries(results.map((entry) => [entry.id, entry]));

  assert.equal(byId.conflict.error.code, "BASELINE_CONFLICT");
  assert.equal(byId["no-source"].error.code, "MISSING_BASELINE");
  assert.equal(byId.dangling.error.code, "BASELINE_REF_NOT_FOUND");
  assert.equal(byId.dangling.error.detail, "ghost");
  assert.equal(byId["loop-a"].error.code, "BASELINE_CYCLE");
  assert.equal(byId["loop-b"].error.code, "BASELINE_CYCLE");
  assert.equal(byId["self-loop"].error.code, "BASELINE_CYCLE");
  assert.equal(byId["after-loop"].error.code, "BASELINE_CYCLE");
  assert.equal(byId["uses-conflict"].error.code, "BASELINE_REF_FAILED");
  assert.equal(byId["uses-conflict"].error.detail, "conflict");

  // 无关 item 不被阻断，顺序保持
  assert.deepEqual(results.map((entry) => entry.id), items.map((item) => item.id));
  assert.equal(byId.ok.ok, true);
  assert.deepEqual(byId.ok.result, diffSpecifications(baseline, candidate));
  assert.equal(summary.failed, 8);
  assert.equal(summary.succeeded, 1);
  assert.equal(summary.breaking, 2);
});

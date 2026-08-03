import test from "node:test";
import assert from "node:assert/strict";
import { diffSpecifications } from "../src/diff.mjs";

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

test("preserves outer response contract shape", () => {
  const result = diffSpecifications({ paths: {} }, { paths: {} });
  assert.deepEqual(Object.keys(result).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
  assert.deepEqual(Object.keys(result.stats).sort(), ["breaking", "nonBreaking", "warnings"]);
});

test("merges structural and schema-level findings with rule numbers", () => {
  const doc = (type) => ({
    components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
    paths: {
      "/pets": {
        get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } },
      },
    },
  });
  const result = diffSpecifications(doc("integer"), doc("string"));
  const schemaBreak = result.breaking.find((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.ok(schemaBreak);
  assert.ok(/^CGA-\d+$/.test(schemaBreak.ruleNumber));
  assert.equal(schemaBreak.impact[0].operation, "GET /pets");
});

test("repeated analysis of same input yields identical stable ordering", () => {
  const doc = (t1, t2) => ({
    components: { schemas: { A: { type: t1 }, B: { type: t2 } } },
    paths: {
      "/one": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } } } } },
      "/two": { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/B" } } } }, responses: { 200: {} } } },
    },
  });
  const before = doc("integer", "string");
  const after = doc("string", "integer");
  const first = diffSpecifications(before, after);
  const second = diffSpecifications(before, after);
  assert.deepEqual(first, second);
});

test("unresolvable ref becomes a warning while other diffs remain", () => {
  const before = {
    components: { schemas: { Known: { type: "string" } } },
    paths: {
      "/x": {
        get: {
          responses: {
            200: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: { a: { $ref: "#/components/schemas/Known" }, b: { $ref: "#/components/schemas/Gone" } } },
                },
              },
            },
          },
        },
      },
    },
  };
  const after = structuredClone(before);
  after.components.schemas.Known = { type: "integer" };
  const result = diffSpecifications(before, after);
  assert.ok(result.breaking.some((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED"));
  assert.ok(result.warnings.some((f) => f.ruleCode === "REFERENCE_UNRESOLVED"));
  assert.equal(result.stats.warnings, result.warnings.length);
});

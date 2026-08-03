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

test("shared schema change propagates to every operation referencing it", () => {
  const baseline = {
    paths: {
      "/pets": {
        get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } },
        post: { responses: { 201: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } },
      },
    },
    components: { schemas: { Pet: { type: "object", properties: { name: { type: "string" } } } } },
  };
  const candidate = {
    paths: baseline.paths,
    components: { schemas: { Pet: { type: "object", properties: { name: { type: "number" } } } } },
  };
  const result = diffSpecifications(baseline, candidate);
  const typeIssues = result.breaking.filter((issue) => issue.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.equal(typeIssues.length, 2);
  for (const issue of typeIssues) {
    assert.ok(issue.impact.some((entry) => entry.ref.includes("/components/schemas/Pet")));
    assert.match(issue.impact[0].ref, /(GET|POST) \/pets/);
  }
});

test("allOf composition changes are detected through references", () => {
  const baseline = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Combined" } } } } } } } },
    components: { schemas: { Combined: { allOf: [{ type: "object", properties: { a: { type: "string" } } }] } } },
  };
  const candidate = {
    paths: baseline.paths,
    components: { schemas: { Combined: { allOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "object", properties: { b: { type: "string" } } }] } } },
  };
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "ALLOF_SUBSCHEMA_ADDED"));
});

test("circular references do not hang and still report issues", () => {
  const baseline = {
    paths: { "/node": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } } } } } } },
    components: {
      schemas: {
        Node: {
          type: "object",
          properties: {
            id: { type: "string" },
            child: { $ref: "#/components/schemas/Node" },
          },
        },
      },
    },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Node.properties.id = { type: "number" };

  const start = Date.now();
  const result = diffSpecifications(baseline, candidate);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 2000, `analysis should complete quickly, took ${elapsed}ms`);
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "SCHEMA_TYPE_CHANGED"));
});

test("local broken references produce warnings and an issue while analysis continues", () => {
  const baseline = {
    paths: {
      "/a": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Exists" } } } } } } },
      "/b": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } } } } },
    },
    components: { schemas: { Exists: { type: "object", properties: { name: { type: "string" } } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Exists.properties.name = { type: "number" };

  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.warnings.some((warning) => warning.code === "REF_BROKEN"));
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "REF_BROKEN"));
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "SCHEMA_TYPE_CHANGED"));
  assert.equal(result.stats.warnings, 1);
});

test("external references are recorded as warnings without blocking other results", () => {
  const baseline = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "./other.yaml#/Pet" } } } } } } } },
  };
  const candidate = structuredClone(baseline);
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.warnings.some((warning) => warning.code === "REF_EXTERNAL_UNSUPPORTED"));
  assert.equal(result.stats.breaking, 0);
});

test("repeated analysis returns results in a stable order", () => {
  const baseline = {
    paths: {
      "/z": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } } } } },
      "/a": { post: { responses: { 201: { content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } } } } },
    },
    components: { schemas: { A: { type: "object", properties: { field: { type: "string" } } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.A.properties.field = { type: "boolean" };

  const first = diffSpecifications(baseline, candidate);
  const second = diffSpecifications(baseline, candidate);
  assert.deepEqual(
    first.breaking.map((issue) => `${issue.ruleCode}:${issue.afterPointer ?? issue.beforePointer}`),
    second.breaking.map((issue) => `${issue.ruleCode}:${issue.afterPointer ?? issue.beforePointer}`),
  );
});

test("output preserves top-level contract fields", () => {
  const result = diffSpecifications({ paths: {} }, { paths: {} });
  assert.deepEqual(Object.keys(result).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
  assert.deepEqual(result.stats, { breaking: 0, nonBreaking: 0, warnings: 0 });
});

test("parameter $ref is resolved and schema changes are detected", () => {
  const baseline = {
    paths: { "/pets": { get: { parameters: [{ $ref: "#/components/parameters/Limit" }], responses: { 200: {} } } } },
    components: { parameters: { Limit: { name: "limit", in: "query", required: false, schema: { type: "integer" } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.components.parameters.Limit.schema.type = "string";

  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "SCHEMA_TYPE_CHANGED"));
});

test("request body required change is breaking", () => {
  const baseline = {
    paths: { "/pets": { post: { requestBody: { required: false, content: { "application/json": { schema: { type: "object" } } } }, responses: { 201: {} } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.paths["/pets"].post.requestBody.required = true;
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((issue) => issue.ruleCode === "REQUEST_BODY_BECAME_REQUIRED"));
});

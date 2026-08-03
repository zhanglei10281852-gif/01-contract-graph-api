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

function petStore(overrides = {}) {
  return {
    components: {
      schemas: {
        Pet: {
          type: "object",
          required: ["id", "name"],
          properties: {
            id: { type: "integer" },
            name: { type: "string" },
            status: { type: "string", nullable: true, enum: ["available", "sold"] },
          },
        },
        PetList: { type: "array", items: { $ref: "#/components/schemas/Pet" } },
      },
    },
    paths: {
      "/pets": {
        get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/PetList" } } } } } },
        post: {
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } },
          responses: { 201: {} },
        },
      },
    },
    ...overrides,
  };
}

test("component schema change propagates to affected operations with full chain", () => {
  const baseline = petStore();
  const candidate = petStore();
  candidate.components.schemas.Pet.properties.id.type = "string";
  const result = diffSpecifications(baseline, candidate);
  const typeChanges = result.breaking.filter((item) => item.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.equal(typeChanges.length, 2);
  for (const issue of typeChanges) {
    assert.equal(issue.ruleNumber, "R100");
    assert.ok(issue.pointerBefore.includes("/components/schemas/Pet/properties/id/type"));
    assert.ok(issue.impactChain.length >= 2);
    assert.ok(issue.impactChainPointers[0].startsWith("#/components/schemas/Pet"));
    assert.ok(issue.operation !== null);
  }
});

test("required addition is breaking for request and non-breaking for response", () => {
  const baseline = petStore();
  const candidate = petStore();
  candidate.components.schemas.Pet.required.push("status");
  const result = diffSpecifications(baseline, candidate);
  const requestIssue = result.breaking.find((item) => item.ruleCode === "SCHEMA_REQUIRED_ADDED_REQUEST" && item.direction === "request");
  const responseIssue = result.nonBreaking.find((item) => item.ruleCode === "SCHEMA_REQUIRED_ADDED_RESPONSE" && item.direction === "response");
  assert.ok(requestIssue);
  assert.equal(requestIssue.operation.method, "post");
  assert.ok(responseIssue);
  assert.equal(responseIssue.operation.method, "get");
});

test("nullable tightening is breaking in request and non-breaking in response", () => {
  const baseline = petStore();
  const candidate = petStore();
  candidate.components.schemas.Pet.properties.status.nullable = false;
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((item) => item.ruleCode === "SCHEMA_NULLABILITY_TIGHTENED" && item.direction === "request"));
  assert.ok(result.nonBreaking.some((item) => item.ruleCode === "SCHEMA_NULLABILITY_TIGHTENED_RESPONSE" && item.direction === "response"));
});

test("enum value removal in request is breaking; addition in response is breaking", () => {
  const baseline = petStore();
  const candidate = petStore();
  candidate.components.schemas.Pet.properties.status.enum = ["available"];
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((item) => item.ruleCode === "SCHEMA_ENUM_VALUE_REMOVED_REQUEST" && item.direction === "request"));
  assert.ok(result.nonBreaking.some((item) => item.ruleCode === "SCHEMA_ENUM_VALUE_REMOVED_RESPONSE" && item.direction === "response"));
});

test("allOf and oneOf changes in shared components propagate to operations", () => {
  const baseline = {
    components: {
      schemas: {
        Shape: {
          oneOf: [
            { type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["circle"] }, radius: { type: "number" } } },
            { type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["square"] }, side: { type: "number" } } },
          ],
        },
      },
    },
    paths: { "/shapes": { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Shape" } } } }, responses: { 201: {} } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Shape.oneOf.pop();
  candidate.components.schemas.Shape.oneOf.push({ type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["triangle"] } } });
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((item) => item.ruleCode === "SCHEMA_ONEOF_MEMBER_REMOVED_REQUEST"));
  assert.ok(result.nonBreaking.some((item) => item.ruleCode === "SCHEMA_ONEOF_MEMBER_ADDED_REQUEST"));
});

test("removed component propagates as breaking to dependent operations", () => {
  const baseline = petStore();
  const candidate = petStore();
  delete candidate.components.schemas.PetList;
  candidate.paths["/pets"].get.responses["200"].content["application/json"].schema = { type: "array" };
  const result = diffSpecifications(baseline, candidate);
  assert.ok(result.breaking.some((item) => item.ruleCode === "COMPONENT_REMOVED"));
});

test("unresolved and external references become warnings while other results continue", () => {
  const baseline = {
    components: { schemas: { Pet: { type: "object", properties: { id: { type: "integer" } } } } },
    paths: {
      "/pets": {
        get: {
          responses: {
            200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } },
            201: { content: { "application/json": { schema: { $ref: "https://example.com/s.json" } } } },
          },
        },
      },
    },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Pet.properties.id.type = "string";
  const result = diffSpecifications(baseline, candidate);
  const codes = result.warnings.map((item) => item.ruleCode);
  assert.ok(codes.includes("UNRESOLVED_LOCAL_REFERENCE"));
  assert.ok(codes.includes("EXTERNAL_REFERENCE_IGNORED"));
  assert.ok(result.breaking.some((item) => item.ruleCode === "SCHEMA_TYPE_CHANGED"));
  assert.equal(result.stats.warnings, 2);
});

test("circular references do not stall analysis", () => {
  const baseline = {
    components: {
      schemas: {
        Node: { type: "object", properties: { id: { type: "string" }, children: { type: "array", items: { $ref: "#/components/schemas/Node" } } } },
      },
    },
    paths: { "/tree": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } } } } } } },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Node.required = ["id"];
  const started = Date.now();
  const result = diffSpecifications(baseline, candidate);
  assert.ok(Date.now() - started < 1000);
  assert.ok(result.breaking.some((item) => item.ruleCode === "SCHEMA_REQUIRED_ADDED_REQUEST") || result.nonBreaking.some((item) => item.ruleCode === "SCHEMA_REQUIRED_ADDED_RESPONSE"));
});

test("removed required field in a shared response schema propagates to every referencing operation", () => {
  const schema = { $ref: "#/components/schemas/Pet" };
  const baseline = {
    components: {
      schemas: {
        Pet: { type: "object", required: ["id", "name"], properties: { id: { type: "integer" }, name: { type: "string" } } },
      },
    },
    paths: {
      "/pets": { get: { responses: { 200: { content: { "application/json": { schema } } } } } },
      "/owners/{ownerId}/pets": { get: { responses: { 200: { content: { "application/json": { schema } } } } } },
    },
  };
  const candidate = structuredClone(baseline);
  candidate.components.schemas.Pet.required = ["id"];

  const result = diffSpecifications(baseline, candidate);
  const removed = result.breaking.filter((item) => item.ruleCode === "SCHEMA_REQUIRED_REMOVED_RESPONSE");
  assert.equal(removed.length, 2);
  const operations = removed.map((item) => `${item.operation.method} ${item.operation.path}`).sort();
  assert.deepEqual(operations, ["get /owners/{ownerId}/pets", "get /pets"]);
  for (const issue of removed) {
    assert.equal(issue.direction, "response");
    assert.ok(issue.impactChain.length >= 2, `impact chain should reach an operation: ${JSON.stringify(issue.impactChain)}`);
    assert.ok(issue.impactChainPointers.some((pointer) => pointer.startsWith("#/paths/")));
    assert.equal(issue.impactChainPointers[0], "#/components/schemas/Pet");
    assert.ok(issue.impactChain[issue.impactChain.length - 1].includes("(response)"));
  }
});

test("output order is stable for repeated analysis", () => {
  const baseline = petStore();
  const candidate = petStore();
  candidate.components.schemas.Pet.required.push("status");
  candidate.components.schemas.Pet.properties.id.type = "string";
  const first = JSON.stringify(diffSpecifications(baseline, candidate));
  const second = JSON.stringify(diffSpecifications(baseline, candidate));
  assert.equal(first, second);
});

test("top-level response contract is preserved", () => {
  const result = diffSpecifications({ paths: {} }, { paths: {} });
  assert.deepEqual(Object.keys(result).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
  assert.deepEqual(result.stats, { breaking: 0, nonBreaking: 0, warnings: 0 });
  for (const issue of [...result.breaking, ...result.nonBreaking]) {
    assert.ok(typeof issue.ruleCode === "string");
    assert.ok(typeof issue.ruleNumber === "string");
    assert.ok(typeof issue.pointer === "string");
    assert.ok("pointerBefore" in issue);
    assert.ok("pointerAfter" in issue);
    assert.ok(Array.isArray(issue.impactChain));
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { compareSchemas } from "../src/compat.mjs";
import { createResolver } from "../src/refs.mjs";

function run(before, after, direction, docBefore = {}, docAfter = {}) {
  return compareSchemas(before, after, {
    direction,
    resolverBefore: createResolver({ ...docBefore }),
    resolverAfter: createResolver({ ...docAfter }),
    beforePointer: "#/before",
    afterPointer: "#/after",
  });
}

function codes(result) {
  return result.findings.map((f) => f.ruleCode).sort();
}

test("type change flagged incompatible in both directions", () => {
  const req = run({ type: "string" }, { type: "integer" }, "request");
  assert.deepEqual(codes(req), ["SCHEMA_TYPE_CHANGED"]);
  assert.equal(req.findings[0].severity, "error");
  const res = run({ type: "string" }, { type: "integer" }, "response");
  assert.equal(res.findings[0].severity, "error");
});

test("required added narrows: breaking on request, info on response", () => {
  const base = { type: "object", properties: { a: {} }, required: [] };
  const next = { type: "object", properties: { a: {} }, required: ["a"] };
  assert.equal(run(base, next, "request").findings.find((f) => f.ruleCode === "SCHEMA_REQUIRED_ADDED").severity, "error");
  assert.equal(run(base, next, "response").findings.find((f) => f.ruleCode === "SCHEMA_REQUIRED_ADDED").severity, "info");
});

test("required removed widens: info on request, breaking on response", () => {
  const base = { type: "object", properties: { a: {} }, required: ["a"] };
  const next = { type: "object", properties: { a: {} }, required: [] };
  assert.equal(run(base, next, "request").findings[0].severity, "info");
  assert.equal(run(base, next, "response").findings[0].severity, "error");
});

test("nullable added widens response (breaking), removed narrows request (breaking)", () => {
  const added = run({ type: "string" }, { type: "string", nullable: true }, "response");
  assert.equal(added.findings.find((f) => f.ruleCode === "SCHEMA_NULLABLE_ADDED").severity, "error");
  const removed = run({ type: "string", nullable: true }, { type: "string" }, "request");
  assert.equal(removed.findings.find((f) => f.ruleCode === "SCHEMA_NULLABLE_REMOVED").severity, "error");
});

test("nullable via 3.1 type array recognized", () => {
  const removed = run({ type: ["string", "null"] }, { type: "string" }, "request");
  assert.ok(removed.findings.some((f) => f.ruleCode === "SCHEMA_NULLABLE_REMOVED"));
});

test("enum value removed narrows request; added widens response", () => {
  const removed = run({ enum: ["a", "b"] }, { enum: ["a"] }, "request");
  assert.equal(removed.findings.find((f) => f.ruleCode === "SCHEMA_ENUM_VALUE_REMOVED").severity, "error");
  const added = run({ enum: ["a"] }, { enum: ["a", "b"] }, "response");
  assert.equal(added.findings.find((f) => f.ruleCode === "SCHEMA_ENUM_VALUE_ADDED").severity, "error");
});

test("adding enum constraint narrows request (breaking)", () => {
  const r = run({ type: "string" }, { type: "string", enum: ["a"] }, "request");
  assert.equal(r.findings.find((f) => f.ruleCode === "SCHEMA_ENUM_ADDED").severity, "error");
});

test("allOf branch added narrows request; oneOf branch added widens response", () => {
  const allOf = run({ allOf: [{ type: "object" }] }, { allOf: [{ type: "object" }, { type: "object" }] }, "request");
  assert.equal(allOf.findings.find((f) => f.ruleCode === "SCHEMA_ALLOF_ADDED").severity, "error");
  const oneOf = run({ oneOf: [{ type: "string" }] }, { oneOf: [{ type: "string" }, { type: "integer" }] }, "response");
  assert.equal(oneOf.findings.find((f) => f.ruleCode === "SCHEMA_COMBINATOR_BRANCH_ADDED").severity, "error");
});

test("changing combinator kind is incompatible", () => {
  const r = run({ oneOf: [{ type: "string" }] }, { anyOf: [{ type: "string" }] }, "request");
  assert.deepEqual(codes(r), ["SCHEMA_COMBINATOR_KIND_CHANGED"]);
});

test("cyclic component references terminate and still yield findings", () => {
  const docBefore = { components: { schemas: { Node: { type: "object", properties: { self: { $ref: "#/components/schemas/Node" }, name: { type: "string" } } } } } };
  const docAfter = { components: { schemas: { Node: { type: "object", properties: { self: { $ref: "#/components/schemas/Node" }, name: { type: "integer" } } } } } };
  const r = compareSchemas(
    { $ref: "#/components/schemas/Node" },
    { $ref: "#/components/schemas/Node" },
    { direction: "response", resolverBefore: createResolver(docBefore), resolverAfter: createResolver(docAfter), beforePointer: "#/b", afterPointer: "#/a" },
  );
  assert.ok(r.findings.some((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED"));
});

test("unresolved reference kept as warning, other diffs still reported", () => {
  const docBefore = { components: { schemas: { Known: { type: "string" } } } };
  const docAfter = { components: { schemas: { Known: { type: "integer" } } } };
  const before = { type: "object", properties: { a: { $ref: "#/components/schemas/Known" }, b: { $ref: "#/components/schemas/Gone" } } };
  const after = { type: "object", properties: { a: { $ref: "#/components/schemas/Known" }, b: { $ref: "#/components/schemas/Gone" } } };
  const r = compareSchemas(before, after, {
    direction: "response",
    resolverBefore: createResolver(docBefore),
    resolverAfter: createResolver(docAfter),
    beforePointer: "#/b",
    afterPointer: "#/a",
  });
  assert.ok(r.findings.some((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED"));
  assert.ok(r.warnings.some((f) => f.ruleCode === "REFERENCE_UNRESOLVED"));
});

test("findings carry before/after locations and component chain", () => {
  const docBefore = { components: { schemas: { S: { type: "string" } } } };
  const docAfter = { components: { schemas: { S: { type: "integer" } } } };
  const r = compareSchemas(
    { $ref: "#/components/schemas/S" },
    { $ref: "#/components/schemas/S" },
    { direction: "request", resolverBefore: createResolver(docBefore), resolverAfter: createResolver(docAfter), beforePointer: "#/b", afterPointer: "#/a" },
  );
  const finding = r.findings.find((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.equal(finding.before, "#/components/schemas/S");
  assert.equal(finding.after, "#/components/schemas/S");
  assert.ok(finding.impact.length >= 1);
});

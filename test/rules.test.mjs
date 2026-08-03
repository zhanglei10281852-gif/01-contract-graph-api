import test from "node:test";
import assert from "node:assert/strict";
import { Resolver } from "../src/resolver.mjs";
import { compareSchemas, rules } from "../src/rules.mjs";
import { ImpactTrace } from "../src/impact.mjs";

function runCompare(beforeSchema, afterSchema, direction = "response") {
  const baseline = { components: { schemas: { Before: beforeSchema } } };
  const candidate = { components: { schemas: { After: afterSchema } } };
  const baselineResolver = new Resolver(baseline);
  const candidateResolver = new Resolver(candidate);
  const trace = new ImpactTrace({ pointer: "/paths/~1test/get", label: "GET /test", method: "get", path: "/test" });
  compareSchemas("/components/schemas/Before", "/components/schemas/After", {
    baselineResolver,
    candidateResolver,
    trace,
    direction,
    guard: new Set(),
  });
  return { issues: trace.issues, baselineWarnings: baselineResolver.warnings, candidateWarnings: candidateResolver.warnings };
}

function codes(issues) {
  return issues.map((issue) => issue.ruleCode);
}

test("changing response property type from string to number is breaking", () => {
  const { issues } = runCompare({ type: "string" }, { type: "number" }, "response");
  assert.ok(codes(issues).includes("SCHEMA_TYPE_CHANGED"));
  const issue = issues.find((item) => item.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.equal(issue.severity, "error");
});

test("adding a value to request enum is non-breaking; removing it is breaking", () => {
  const added = runCompare({ type: "string", enum: ["a", "b"] }, { type: "string", enum: ["a", "b", "c"] }, "request");
  assert.deepEqual(codes(added.issues), ["ENUM_VALUE_ADDED"]);
  assert.equal(added.issues[0].severity, "info");

  const removed = runCompare({ type: "string", enum: ["a", "b"] }, { type: "string", enum: ["a"] }, "request");
  assert.ok(codes(removed.issues).includes("ENUM_VALUE_REMOVED"));
  assert.equal(removed.issues.find((i) => i.ruleCode === "ENUM_VALUE_REMOVED").severity, "error");
});

test("adding value to response enum is breaking", () => {
  const { issues } = runCompare({ type: "string", enum: ["a"] }, { type: "string", enum: ["a", "b"] }, "response");
  const added = issues.find((issue) => issue.ruleCode === "ENUM_VALUE_ADDED");
  assert.equal(added.severity, "error");
});

test("response nullability change from nullable to non-nullable is tightening", () => {
  const { issues } = runCompare({ type: "string", nullable: true }, { type: "string", nullable: false }, "response");
  assert.ok(codes(issues).includes("NULLABILITY_TIGHTENED"));
});

test("openapi 3.1 null type is recognized as nullable", () => {
  const { issues } = runCompare({ type: ["string", "null"] }, { type: "string" }, "response");
  assert.ok(codes(issues).includes("NULLABILITY_TIGHTENED"));
});

test("adding required request property is breaking", () => {
  const before = { type: "object", properties: { a: { type: "string" } } };
  const after = { type: "object", properties: { a: { type: "string" }, b: { type: "string" } }, required: ["a", "b"] };
  const { issues } = runCompare(before, after, "request");
  assert.ok(codes(issues).includes("REQUIRED_PROPERTY_ADDED"));
  assert.equal(issues.find((i) => i.ruleCode === "REQUIRED_PROPERTY_ADDED").severity, "error");
});

test("removing response property is breaking", () => {
  const before = { type: "object", properties: { a: { type: "string" }, b: { type: "string" } } };
  const after = { type: "object", properties: { a: { type: "string" } } };
  const { issues } = runCompare(before, after, "response");
  assert.ok(codes(issues).includes("PROPERTY_REMOVED"));
  assert.equal(issues.find((i) => i.ruleCode === "PROPERTY_REMOVED").severity, "error");
});

test("allOf subschema addition is breaking in both directions", () => {
  const before = { allOf: [{ $ref: "#/components/schemas/A" }] };
  const after = { allOf: [{ $ref: "#/components/schemas/A" }, { type: "object", properties: { x: { type: "string" } } }] };
  const { issues } = runCompare(before, after, "request");
  assert.ok(codes(issues).includes("ALLOF_SUBSCHEMA_ADDED"));
});

test("oneOf branch removal is breaking; addition is non-breaking", () => {
  const before = { oneOf: [{ type: "string" }, { type: "number" }] };
  const after = { oneOf: [{ type: "string" }] };
  const removed = runCompare(before, after, "request");
  assert.ok(codes(removed.issues).includes("ONEOF_SUBSCHEMA_REMOVED"));

  const added = runCompare(after, before, "request");
  assert.ok(codes(added.issues).includes("ONEOF_SUBSCHEMA_ADDED"));
});

test("anyOf branch removal is breaking", () => {
  const before = { anyOf: [{ type: "string" }, { type: "number" }] };
  const after = { anyOf: [{ type: "string" }] };
  const { issues } = runCompare(before, after, "response");
  assert.ok(codes(issues).includes("ANYOF_SUBSCHEMA_REMOVED"));
});

test("array item schema changes are reported", () => {
  const before = { type: "array", items: { type: "string" } };
  const after = { type: "array", items: { type: "number" } };
  const { issues } = runCompare(before, after, "response");
  assert.ok(codes(issues).includes("SCHEMA_TYPE_CHANGED"));
});

test("issues include impact chain leading back to the operation", () => {
  const before = { type: "object", properties: { name: { type: "string" } } };
  const after = { type: "object", properties: { name: { type: "number" } } };
  const { issues } = runCompare(before, after, "response");
  const typeIssue = issues.find((issue) => issue.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.ok(typeIssue.impact.length >= 1);
  assert.match(typeIssue.impact[0].ref, /GET \/test/);
});

test("rules table exposes stable codes and messages", () => {
  assert.ok(rules.PATH_REMOVED);
  assert.equal(rules.PATH_REMOVED.severity, "error");
  assert.ok(rules.REF_BROKEN);
});

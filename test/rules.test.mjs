import test from "node:test";
import assert from "node:assert/strict";
import { compareSchemas, materializeFinding } from "../src/rules.mjs";

function codes(findings, direction) {
  return findings.map((f) => (direction === "response" ? f.ruleCodeResponse : f.ruleCodeRequest));
}

test("detects type changes as breaking in both directions", () => {
  const findings = compareSchemas({ type: "string" }, { type: "integer" });
  assert.deepEqual(codes(findings), ["SCHEMA_TYPE_CHANGED"]);
  assert.equal(materializeFinding(findings[0], "request").severity, "error");
});

test("type arrays are compared as sets regardless of order", () => {
  const findings = compareSchemas({ type: ["string", "null"] }, { type: ["null", "string"] });
  assert.equal(findings.length, 0);
});

test("required field added is breaking for request and non-breaking for response", () => {
  const findings = compareSchemas(
    { type: "object", properties: { a: { type: "string" } } },
    { type: "object", required: ["a"], properties: { a: { type: "string" } } },
  );
  assert.ok(codes(findings, "request").includes("SCHEMA_REQUIRED_ADDED_REQUEST"));
  assert.ok(codes(findings, "response").includes("SCHEMA_REQUIRED_ADDED_RESPONSE"));
  assert.equal(materializeFinding(findings[0], "request").severity, "error");
  assert.equal(materializeFinding(findings[0], "response").severity, "info");
});

test("required field removed is breaking for response and non-breaking for request", () => {
  const findings = compareSchemas(
    { type: "object", required: ["a"], properties: { a: { type: "string" } } },
    { type: "object", properties: { a: { type: "string" } } },
  );
  assert.ok(codes(findings, "request").includes("SCHEMA_REQUIRED_REMOVED_REQUEST"));
  assert.ok(codes(findings, "response").includes("SCHEMA_REQUIRED_REMOVED_RESPONSE"));
  assert.equal(materializeFinding(findings[0], "response").severity, "error");
});

test("property removal is breaking in response and non-breaking in request", () => {
  const findings = compareSchemas(
    { type: "object", properties: { a: { type: "string" }, b: { type: "string" } } },
    { type: "object", properties: { a: { type: "string" } } },
  );
  assert.deepEqual(codes(findings, "response"), ["SCHEMA_PROPERTY_REMOVED_RESPONSE"]);
  assert.deepEqual(codes(findings, "request"), ["SCHEMA_PROPERTY_REMOVED_REQUEST"]);
});

test("optional property addition is non-breaking in both directions", () => {
  const findings = compareSchemas(
    { type: "object", properties: { a: { type: "string" } } },
    { type: "object", properties: { a: { type: "string" }, b: { type: "string" } } },
  );
  assert.deepEqual(codes(findings), ["SCHEMA_PROPERTY_ADDED"]);
});

test("enum value removal breaks request, enum value addition breaks response", () => {
  const findings = compareSchemas({ type: "string", enum: ["a", "b", "c"] }, { type: "string", enum: ["a", "b"] });
  assert.deepEqual(codes(findings, "request"), ["SCHEMA_ENUM_VALUE_REMOVED_REQUEST"]);
  assert.deepEqual(codes(findings, "response"), ["SCHEMA_ENUM_VALUE_REMOVED_RESPONSE"]);

  const added = compareSchemas({ type: "string", enum: ["a"] }, { type: "string", enum: ["a", "b"] });
  assert.deepEqual(codes(added, "response"), ["SCHEMA_ENUM_VALUE_ADDED_RESPONSE"]);
  assert.deepEqual(codes(added, "request"), ["SCHEMA_ENUM_VALUE_ADDED_REQUEST"]);
});

test("appearing or disappearing enum constraint is classified per direction", () => {
  const added = compareSchemas({ type: "string" }, { type: "string", enum: ["a"] });
  assert.deepEqual(codes(added, "request"), ["SCHEMA_ENUM_CONSTRAINT_ADDED_REQUEST"]);
  assert.deepEqual(codes(added, "response"), ["SCHEMA_ENUM_CONSTRAINT_ADDED_RESPONSE"]);

  const removed = compareSchemas({ type: "string", enum: ["a"] }, { type: "string" });
  assert.deepEqual(codes(removed, "request"), ["SCHEMA_ENUM_CONSTRAINT_REMOVED_REQUEST"]);
  assert.deepEqual(codes(removed, "response"), ["SCHEMA_ENUM_CONSTRAINT_REMOVED_RESPONSE"]);
});

test("nullable changes are direction aware", () => {
  const tightened = compareSchemas({ type: "string", nullable: true }, { type: "string", nullable: false });
  assert.deepEqual(codes(tightened, "request"), ["SCHEMA_NULLABILITY_TIGHTENED"]);
  assert.deepEqual(codes(tightened, "response"), ["SCHEMA_NULLABILITY_TIGHTENED_RESPONSE"]);

  const loosened = compareSchemas({ type: "string", nullable: false }, { type: "string", nullable: true });
  assert.deepEqual(codes(loosened, "request"), ["SCHEMA_NULLABILITY_LOOSENED_REQUEST"]);
  assert.deepEqual(codes(loosened, "response"), ["SCHEMA_NULLABILITY_LOOSENED"]);
});

test("reference changes are reported without crossing the component boundary", () => {
  const findings = compareSchemas({ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" });
  assert.deepEqual(codes(findings), ["SCHEMA_REFERENCE_CHANGED"]);
  assert.deepEqual(findings[0].detail, { before: "#/components/schemas/A", after: "#/components/schemas/B" });
});

test("allOf member addition and removal are direction aware", () => {
  const added = compareSchemas({ allOf: [{ type: "object" }] }, { allOf: [{ type: "object" }, { type: "object", required: ["x"] }] });
  assert.deepEqual(codes(added, "request"), ["SCHEMA_ALLOF_MEMBER_ADDED_REQUEST"]);
  assert.deepEqual(codes(added, "response"), ["SCHEMA_ALLOF_MEMBER_ADDED_RESPONSE"]);

  const removed = compareSchemas({ allOf: [{ type: "object" }, { type: "object" }] }, { allOf: [{ type: "object" }] });
  assert.deepEqual(codes(removed, "request"), ["SCHEMA_ALLOF_MEMBER_REMOVED_REQUEST"]);
  assert.deepEqual(codes(removed, "response"), ["SCHEMA_ALLOF_MEMBER_REMOVED_RESPONSE"]);
});

test("oneOf and anyOf member removal breaks request, addition breaks response", () => {
  const oneOfRemoved = compareSchemas(
    { oneOf: [{ type: "string" }, { type: "integer" }] },
    { oneOf: [{ type: "string" }] },
  );
  assert.deepEqual(codes(oneOfRemoved, "request"), ["SCHEMA_ONEOF_MEMBER_REMOVED_REQUEST"]);
  assert.deepEqual(codes(oneOfRemoved, "response"), ["SCHEMA_ONEOF_MEMBER_REMOVED_RESPONSE"]);

  const anyOfAdded = compareSchemas({ anyOf: [{ type: "string" }] }, { anyOf: [{ type: "string" }, { type: "integer" }] });
  assert.deepEqual(codes(anyOfAdded, "response"), ["SCHEMA_ANYOF_MEMBER_ADDED_RESPONSE"]);
  assert.deepEqual(codes(anyOfAdded, "request"), ["SCHEMA_ANYOF_MEMBER_ADDED_REQUEST"]);
});

test("matching allOf members are recursively compared", () => {
  const findings = compareSchemas(
    { allOf: [{ type: "object", properties: { a: { type: "string" } } }] },
    { allOf: [{ type: "object", properties: { a: { type: "integer" } } }] },
  );
  assert.ok(codes(findings).includes("SCHEMA_TYPE_CHANGED"));
});

test("array items schema changes are detected", () => {
  const findings = compareSchemas({ type: "array", items: { type: "string" } }, { type: "array", items: { type: "integer" } });
  assert.deepEqual(codes(findings), ["SCHEMA_TYPE_CHANGED"]);
});

test("pointers are appended for nested changes", () => {
  const findings = compareSchemas(
    { type: "object", properties: { name: { type: "string" } } },
    { type: "object", properties: { name: { type: "integer" } } },
    { pointerBefore: "#/components/schemas/Pet", pointerAfter: "#/components/schemas/Pet" },
  );
  assert.equal(findings[0].pointerBefore, "#/components/schemas/Pet/properties/name/type");
});

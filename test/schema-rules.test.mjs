import test from "node:test";
import assert from "node:assert/strict";
import { createRefResolver } from "../src/ref-resolver.mjs";
import { createSchemaComparator } from "../src/schema-rules.mjs";

const SITE = "/paths/~1x/get/responses/200/content/application~1json/schema";

function runCompare(beforeRoot, afterRoot, position = "request") {
  const findings = [];
  const warnings = [];
  const baselineResolver = createRefResolver(beforeRoot, "baseline");
  const candidateResolver = createRefResolver(afterRoot, "candidate");
  const comparator = createSchemaComparator({
    baselineResolver,
    candidateResolver,
    emit: (finding) => findings.push(finding),
    warn: (code, pointer, source) => warnings.push({ code, pointer, source }),
  });
  comparator.compareAtSite({
    beforeNode: beforeRoot.components.schemas.Root,
    beforePointer: "/components/schemas/Root",
    afterNode: afterRoot.components.schemas.Root,
    afterPointer: "/components/schemas/Root",
    position,
    site: SITE,
  });
  return { findings, warnings, baselineResolver, candidateResolver };
}

const doc = (schema, extras = {}) => ({ components: { schemas: { Root: schema, ...extras } } });
const codes = (findings) => findings.map((finding) => finding.ruleCode);

test("request type narrowing is incompatible, widening is compatible", () => {
  const narrowed = runCompare(doc({ type: "integer" }), doc({ type: "string" }), "request");
  assert.deepEqual(codes(narrowed.findings), ["REQUEST_PROPERTY_TYPE_CHANGED"]);
  assert.equal(narrowed.findings[0].beforePointer, "/components/schemas/Root");
  assert.equal(narrowed.findings[0].componentRoot, "/components/schemas/Root");
  assert.equal(narrowed.findings[0].site, SITE);

  const widened = runCompare(doc({ type: "integer" }), doc({ type: ["integer", "string"] }), "request");
  assert.deepEqual(codes(widened.findings), ["REQUEST_TYPE_WIDENED"]);
});

test("response type narrowing is compatible, anything else is not", () => {
  const narrowed = runCompare(doc({ type: ["integer", "string"] }), doc({ type: "integer" }), "response");
  assert.deepEqual(codes(narrowed.findings), ["RESPONSE_TYPE_NARROWED"]);

  const changed = runCompare(doc({ type: "integer" }), doc({ type: "string" }), "response");
  assert.deepEqual(codes(changed.findings), ["RESPONSE_PROPERTY_TYPE_CHANGED"]);
});

test("enum compatibility depends on direction", () => {
  const before = doc({ type: "string", enum: ["a", "b", "c"] });
  const afterRemoved = doc({ type: "string", enum: ["a"] });
  const afterAdded = doc({ type: "string", enum: ["a", "b", "c", "d"] });

  assert.deepEqual(codes(runCompare(before, afterRemoved, "request").findings), ["REQUEST_ENUM_VALUE_REMOVED"]);
  assert.deepEqual(codes(runCompare(before, afterAdded, "request").findings), ["REQUEST_ENUM_VALUE_ADDED"]);
  assert.deepEqual(codes(runCompare(before, afterAdded, "response").findings), ["RESPONSE_ENUM_VALUE_ADDED"]);
  assert.deepEqual(codes(runCompare(before, afterRemoved, "response").findings), ["RESPONSE_ENUM_VALUE_REMOVED"]);

  const removed = runCompare(before, afterRemoved, "request").findings[0];
  assert.match(removed.detail, /"b"/);
});

test("nullable changes are judged per position", () => {
  const before = doc({ type: "string", nullable: true });
  const after = doc({ type: "string" });
  assert.deepEqual(codes(runCompare(before, after, "request").findings), ["REQUEST_NULLABLE_REMOVED"]);
  assert.deepEqual(codes(runCompare(after, before, "response").findings), ["RESPONSE_NULLABLE_ADDED"]);
  assert.deepEqual(runCompare(after, before, "request").findings, []);
  assert.deepEqual(runCompare(before, after, "response").findings, []);
});

test("required properties and property removal", () => {
  const before = doc({ type: "object", properties: { name: { type: "string" } } });
  const after = doc({ type: "object", required: ["name"], properties: { name: { type: "string" } } });

  const request = runCompare(before, after, "request");
  assert.deepEqual(codes(request.findings), ["REQUEST_REQUIRED_PROPERTY_ADDED"]);
  assert.equal(request.findings[0].detail, "name");
  assert.equal(request.findings[0].afterPointer, "/components/schemas/Root/properties/name");

  assert.deepEqual(runCompare(before, after, "response").findings, []);

  const response = runCompare(after, before, "response");
  assert.deepEqual(codes(response.findings), ["RESPONSE_REQUIRED_PROPERTY_REMOVED"]);

  const removed = runCompare(doc({ type: "object", properties: { id: { type: "integer" } } }), doc({ type: "object", properties: {} }), "response");
  assert.deepEqual(codes(removed.findings), ["RESPONSE_PROPERTY_REMOVED"]);
  assert.deepEqual(runCompare(doc({ type: "object", properties: { id: { type: "integer" } } }), doc({ type: "object", properties: {} }), "request").findings, []);
});

test("allOf members are merged, including referenced members", () => {
  const before = doc(
    { allOf: [{ $ref: "#/components/schemas/Base" }] },
    { Base: { type: "object", properties: { id: { type: "integer" } } } },
  );
  const after = doc(
    { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", required: ["name"], properties: { name: { type: "string" } } }] },
    { Base: { type: "object", properties: { id: { type: "integer" } } } },
  );
  const { findings } = runCompare(before, after, "request");
  assert.deepEqual(codes(findings), ["REQUEST_REQUIRED_PROPERTY_ADDED"]);
  assert.equal(findings[0].detail, "name");
});

test("oneOf branch removal is incompatible for requests, addition is incompatible for responses", () => {
  const before = doc(
    { oneOf: [{ $ref: "#/components/schemas/Cat" }, { $ref: "#/components/schemas/Dog" }] },
    { Cat: { type: "object" }, Dog: { type: "object" } },
  );
  const after = doc({ oneOf: [{ $ref: "#/components/schemas/Cat" }] }, { Cat: { type: "object" } });

  assert.deepEqual(codes(runCompare(before, after, "request").findings), ["REQUEST_COMPOSITION_OPTION_REMOVED"]);
  assert.deepEqual(codes(runCompare(after, before, "response").findings), ["RESPONSE_COMPOSITION_OPTION_ADDED"]);
  assert.deepEqual(codes(runCompare(after, before, "request").findings), ["REQUEST_COMPOSITION_OPTION_ADDED"]);
  assert.deepEqual(codes(runCompare(before, after, "response").findings), ["RESPONSE_COMPOSITION_OPTION_REMOVED"]);
});

test("changes inside a shared oneOf branch are detected through matching refs", () => {
  const before = doc({ oneOf: [{ $ref: "#/components/schemas/Cat" }] }, { Cat: { type: "object", properties: { lives: { type: "integer" } } } });
  const after = doc({ oneOf: [{ $ref: "#/components/schemas/Cat" }] }, { Cat: { type: "object", properties: { lives: { type: "string" } } } });
  const { findings } = runCompare(before, after, "response");
  assert.deepEqual(codes(findings), ["RESPONSE_PROPERTY_TYPE_CHANGED"]);
  assert.equal(findings[0].beforePointer, "/components/schemas/Cat/properties/lives");
  assert.equal(findings[0].componentRoot, "/components/schemas/Cat");
});

test("circular data references terminate and still report real changes", () => {
  const shape = (nameType) =>
    doc(
      { type: "object", properties: { name: { type: nameType }, friend: { $ref: "#/components/schemas/Friend" } } },
      { Friend: { type: "object", properties: { back: { $ref: "#/components/schemas/Root" } } } },
    );
  const { findings } = runCompare(shape("string"), shape("integer"), "response");
  assert.deepEqual(codes(findings), ["RESPONSE_PROPERTY_TYPE_CHANGED"]);
  assert.equal(findings[0].beforePointer, "/components/schemas/Root/properties/name");
});

test("circular allOf composition is reported as warning and skipped", () => {
  const before = doc(
    { allOf: [{ $ref: "#/components/schemas/Loop" }], type: "object" },
    { Loop: { allOf: [{ $ref: "#/components/schemas/Root" }] } },
  );
  const after = doc({ type: "object" });
  const { warnings } = runCompare(before, after, "request");
  assert.ok(warnings.some((warning) => warning.code === "CIRCULAR_COMPOSITION"));
});

test("unresolvable nodes become warnings while sibling results continue", () => {
  const before = doc({
    type: "object",
    properties: { bad: { $ref: "#/components/schemas/Missing" }, name: { type: "string" } },
  });
  const after = doc({
    type: "object",
    properties: { bad: { $ref: "#/components/schemas/Missing" }, name: { type: "integer" } },
  });
  const { findings, baselineResolver, candidateResolver } = runCompare(before, after, "request");
  assert.deepEqual(codes(findings), ["REQUEST_PROPERTY_TYPE_CHANGED"]);
  assert.ok(baselineResolver.warnings.some((warning) => warning.code === "UNRESOLVED_REF"));
  assert.ok(candidateResolver.warnings.some((warning) => warning.code === "UNRESOLVED_REF"));
});

import test from "node:test";
import assert from "node:assert/strict";
import { propagate, analyzeOperation } from "../src/impact.mjs";
import { createResolver } from "../src/refs.mjs";

test("response schema change traces from operation to shared component", () => {
  const shared = (type) => ({
    components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
    paths: {
      "/pets": {
        get: {
          responses: {
            200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } },
          },
        },
      },
    },
  });
  const before = shared("integer");
  const after = shared("string");
  const { findings } = propagate(before, after);
  const typeChange = findings.find((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED");
  assert.ok(typeChange, "should detect the component-driven type change");
  // 完整影响链：接口操作 → 入口 → 组件字段。
  assert.equal(typeChange.impact[0].operation, "GET /pets");
  assert.equal(typeChange.impact[0].direction, "response");
  assert.equal(typeChange.impact[0].entry, "response:200:application/json");
  assert.ok(typeChange.impact.some((hop) => hop.after && hop.after.includes("Pet")));
  assert.equal(typeChange.severity, "error");
});

test("request body required property change is breaking on request side", () => {
  const doc = (required) => ({
    paths: {
      "/pets": {
        post: {
          requestBody: {
            content: { "application/json": { schema: { type: "object", properties: { name: {} }, required } } },
          },
          responses: { 201: {} },
        },
      },
    },
  });
  const { findings } = propagate(doc([]), doc(["name"]));
  const added = findings.find((f) => f.ruleCode === "SCHEMA_REQUIRED_ADDED");
  assert.ok(added);
  assert.equal(added.severity, "error");
  assert.equal(added.impact[0].direction, "request");
});

test("shared component reused by two operations impacts both", () => {
  const doc = (type) => ({
    components: { schemas: { Id: { type } } },
    paths: {
      "/a": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Id" } } } } } } },
      "/b": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Id" } } } } } } },
    },
  });
  const { findings } = propagate(doc("integer"), doc("string"));
  const ops = findings.filter((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED").map((f) => f.impact[0].operation);
  assert.deepEqual(ops.sort(), ["GET /a", "GET /b"]);
});

test("unresolved parameter schema ref surfaces as warning, not crash", () => {
  const doc = {
    paths: {
      "/x": {
        get: {
          parameters: [{ name: "q", in: "query", schema: { $ref: "#/components/schemas/Missing" } }],
          responses: { 200: {} },
        },
      },
    },
  };
  const { warnings } = analyzeOperation("/x", "get", doc.paths["/x"].get, doc.paths["/x"].get, createResolver(doc), createResolver(doc));
  assert.ok(warnings.some((w) => w.ruleCode === "REFERENCE_UNRESOLVED"));
});

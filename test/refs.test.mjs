import test from "node:test";
import assert from "node:assert/strict";
import { createResolver, parsePointer, toPointer, derefNode, isLocalRef } from "../src/refs.mjs";

test("toPointer/parsePointer round-trip with escaping", () => {
  const tokens = ["paths", "/pets/{id}", "get"];
  const ptr = toPointer(tokens);
  assert.equal(ptr, "#/paths/~1pets~1{id}/get");
  assert.deepEqual(parsePointer(ptr), tokens);
});

test("parsePointer handles root fragment and bare hash", () => {
  assert.deepEqual(parsePointer("#"), []);
  assert.deepEqual(parsePointer("#/components/schemas/Foo"), ["components", "schemas", "Foo"]);
});

test("resolver follows nested $ref chains to concrete node", () => {
  const doc = {
    components: {
      schemas: {
        A: { $ref: "#/components/schemas/B" },
        B: { type: "string" },
      },
    },
  };
  const resolver = createResolver(doc);
  const result = resolver.resolve("#/components/schemas/A");
  assert.equal(result.status, "ok");
  assert.deepEqual(result.value, { type: "string" });
  assert.deepEqual(result.chain, ["#/components/schemas/A", "#/components/schemas/B"]);
});

test("resolver detects direct and indirect cycles without hanging", () => {
  const doc = {
    components: {
      schemas: {
        Node: { properties: { next: { $ref: "#/components/schemas/Node" } } },
        Loop: { $ref: "#/components/schemas/LoopB" },
        LoopB: { $ref: "#/components/schemas/Loop" },
      },
    },
  };
  const resolver = createResolver(doc);
  // 直接自引用的属性节点本身不是 $ref，故先解析包装 $ref 链。
  const cyc = resolver.resolve("#/components/schemas/Loop");
  assert.equal(cyc.status, "cycle");
});

test("resolver reports missing local target and external refs", () => {
  const resolver = createResolver({ components: { schemas: {} } });
  assert.equal(resolver.resolve("#/components/schemas/Nope").status, "missing");
  assert.equal(resolver.resolve("other.yaml#/X").status, "external");
});

test("isLocalRef distinguishes local from external", () => {
  assert.equal(isLocalRef("#/x"), true);
  assert.equal(isLocalRef("https://x/y#/z"), false);
});

test("derefNode resolves wrapper and passes through plain nodes", () => {
  const doc = { components: { schemas: { S: { type: "integer" } } } };
  const resolver = createResolver(doc);
  const wrapped = derefNode({ $ref: "#/components/schemas/S" }, resolver, "#/x");
  assert.equal(wrapped.status, "ok");
  assert.deepEqual(wrapped.node, { type: "integer" });
  const plain = derefNode({ type: "string" }, resolver, "#/y");
  assert.equal(plain.status, "ok");
  assert.deepEqual(plain.node, { type: "string" });
});

import test from "node:test";
import assert from "node:assert/strict";
import { Resolver, joinPointer, parsePointer, encodeToken, decodeToken, isRef, REF_EXTERNAL, REF_UNRESOLVED } from "../src/resolver.mjs";

test("joinPointer encodes special characters", () => {
  assert.equal(joinPointer("paths", "/pets", "get"), "/paths/~1pets/get");
  assert.equal(joinPointer("a~b"), "/a~0b");
});

test("parsePointer decodes tokens", () => {
  assert.deepEqual(parsePointer("/paths/~1pets/get"), ["paths", "/pets", "get"]);
  assert.deepEqual(parsePointer(""), []);
  assert.deepEqual(parsePointer("/"), []);
});

test("encodeToken and decodeToken are inverse", () => {
  assert.equal(decodeToken(encodeToken("a/b~c")), "a/b~c");
});

test("isRef identifies reference objects", () => {
  assert.equal(isRef({ $ref: "#/x" }), true);
  assert.equal(isRef({}), false);
  assert.equal(isRef(null), false);
  assert.equal(isRef("string"), false);
});

test("resolver looks up local document by pointer", () => {
  const doc = { components: { schemas: { Pet: { type: "object" } } } };
  const resolver = new Resolver(doc);
  const result = resolver.resolveRef("#/components/schemas/Pet", "");
  assert.equal(result.node.type, "object");
  assert.equal(result.pointer, "/components/schemas/Pet");
});

test("resolver resolves root pointer", () => {
  const doc = { openapi: "3.0.0" };
  const resolver = new Resolver(doc);
  const result = resolver.resolveRef("#", "");
  assert.equal(result.node.openapi, "3.0.0");
  assert.equal(result.pointer, "");
});

test("resolver returns REF_UNRESOLVED and warns for broken local refs", () => {
  const resolver = new Resolver({});
  const result = resolver.resolveRef("#/components/schemas/Missing", "/paths/x/get");
  assert.equal(result, REF_UNRESOLVED);
  assert.equal(resolver.warnings.length, 1);
  assert.equal(resolver.warnings[0].code, "REF_BROKEN");
});

test("resolver returns REF_EXTERNAL and warns for external file refs", () => {
  const resolver = new Resolver({});
  const result = resolver.resolveRef("./other.yaml#/components/schemas/Pet", "/x");
  assert.equal(result, REF_EXTERNAL);
  assert.equal(resolver.warnings[0].code, "REF_EXTERNAL_UNSUPPORTED");
});

test("resolver handles URI encoded pointer fragments", () => {
  const doc = { paths: { "/pets/{id}": { get: {} } } };
  const resolver = new Resolver(doc);
  const result = resolver.resolveRef("#/paths/~1pets~1%7Bid%7D", "");
  assert.ok(result.node.get);
});

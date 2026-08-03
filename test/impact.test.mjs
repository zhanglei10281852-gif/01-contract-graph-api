import test from "node:test";
import assert from "node:assert/strict";
import { findAffectedOperations, buildUnitReverse, componentRoot } from "../src/impact.mjs";

const edges = [
  { from: "#/components/schemas/PetList/items", to: "#/components/schemas/Pet" },
  { from: "#/components/schemas/Pet/properties/owner", to: "#/components/schemas/User" },
  { from: "#/paths/~1pets/get/responses/200/content/application~1json/schema", to: "#/components/schemas/PetList" },
  { from: "#/paths/~1pets/post/requestBody/content/application~1json/schema", to: "#/components/schemas/Pet" },
  { from: "#/paths/~1users/get/responses/200/content/application~1json/schema", to: "#/components/schemas/User" },
];

test("componentRoot extracts the enclosing component", () => {
  assert.equal(componentRoot("#/components/schemas/Pet/properties/name"), "#/components/schemas/Pet");
  assert.equal(componentRoot("#/components/schemas/Pet"), "#/components/schemas/Pet");
  assert.equal(componentRoot("#/paths/~1pets/get"), null);
});

test("findAffectedOperations traces direct references and labels direction", () => {
  const affected = findAffectedOperations("#/components/schemas/Pet", edges);
  const methods = affected.map((item) => `${item.method.toUpperCase()} ${item.path}`).sort();
  assert.deepEqual(methods, ["GET /pets", "POST /pets"]);
  const get = affected.find((item) => item.method === "get");
  assert.equal(get.direction, "response");
  assert.deepEqual(get.chain, [
    "#/components/schemas/Pet",
    "#/components/schemas/PetList",
    "#/paths/~1pets/get/responses/200/content/application~1json/schema",
  ]);
  assert.deepEqual(get.chainLabels, ["schemas.Pet", "schemas.PetList", "GET /pets (response)"]);
  const post = affected.find((item) => item.method === "post");
  assert.equal(post.direction, "request");
});

test("findAffectedOperations follows transitive component references", () => {
  const affected = findAffectedOperations("#/components/schemas/User", edges);
  assert.deepEqual(affected.map((item) => `${item.method.toUpperCase()} ${item.path}`).sort(), ["GET /pets", "GET /users", "POST /pets"]);
});

test("findAffectedOperations is stable across repeated runs", () => {
  const first = findAffectedOperations("#/components/schemas/Pet", edges).map((item) => item.touchPoint);
  const second = findAffectedOperations("#/components/schemas/Pet", edges).map((item) => item.touchPoint);
  assert.deepEqual(first, second);
});

test("cycles do not stop propagation", () => {
  const cyclic = [
    { from: "#/components/schemas/Node/properties/child/items", to: "#/components/schemas/Node" },
    { from: "#/paths/~1tree/get/responses/200/content/application~1json/schema", to: "#/components/schemas/Node" },
  ];
  const affected = findAffectedOperations("#/components/schemas/Node", cyclic);
  assert.equal(affected.length, 1);
  assert.equal(affected[0].method, "get");
});

test("buildUnitReverse collapses sub-paths to component roots", () => {
  const reverse = buildUnitReverse(edges);
  assert.ok(reverse.get("#/components/schemas/Pet").has("#/components/schemas/PetList"));
  assert.ok(reverse.get("#/components/schemas/PetList").has("#/paths/~1pets/get/responses/200/content/application~1json/schema"));
});

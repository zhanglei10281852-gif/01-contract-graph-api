import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeJsonPointer,
  decodeJsonPointer,
  parseRef,
  resolveLocalPointer,
  buildRefGraph,
  indexGraph,
  listComponentPointers,
  transitiveDependencies,
  operationContextFromPointer,
} from "../src/resolver.mjs";

test("encodeJsonPointer escapes ~ and /", () => {
  assert.equal(encodeJsonPointer(["paths", "/pets", "a~b"]), "/paths/~1pets/a~0b");
});

test("decodeJsonPointer reverses encoding", () => {
  assert.deepEqual(decodeJsonPointer("/paths/~1pets/a~0b"), ["paths", "/pets", "a~b"]);
  assert.deepEqual(decodeJsonPointer(""), []);
});

test("parseRef distinguishes local and external references", () => {
  assert.equal(parseRef("#/components/schemas/Pet").kind, "local");
  assert.equal(parseRef("Pet.yaml").kind, "external");
  assert.equal(parseRef("https://x.y/spec.json").kind, "external");
  assert.equal(parseRef("bad").kind, "external");
});

test("resolveLocalPointer walks a document", () => {
  const spec = { components: { schemas: { Pet: { type: "object" } } } };
  const result = resolveLocalPointer(spec, "/components/schemas/Pet");
  assert.equal(result.found, true);
  assert.deepEqual(result.node, { type: "object" });
  assert.equal(resolveLocalPointer(spec, "/components/schemas/Missing").found, false);
});

test("buildRefGraph collects local edges and warnings for external refs", () => {
  const spec = {
    components: {
      schemas: {
        Pet: { type: "object", properties: { tags: { items: { $ref: "#/components/schemas/Tag" } } } },
        Tag: { type: "string" },
      },
    },
    paths: {
      "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } },
    },
  };
  const graph = buildRefGraph(spec);
  const targets = graph.edges.map((edge) => edge.to).sort();
  assert.ok(targets.includes("#/components/schemas/Pet"));
  assert.ok(targets.includes("#/components/schemas/Tag"));
  assert.equal(graph.warnings.length, 0);
});

test("buildRefGraph records external and unresolved references as warnings", () => {
  const spec = {
    paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "https://example.com/s.json" } } } } } } } },
  };
  const graph = buildRefGraph(spec);
  assert.equal(graph.warnings.length, 1);
  assert.equal(graph.warnings[0].code, "EXTERNAL_REFERENCE_IGNORED");

  const broken = { paths: { "/x": { get: { parameters: [{ $ref: "#/components/parameters/Missing" }] } } } };
  const graph2 = buildRefGraph(broken);
  assert.equal(graph2.warnings[0].code, "UNRESOLVED_LOCAL_REFERENCE");
});

test("buildRefGraph does not infinite-loop on circular object references", () => {
  const node = { type: "object", properties: {} };
  node.properties.child = { $ref: "#/components/schemas/Node" };
  const spec = { components: { schemas: { Node: node } } };
  const graph = buildRefGraph(spec);
  assert.ok(graph.edges.some((edge) => edge.to === "#/components/schemas/Node"));
});

test("buildRefGraph records a $ref edge at every location even when the same node object is reused", () => {
  const shared = { $ref: "#/components/schemas/Pet" };
  const spec = {
    components: { schemas: { Pet: { type: "object" } } },
    paths: {
      "/pets": { get: { responses: { 200: { content: { "application/json": { schema: shared } } } } } },
      "/owners/{ownerId}/pets": { get: { responses: { 200: { content: { "application/json": { schema: shared } } } } } },
    },
  };
  const graph = buildRefGraph(spec);
  const petEdges = graph.edges.filter((edge) => edge.to === "#/components/schemas/Pet");
  assert.equal(petEdges.length, 2);
  assert.ok(petEdges.some((edge) => edge.from.startsWith("#/paths/~1pets/")));
  assert.ok(petEdges.some((edge) => edge.from.includes("~1owners~1{ownerId}~1pets")));
});

test("indexGraph produces forward and reverse adjacency", () => {
  const { forward, reverse } = indexGraph([
    { from: "#/a", to: "#/b" },
    { from: "#/a", to: "#/c" },
  ]);
  assert.deepEqual([...forward.get("#/a")].sort(), ["#/b", "#/c"]);
  assert.deepEqual([...reverse.get("#/b")], ["#/a"]);
});

test("transitiveDependencies follows forward edges without revisiting", () => {
  const { forward } = indexGraph([
    { from: "#/components/schemas/A", to: "#/components/schemas/B" },
    { from: "#/components/schemas/B", to: "#/components/schemas/C" },
    { from: "#/components/schemas/C", to: "#/components/schemas/A" },
  ]);
  const deps = transitiveDependencies(forward, ["#/components/schemas/A"]);
  assert.deepEqual([...deps].sort(), ["#/components/schemas/B", "#/components/schemas/C"]);
});

test("listComponentPointers enumerates every component in stable order", () => {
  const spec = { components: { schemas: { B: {}, A: {} }, parameters: { X: {} } } };
  assert.deepEqual(listComponentPointers(spec), [
    "#/components/parameters/X",
    "#/components/schemas/A",
    "#/components/schemas/B",
  ]);
});

test("operationContextFromPointer classifies request and response directions", () => {
  const request = operationContextFromPointer("#/paths/~1pets/post/requestBody/content/application~1json/schema");
  assert.equal(request.method, "post");
  assert.equal(request.direction, "request");
  const response = operationContextFromPointer("#/paths/~1pets/get/responses/200/content/application~1json/schema");
  assert.equal(response.direction, "response");
  assert.equal(operationContextFromPointer("#/components/schemas/Pet"), null);
});

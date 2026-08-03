import test from "node:test";
import assert from "node:assert/strict";
import { buildReferenceIndex, componentRootOf, impactChain } from "../src/impact.mjs";

const spec = {
  components: {
    schemas: {
      Pet: { type: "object", properties: { detail: { $ref: "#/components/schemas/Detail" } } },
      Detail: { type: "object" },
    },
  },
  paths: {
    "/b": { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } },
    "/a": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } },
  },
};

test("indexes local references in deterministic order", () => {
  const index = buildReferenceIndex(spec);
  assert.deepEqual(index.referrers.get("/components/schemas/Pet"), [
    "/paths/~1a/get/responses/200/content/application~1json/schema",
    "/paths/~1b/post/requestBody/content/application~1json/schema",
  ]);
  assert.deepEqual(index.referrers.get("/components/schemas/Detail"), ["/components/schemas/Pet/properties/detail"]);
});

test("locates component roots", () => {
  assert.equal(componentRootOf("/components/schemas/Pet/properties/id"), "/components/schemas/Pet");
  assert.equal(componentRootOf("/components/schemas/Pet"), "/components/schemas/Pet");
  assert.equal(componentRootOf("/paths/~1a/get"), null);
});

test("builds impact chain from component to operation site", () => {
  const index = buildReferenceIndex(spec);
  const site = "/paths/~1b/post/requestBody/content/application~1json/schema";
  assert.deepEqual(impactChain(index, "/components/schemas/Pet", site), ["/components/schemas/Pet", site]);
  assert.deepEqual(impactChain(index, "/components/schemas/Detail", site), [
    "/components/schemas/Detail",
    "/components/schemas/Pet",
    site,
  ]);
});

test("falls back to endpoints when no path exists", () => {
  const index = buildReferenceIndex({ components: { schemas: { Lonely: { type: "object" } } }, paths: {} });
  const site = "/paths/~1x/get/responses/200/content/application~1json/schema";
  assert.deepEqual(impactChain(index, "/components/schemas/Lonely", site), ["/components/schemas/Lonely", site]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createRefResolver, escapeSegment, joinPointer, parsePointer, resolvePointer, unescapeSegment } from "../src/ref-resolver.mjs";

test("escapes and unescapes JSON Pointer segments", () => {
  assert.equal(escapeSegment("a/b~c"), "a~1b~0c");
  assert.equal(unescapeSegment("a~1b~0c"), "a/b~c");
  assert.equal(joinPointer("paths", "/pets/{id}"), "/paths/~1pets~1{id}");
});

test("parses and resolves local pointers", () => {
  const document = { components: { schemas: { Pet: { type: "object" } } } };
  assert.deepEqual(parsePointer("#/components/schemas/Pet"), ["components", "schemas", "Pet"]);
  assert.equal(resolvePointer(document, "#/components/schemas/Pet").value.type, "object");
  assert.equal(resolvePointer(document, "#/components/schemas/Missing").found, false);
  assert.equal(resolvePointer(document, "#not-a-pointer").found, false);
});

test("follows reference chains and keeps unresolved or external references as warnings", () => {
  const document = {
    components: {
      schemas: {
        Alias: { $ref: "#/components/schemas/Pet" },
        Pet: { type: "object" },
        Broken: { $ref: "#/components/schemas/Missing" },
        External: { $ref: "https://example.com/Pet.json" },
      },
    },
  };
  const resolver = createRefResolver(document, "baseline");

  const resolved = resolver.dereference(document.components.schemas.Alias, "/components/schemas/Alias");
  assert.equal(resolved.ok, true);
  assert.equal(resolved.pointer, "/components/schemas/Pet");
  assert.equal(resolved.node.type, "object");

  assert.equal(resolver.dereference(document.components.schemas.Broken, "/components/schemas/Broken").ok, false);
  assert.equal(resolver.dereference(document.components.schemas.External, "/components/schemas/External").ok, false);

  assert.deepEqual(
    resolver.warnings.map((warning) => warning.code).sort(),
    ["EXTERNAL_REF", "UNRESOLVED_REF"],
  );
  assert.ok(resolver.warnings.every((warning) => warning.source === "baseline"));
});

test("terminates on pure reference cycles", () => {
  const document = {
    components: {
      schemas: {
        A: { $ref: "#/components/schemas/B" },
        B: { $ref: "#/components/schemas/A" },
      },
    },
  };
  const resolver = createRefResolver(document, "candidate");
  const result = resolver.dereference(document.components.schemas.A, "/components/schemas/A");
  assert.equal(result.ok, false);
  assert.equal(result.circular, true);
});

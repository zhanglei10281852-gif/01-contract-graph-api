import test from "node:test";
import assert from "node:assert/strict";
import { diffSpecifications } from "../src/diff.mjs";

test("reports removed operations and required parameters in stable order", () => {
  const baseline = { paths: { "/pets": { get: { parameters: [], responses: { 200: {} } }, post: { responses: { 201: {} } } } } };
  const candidate = { paths: { "/pets": { get: { parameters: [{ in: "query", name: "tenant", required: true }], responses: { 200: {} } } } } };
  const result = diffSpecifications(baseline, candidate);
  assert.deepEqual(result.breaking.map((item) => item.ruleCode), ["REQUIRED_PARAMETER_ADDED", "OPERATION_REMOVED"]);
  assert.equal(result.stats.breaking, 2);
});

test("does not mutate source documents", () => {
  const baseline = { paths: {} };
  const candidate = { paths: { "/new": { get: { responses: { 200: {} } } } } };
  const copy = structuredClone(candidate);
  diffSpecifications(baseline, candidate);
  assert.deepEqual(candidate, copy);
});

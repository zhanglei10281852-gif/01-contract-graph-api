import test from "node:test";
import assert from "node:assert/strict";
import { ImpactTrace, sortIssues, sortWarnings } from "../src/impact.mjs";

function newTrace() {
  return new ImpactTrace({ pointer: "/paths/~1pets/get", label: "GET /pets", method: "get", path: "/pets" });
}

test("ImpactTrace records issue with rule code and impact chain", () => {
  const trace = newTrace();
  trace.enterComponent("/components/schemas/Pet", "/components/schemas/Pet", () => {
    trace.report("SCHEMA_TYPE_CHANGED", { beforePointer: "/components/schemas/Pet", afterPointer: "/components/schemas/Pet", detail: {} });
  });
  assert.equal(trace.issues.length, 1);
  const issue = trace.issues[0];
  assert.equal(issue.ruleCode, "SCHEMA_TYPE_CHANGED");
  assert.equal(issue.severity, "error");
  assert.ok(issue.impact.some((entry) => entry.ref.includes("/components/schemas/Pet")));
  assert.match(issue.impact[0].ref, /GET \/pets/);
});

test("ImpactTrace dedupes identical issues", () => {
  const trace = newTrace();
  trace.report("PATH_REMOVED", { beforePointer: "/x", afterPointer: null, detail: "x" });
  trace.report("PATH_REMOVED", { beforePointer: "/x", afterPointer: null, detail: "x" });
  assert.equal(trace.issues.length, 1);
});

test("ImpactTrace keeps distinct issues along different chains", () => {
  const trace = newTrace();
  trace.enterComponent("/components/schemas/A", "/components/schemas/A", () => {
    trace.report("SCHEMA_TYPE_CHANGED", { beforePointer: "/components/schemas/A", afterPointer: "/components/schemas/A", detail: {} });
  });
  trace.enterComponent("/components/schemas/B", "/components/schemas/B", () => {
    trace.report("SCHEMA_TYPE_CHANGED", { beforePointer: "/components/schemas/B", afterPointer: "/components/schemas/B", detail: {} });
  });
  assert.equal(trace.issues.length, 2);
});

test("sortIssues orders by severity, pointer, ruleCode", () => {
  const issues = [
    { ruleCode: "PATH_ADDED", severity: "info", pointer: "/z", beforePointer: null, afterPointer: "/z", detail: null },
    { ruleCode: "PATH_REMOVED", severity: "error", pointer: "/a", beforePointer: "/a", afterPointer: null, detail: null },
    { ruleCode: "ANOTHER_ERROR", severity: "error", pointer: "/a", beforePointer: "/a", afterPointer: null, detail: null },
  ];
  const sorted = sortIssues(issues);
  assert.deepEqual(sorted.map((i) => i.ruleCode), ["ANOTHER_ERROR", "PATH_REMOVED", "PATH_ADDED"]);
});

test("sortWarnings provides stable order", () => {
  const warnings = [
    { code: "B", pointer: "/b", spec: "candidate", detail: null },
    { code: "A", pointer: "/a", spec: "baseline", detail: null },
    { code: "A", pointer: "/a", spec: "candidate", detail: null },
  ];
  const sorted = sortWarnings(warnings);
  assert.deepEqual(sorted, [warnings[1], warnings[2], warnings[0]]);
});

test("withChain restores previous chain after callback", () => {
  const trace = newTrace();
  trace.withChain([{ kind: "test", ref: "x" }], () => {
    trace.report("PATH_ADDED", { beforePointer: null, afterPointer: "/x", detail: null });
  });
  assert.equal(trace.chain.length, 0);
});

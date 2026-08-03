import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.mjs";

function startServer() {
  const app = createApp();
  return new Promise((resolve) => {
    app.listen(0, "127.0.0.1", () => {
      const address = app.address();
      resolve({ app, port: address.port });
    });
  });
}

function request(port, method, path, body) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("GET /health returns service status", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "GET", "/health");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "ok");
  } finally {
    app.close();
  }
});

test("POST /api/diff returns the stable four-field envelope", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff", {
      baseline: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
      candidate: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
    assert.deepEqual(body.stats, { breaking: 0, nonBreaking: 0, warnings: 0 });
  } finally {
    app.close();
  }
});

test("POST /api/diff traces component changes to operations", async () => {
  const { app, port } = await startServer();
  try {
    const baseline = {
      components: { schemas: { Pet: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } } },
      paths: { "/pets": { post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } }, responses: { 201: {} } } } },
    };
    const candidate = structuredClone(baseline);
    candidate.components.schemas.Pet.properties.id.type = "string";
    const response = await request(port, "POST", "/api/diff", { baseline, candidate });
    assert.equal(response.status, 200);
    const body = await response.json();
    const typeChange = body.breaking.find((item) => item.ruleCode === "SCHEMA_TYPE_CHANGED");
    assert.ok(typeChange);
    assert.equal(typeChange.ruleNumber, "R100");
    assert.equal(typeChange.operation.path, "/pets");
    assert.equal(typeChange.operation.method, "post");
    assert.ok(typeChange.impactChain.includes("schemas.Pet"));
    assert.ok(body.stats.breaking >= 1);
  } finally {
    app.close();
  }
});

test("POST /api/diff surfaces reference warnings without aborting", async () => {
  const { app, port } = await startServer();
  try {
    const baseline = {
      components: { schemas: { Pet: { type: "object", properties: { id: { type: "integer" } } } } },
      paths: { "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "https://example.com/x.json" } } } } } } } },
    };
    const candidate = structuredClone(baseline);
    candidate.components.schemas.Pet.properties.id.type = "string";
    const response = await request(port, "POST", "/api/diff", { baseline, candidate });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.warnings.some((item) => item.ruleCode === "EXTERNAL_REFERENCE_IGNORED"));
    assert.ok(body.breaking.some((item) => item.ruleCode === "SCHEMA_TYPE_CHANGED"));
  } finally {
    app.close();
  }
});

test("POST /api/diff rejects missing documents", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff", { baseline: { paths: {} } });
    assert.equal(response.status, 422);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch returns per-group results in request order with a summary", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        {
          id: "removed-path",
          baseline: { paths: { "/old": { get: { responses: { 200: {} } } } } },
          candidate: { paths: {} },
        },
        { id: "identical", baseline: { paths: {} }, candidate: { paths: {} } },
        {
          id: "added-path",
          baseline: { paths: {} },
          candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } },
        },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map((group) => group.id), ["removed-path", "identical", "added-path"]);
    assert.ok(body.results.every((group) => group.status === "success"));
    assert.equal(body.summary.total, 3);
    assert.equal(body.summary.succeeded, 3);
    assert.equal(body.summary.failed, 0);
    assert.ok(body.summary.breaking >= 1);
    assert.ok(body.summary.nonBreaking >= 1);
    for (const group of body.results) {
      assert.deepEqual(Object.keys(group).sort(), ["breaking", "id", "nonBreaking", "stats", "status", "warnings"]);
    }
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch isolates failures to individual groups", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "good", baseline: { paths: {} }, candidate: { paths: {} } },
        { id: "bad", baseline: { paths: {} } },
        { id: "also-good", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.summary.succeeded, 2);
    assert.equal(body.summary.failed, 1);
    assert.equal(body.results[0].status, "success");
    assert.equal(body.results[1].status, "error");
    assert.equal(body.results[1].id, "bad");
    assert.ok(typeof body.results[1].error === "string");
    assert.equal(body.results[2].status, "success");
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch retains warnings for unresolvable references while still returning results", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        {
          id: "with-warning",
          baseline: {
            paths: {
              "/pets": {
                get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } } } } },
              },
            },
          },
          candidate: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
        },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const group = body.results[0];
    assert.equal(group.status, "success");
    assert.ok(group.warnings.some((warning) => warning.ruleCode === "UNRESOLVED_LOCAL_REFERENCE"));
    assert.ok(group.stats.warnings >= 1);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch returns 422 when jobs is missing or not an array", async () => {
  const { app, port } = await startServer();
  try {
    const missing = await request(port, "POST", "/api/diff/batch", {});
    assert.equal(missing.status, 422);
    const wrongType = await request(port, "POST", "/api/diff/batch", { jobs: {} });
    assert.equal(wrongType.status, 422);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch is stable across repeated calls", async () => {
  const { app, port } = await startServer();
  try {
    const payload = {
      jobs: [
        { id: "a", baseline: { paths: { "/x": { get: { responses: { 200: {} } } } } }, candidate: { paths: {} } },
        { id: "b", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    };
    const first = await (await request(port, "POST", "/api/diff/batch", payload)).json();
    const second = await (await request(port, "POST", "/api/diff/batch", payload)).json();
    assert.deepEqual(first, second);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch supports baselineFrom reuse matching direct baseline", async () => {
  const { app, port } = await startServer();
  try {
    const baseline = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
    const candidate = { paths: {} };
    const direct = await (await request(port, "POST", "/api/diff/batch", {
      jobs: [{ id: "direct", baseline, candidate }],
    })).json();
    const reused = await (await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "base", baseline, candidate: { paths: {} } },
        { id: "reused", baselineFrom: "base", candidate },
      ],
    })).json();
    const directGroup = direct.results[0];
    const reusedGroup = reused.results.find((g) => g.id === "reused");
    assert.equal(reusedGroup.status, "success");
    assert.deepEqual(reusedGroup.breaking, directGroup.breaking);
    assert.deepEqual(reusedGroup.stats, directGroup.stats);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch resolves forward baselineFrom references", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "forward", baselineFrom: "later", candidate: { paths: {} } },
        { id: "later", baseline: { paths: { "/x": { get: { responses: { 200: {} } } } } }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results[0].status, "success");
    assert.equal(body.results[0].id, "forward");
    assert.ok(body.results[0].breaking.some((i) => i.ruleCode === "PATH_REMOVED"));
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch returns structured errors for baseline conflicts and missing refs", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "conflict", baseline: { paths: {} }, baselineFrom: "other", candidate: { paths: {} } },
        { id: "missing-ref", baselineFrom: "ghost", candidate: { paths: {} } },
        { id: "ok", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results[0].errorCode, "BASELINE_CONFLICT");
    assert.equal(body.results[1].errorCode, "BASELINE_REF_NOT_FOUND");
    assert.equal(body.results[2].status, "success");
    assert.equal(body.summary.failed, 2);
    assert.equal(body.summary.succeeded, 1);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch reports circular baseline references without blocking others", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "a", baselineFrom: "b", candidate: { paths: {} } },
        { id: "b", baselineFrom: "a", candidate: { paths: {} } },
        { id: "independent", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.results.some((g) => g.errorCode === "BASELINE_CIRCULAR"));
    assert.equal(body.results[2].status, "success");
    assert.equal(body.summary.succeeded, 1);
    assert.equal(body.summary.failed, 2);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch propagates target failure to dependents but not to unrelated items", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      jobs: [
        { id: "broken", candidate: { paths: {} } },
        { id: "dependent", baselineFrom: "broken", candidate: { paths: {} } },
        { id: "fine", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results[0].errorCode, "BASELINE_MISSING");
    assert.equal(body.results[1].errorCode, "BASELINE_REF_FAILED");
    assert.equal(body.results[2].status, "success");
  } finally {
    app.close();
  }
});

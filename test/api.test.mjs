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

test("POST /api/diff/batch analyzes multiple groups and aggregates a summary", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        {
          id: "g1",
          baseline: { paths: { "/a": { get: { responses: { 200: {} } } } } },
          candidate: {
            paths: {
              "/a": { get: { responses: { 200: {} } } },
              "/b": { get: { responses: { 200: {} } } },
            },
          },
        },
        {
          id: "g2",
          baseline: { paths: { "/pets": { get: { responses: { 200: {} } }, post: { responses: { 201: {} } } } } },
          candidate: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
        },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map((item) => item.id), ["g1", "g2"]);
    assert.ok(body.results.every((item) => item.status === "success"));
    assert.equal(body.summary.total, 2);
    assert.equal(body.summary.succeeded, 2);
    assert.equal(body.summary.failed, 0);
    assert.equal(body.summary.breaking, 1);
    assert.ok(body.results[0].result.nonBreaking.length >= 1);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch isolates an invalid group and keeps response order", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        {
          id: "ok",
          baseline: { paths: {} },
          candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } },
        },
        { id: "bad", baseline: { paths: {} } },
        {
          id: "also-ok",
          baseline: { paths: { "/x": { get: { responses: { 200: {} } } } } },
          candidate: { paths: { "/x": { get: { responses: { 200: {} } } } } },
        },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map((item) => item.id), ["ok", "bad", "also-ok"]);
    assert.equal(body.results[0].status, "success");
    assert.equal(body.results[1].status, "error");
    assert.equal(body.results[1].error.code, "CANDIDATE_MISSING");
    assert.equal(body.results[2].status, "success");
    assert.equal(body.summary.succeeded, 2);
    assert.equal(body.summary.failed, 1);
    assert.deepEqual(body.results[1].result.stats, { breaking: 0, nonBreaking: 0, warnings: 0 });
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch reuses a baseline via baselineFrom and matches the direct-baseline result", async () => {
  const { app, port } = await startServer();
  try {
    const baseline = { paths: { "/pets": { get: { responses: { 200: {} } }, post: { responses: { 201: {} } } } } };
    const candidate = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        { id: "direct", baseline, candidate },
        { id: "reused", baselineFrom: "direct", candidate },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map((r) => r.id), ["direct", "reused"]);
    assert.equal(body.results[0].status, "success");
    assert.equal(body.results[1].status, "success");
    assert.deepEqual(body.results[1].result, body.results[0].result);
    assert.equal(body.summary.failed, 0);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch supports multi-level and forward baselineFrom references", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        { id: "leaf", baselineFrom: "mid", candidate: { paths: {} } },
        { id: "mid", baselineFrom: "root", candidate: { paths: {} } },
        { id: "root", baseline: { paths: { "/x": { get: { responses: { 200: {} } } } } }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.results.every((r) => r.status === "success"));
    assert.deepEqual(body.results.map((r) => r.id), ["leaf", "mid", "root"]);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch reports a baselineFrom cycle and isolates dependents", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        { id: "a", baselineFrom: "b", candidate: { paths: {} } },
        { id: "b", baselineFrom: "a", candidate: { paths: {} } },
        { id: "c", baselineFrom: "b", candidate: { paths: {} } },
        { id: "ok", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results[0].error.code, "BASELINE_REFERENCE_CYCLE");
    assert.equal(body.results[1].error.code, "BASELINE_REFERENCE_CYCLE");
    assert.equal(body.results[2].error.code, "BASELINE_DEPENDENCY_FAILED");
    assert.equal(body.results[2].error.detail.reason, "BASELINE_REFERENCE_CYCLE");
    assert.equal(body.results[3].status, "success");
    assert.equal(body.summary.failed, 3);
    assert.equal(body.summary.succeeded, 1);
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch rejects a missing baselineFrom target and baseline conflicts", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", {
      items: [
        { id: "ghost", baselineFrom: "nope", candidate: { paths: {} } },
        { id: "conflict", baseline: { paths: {} }, baselineFrom: "ghost", candidate: { paths: {} } },
      ],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.results[0].error.code, "BASELINE_REFERENCE_NOT_FOUND");
    assert.equal(body.results[1].error.code, "BASELINE_CONFLICT");
  } finally {
    app.close();
  }
});

test("POST /api/diff/batch rejects a missing items array", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff/batch", { groups: [] });
    assert.equal(response.status, 422);
  } finally {
    app.close();
  }
});

test("POST /api/diff remains unchanged and does not collide with the batch route", async () => {
  const { app, port } = await startServer();
  try {
    const response = await request(port, "POST", "/api/diff", {
      baseline: { paths: {} },
      candidate: { paths: {} },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
  } finally {
    app.close();
  }
});

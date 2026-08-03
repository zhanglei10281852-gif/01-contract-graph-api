import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.mjs";

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

async function request(server, method, path, body) {
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

test("GET /health returns ok", async () => {
  const server = await listen(createApp());
  try {
    const res = await request(server, "GET", "/health");
    assert.equal(res.status, 200);
    assert.equal(res.json.status, "ok");
  } finally {
    server.close();
  }
});

test("POST /api/diff returns contract shape and detects component breakage", async () => {
  const server = await listen(createApp());
  try {
    const doc = (type) => ({
      components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
      paths: { "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } } },
    });
    const res = await request(server, "POST", "/api/diff", { baseline: doc("integer"), candidate: doc("string") });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
    assert.ok(res.json.breaking.some((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED"));
    assert.equal(res.json.breaking[0].impact[0].operation, "GET /pets");
  } finally {
    server.close();
  }
});

test("POST /api/diff rejects missing documents with 422", async () => {
  const server = await listen(createApp());
  try {
    const res = await request(server, "POST", "/api/diff", { baseline: { paths: {} } });
    assert.equal(res.status, 422);
  } finally {
    server.close();
  }
});

test("POST /api/diff/batch returns ordered results, ids and summary with partial failure", async () => {
  const server = await listen(createApp());
  try {
    const doc = (type) => ({
      components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
      paths: { "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } } },
    });
    const items = [
      { id: "grp-a", baseline: doc("integer"), candidate: doc("string") },
      { id: "grp-bad", baseline: { paths: {} } },
      { baseline: { paths: {} }, candidate: { paths: {} } },
    ];
    const res = await request(server, "POST", "/api/diff/batch", { items });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.results.map((r) => r.id), ["grp-a", "grp-bad", "item-2"]);
    assert.deepEqual(res.json.results.map((r) => r.status), ["ok", "failed", "ok"]);
    assert.ok(res.json.results[0].result.breaking.some((f) => f.ruleCode === "SCHEMA_TYPE_CHANGED"));
    assert.equal(res.json.summary.total, 3);
    assert.equal(res.json.summary.succeeded, 2);
    assert.equal(res.json.summary.failed, 1);
  } finally {
    server.close();
  }
});

test("POST /api/diff/batch rejects non-array items with 422", async () => {
  const server = await listen(createApp());
  try {
    const res = await request(server, "POST", "/api/diff/batch", { items: "nope" });
    assert.equal(res.status, 422);
  } finally {
    server.close();
  }
});

test("POST /api/diff still works unchanged alongside batch route", async () => {
  const server = await listen(createApp());
  try {
    const res = await request(server, "POST", "/api/diff", { baseline: { paths: {} }, candidate: { paths: {} } });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.json).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
  } finally {
    server.close();
  }
});

test("POST /api/diff/batch supports baselineFrom reuse with isolated dependency errors", async () => {
  const server = await listen(createApp());
  try {
    const doc = (type) => ({
      components: { schemas: { Pet: { type: "object", properties: { id: { type } } } } },
      paths: { "/pets": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } } } } } },
    });
    const items = [
      { id: "base", baseline: doc("integer"), candidate: doc("integer") },
      { id: "reuse", baselineFrom: "base", candidate: doc("string") },
      { id: "cyc1", baselineFrom: "cyc2", candidate: doc("string") },
      { id: "cyc2", baselineFrom: "cyc1", candidate: doc("string") },
    ];
    const res = await request(server, "POST", "/api/diff/batch", { items });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.results.map((r) => r.id), ["base", "reuse", "cyc1", "cyc2"]);
    assert.deepEqual(res.json.results.map((r) => r.status), ["ok", "ok", "failed", "failed"]);
    // 复用组与直接传入基准的单组结果逐字一致。
    const single = await request(server, "POST", "/api/diff", { baseline: doc("integer"), candidate: doc("string") });
    assert.deepEqual(res.json.results[1].result, single.json);
    assert.equal(res.json.results[2].errorCode, "BASELINE_CYCLE");
    assert.equal(res.json.summary.succeeded, 2);
    assert.equal(res.json.summary.failed, 2);
  } finally {
    server.close();
  }
});

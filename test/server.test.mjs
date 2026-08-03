import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../src/server.mjs";

async function startServer() {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, port: address.port };
}

async function request(port, path, body, method = "POST") {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

test("POST /api/diff still returns the original top-level contract", async () => {
  const { server, port } = await startServer();
  try {
    const baseline = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
    const candidate = { paths: { "/pets": { get: { responses: { 200: {} } } } } };
    const { status, body } = await request(port, "/api/diff", { baseline, candidate });
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
    assert.deepEqual(body.stats, { breaking: 0, nonBreaking: 0, warnings: 0 });
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff rejects missing baseline/candidate with 422", async () => {
  const { server, port } = await startServer();
  try {
    const { status, body } = await request(port, "/api/diff", { baseline: { paths: {} } });
    assert.equal(status, 422);
    assert.match(body.error, /基准文档和候选文档/);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff/batch returns per-item results in request order with summary", async () => {
  const { server, port } = await startServer();
  try {
    const payload = {
      items: [
        {
          id: "first",
          baseline: { paths: { "/pets": { get: { responses: { 200: {} } }, post: { responses: { 201: {} } } } } },
          candidate: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
        },
        {
          id: "second",
          baseline: { paths: {} },
          candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } },
        },
      ],
    };

    const { status, body } = await request(port, "/api/diff/batch", payload);
    assert.equal(status, 200);
    assert.ok(Array.isArray(body.results));
    assert.deepEqual(
      body.results.map((item) => item.id),
      ["first", "second"],
    );
    assert.equal(body.results[0].status, "succeeded");
    assert.equal(body.results[1].status, "succeeded");
    assert.deepEqual(body.summary, {
      total: 2,
      succeeded: 2,
      failed: 0,
      totals: { breaking: 1, nonBreaking: 1, warnings: 0 },
    });

    for (const result of body.results) {
      assert.deepEqual(Object.keys(result).filter((key) => ["breaking", "nonBreaking", "warnings", "stats"].includes(key)).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
    }
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff/batch isolates a malformed group while completing others", async () => {
  const { server, port } = await startServer();
  try {
    const payload = {
      items: [
        { id: "ok", baseline: { paths: {} }, candidate: { paths: {} } },
        { id: "broken", baseline: { paths: {} } },
        "not-an-object",
      ],
    };
    const { status, body } = await request(port, "/api/diff/batch", payload);
    assert.equal(status, 200);
    assert.equal(body.summary.total, 3);
    assert.equal(body.summary.succeeded, 1);
    assert.equal(body.summary.failed, 2);
    assert.deepEqual(
      body.results.map((item) => [item.id, item.status]),
      [["ok", "succeeded"], ["broken", "failed"], ["2", "failed"]],
    );
    assert.ok(body.results[1].error);
    assert.ok(body.results[2].error);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff/batch supports baselineFrom reuse including forward references", async () => {
  const { server, port } = await startServer();
  try {
    const payload = {
      items: [
        {
          id: "reuse-1",
          baselineFrom: "shared",
          candidate: { paths: { "/pets": { get: { responses: { 200: {} } } } } },
        },
        {
          id: "reuse-2",
          baselineFrom: "reuse-1",
          candidate: { paths: {} },
        },
        {
          id: "shared",
          baseline: {
            paths: {
              "/pets": {
                get: { responses: { 200: {} } },
                post: { responses: { 201: {} } },
              },
            },
          },
          candidate: {
            paths: {
              "/pets": {
                get: { responses: { 200: {} } },
                post: { responses: { 201: {} } },
              },
            },
          },
        },
      ],
    };

    const { status, body } = await request(port, "/api/diff/batch", payload);
    assert.equal(status, 200);
    assert.equal(body.summary.failed, 0);
    assert.equal(body.summary.succeeded, 3);
    assert.deepEqual(
      body.results.map((item) => item.id),
      ["reuse-1", "reuse-2", "shared"],
    );
    const reuse1 = body.results[0];
    assert.equal(reuse1.baselineFrom, "shared");
    assert.ok(reuse1.breaking.some((issue) => issue.ruleCode === "OPERATION_REMOVED"));
    const reuse2 = body.results[1];
    assert.equal(reuse2.baselineFrom, "reuse-1");
    assert.ok(reuse2.breaking.some((issue) => issue.ruleCode === "PATH_REMOVED"));
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff/batch returns structured errors for cycles and conflicts without blocking others", async () => {
  const { server, port } = await startServer();
  try {
    const payload = {
      items: [
        { id: "a", baselineFrom: "b", candidate: { paths: {} } },
        { id: "b", baselineFrom: "a", candidate: { paths: {} } },
        { id: "conflict", baseline: { paths: {} }, baselineFrom: "a", candidate: { paths: {} } },
        { id: "missing-target", baselineFrom: "ghost", candidate: { paths: {} } },
        { id: "healthy", baseline: { paths: {} }, candidate: { paths: {} } },
      ],
    };
    const { status, body } = await request(port, "/api/diff/batch", payload);
    assert.equal(status, 200);
    const byId = Object.fromEntries(body.results.map((item) => [item.id, item]));
    assert.equal(byId.a.errorCode, "BASELINE_FROM_CYCLE");
    assert.equal(byId.b.errorCode, "BASELINE_FROM_CYCLE");
    assert.equal(byId.conflict.errorCode, "BASELINE_CONFLICT");
    assert.equal(byId["missing-target"].errorCode, "BASELINE_FROM_NOT_FOUND");
    assert.equal(byId.healthy.status, "succeeded");
    assert.equal(body.summary.succeeded, 1);
    assert.equal(body.summary.failed, 4);
    assert.equal(typeof body.results[0].error, "string");
    assert.ok(body.results[0].detail);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("POST /api/diff/batch returns 422 when items is missing", async () => {
  const { server, port } = await startServer();
  try {
    const { status, body } = await request(port, "/api/diff/batch", {});
    assert.equal(status, 422);
    assert.match(body.error, /items/);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("GET /health remains available", async () => {
  const { server, port } = await startServer();
  try {
    const { status, body } = await request(port, "/health", undefined, "GET");
    assert.equal(status, 200);
    assert.equal(body.status, "ok");
  } finally {
    server.close();
    await once(server, "close");
  }
});

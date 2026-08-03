import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.mjs";

async function withServer(run) {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const baseline = {
  components: { schemas: { PetStatus: { type: "string", enum: ["available", "pending"] } } },
  paths: {
    "/pets": {
      get: {
        responses: { 200: { content: { "application/json": { schema: { $ref: "#/components/schemas/PetStatus" } } } } },
      },
    },
  },
};
const candidate = structuredClone(baseline);
candidate.components.schemas.PetStatus.enum = ["available", "pending", "sold"];

test("GET /health responds ok", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok", service: "contract-graph-api" });
  });
});

test("POST /api/diff keeps the top-level contract and reports reference-aware findings", async () => {
  await withServer(async (port) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseline, candidate }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();

    assert.deepEqual(Object.keys(body).sort(), ["breaking", "nonBreaking", "stats", "warnings"]);
    assert.deepEqual(body.breaking.map((item) => item.ruleCode), ["RESPONSE_ENUM_VALUE_ADDED"]);

    const finding = body.breaking[0];
    assert.equal(finding.severity, "error");
    assert.equal(finding.pointer, "/paths/~1pets/get/responses/200/content/application~1json/schema");
    assert.equal(finding.beforePointer, "/components/schemas/PetStatus");
    assert.equal(finding.afterPointer, "/components/schemas/PetStatus");
    assert.deepEqual(finding.impact, [
      "/components/schemas/PetStatus",
      "/paths/~1pets/get/responses/200/content/application~1json/schema",
    ]);
    assert.deepEqual(body.stats, { breaking: 1, nonBreaking: 0, warnings: 0 });

    const repeat = await fetch(`http://127.0.0.1:${port}/api/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseline, candidate }),
    });
    assert.deepEqual(await repeat.json(), body);
  });
});

test("POST /api/diff validates the payload", async () => {
  await withServer(async (port) => {
    const missing = await fetch(`http://127.0.0.1:${port}/api/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseline }),
    });
    assert.equal(missing.status, 422);

    const invalid = await fetch(`http://127.0.0.1:${port}/api/diff`, { method: "POST", body: "not json" });
    assert.equal(invalid.status, 400);
  });
});

test("POST /api/diff/batch returns per-group results in request order with a summary", async () => {
  await withServer(async (port) => {
    const single = await fetch(`http://127.0.0.1:${port}/api/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseline, candidate }),
    });
    const singleBody = await single.json();

    const payload = {
      items: [
        { id: "pets", baseline, candidate },
        { id: "invalid" },
        { baseline: { paths: {} }, candidate: { paths: { "/new": { get: { responses: { 200: {} } } } } } },
      ],
    };
    const response = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    const body = await response.json();

    assert.deepEqual(Object.keys(body).sort(), ["results", "summary"]);
    assert.deepEqual(
      body.results.map((entry) => [entry.id, entry.index, entry.ok]),
      [
        ["pets", 0, true],
        ["invalid", 1, false],
        ["item-2", 2, true],
      ],
    );
    // 每组结果与单组接口完全一致
    assert.deepEqual(body.results[0].result, singleBody);
    // 无效组只影响自身，错误为结构化对象
    assert.equal(body.results[1].error.code, "MISSING_BASELINE");
    assert.equal(body.results[2].result.nonBreaking[0]?.ruleCode, "PATH_ADDED");
    assert.deepEqual(body.summary, { total: 3, succeeded: 2, failed: 1, breaking: 1, nonBreaking: 1, warnings: 0 });

    const repeat = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.deepEqual(await repeat.json(), body);
  });
});

test("POST /api/diff/batch validates the payload", async () => {
  await withServer(async (port) => {
    const missing = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 422);

    const notArray = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: { id: "x" } }),
    });
    assert.equal(notArray.status, 422);

    const invalid = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, { method: "POST", body: "not json" });
    assert.equal(invalid.status, 400);
  });
});

test("POST /api/diff/batch resolves baselineFrom reuse with structured dependency errors", async () => {
  await withServer(async (port) => {
    const single = await fetch(`http://127.0.0.1:${port}/api/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseline, candidate }),
    });
    const singleBody = await single.json();

    const payload = {
      items: [
        { id: "reuse", baselineFrom: "base", candidate },
        { id: "chain", baselineFrom: "reuse", candidate },
        { id: "base", baseline, candidate },
        { id: "loop-1", baselineFrom: "loop-2", candidate },
        { id: "loop-2", baselineFrom: "loop-1", candidate },
        { id: "dangling", baselineFrom: "ghost", candidate },
      ],
    };
    const response = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    const body = await response.json();

    // 结果顺序与请求一致
    assert.deepEqual(
      body.results.map((entry) => entry.id),
      ["reuse", "chain", "base", "loop-1", "loop-2", "dangling"],
    );
    // 一级与多级复用（含前向引用）的结果与单组接口逐字一致
    assert.equal(body.results[0].ok, true);
    assert.deepEqual(body.results[0].result, singleBody);
    assert.equal(body.results[1].ok, true);
    assert.deepEqual(body.results[1].result, singleBody);
    assert.deepEqual(body.results[2].result, singleBody);
    // 环依赖与悬空引用返回稳定结构化错误
    assert.equal(body.results[3].error.code, "BASELINE_CYCLE");
    assert.equal(body.results[4].error.code, "BASELINE_CYCLE");
    assert.equal(body.results[5].error.code, "BASELINE_REF_NOT_FOUND");
    assert.equal(body.results[5].error.detail, "ghost");
    assert.deepEqual(body.summary, { total: 6, succeeded: 3, failed: 3, breaking: 3, nonBreaking: 0, warnings: 0 });

    const repeat = await fetch(`http://127.0.0.1:${port}/api/diff/batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.deepEqual(await repeat.json(), body);
  });
});

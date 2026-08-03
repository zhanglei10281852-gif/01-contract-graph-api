import { createServer } from "node:http";
import { diffSpecifications } from "./diff.mjs";
import { diffBatch } from "./batch.mjs";
import { readJson, sendJson } from "./http.mjs";

function pathOf(request) {
  const queryIndex = request.url.indexOf("?");
  return queryIndex === -1 ? request.url : request.url.slice(0, queryIndex);
}

export function createApp() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && pathOf(request) === "/health") {
      return sendJson(response, 200, { status: "ok", service: "contract-graph-api" });
    }
    if (request.method === "POST" && pathOf(request) === "/api/diff/batch") {
      try {
        const body = await readJson(request);
        if (!body || !Array.isArray(body.items)) return sendJson(response, 422, { error: "请求体必须包含 items 数组" });
        return sendJson(response, 200, diffBatch(body));
      } catch (error) {
        return sendJson(response, error.statusCode ?? 500, { error: error.message });
      }
    }
    if (request.method === "POST" && pathOf(request) === "/api/diff") {
      try {
        const { baseline, candidate } = await readJson(request);
        if (!baseline || !candidate) return sendJson(response, 422, { error: "必须同时提供基准文档和候选文档" });
        return sendJson(response, 200, diffSpecifications(baseline, candidate));
      } catch (error) {
        return sendJson(response, error.statusCode ?? 500, { error: error.message });
      }
    }
    sendJson(response, 404, { error: "未找到资源" });
  });
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const port = Number(process.env.PORT ?? 4101);
  createApp().listen(port, "127.0.0.1", () => console.log(`接口契约图谱 API 已启动：http://127.0.0.1:${port}`));
}

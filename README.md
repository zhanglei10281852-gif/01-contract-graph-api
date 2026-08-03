# 接口契约图谱 API

用于本地比较两个 OpenAPI 3.x 文档的 Node.js 服务，支持共享模型、组合模型（`allOf`/`oneOf`/`anyOf`）、循环引用与引用传播分析，并保留稳定的 JSON 输出契约。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

服务不读取网络 URL，只接受请求体中的 JSON 文档，仅使用 Node.js 标准库。

## `POST /api/diff`

提交一组基准文档与候选文档，返回兼容性结论。

请求体：

```json
{
  "baseline": { "openapi": "3.0.0", "paths": {} },
  "candidate": { "openapi": "3.0.0", "paths": {} }
}
```

响应顶层固定为 `breaking`、`nonBreaking`、`warnings`、`stats`。每条结论包含稳定规则编号 `ruleNumber`、变更前后指针 `pointerBefore`/`pointerAfter`、受影响接口 `operation`、方向 `direction`（request/response）以及从组件到接口的完整影响链 `impactChain`/`impactChainPointers`。

## `POST /api/diff/batch`

一次提交多组比较，结果顺序与请求顺序一致，并给出整批汇总。每个 item 必须带 `candidate`，基准可以直接用 `baseline` 提供，也可以通过 `baselineFrom` 指向本批次另一个 item 的 `id` 来复用，避免重复提交相同基准。

请求体：

```json
{
  "items": [
    {
      "id": "base-v1",
      "baseline": { "paths": { "/pets": { "get": { "responses": { "200": {} } }, "post": { "responses": { "201": {} } } } } },
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } }
    },
    {
      "id": "reuse-v1",
      "baselineFrom": "base-v1",
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } } }, "/new": { "get": { "responses": { "200": {} } } } } }
    }
  ]
}
```

`baselineFrom` 支持多级引用与前向引用，复用得到的基准与直接传入时产生逐字一致的单组 diff 结果。未显式提供 `id` 的组使用其下标字符串作为标识，可被其他组引用。

响应：

```json
{
  "results": [
    { "id": "base-v1", "status": "success", "result": { "breaking": [], "nonBreaking": [], "warnings": [], "stats": {} } },
    { "id": "reuse-v1", "status": "success", "result": { "breaking": [], "nonBreaking": [], "warnings": [], "stats": {} } }
  ],
  "summary": { "total": 2, "succeeded": 2, "failed": 0, "breaking": 0, "nonBreaking": 0, "warnings": 0 }
}
```

某一组失败不影响其他组；失败组 `status` 为 `error` 并带结构化 `error`，同时返回空结果骨架。组内无法解析的本地/外部引用属于该组的 `warnings`，不会让整组失败。

错误示例：

```json
{
  "id": "cyclic-a",
  "status": "error",
  "error": {
    "code": "BASELINE_REFERENCE_CYCLE",
    "message": "baselineFrom 引用形成了环",
    "detail": { "cycle": ["cyclic-a", "cyclic-b", "cyclic-a"] }
  },
  "result": { "breaking": [], "nonBreaking": [], "warnings": [], "stats": { "breaking": 0, "nonBreaking": 0, "warnings": 0 } }
}
```

基准复用相关的稳定错误码：

- `BASELINE_CONFLICT`：同时提供了 `baseline` 与 `baselineFrom`
- `BASELINE_MISSING`：`baseline` 与 `baselineFrom` 都缺失
- `BASELINE_REFERENCE_NOT_FOUND`：`baselineFrom` 指向的 `id` 不存在
- `BASELINE_REFERENCE_AMBIGUOUS`：`baselineFrom` 指向的 `id` 在批次内不唯一
- `BASELINE_REFERENCE_CYCLE`：`baselineFrom` 引用自身或形成环（含 `detail.cycle`）
- `BASELINE_DEPENDENCY_FAILED`：`baselineFrom` 指向的目标组本身无法提供基准（含 `detail.reason`）
- `CANDIDATE_MISSING`：该组缺少 `candidate` 文档对象
- `ANALYSIS_FAILED`：分析过程中抛出异常

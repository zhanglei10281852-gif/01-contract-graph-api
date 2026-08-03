# 接口契约图谱 API

用于本地比较两个 OpenAPI 3.x 文档的 Node.js 兼容性分析器。除路径、HTTP 方法、顶层参数与响应状态码外，还能解析本地 JSON Pointer 引用（`$ref`），顺着共享模型、组合模型与循环引用找到受影响的接口操作，并判断 `allOf`/`oneOf`/`anyOf`、必填项、可空性、枚举与类型变化是否兼容。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

服务不读取网络 URL，只接受请求体中的 JSON 文档；引用解析、兼容性规则与影响传播分别位于可独立测试的模块。

## POST /api/diff

请求体：`{ "baseline": <OpenAPI 文档>, "candidate": <OpenAPI 文档> }`。

响应保持稳定契约：最外层为 `breaking`、`nonBreaking`、`warnings` 和 `stats`。每条结论都包含：

- `ruleNumber`：稳定的规则编号（如 `CGA-3001`）与 `ruleCode`、`message`。
- `before` / `after`：变更前后的 JSON Pointer 定位。
- `impact`：从接口操作经入口、共享组件直到具体字段的完整影响链。

无法在本地解析的引用（缺失节点、外部/网络引用、非法 Pointer）会作为 `warnings` 保留，其余能够确认的结果照常输出；循环引用会安全停止而不会卡住分析。同一份输入重复分析时返回顺序稳定。

### 判定模型

以“取值空间”视角判定：请求方向（输入）收紧为破坏性、放宽为非破坏性；响应方向（输出）反之。类型或组合方式根本改变时两个方向都破坏。

## POST /api/diff/batch

一次提交多组比较任务，复用与单组完全一致的分析管线。

请求体：`{ "items": [ { "id"?: <字符串>, "baseline": <OpenAPI 文档>, "candidate": <OpenAPI 文档> }, ... ] }`。

每个 item 的基准可二选一：直接给 `baseline`，或用 `baselineFrom` 指向本批次另一个带有可解析基准的 item（此时只提交 `candidate`）。`baselineFrom` 支持多级链式复用与前向引用（目标可定义在后面）；服务端先解析依赖再按请求原顺序返回，复用得到的基准与直接传入产生逐字一致的单组 diff 结果。

```json
{
  "items": [
    { "id": "v1", "baseline": { "openapi": "3.0.0", "paths": {} }, "candidate": { "openapi": "3.0.0", "paths": {} } },
    { "id": "v2", "baselineFrom": "v1", "candidate": { "openapi": "3.0.0", "paths": {} } }
  ]
}
```

响应：`{ "results": [...], "summary": {...} }`。

- `results` 顺序与请求顺序严格一致；每项含稳定标识 `id`（未提供时回退为 `item-<下标>`）。
- 成功项为 `{ id, status: "ok", result }`，`result` 与单组 `POST /api/diff` 输出完全相同。
- 失败项为 `{ id, status: "failed", errorCode, error }`；某组输入无效、依赖解析失败或分析出错只影响该组（及依赖它的组），其余组照常完成。引用无法解析仍作为该组的 `warnings` 保留，不算作失败。
- `summary` 汇总 `total`/`succeeded`/`failed` 及成功组的 `breaking`/`nonBreaking`/`warnings` 计数。

基准复用的结构化错误码：

| errorCode | 触发条件 |
| --- | --- |
| `BASELINE_CONFLICT` | 同时提供 `baseline` 和 `baselineFrom` |
| `BASELINE_MISSING` | 两者都缺失 |
| `BASELINE_REF_NOT_FOUND` | `baselineFrom` 指向的 id 不存在 |
| `BASELINE_TARGET_FAILED` | `baselineFrom` 指向的 item 自身未能解析出可用基准 |
| `BASELINE_CYCLE` | `baselineFrom` 形成循环依赖（环内的 item 报此码） |
| `CANDIDATE_MISSING` | 缺少 `candidate` |
| `ANALYSIS_ERROR` | 该组分析过程中抛出异常 |

失败项示例：

```json
{ "id": "v2", "status": "failed", "errorCode": "BASELINE_REF_NOT_FOUND", "error": "baselineFrom 指向的 item 不存在" }
```

现有单组接口 `POST /api/diff` 行为不变。

## 模块

- `src/refs.mjs`：本地 JSON Pointer 引用解析与循环检测。
- `src/compat.mjs`：方向感知的模式兼容性规则。
- `src/impact.mjs`：从接口操作到组件的影响传播。
- `src/diff.mjs`：编排结构层与模式层差异并稳定排序。
- `src/batch.mjs`：复用单组管线的批量分析与组间隔离。
- `src/catalog.mjs`：规则编号、严重级别与结论构造。

# 接口契约图谱 API

用于本地比较两个 OpenAPI 3.x 文档的 Node.js API。支持路径、HTTP 方法、参数与响应状态码比较，并能解析本地 `#/...` 引用（共享模型、组合模型、循环引用），对 `allOf` / `oneOf` / `anyOf`、必填项、可空性、枚举和类型变化做兼容性判断，输出从组件到接口的完整影响链与稳定的 JSON 输出契约。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

服务不读取网络 URL，只接受请求体中的 JSON 文档。

## POST /api/diff

单组比较：

```json
{ "baseline": { "...": "OpenAPI 文档" }, "candidate": { "...": "OpenAPI 文档" } }
```

响应为 `{ "breaking": [], "nonBreaking": [], "warnings": [], "stats": {} }`。

## POST /api/diff/batch

批量比较。请求体为 `{ "items": [...] }`，每个 item 包含：

- `id`：可选字符串标识，缺省按 `item-<序号>` 生成；
- `baseline`：直接提供基准文档；或
- `baselineFrom`：复用本批次中另一个 item 的基准（支持多级复用与前向引用，两者只能选一）；
- `candidate`：候选文档（必填）。

```json
{
  "items": [
    { "id": "base", "baseline": { "...": "OpenAPI 文档" }, "candidate": { "...": "OpenAPI 文档" } },
    { "id": "v2", "baselineFrom": "base", "candidate": { "...": "OpenAPI 文档" } }
  ]
}
```

响应为 `{ "results": [...], "summary": {...} }`：

- `results` 顺序与请求顺序一致；每项为 `{ "id", "index", "ok": true, "result" }` 或 `{ "id", "index", "ok": false, "error" }`；
- 复用基准得到的 `result` 与 `POST /api/diff` 直接传入时逐字一致；
- `summary` 汇总 `total` / `succeeded` / `failed` / `breaking` / `nonBreaking` / `warnings`；
- 单组失败不影响其他组。

失败的 item 返回稳定的结构化错误 `{ "code", "message", "detail"? }`：

| code | 含义 |
| --- | --- |
| `MISSING_BASELINE` | 既未提供 `baseline` 也未提供 `baselineFrom` |
| `BASELINE_CONFLICT` | `baseline` 与 `baselineFrom` 同时出现 |
| `MISSING_CANDIDATE` | 未提供候选文档 |
| `BASELINE_REF_NOT_FOUND` | `baselineFrom` 指向的 id 不存在于本批次 |
| `BASELINE_REF_FAILED` | `baselineFrom` 指向的 item 基准解析失败 |
| `BASELINE_CYCLE` | 基准复用形成循环依赖（含依赖环上 item 的下游） |
| `ANALYSIS_FAILED` | 分析过程出现未预期异常 |

错误示例：

```json
{ "id": "v2", "index": 1, "ok": false, "error": { "code": "BASELINE_CYCLE", "message": "基准复用形成循环依赖", "detail": "v1" } }
```

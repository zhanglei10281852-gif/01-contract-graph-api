# 接口契约图谱 API

用于本地比较 OpenAPI 3.x 文档的 Node.js 服务，支持共享模型、组合模型（`allOf` / `oneOf` / `anyOf`）、必填项、可空性、枚举和类型变化的兼容性分析，并能顺着本地 `$ref` 找到受影响的接口操作。循环引用不会让分析卡住；无法解析的节点会以 `warnings` 形式保留，其余结论仍然给出。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

服务不读取网络 URL，只接受请求体中的 JSON 文档，且仅使用 Node.js 标准库。

## 单组比较 `POST /api/diff`

请求体：

```json
{
  "baseline": { "openapi": "3.0.0", "paths": {} },
  "candidate": { "openapi": "3.0.0", "paths": {} }
}
```

响应最外层固定为 `breaking`、`nonBreaking`、`warnings` 和 `stats`：

```json
{
  "breaking": [
    {
      "ruleCode": "SCHEMA_TYPE_CHANGED",
      "severity": "error",
      "message": "模式类型发生变化",
      "pointer": "/components/schemas/Pet/properties/name",
      "beforePointer": "/components/schemas/Pet/properties/name",
      "afterPointer": "/components/schemas/Pet/properties/name",
      "detail": { "before": ["string"], "after": ["number"] },
      "operation": { "method": "get", "path": "/pets", "label": "GET /pets" },
      "impact": [
        { "kind": "operation", "ref": "GET /pets" },
        { "kind": "schemas", "ref": "#/components/schemas/Pet" },
        { "kind": "schemas", "ref": "#/components/schemas/Pet/properties/name" }
      ]
    }
  ],
  "nonBreaking": [],
  "warnings": [],
  "stats": { "breaking": 1, "nonBreaking": 0, "warnings": 0 }
}
```

## 批量比较 `POST /api/diff/batch`

一次提交多组 `baseline` / `candidate`，每组返回与 `POST /api/diff` 完全一致的分析结果，响应顺序与请求顺序一致，并按 `id`（未提供时回退为字符串下标）保留稳定标识。

为了避免在批次中重复提交相同的基准文档，item 可以用 `baselineFrom` 指向本批次另一个带有可解析基准的 item，此时只需提交 `candidate`。依赖支持前向引用和多级链路，但不能形成环；目标 item 失败时，依赖它的 item 也会失败，无关 item 不受影响。

请求体：

```json
{
  "items": [
    {
      "id": "shared-baseline",
      "baseline": { "paths": { "/pets": { "get": { "responses": { "200": {} } }, "post": { "responses": { "201": {} } } } } },
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } }, "post": { "responses": { "201": {} } } } } }
    },
    {
      "id": "remove-post",
      "baselineFrom": "shared-baseline",
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } }
    },
    {
      "id": "forward-ref",
      "baselineFrom": "anchor",
      "candidate": { "paths": {} }
    },
    {
      "id": "anchor",
      "baseline": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } },
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } }
    }
  ]
}
```

成功的 item 形状与单组接口一致，并额外带 `id`、`index`、`status`、`baselineFrom`：

```json
{
  "results": [
    {
      "id": "shared-baseline",
      "index": 0,
      "status": "succeeded",
      "baselineFrom": null,
      "breaking": [],
      "nonBreaking": [],
      "warnings": [],
      "stats": { "breaking": 0, "nonBreaking": 0, "warnings": 0 }
    },
    {
      "id": "remove-post",
      "index": 1,
      "status": "succeeded",
      "baselineFrom": "shared-baseline",
      "breaking": [
        { "ruleCode": "OPERATION_REMOVED", "severity": "error", "message": "接口操作已被删除" }
      ],
      "nonBreaking": [],
      "warnings": [],
      "stats": { "breaking": 1, "nonBreaking": 0, "warnings": 0 }
    }
  ],
  "summary": {
    "total": 4,
    "succeeded": 4,
    "failed": 0,
    "totals": { "breaking": 1, "nonBreaking": 0, "warnings": 0 }
  }
}
```

### 批量结构化错误

单组输入无效不会阻断其他组，失败的 item 会返回稳定的 `errorCode`、可读的 `error` 和可选的 `detail`：

```json
{
  "results": [
    {
      "id": "a",
      "index": 0,
      "status": "failed",
      "errorCode": "BASELINE_FROM_CYCLE",
      "error": "baselineFrom 引用形成了环",
      "detail": { "baselineFrom": "b" }
    },
    {
      "id": "b",
      "index": 1,
      "status": "failed",
      "errorCode": "BASELINE_FROM_CYCLE",
      "error": "baselineFrom 引用形成了环",
      "detail": { "baselineFrom": "a" }
    },
    {
      "id": "conflict",
      "index": 2,
      "status": "failed",
      "errorCode": "BASELINE_CONFLICT",
      "error": "不能同时提供 baseline 和 baselineFrom"
    },
    {
      "id": "healthy",
      "index": 3,
      "status": "succeeded",
      "baselineFrom": null,
      "breaking": [],
      "nonBreaking": [],
      "warnings": [],
      "stats": { "breaking": 0, "nonBreaking": 0, "warnings": 0 }
    }
  ],
  "summary": {
    "total": 4,
    "succeeded": 1,
    "failed": 3,
    "totals": { "breaking": 0, "nonBreaking": 0, "warnings": 0 }
  }
}
```

`errorCode` 取值：

| errorCode | 含义 |
| --- | --- |
| `INVALID_ITEM` | item 不是对象（例如 `null` 或数组） |
| `MISSING_CANDIDATE` | 缺少 `candidate` |
| `BASELINE_CONFLICT` | 同时提供了 `baseline` 和 `baselineFrom` |
| `BASELINE_MISSING` | `baseline` 和 `baselineFrom` 都未提供 |
| `BASELINE_FROM_NOT_FOUND` | `baselineFrom` 指向的 item 不存在 |
| `BASELINE_FROM_SELF` | `baselineFrom` 指向当前 item 自身 |
| `BASELINE_FROM_CYCLE` | `baselineFrom` 链路形成环 |
| `BASELINE_FROM_TARGET_FAILED` | `baselineFrom` 指向的 item 自身未能解析出基准 |
| `DUPLICATE_ID` | 批次内存在重复的显式 `id` |
| `ANALYSIS_FAILED` | diff 执行时抛出异常 |

批量请求体本身不是 `{ items: [...] }`、`items` 不是数组或超过 100 组时，接口返回 HTTP 422。

## 模块组织

- [src/resolver.mjs](src/resolver.mjs)：JSON Pointer 与本地 `$ref` 解析，外部/断裂引用以警告形式保留。
- [src/rules.mjs](src/rules.mjs)：规则目录与方向感知的 schema 比较，包含循环保护。
- [src/impact.mjs](src/impact.mjs)：影响链构造、去重与稳定排序。
- [src/diff.mjs](src/diff.mjs)：单组分析编排，输出 `POST /api/diff` 的契约。
- [src/batch.mjs](src/batch.mjs)：批量分析与 `baselineFrom` 依赖解析、失败隔离。
- [src/server.mjs](src/server.mjs)：HTTP 路由，单组与批量接口共用同一套分析逻辑。

# 接口契约图谱 API

用于本地比较 OpenAPI 3.x 文档的 Node.js 服务，支持共享模型、组合模型（`allOf`/`oneOf`/`anyOf`）、循环引用和本地 `$ref` 解析。仅使用 Node.js 标准库，不读取网络 URL，只接受请求体中的 JSON 文档。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

## 接口

### GET /health

返回服务状态。

### POST /api/diff

比较单组基准文档与候选文档。

**请求体：**

```json
{
  "baseline": { "paths": { ... } },
  "candidate": { "paths": { ... } }
}
```

**响应：**

```json
{
  "breaking": [ ... ],
  "nonBreaking": [ ... ],
  "warnings": [ ... ],
  "stats": { "breaking": 0, "nonBreaking": 0, "warnings": 0 }
}
```

每条结论包含 `ruleCode`、`ruleNumber`、`severity`、`pointerBefore`、`pointerAfter`、`detail`、`operation`、`direction`、`impactChain` 和 `impactChainPointers`。

### POST /api/diff/batch

一次提交多组比较任务，按请求顺序返回结果。

**请求体：**

```json
{
  "jobs": [
    {
      "id": "v1-to-v2",
      "baseline": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } },
      "candidate": { "paths": {} }
    },
    {
      "id": "v1-to-v3",
      "baselineFrom": "v1-to-v2",
      "candidate": { "paths": { "/pets": { "get": { "responses": { "200": {} } } } } }
    }
  ]
}
```

每个 job 必须提供 `candidate`，并通过以下任一方式提供基准：

- `baseline`：直接传入基准文档对象（与 `/api/diff` 一致）。
- `baselineFrom`：指向本批次中另一个带有可解析基准的 job 的 `id`，支持多级传递和前向引用。复用得到的基准与直接传入时产生逐字一致的 diff 结果。

两者不能同时出现，也不能同时缺失。

**响应：**

```json
{
  "results": [
    {
      "id": "v1-to-v2",
      "status": "success",
      "breaking": [ ... ],
      "nonBreaking": [ ... ],
      "warnings": [ ... ],
      "stats": { "breaking": 1, "nonBreaking": 0, "warnings": 0 }
    },
    {
      "id": "v1-to-v3",
      "status": "success",
      "breaking": [ ... ],
      "nonBreaking": [ ... ],
      "warnings": [ ... ],
      "stats": { "breaking": 0, "nonBreaking": 0, "warnings": 0 }
    }
  ],
  "summary": {
    "total": 2,
    "succeeded": 2,
    "failed": 0,
    "breaking": 1,
    "nonBreaking": 0,
    "warnings": 0
  }
}
```

#### 局部失败

某一组输入无效或引用无法解析时，只影响该组（以及依赖它的组），无关组继续完成。失败项返回 `status: "error"`、稳定的 `errorCode` 和人类可读的 `error`：

```json
{
  "results": [
    {
      "id": "a",
      "status": "error",
      "errorCode": "BASELINE_CONFLICT",
      "error": "不能同时提供 baseline 和 baselineFrom"
    },
    {
      "id": "b",
      "status": "error",
      "errorCode": "BASELINE_REF_NOT_FOUND",
      "error": "baselineFrom 指向的 id 不存在",
      "ref": "nonexistent"
    },
    {
      "id": "c",
      "status": "error",
      "errorCode": "BASELINE_CIRCULAR",
      "error": "baselineFrom 依赖形成了环",
      "chain": ["a", "b", "a"]
    },
    {
      "id": "d",
      "status": "error",
      "errorCode": "BASELINE_REF_FAILED",
      "error": "baselineFrom 引用的目标未能解析基准",
      "ref": "a",
      "cause": "BASELINE_CONFLICT"
    }
  ],
  "summary": { "total": 4, "succeeded": 0, "failed": 4, "breaking": 0, "nonBreaking": 0, "warnings": 0 }
}
```

#### 批量错误码

| errorCode | 含义 |
|---|---|
| `INVALID_JOB` | 任务项不是对象 |
| `DUPLICATE_ID` | 批次内存在重复的 id |
| `BASELINE_CONFLICT` | 同时提供了 `baseline` 和 `baselineFrom` |
| `BASELINE_MISSING` | `baseline` 和 `baselineFrom` 都未提供 |
| `CANDIDATE_MISSING` | 缺少 `candidate` 或不是对象 |
| `BASELINE_REF_NOT_FOUND` | `baselineFrom` 指向的 id 在批次中不存在 |
| `BASELINE_CIRCULAR` | `baselineFrom` 依赖链形成了环 |
| `BASELINE_REF_FAILED` | `baselineFrom` 指向的目标自身解析基准失败 |
| `DIFF_FAILED` | diff 分析过程中抛出异常 |

## 模块结构

- [src/resolver.mjs](src/resolver.mjs)：JSON Pointer 解析、本地 `$ref` 图构建、循环安全遍历。
- [src/rules.mjs](src/rules.mjs)：类型、必填、可空、枚举、`allOf`/`oneOf`/`anyOf` 等兼容性规则，区分请求/响应方向。
- [src/impact.mjs](src/impact.mjs)：从组件沿引用反向传播到具体接口操作，生成完整影响链。
- [src/diff.mjs](src/diff.mjs)：编排单组比较，输出 `breaking`/`nonBreaking`/`warnings`/`stats`。
- [src/batch.mjs](src/batch.mjs)：批量任务编排、基准复用依赖解析、局部失败隔离。
- [src/server.mjs](src/server.mjs)：HTTP 路由。

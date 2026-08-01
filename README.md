# 接口契约图谱 API

用于本地比较两个 OpenAPI 3.x 文档的 Node.js API 基线。当前版本支持路径、HTTP 方法、顶层参数与响应状态码比较，并保留稳定的 JSON 输出契约。

```bash
npm start
curl http://127.0.0.1:4101/health
npm test
```

服务不读取网络 URL，只接受请求体中的 JSON 文档。

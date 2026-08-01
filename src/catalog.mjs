export const severityOrder = Object.freeze({ error: 0, warning: 1, info: 2 });

export const rules = Object.freeze({
  PATH_REMOVED: { severity: "error", message: "接口路径已被删除" },
  OPERATION_REMOVED: { severity: "error", message: "接口操作已被删除" },
  REQUIRED_PARAMETER_ADDED: { severity: "error", message: "新增了必填参数" },
  RESPONSE_REMOVED: { severity: "warning", message: "响应状态码已被删除" },
  PATH_ADDED: { severity: "info", message: "新增了接口路径" },
});

export const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

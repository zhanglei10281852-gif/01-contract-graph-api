export const severityOrder = Object.freeze({ error: 0, warning: 1, info: 2 });

export const rules = Object.freeze({
  PATH_REMOVED: { severity: "error", message: "接口路径已被删除" },
  OPERATION_REMOVED: { severity: "error", message: "接口操作已被删除" },
  REQUIRED_PARAMETER_ADDED: { severity: "error", message: "新增了必填参数" },
  REQUEST_REQUIRED_PROPERTY_ADDED: { severity: "error", message: "请求字段被新增为必填" },
  REQUEST_PROPERTY_TYPE_CHANGED: { severity: "error", message: "请求字段类型发生不兼容变更" },
  REQUEST_ENUM_VALUE_REMOVED: { severity: "error", message: "请求字段的枚举值被删除" },
  REQUEST_NULLABLE_REMOVED: { severity: "error", message: "请求字段不再允许为空" },
  REQUEST_COMPOSITION_OPTION_REMOVED: { severity: "error", message: "请求组合模式中的分支被删除" },
  RESPONSE_PROPERTY_REMOVED: { severity: "error", message: "响应字段已被删除" },
  RESPONSE_PROPERTY_TYPE_CHANGED: { severity: "error", message: "响应字段类型发生不兼容变更" },
  RESPONSE_ENUM_VALUE_ADDED: { severity: "error", message: "响应字段新增了调用方未知的枚举值" },
  RESPONSE_NULLABLE_ADDED: { severity: "error", message: "响应字段变为可空" },
  RESPONSE_REQUIRED_PROPERTY_REMOVED: { severity: "error", message: "响应字段不再保证返回" },
  RESPONSE_COMPOSITION_OPTION_ADDED: { severity: "error", message: "响应组合模式新增了调用方未知的分支" },
  RESPONSE_REMOVED: { severity: "warning", message: "响应状态码已被删除" },
  PATH_ADDED: { severity: "info", message: "新增了接口路径" },
  REQUEST_TYPE_WIDENED: { severity: "info", message: "请求字段类型范围扩大" },
  REQUEST_ENUM_VALUE_ADDED: { severity: "info", message: "请求字段新增了可选枚举值" },
  REQUEST_COMPOSITION_OPTION_ADDED: { severity: "info", message: "请求组合模式新增了分支" },
  REQUEST_OPTIONAL_PROPERTY_ADDED: { severity: "info", message: "请求新增了可选字段" },
  RESPONSE_TYPE_NARROWED: { severity: "info", message: "响应字段类型范围收窄" },
  RESPONSE_ENUM_VALUE_REMOVED: { severity: "info", message: "响应字段的枚举值减少" },
  RESPONSE_COMPOSITION_OPTION_REMOVED: { severity: "info", message: "响应组合模式的分支减少" },
  RESPONSE_PROPERTY_ADDED: { severity: "info", message: "响应新增了字段" },
});

export const warningCatalog = Object.freeze({
  UNRESOLVED_REF: "引用无法解析，已跳过该节点",
  EXTERNAL_REF: "外部引用不受支持，已跳过该节点",
  CIRCULAR_COMPOSITION: "组合模式存在循环引用，已跳过重复分支",
});

export const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

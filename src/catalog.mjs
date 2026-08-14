export const severityOrder = Object.freeze({ error: 0, warning: 1, info: 2 });

export const rules = Object.freeze({
  PATH_REMOVED: { number: "R001", severity: "error", message: "接口路径已被删除" },
  OPERATION_REMOVED: { number: "R002", severity: "error", message: "接口操作已被删除" },
  REQUIRED_PARAMETER_ADDED: { number: "R003", severity: "error", message: "新增了必填参数" },
  RESPONSE_REMOVED: { number: "R004", severity: "warning", message: "响应状态码已被删除" },
  PATH_ADDED: { number: "R005", severity: "info", message: "新增了接口路径" },
  PARAMETER_BECAME_REQUIRED: { number: "R006", severity: "error", message: "已有参数由可选变为必填" },
  REQUEST_BODY_BECAME_REQUIRED: { number: "R007", severity: "error", message: "请求体由可选变为必填" },

  SCHEMA_TYPE_CHANGED: { number: "R100", severity: "error", message: "字段类型发生变化" },
  SCHEMA_REFERENCE_CHANGED: { number: "R101", severity: "error", message: "引用目标发生变化" },
  SCHEMA_REQUIRED_ADDED_REQUEST: { number: "R110", severity: "error", message: "请求中新增了必填字段" },
  SCHEMA_REQUIRED_REMOVED_RESPONSE: { number: "R111", severity: "error", message: "响应中移除了必填字段" },
  SCHEMA_PROPERTY_REMOVED_RESPONSE: { number: "R112", severity: "error", message: "响应中删除了字段" },
  SCHEMA_ENUM_VALUE_REMOVED_REQUEST: { number: "R120", severity: "error", message: "请求枚举中删除了取值" },
  SCHEMA_ENUM_VALUE_ADDED_RESPONSE: { number: "R121", severity: "error", message: "响应枚举中新增了取值" },
  SCHEMA_ENUM_CONSTRAINT_ADDED_REQUEST: { number: "R122", severity: "error", message: "请求中新增了枚举约束" },
  SCHEMA_ENUM_CONSTRAINT_REMOVED_RESPONSE: { number: "R123", severity: "error", message: "响应中移除了枚举约束" },
  SCHEMA_NULLABILITY_TIGHTENED: { number: "R130", severity: "error", message: "请求字段由可空变为非空" },
  SCHEMA_NULLABILITY_LOOSENED: { number: "R131", severity: "error", message: "响应字段由非空变为可空" },
  SCHEMA_ALLOF_MEMBER_ADDED_REQUEST: { number: "R140", severity: "error", message: "请求 allOf 中新增了约束成员" },
  SCHEMA_ALLOF_MEMBER_REMOVED_RESPONSE: { number: "R141", severity: "error", message: "响应 allOf 中删除了约束成员" },
  SCHEMA_ONEOF_MEMBER_REMOVED_REQUEST: { number: "R150", severity: "error", message: "请求 oneOf 中删除了备选分支" },
  SCHEMA_ONEOF_MEMBER_ADDED_RESPONSE: { number: "R151", severity: "error", message: "响应 oneOf 中新增了备选分支" },
  SCHEMA_ANYOF_MEMBER_REMOVED_REQUEST: { number: "R160", severity: "error", message: "请求 anyOf 中删除了备选分支" },
  SCHEMA_ANYOF_MEMBER_ADDED_RESPONSE: { number: "R161", severity: "error", message: "响应 anyOf 中新增了备选分支" },

  SCHEMA_REQUIRED_ADDED_RESPONSE: { number: "R210", severity: "info", message: "响应中新增了必填字段（向后兼容）" },
  SCHEMA_REQUIRED_REMOVED_REQUEST: { number: "R211", severity: "info", message: "请求中移除了必填字段（向后兼容）" },
  SCHEMA_PROPERTY_REMOVED_REQUEST: { number: "R212", severity: "info", message: "请求中删除了字段（向后兼容）" },
  SCHEMA_PROPERTY_ADDED: { number: "R213", severity: "info", message: "新增了可选字段" },
  SCHEMA_ENUM_VALUE_REMOVED_RESPONSE: { number: "R220", severity: "info", message: "响应枚举中删除了取值（向后兼容）" },
  SCHEMA_ENUM_VALUE_ADDED_REQUEST: { number: "R221", severity: "info", message: "请求枚举中新增了取值（向后兼容）" },
  SCHEMA_ENUM_CONSTRAINT_ADDED_RESPONSE: { number: "R222", severity: "info", message: "响应中新增了枚举约束（向后兼容）" },
  SCHEMA_ENUM_CONSTRAINT_REMOVED_REQUEST: { number: "R223", severity: "info", message: "请求中移除了枚举约束（向后兼容）" },
  SCHEMA_NULLABILITY_TIGHTENED_RESPONSE: { number: "R230", severity: "info", message: "响应字段由可空变为非空（向后兼容）" },
  SCHEMA_NULLABILITY_LOOSENED_REQUEST: { number: "R231", severity: "info", message: "请求字段由非空变为可空（向后兼容）" },
  SCHEMA_ALLOF_MEMBER_ADDED_RESPONSE: { number: "R240", severity: "info", message: "响应 allOf 中新增了约束成员（向后兼容）" },
  SCHEMA_ALLOF_MEMBER_REMOVED_REQUEST: { number: "R241", severity: "info", message: "请求 allOf 中删除了约束成员（向后兼容）" },
  SCHEMA_ONEOF_MEMBER_REMOVED_RESPONSE: { number: "R250", severity: "info", message: "响应 oneOf 中删除了备选分支（向后兼容）" },
  SCHEMA_ONEOF_MEMBER_ADDED_REQUEST: { number: "R251", severity: "info", message: "请求 oneOf 中新增了备选分支（向后兼容）" },
  SCHEMA_ANYOF_MEMBER_REMOVED_RESPONSE: { number: "R260", severity: "info", message: "响应 anyOf 中删除了备选分支（向后兼容）" },
  SCHEMA_ANYOF_MEMBER_ADDED_REQUEST: { number: "R261", severity: "info", message: "请求 anyOf 中新增了备选分支（向后兼容）" },

  COMPONENT_ADDED: { number: "R300", severity: "info", message: "新增了共享组件" },
  COMPONENT_REMOVED: { number: "R301", severity: "error", message: "删除了共享组件" },

  UNRESOLVED_LOCAL_REFERENCE: { number: "W001", severity: "warning", message: "无法解析的本地引用" },
  EXTERNAL_REFERENCE_IGNORED: { number: "W002", severity: "warning", message: "已忽略外部引用" },
  INVALID_REFERENCE: { number: "W003", severity: "warning", message: "引用格式无效" },
  CIRCULAR_REFERENCE: { number: "W004", severity: "warning", message: "检测到循环引用，已停止沿该方向展开" },
});

export const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

export const COMPOSITION_KEYS = ["allOf", "oneOf", "anyOf"];

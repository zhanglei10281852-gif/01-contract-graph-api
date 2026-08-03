// 规则目录与结论构造。
// 每条规则都有稳定的规则编号（ruleNumber）作为对外契约标识，以及固定的中文描述。
// 结构性规则的严重级别是固定的；模式（schema）规则的严重级别取决于变化发生在
// 请求方向（request，契约的输入）还是响应方向（response，契约的输出）。
//
// 判定模型——“取值空间”视角：
//   把一个 schema 看作它所描述的合法实例集合。
//   · 收紧（narrow）：合法集合变小。请求方向收紧会让旧调用方的请求被拒绝 → 破坏性；
//     响应方向收紧只是服务端产出更受限，旧调用方仍能处理 → 非破坏性。
//   · 放宽（widen）：合法集合变大。请求方向放宽对旧调用方无害 → 非破坏性；
//     响应方向放宽可能产出旧调用方无法处理的数据 → 破坏性。
//   · 不兼容（incompatible）：类型/组合方式根本改变，两个方向都破坏。

export const severityOrder = Object.freeze({ error: 0, warning: 1, info: 2 });

// 严重级别可以是标量（结构性规则）或按方向区分的对象（schema 规则）。
export const rules = Object.freeze({
  // —— 结构性规则（保持既有 ruleCode 以兼容历史输出与测试）——
  PATH_REMOVED: { ruleNumber: "CGA-1001", severity: "error", message: "接口路径已被删除" },
  OPERATION_REMOVED: { ruleNumber: "CGA-1002", severity: "error", message: "接口操作已被删除" },
  REQUIRED_PARAMETER_ADDED: { ruleNumber: "CGA-1003", severity: "error", message: "新增了必填参数" },
  RESPONSE_REMOVED: { ruleNumber: "CGA-1004", severity: "warning", message: "响应状态码已被删除" },
  PATH_ADDED: { ruleNumber: "CGA-1005", severity: "info", message: "新增了接口路径" },

  // —— 模式（schema）规则，严重级别按方向计算 ——
  SCHEMA_TYPE_CHANGED: { ruleNumber: "CGA-3001", severity: { request: "error", response: "error" }, message: "字段类型发生不兼容变化" },
  SCHEMA_REQUIRED_ADDED: { ruleNumber: "CGA-3002", severity: { request: "error", response: "info" }, message: "属性被新增为必填（取值空间收紧）" },
  SCHEMA_REQUIRED_REMOVED: { ruleNumber: "CGA-3003", severity: { request: "info", response: "error" }, message: "属性不再必填（取值空间放宽）" },
  SCHEMA_PROPERTY_REMOVED: { ruleNumber: "CGA-3004", severity: { request: "info", response: "error" }, message: "属性定义被删除" },
  SCHEMA_PROPERTY_ADDED: { ruleNumber: "CGA-3005", severity: { request: "info", response: "info" }, message: "新增了可选属性定义" },
  SCHEMA_NULLABLE_ADDED: { ruleNumber: "CGA-3006", severity: { request: "info", response: "error" }, message: "字段变为可空（取值空间放宽）" },
  SCHEMA_NULLABLE_REMOVED: { ruleNumber: "CGA-3007", severity: { request: "error", response: "info" }, message: "字段不再可空（取值空间收紧）" },
  SCHEMA_ENUM_VALUE_REMOVED: { ruleNumber: "CGA-3008", severity: { request: "error", response: "info" }, message: "枚举移除了取值（取值空间收紧）" },
  SCHEMA_ENUM_VALUE_ADDED: { ruleNumber: "CGA-3009", severity: { request: "info", response: "error" }, message: "枚举新增了取值（取值空间放宽）" },
  SCHEMA_ENUM_ADDED: { ruleNumber: "CGA-3010", severity: { request: "error", response: "info" }, message: "新增了枚举约束（取值空间收紧）" },
  SCHEMA_ENUM_REMOVED: { ruleNumber: "CGA-3011", severity: { request: "info", response: "error" }, message: "移除了枚举约束（取值空间放宽）" },
  SCHEMA_COMBINATOR_BRANCH_ADDED: { ruleNumber: "CGA-3012", severity: { request: "info", response: "error" }, message: "oneOf/anyOf 新增分支（取值空间放宽）" },
  SCHEMA_COMBINATOR_BRANCH_REMOVED: { ruleNumber: "CGA-3013", severity: { request: "error", response: "info" }, message: "oneOf/anyOf 删除分支（取值空间收紧）" },
  SCHEMA_ALLOF_ADDED: { ruleNumber: "CGA-3014", severity: { request: "error", response: "info" }, message: "allOf 新增子模式（取值空间收紧）" },
  SCHEMA_ALLOF_REMOVED: { ruleNumber: "CGA-3015", severity: { request: "info", response: "error" }, message: "allOf 删除子模式（取值空间放宽）" },
  SCHEMA_COMBINATOR_KIND_CHANGED: { ruleNumber: "CGA-3016", severity: { request: "error", response: "error" }, message: "组合方式（allOf/oneOf/anyOf）发生改变" },

  // —— 引用解析警告 ——
  REFERENCE_UNRESOLVED: { ruleNumber: "CGA-9001", severity: "warning", message: "引用无法在本地解析" },
});

export const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

// 方向：请求侧（输入，服务端消费）与响应侧（输出，调用方消费）。
export const DIRECTION = Object.freeze({ REQUEST: "request", RESPONSE: "response" });

export function resolveSeverity(ruleCode, direction) {
  const severity = rules[ruleCode].severity;
  if (typeof severity === "string") return severity;
  return severity[direction] ?? "warning";
}

// 统一构造一条结论。
// impact：从接口操作到发生变化的组件/字段的完整影响链（数组，每一跳含 before/after）。
export function makeFinding(ruleCode, { before = null, after = null, detail, direction, impact = [] } = {}) {
  const rule = rules[ruleCode];
  const severity = resolveSeverity(ruleCode, direction);
  // pointer 字段保留：优先展示变化后的定位，删除类变化则展示变化前的定位。
  const pointer = after ?? before;
  return { ruleCode, ruleNumber: rule.ruleNumber, severity, message: rule.message, pointer, before, after, detail, impact };
}

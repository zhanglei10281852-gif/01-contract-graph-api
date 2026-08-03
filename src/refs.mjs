// 本地 OpenAPI 3.x JSON Pointer 引用解析。
// 仅解析文档内部（以 "#" 开头）的引用；外部/网络引用会被标记为无法解析，
// 由调用方保留为警告。解析链自带循环保护，遇到环立即停止而不会卡死。

export function encodeToken(token) {
  return String(token).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function decodeToken(token) {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

// 将 segments 组装为根锚定的 JSON Pointer（形如 "#/components/schemas/Foo"）。
export function toPointer(segments) {
  if (!segments.length) return "#";
  return `#/${segments.map(encodeToken).join("/")}`;
}

// 解析引用字符串的 fragment 部分为 token 数组。
export function parsePointer(ref) {
  const hashIndex = ref.indexOf("#");
  const fragment = hashIndex === -1 ? ref : ref.slice(hashIndex + 1);
  if (fragment === "") return [];
  if (!fragment.startsWith("/")) {
    throw Object.assign(new Error(`无法识别的 JSON Pointer：${ref}`), { code: "BAD_POINTER" });
  }
  return fragment.slice(1).split("/").map(decodeToken);
}

export function isLocalRef(ref) {
  return typeof ref === "string" && ref.startsWith("#");
}

function getByTokens(root, tokens) {
  let node = root;
  for (const token of tokens) {
    if (node === null || typeof node !== "object") return undefined;
    node = node[token];
  }
  return node;
}

// 为单个文档创建解析器。resolve() 会顺着 $ref 链一直解析到具体节点，
// 返回统一的结果对象，永不抛出（除非 Pointer 语法非法）。
export function createResolver(root) {
  function resolve(ref) {
    const chain = [];
    const seen = new Set();
    let current = ref;

    while (true) {
      if (!isLocalRef(current)) {
        return { status: "external", ref: current, chain };
      }
      if (seen.has(current)) {
        return { status: "cycle", ref: current, chain };
      }
      seen.add(current);
      chain.push(current);

      let tokens;
      try {
        tokens = parsePointer(current);
      } catch (error) {
        return { status: "invalid", ref: current, chain, reason: error.message };
      }

      const target = getByTokens(root, tokens);
      if (target === undefined) {
        return { status: "missing", ref: current, chain };
      }
      if (target !== null && typeof target === "object" && typeof target.$ref === "string") {
        current = target.$ref;
        continue;
      }
      return { status: "ok", ref: current, value: target, chain };
    }
  }

  return { resolve, getByPointer: (tokens) => getByTokens(root, tokens) };
}

// 若节点是 $ref 包装则解析它，否则原样返回。用于 requestBody / response / parameter
// 等容器对象以及 schema 节点。
export function derefNode(node, resolver, pointer) {
  if (node !== null && typeof node === "object" && typeof node.$ref === "string") {
    const result = resolver.resolve(node.$ref);
    if (result.status === "ok") {
      return { node: result.value, pointer: result.ref, refs: result.chain, status: "ok" };
    }
    return { node: undefined, pointer, refs: result.chain, status: result.status, ref: result.ref };
  }
  return { node, pointer, refs: [], status: "ok" };
}

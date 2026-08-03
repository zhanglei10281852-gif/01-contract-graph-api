import { warningCatalog } from "./catalog.mjs";

export function escapeSegment(segment) {
  return String(segment).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function unescapeSegment(segment) {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // 保留原始片段
  }
  return decoded.replaceAll("~1", "/").replaceAll("~0", "~");
}

export function joinPointer(...segments) {
  return `/${segments.map(escapeSegment).join("/")}`;
}

// 在已转义的指针后续追加新的片段
export function appendPointer(pointer, ...segments) {
  return `${pointer}/${segments.map(escapeSegment).join("/")}`;
}

export function parsePointer(reference) {
  if (reference === "#" || reference === "") return [];
  const raw = reference.startsWith("#") ? reference.slice(1) : reference;
  if (!raw.startsWith("/")) return null;
  return raw.slice(1).split("/").map(unescapeSegment);
}

export function resolvePointer(document, reference) {
  const segments = parsePointer(reference);
  if (segments === null) return { found: false, value: undefined };
  let node = document;
  for (const segment of segments) {
    if (node === null || typeof node !== "object") return { found: false, value: undefined };
    if (Array.isArray(node)) {
      if (!/^\d+$/.test(segment)) return { found: false, value: undefined };
      const index = Number(segment);
      if (index >= node.length) return { found: false, value: undefined };
      node = node[index];
    } else {
      if (!Object.hasOwn(node, segment)) return { found: false, value: undefined };
      node = node[segment];
    }
  }
  return { found: true, value: node };
}

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 单个文档的本地引用解析器。只支持 "#/..." 形式的 JSON Pointer，
// 解析失败（缺目标、外部地址）时记录警告并允许调用方继续分析其余节点。
export function createRefResolver(document, source) {
  const warnings = [];
  const emitted = new Set();

  function warn(code, pointer, ref) {
    const key = `${code}|${pointer}|${ref ?? ""}`;
    if (emitted.has(key)) return;
    emitted.add(key);
    warnings.push({ code, message: warningCatalog[code] ?? code, pointer, ref, source });
  }

  function resolveRef(ref, atPointer) {
    if (typeof ref !== "string" || !ref.startsWith("#")) {
      warn("EXTERNAL_REF", atPointer, String(ref));
      return { ok: false };
    }
    const target = resolvePointer(document, ref);
    if (!target.found) {
      warn("UNRESOLVED_REF", atPointer, ref);
      return { ok: false };
    }
    const pointer = ref.length > 1 ? ref.slice(1) : "/";
    return { ok: true, node: target.value, pointer };
  }

  // 顺着 $ref 链解析到实际节点；纯引用环（A $ref B、B $ref A）返回 circular，避免卡住。
  function dereference(node, pointer) {
    let current = node;
    let currentPointer = pointer;
    const chain = [];
    while (isPlainObject(current) && typeof current.$ref === "string") {
      const ref = current.$ref;
      if (chain.includes(ref)) return { ok: false, circular: true, ref, pointer: currentPointer };
      chain.push(ref);
      const resolved = resolveRef(ref, currentPointer);
      if (!resolved.ok) return { ok: false, ref, pointer: currentPointer };
      current = resolved.node;
      currentPointer = resolved.pointer;
    }
    return { ok: true, node: current, pointer: currentPointer };
  }

  return { dereference, resolveRef, warnings };
}

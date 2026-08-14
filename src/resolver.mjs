const COMPONENTS_POINTER = "#/components";

export function encodeJsonPointer(segments) {
  if (!segments || segments.length === 0) return "";
  return "/" + segments.map((part) => String(part).replaceAll("~", "~0").replaceAll("/", "~1")).join("/");
}

export function decodeJsonPointer(pointer) {
  if (pointer === "" || pointer === "/") return [];
  const body = pointer.startsWith("#") ? pointer.slice(1) : pointer;
  if (!body.startsWith("/")) return [];
  return body.slice(1).split("/").map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function toHashPointer(segments) {
  return "#" + encodeJsonPointer(segments);
}

export function parseRef(ref) {
  if (typeof ref !== "string" || ref.length === 0) {
    return { kind: "invalid", value: ref };
  }
  if (ref.startsWith("#/") || ref === "#") {
    return { kind: "local", pointer: ref === "#" ? "" : ref.slice(1), raw: ref };
  }
  if (ref.startsWith("#")) {
    return { kind: "invalid", value: ref };
  }
  return { kind: "external", value: ref };
}

export function isLocalComponentPointer(pointer) {
  return typeof pointer === "string" && (pointer === COMPONENTS_POINTER || pointer.startsWith(COMPONENTS_POINTER + "/"));
}

export function resolveLocalPointer(spec, pointer) {
  const segments = decodeJsonPointer(pointer);
  let current = spec;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") {
      return { found: false, path: segments.slice(0, segments.indexOf(segment)) };
    }
    if (!(segment in current)) return { found: false, missingSegment: segment };
    current = current[segment];
  }
  return { found: true, node: current };
}

export function resolveInlineRef(spec, node) {
  if (!node || typeof node !== "object" || typeof node.$ref !== "string") {
    return { node, resolved: false };
  }
  const parsed = parseRef(node.$ref);
  if (parsed.kind !== "local") {
    return { node, resolved: false, external: true };
  }
  const result = resolveLocalPointer(spec, parsed.pointer);
  if (!result.found) return { node, resolved: false, unresolved: true, pointer: parsed.raw };
  const merged = { ...result.node, ...node };
  delete merged.$ref;
  return { node: merged, resolved: true, pointer: parsed.raw };
}

function escapeSegment(segment) {
  return String(segment).replaceAll("~", "~0").replaceAll("/", "~1");
}

function walk(node, pointer, visit, seen) {
  if (node === null || typeof node !== "object") return;
  if (seen.has(node)) return;
  seen.add(node);
  visit(node, pointer);
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      walk(node[index], `${pointer}/${index.toString()}`, visit, seen);
    }
    return;
  }
  for (const key of Object.keys(node)) {
    walk(node[key], `${pointer}/${escapeSegment(key)}`, visit, seen);
  }
}

export function buildRefGraph(spec) {
  const edges = [];
  const warnings = [];
  const localRefs = new Set();

  walk(spec, "", (node, pointer) => {
    if (node && typeof node === "object" && typeof node.$ref === "string") {
      const parsed = parseRef(node.$ref);
      const from = pointer === "" ? "#" : "#" + pointer;
      if (parsed.kind === "local") {
        const to = parsed.raw;
        const target = resolveLocalPointer(spec, parsed.pointer);
        if (!target.found) {
          warnings.push({
            pointer: from,
            ref: node.$ref,
            code: "UNRESOLVED_LOCAL_REFERENCE",
            message: `无法解析本地引用 ${node.$ref}`,
          });
          return;
        }
        localRefs.add(to);
        edges.push({ from, to });
      } else if (parsed.kind === "external") {
        warnings.push({
          pointer: from,
          ref: node.$ref,
          code: "EXTERNAL_REFERENCE_IGNORED",
          message: `仅支持本地引用，已忽略外部引用 ${node.$ref}`,
        });
      } else {
        warnings.push({
          pointer: from,
          ref: node.$ref,
          code: "INVALID_REFERENCE",
          message: `引用格式无效：${node.$ref}`,
        });
      }
    }
  }, new Set());

  return { edges, warnings, localRefs };
}

export function indexGraph(edges) {
  const forward = new Map();
  const reverse = new Map();
  const add = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };
  for (const { from, to } of edges) {
    add(forward, from, to);
    add(reverse, to, from);
  }
  return { forward, reverse };
}

export function listComponentPointers(spec) {
  const result = [];
  const components = spec?.components;
  if (!components || typeof components !== "object") return result;
  for (const bucket of Object.keys(components).sort()) {
    const container = components[bucket];
    if (!container || typeof container !== "object") continue;
    for (const name of Object.keys(container).sort()) {
      result.push(toHashPointer(["components", bucket, name]));
    }
  }
  return result;
}

export function operationContextFromPointer(pointer) {
  const segments = decodeJsonPointer(pointer);
  if (segments.length < 3 || segments[0] !== "paths") return null;
  const methods = new Set(["get", "put", "post", "delete", "patch", "options", "head", "trace"]);
  if (!methods.has(segments[2])) return null;
  const relativePath = segments.slice(3);
  let direction = "unknown";
  if (relativePath.length > 0) {
    if (relativePath[0] === "requestBody" || relativePath[0] === "parameters") {
      direction = "request";
    } else if (relativePath[0] === "responses") {
      direction = "response";
    }
  }
  return {
    pointer: toHashPointer(segments.slice(0, 3)),
    path: segments[1],
    method: segments[2],
    direction,
    relativePath,
  };
}

export function transitiveDependencies(forward, startPointers) {
  const result = new Set();
  const queue = [...startPointers];
  const visited = new Set(startPointers);
  while (queue.length > 0) {
    const current = queue.shift();
    const next = forward.get(current);
    if (!next) continue;
    for (const target of next) {
      if (!visited.has(target)) {
        visited.add(target);
        result.add(target);
        queue.push(target);
      }
    }
  }
  return result;
}

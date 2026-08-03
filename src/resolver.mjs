export const REF_UNRESOLVED = Symbol("REF_UNRESOLVED");
export const REF_EXTERNAL = Symbol("REF_EXTERNAL");

export function encodeToken(token) {
  return String(token).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function decodeToken(token) {
  return String(token).replaceAll("~1", "/").replaceAll("~0", "~");
}

export function joinPointer(...segments) {
  if (segments.length === 0) return "";
  return `/${segments.map((segment) => encodeToken(segment)).join("/")}`;
}

export function appendPointer(pointer, ...segments) {
  const normalized = pointer === "/" ? "" : (pointer ?? "");
  const suffix = segments.map((segment) => encodeToken(segment)).join("/");
  if (normalized === "") return suffix ? `/${suffix}` : "";
  return suffix ? `${normalized}/${suffix}` : normalized;
}

export function parsePointer(pointer) {
  if (pointer === "" || pointer === "/") return [];
  return pointer.replace(/^\//, "").split("/").map(decodeToken);
}

export class Resolver {
  constructor(document) {
    this.document = document;
    this.warnings = [];
  }

  addWarning(code, pointer, detail) {
    this.warnings.push({ code, pointer, detail });
    return REF_UNRESOLVED;
  }

  lookup(pointer) {
    const segments = parsePointer(pointer);
    let current = this.document;
    for (const segment of segments) {
      if (current === null || typeof current !== "object" || !(segment in current)) {
        return undefined;
      }
      current = current[segment];
    }
    return current;
  }

  resolveRef(ref, fromPointer) {
    if (typeof ref !== "string" || ref.length === 0) {
      return this.addWarning("REF_INVALID", fromPointer, ref);
    }
    const hashIndex = ref.indexOf("#");
    const filePart = hashIndex === -1 ? ref : ref.slice(0, hashIndex);
    if (filePart.length > 0) {
      this.warnings.push({ code: "REF_EXTERNAL_UNSUPPORTED", pointer: fromPointer, detail: ref });
      return REF_EXTERNAL;
    }
    const fragment = hashIndex === -1 ? "" : ref.slice(hashIndex + 1);
    let pointer = decodeURIComponent(fragment);
    if (pointer === "" || pointer === "/") pointer = "";
    const target = this.lookup(pointer);
    if (target === undefined) {
      return this.addWarning("REF_BROKEN", fromPointer, ref);
    }
    return { node: target, pointer, ref };
  }
}

export function isRef(value) {
  return value !== null && typeof value === "object" && typeof value.$ref === "string";
}

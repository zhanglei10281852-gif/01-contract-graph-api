import { rules, severityOrder } from "./rules.mjs";
import { parsePointer } from "./resolver.mjs";

function componentFromPointer(pointer) {
  if (!pointer) return { kind: "unknown", ref: pointer };
  const parts = parsePointer(pointer);
  if (parts[0] === "components") {
    if (parts.length >= 3) {
      return { kind: parts[1], ref: `#/components/${parts[1]}/${parts[2]}` };
    }
    return { kind: "components", ref: `#/${parts.join("/")}` };
  }
  if (parts[0] === "paths") {
    const path = parts[1] ?? "";
    const pathDisplay = path.startsWith("/") ? path : `/${path}`;
    const method = parts[2] ? parts[2].toUpperCase() : "";
    return { kind: "operation", ref: method ? `${method} ${pathDisplay}` : pathDisplay };
  }
  return { kind: parts[0] ?? "unknown", ref: pointer };
}

export function sortIssues(issues) {
  return [...issues].sort((a, b) => {
    const severityDelta = severityOrder[a.severity] - severityOrder[b.severity];
    if (severityDelta !== 0) return severityDelta;
    const pointerA = a.afterPointer ?? a.beforePointer ?? "";
    const pointerB = b.afterPointer ?? b.beforePointer ?? "";
    if (pointerA !== pointerB) return pointerA.localeCompare(pointerB);
    if (a.ruleCode !== b.ruleCode) return a.ruleCode.localeCompare(b.ruleCode);
    const detailA = stableStringify(a.detail);
    const detailB = stableStringify(b.detail);
    return detailA.localeCompare(detailB);
  });
}

export function sortWarnings(warnings) {
  return [...warnings].sort((a, b) => {
    const specA = a.spec ?? "";
    const specB = b.spec ?? "";
    if (specA !== specB) return specA.localeCompare(specB);
    const pointerA = a.pointer ?? "";
    const pointerB = b.pointer ?? "";
    if (pointerA !== pointerB) return pointerA.localeCompare(pointerB);
    const codeA = a.code ?? "";
    const codeB = b.code ?? "";
    if (codeA !== codeB) return codeA.localeCompare(codeB);
    return stableStringify(a.detail).localeCompare(stableStringify(b.detail));
  });
}

function stableStringify(value) {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

export class ImpactTrace {
  constructor(operation) {
    this.operation = operation;
    this.chain = [];
    this.issues = [];
    this.seen = new Set();
  }

  withChain(chain, callback) {
    const previous = this.chain;
    this.chain = chain;
    try {
      callback();
    } finally {
      this.chain = previous;
    }
  }

  enterComponent(beforePointer, afterPointer, callback) {
    const before = componentFromPointer(beforePointer);
    const after = componentFromPointer(afterPointer);
    const entry = { beforePointer, afterPointer, before, after };
    this.chain.push(entry);
    try {
      callback();
    } finally {
      this.chain.pop();
    }
  }

  report(ruleCode, options = {}) {
    const rule = rules[ruleCode];
    const severity = options.severity ?? rule.severity;
    const beforePointer = options.beforePointer ?? null;
    const afterPointer = options.afterPointer ?? null;
    const detail = options.detail ?? null;
    const impactChain = this.buildImpactChain(beforePointer, afterPointer);

    const dedupeKey = [
      ruleCode,
      severity,
      beforePointer ?? "",
      afterPointer ?? "",
      stableStringify(detail),
      impactChain.map((item) => item.ref).join(">"),
    ].join("\u0000");

    if (this.seen.has(dedupeKey)) return;
    this.seen.add(dedupeKey);

    this.issues.push({
      ruleCode,
      severity,
      message: rule.message,
      pointer: afterPointer ?? beforePointer ?? "",
      beforePointer,
      afterPointer,
      detail,
      operation: this.operation,
      impact: impactChain,
    });
  }

  buildImpactChain(beforePointer, afterPointer) {
    const raw = [];
    if (this.operation) raw.push(componentFromPointer(this.operation.pointer));
    for (const entry of this.chain) {
      if (entry && entry.ref) {
        raw.push(entry);
      } else if (entry) {
        raw.push(entry.after ?? entry.before);
      }
    }
    if (afterPointer || beforePointer) raw.push(componentFromPointer(afterPointer ?? beforePointer));

    const chain = [];
    for (const item of raw) {
      if (!item) continue;
      const last = chain[chain.length - 1];
      if (!last || last.ref !== item.ref || last.kind !== item.kind) {
        chain.push(item);
      }
    }
    return chain;
  }
}

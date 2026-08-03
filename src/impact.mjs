import { decodeJsonPointer, operationContextFromPointer, isLocalComponentPointer, toHashPointer } from "./resolver.mjs";

export function componentRoot(pointer) {
  const segments = decodeJsonPointer(pointer);
  if (segments.length >= 3 && segments[0] === "components") {
    return toHashPointer(["components", segments[1], segments[2]]);
  }
  return null;
}

function ownerUnit(pointer) {
  return componentRoot(pointer) ?? pointer;
}

function describePointer(pointer) {
  const root = componentRoot(pointer);
  if (root && root !== pointer) {
    const remainder = decodeJsonPointer(pointer).slice(3).join("/");
    const rootSegments = decodeJsonPointer(root);
    return `${rootSegments[1]}.${rootSegments.slice(2).join("/")}${remainder ? "/" + remainder : ""}`;
  }
  if (root) {
    const segments = decodeJsonPointer(root);
    return `${segments[1]}.${segments.slice(2).join("/")}`;
  }
  const op = operationContextFromPointer(pointer);
  if (op) {
    const scope = op.direction === "request" ? "request" : op.direction === "response" ? "response" : "operation";
    return `${op.method.toUpperCase()} ${op.path} (${scope})`;
  }
  return pointer;
}

function directionOfPointer(pointer) {
  const op = operationContextFromPointer(pointer);
  if (!op) return "unknown";
  return op.direction;
}

function pathLevelContext(pointer) {
  const segments = decodeJsonPointer(pointer);
  if (segments.length < 3 || segments[0] !== "paths") return null;
  if (segments[2] === "parameters") {
    return {
      pointer: toHashPointer(["paths", segments[1]]),
      path: segments[1],
      direction: "request",
    };
  }
  if (segments.length === 2) {
    return {
      pointer: toHashPointer(["paths", segments[1]]),
      path: segments[1],
      direction: "unknown",
    };
  }
  return null;
}

export function buildUnitReverse(edges) {
  const reverse = new Map();
  const add = (key, value) => {
    if (!reverse.has(key)) reverse.set(key, new Set());
    reverse.get(key).add(value);
  };
  for (const { from, to } of edges) {
    if (!isLocalComponentPointer(to) && !componentRoot(to)) continue;
    const fromUnit = ownerUnit(from);
    const toUnit = componentRoot(to) ?? to;
    add(toUnit, fromUnit);
  }
  return reverse;
}

export function findAffectedOperations(changedPointer, reverseGraphOrEdges, options = {}) {
  const reverse = reverseGraphOrEdges instanceof Map ? reverseGraphOrEdges : buildUnitReverse(reverseGraphOrEdges ?? []);
  const startUnit = componentRoot(changedPointer) ?? changedPointer;
  const results = new Map();
  const parent = new Map();
  const visited = new Set([startUnit]);
  const queue = [startUnit];
  let depth = 0;
  const maxDepth = options.maxDepth ?? 64;

  while (queue.length > 0 && depth <= maxDepth) {
    const levelSize = queue.length;
    for (let i = 0; i < levelSize; i += 1) {
      const current = queue.shift();
      const callers = reverse.get(current);
      if (!callers) continue;
      for (const caller of [...callers].sort()) {
        if (visited.has(caller)) continue;
        visited.add(caller);
        parent.set(caller, current);

        if (caller.startsWith("#/paths/")) {
          const context = operationContextFromPointer(caller);
          const pathLevel = pathLevelContext(caller);
          if (context && !results.has(caller)) {
            const chain = buildChain(startUnit, caller, parent);
            results.set(caller, {
              pointer: context.pointer,
              touchPoint: caller,
              path: context.path,
              method: context.method,
              direction: directionOfPointer(caller),
              chain,
              chainLabels: chain.map(describePointer),
            });
          } else if (pathLevel && !results.has(caller)) {
            const chain = buildChain(startUnit, caller, parent);
            results.set(caller, {
              pointer: pathLevel.pointer,
              touchPoint: caller,
              path: pathLevel.path,
              method: null,
              direction: pathLevel.direction,
              chain,
              chainLabels: chain.map(describePointer),
            });
          }
          queue.push(caller);
        } else {
          queue.push(caller);
        }
      }
    }
    depth += 1;
  }

  return [...results.values()].sort((a, b) => a.touchPoint.localeCompare(b.touchPoint));
}

function buildChain(start, end, parent) {
  const chain = [end];
  let current = end;
  while (current !== start) {
    const next = parent.get(current);
    if (!next) break;
    chain.push(next);
    current = next;
  }
  chain.reverse();
  return chain;
}

import { escapeSegment, isPlainObject } from "./ref-resolver.mjs";

// 记录文档中每一处本地 $ref 的出现位置，得到「目标 -> 引用点列表」的反向索引。
export function buildReferenceIndex(spec) {
  const referrers = new Map();
  const walk = (node, pointer) => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${pointer}/${index}`));
      return;
    }
    if (!isPlainObject(node)) return;
    if (typeof node.$ref === "string" && node.$ref.startsWith("#/")) {
      const target = node.$ref.slice(1);
      if (!referrers.has(target)) referrers.set(target, []);
      referrers.get(target).push(pointer);
    }
    for (const [key, value] of Object.entries(node)) walk(value, `${pointer}/${escapeSegment(key)}`);
  };
  walk(spec, "");
  for (const sites of referrers.values()) sites.sort();
  return { referrers };
}

// /components/<类型>/<名称> 形式的组件根指针；不在组件内时返回 null。
export function componentRootOf(pointer) {
  if (typeof pointer !== "string" || !pointer.startsWith("/components/")) return null;
  const segments = pointer.split("/").slice(1);
  if (segments.length < 3) return null;
  return `/${segments.slice(0, 3).join("/")}`;
}

// 从被变更的组件出发，沿反向引用边回溯到位于 site（接口侧位置）之内的引用点，
// 输出「组件 -> ... -> 接口引用点」的完整影响链；找不到路径时退化为两端点。
export function impactChain(index, componentPointer, site) {
  const { referrers } = index;
  const visited = new Set([componentPointer]);
  const parent = new Map();
  const queue = [componentPointer];
  let found = null;

  while (queue.length > 0 && found === null) {
    const current = queue.shift();
    const root = componentRootOf(current);
    if (root !== null && root !== current) {
      // 引用点位于某个组件内部：继续回溯到所属组件
      if (!visited.has(root)) {
        visited.add(root);
        parent.set(root, current);
        queue.push(root);
      }
      continue;
    }
    for (const referrer of referrers.get(current) ?? []) {
      if (visited.has(referrer)) continue;
      visited.add(referrer);
      parent.set(referrer, current);
      // 引用点落在被比较子树之内，或引用点本身就是子树的祖先（如 $ref 参数、$ref 请求体）
      if (referrer === site || referrer.startsWith(`${site}/`) || site.startsWith(`${referrer}/`)) {
        found = referrer;
        break;
      }
      queue.push(referrer);
    }
  }

  if (found === null) return [componentPointer, site];

  const chain = [found];
  let node = found;
  while (node !== componentPointer) {
    node = parent.get(node);
    if (node === undefined) return [componentPointer, site];
    chain.unshift(componentRootOf(node) ?? node);
  }
  return chain.filter((entry, position) => position === 0 || entry !== chain[position - 1]);
}

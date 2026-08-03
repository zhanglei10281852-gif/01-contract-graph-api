import { rules } from "./catalog.mjs";
import { encodeJsonPointer } from "./resolver.mjs";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function memberKey(node) {
  if (!isObject(node)) return `literal:${stableStringify(node)}`;
  if (typeof node.$ref === "string") return `ref:${node.$ref}`;
  const skeleton = {
    type: node.type ?? null,
    format: node.format ?? null,
    required: Array.isArray(node.required) ? [...node.required].sort() : [],
    properties: isObject(node.properties) ? Object.keys(node.properties).sort() : [],
    allOf: Array.isArray(node.allOf) ? node.allOf.length : 0,
    oneOf: Array.isArray(node.oneOf) ? node.oneOf.length : 0,
    anyOf: Array.isArray(node.anyOf) ? node.anyOf.length : 0,
    items: isObject(node.items)
      ? typeof node.items.$ref === "string"
        ? `ref:${node.items.$ref}`
        : `type:${node.items.type ?? "any"}`
      : null,
    enum: Array.isArray(node.enum),
  };
  return `shape:${stableStringify(skeleton)}`;
}

function typeSet(type) {
  if (type === undefined) return null;
  const list = Array.isArray(type) ? type : [type];
  return new Set(list.map((item) => String(item)).sort());
}

function setsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function setDifference(a, b) {
  const result = [];
  for (const value of a) if (!b.has(value)) result.push(value);
  return result;
}

function enumValueSet(node) {
  if (!Array.isArray(node?.enum)) return null;
  return new Set(node.enum.map((value) => stableStringify(value)).sort());
}

function enumValueLabels(node, values) {
  if (!Array.isArray(node?.enum)) return values;
  const lookup = new Map(node.enum.map((value) => [stableStringify(value), value]));
  return values.map((key) => lookup.get(key));
}

function childPointer(base, ...segments) {
  const suffix = encodeJsonPointer(segments);
  if (!base) return suffix ? `#${suffix}` : "#";
  return suffix ? `${base}${suffix}` : base;
}

function finding(ruleCodeRequest, ruleCodeResponse, pointerBefore, pointerAfter, detail) {
  return { ruleCodeRequest, ruleCodeResponse, pointerBefore, pointerAfter, detail };
}

function compareReference(before, after, beforePointer, afterPointer, findings, recurse) {
  const beforeRef = before?.$ref;
  const afterRef = after?.$ref;
  if (beforeRef && afterRef && beforeRef !== afterRef) {
    findings.push(
      finding("SCHEMA_REFERENCE_CHANGED", "SCHEMA_REFERENCE_CHANGED", beforePointer, afterPointer, {
        before: beforeRef,
        after: afterRef,
      }),
    );
    return true;
  }
  if ((beforeRef && !afterRef) || (!beforeRef && afterRef)) {
    findings.push(
      finding("SCHEMA_REFERENCE_CHANGED", "SCHEMA_REFERENCE_CHANGED", beforePointer, afterPointer, {
        before: beforeRef ?? null,
        after: afterRef ?? null,
      }),
    );
    return true;
  }
  if (beforeRef && afterRef && beforeRef === afterRef) return true;
  return false;
}

function compareComposition(keyword, before, after, beforePointer, afterPointer, findings, recurse) {
  const beforeMembers = Array.isArray(before?.[keyword]) ? before[keyword] : [];
  const afterMembers = Array.isArray(after?.[keyword]) ? after[keyword] : [];

  const beforeMap = new Map();
  const afterMap = new Map();
  for (const member of beforeMembers) {
    const key = memberKey(member);
    if (!beforeMap.has(key)) beforeMap.set(key, []);
    beforeMap.get(key).push(member);
  }
  for (const member of afterMembers) {
    const key = memberKey(member);
    if (!afterMap.has(key)) afterMap.set(key, []);
    afterMap.get(key).push(member);
  }

  const allKeys = new Set([...beforeMap.keys(), ...afterMap.keys()]);
  for (const key of [...allKeys].sort()) {
    const beforeList = beforeMap.get(key) ?? [];
    const afterList = afterMap.get(key) ?? [];
    const common = Math.min(beforeList.length, afterList.length);
    for (let index = 0; index < common; index += 1) {
      recurse(beforeList[index], afterList[index], childPointer(beforePointer, keyword, index), childPointer(afterPointer, keyword, index));
    }
    if (beforeList.length > afterList.length) {
      for (let index = common; index < beforeList.length; index += 1) {
        findings.push(memberRemovedFinding(keyword, childPointer(beforePointer, keyword, index), childPointer(afterPointer, keyword), "removed", key));
      }
    } else if (afterList.length > beforeList.length) {
      for (let index = common; index < afterList.length; index += 1) {
        findings.push(memberAddedFinding(keyword, childPointer(beforePointer, keyword), childPointer(afterPointer, keyword, index), "added", key));
      }
    }
  }
}

function memberAddedFinding(keyword, beforePointer, afterPointer, change, key) {
  if (keyword === "allOf") {
    return finding("SCHEMA_ALLOF_MEMBER_ADDED_REQUEST", "SCHEMA_ALLOF_MEMBER_ADDED_RESPONSE", beforePointer, afterPointer, { change, member: key });
  }
  if (keyword === "oneOf") {
    return finding("SCHEMA_ONEOF_MEMBER_ADDED_REQUEST", "SCHEMA_ONEOF_MEMBER_ADDED_RESPONSE", beforePointer, afterPointer, { change, member: key });
  }
  return finding("SCHEMA_ANYOF_MEMBER_ADDED_REQUEST", "SCHEMA_ANYOF_MEMBER_ADDED_RESPONSE", beforePointer, afterPointer, { change, member: key });
}

function memberRemovedFinding(keyword, beforePointer, afterPointer, change, key) {
  if (keyword === "allOf") {
    return finding("SCHEMA_ALLOF_MEMBER_REMOVED_REQUEST", "SCHEMA_ALLOF_MEMBER_REMOVED_RESPONSE", beforePointer, afterPointer, { change, member: key });
  }
  if (keyword === "oneOf") {
    return finding("SCHEMA_ONEOF_MEMBER_REMOVED_REQUEST", "SCHEMA_ONEOF_MEMBER_REMOVED_RESPONSE", beforePointer, afterPointer, { change, member: key });
  }
  return finding("SCHEMA_ANYOF_MEMBER_REMOVED_REQUEST", "SCHEMA_ANYOF_MEMBER_REMOVED_RESPONSE", beforePointer, afterPointer, { change, member: key });
}

export function compareSchemas(before, after, options = {}) {
  const findings = [];
  const baseBefore = options.pointerBefore ?? "#";
  const baseAfter = options.pointerAfter ?? "#";

  const compareNode = (nodeBefore, nodeAfter, pointerBefore, pointerAfter) => {
    if (nodeBefore === nodeAfter) return;

    const beforeIsObject = isObject(nodeBefore);
    const afterIsObject = isObject(nodeAfter);
    if (!beforeIsObject || !afterIsObject) {
      if (stableStringify(nodeBefore) !== stableStringify(nodeAfter)) {
        findings.push(
          finding("SCHEMA_TYPE_CHANGED", "SCHEMA_TYPE_CHANGED", pointerBefore, pointerAfter, {
            before: nodeBefore ?? null,
            after: nodeAfter ?? null,
          }),
        );
      }
      return;
    }

    if (compareReference(nodeBefore, nodeAfter, pointerBefore, pointerAfter, findings, compareNode)) return;

    const beforeType = typeSet(nodeBefore.type);
    const afterType = typeSet(nodeAfter.type);
    if (beforeType && afterType && !setsEqual(beforeType, afterType)) {
      findings.push(
        finding("SCHEMA_TYPE_CHANGED", "SCHEMA_TYPE_CHANGED", childPointer(pointerBefore, "type"), childPointer(pointerAfter, "type"), {
          before: [...beforeType],
          after: [...afterType],
        }),
      );
    }

    const beforeNullable = nodeBefore.nullable === true;
    const afterNullable = nodeAfter.nullable === true;
    if (beforeNullable !== afterNullable) {
      if (beforeNullable && !afterNullable) {
        findings.push(
          finding("SCHEMA_NULLABILITY_TIGHTENED", "SCHEMA_NULLABILITY_TIGHTENED_RESPONSE", childPointer(pointerBefore, "nullable"), childPointer(pointerAfter, "nullable"), {
            before: true,
            after: false,
          }),
        );
      } else {
        findings.push(
          finding("SCHEMA_NULLABILITY_LOOSENED_REQUEST", "SCHEMA_NULLABILITY_LOOSENED", childPointer(pointerBefore, "nullable"), childPointer(pointerAfter, "nullable"), {
            before: false,
            after: true,
          }),
        );
      }
    }

    const beforeEnum = enumValueSet(nodeBefore);
    const afterEnum = enumValueSet(nodeAfter);
    if (beforeEnum && afterEnum) {
      const removed = setDifference(beforeEnum, afterEnum).sort();
      const added = setDifference(afterEnum, beforeEnum).sort();
      if (removed.length > 0) {
        findings.push(
          finding("SCHEMA_ENUM_VALUE_REMOVED_REQUEST", "SCHEMA_ENUM_VALUE_REMOVED_RESPONSE", childPointer(pointerBefore, "enum"), childPointer(pointerAfter, "enum"), {
            removed: enumValueLabels(nodeBefore, removed),
          }),
        );
      }
      if (added.length > 0) {
        findings.push(
          finding("SCHEMA_ENUM_VALUE_ADDED_REQUEST", "SCHEMA_ENUM_VALUE_ADDED_RESPONSE", childPointer(pointerBefore, "enum"), childPointer(pointerAfter, "enum"), {
            added: enumValueLabels(nodeAfter, added),
          }),
        );
      }
    } else if (!beforeEnum && afterEnum) {
      findings.push(
        finding("SCHEMA_ENUM_CONSTRAINT_ADDED_REQUEST", "SCHEMA_ENUM_CONSTRAINT_ADDED_RESPONSE", childPointer(pointerBefore, "enum"), childPointer(pointerAfter, "enum"), {
          values: enumValueLabels(nodeAfter, [...afterEnum].sort()),
        }),
      );
    } else if (beforeEnum && !afterEnum) {
      findings.push(
        finding("SCHEMA_ENUM_CONSTRAINT_REMOVED_REQUEST", "SCHEMA_ENUM_CONSTRAINT_REMOVED_RESPONSE", childPointer(pointerBefore, "enum"), childPointer(pointerAfter, "enum"), {
          previous: enumValueLabels(nodeBefore, [...beforeEnum].sort()),
        }),
      );
    }

    const beforeRequired = new Set(Array.isArray(nodeBefore.required) ? nodeBefore.required : []);
    const afterRequired = new Set(Array.isArray(nodeAfter.required) ? nodeAfter.required : []);
    const requiredAdded = setDifference(afterRequired, beforeRequired).sort();
    const requiredRemoved = setDifference(beforeRequired, afterRequired).sort();
    if (requiredAdded.length > 0) {
      findings.push(
        finding("SCHEMA_REQUIRED_ADDED_REQUEST", "SCHEMA_REQUIRED_ADDED_RESPONSE", childPointer(pointerBefore, "required"), childPointer(pointerAfter, "required"), {
          added: requiredAdded,
        }),
      );
    }
    if (requiredRemoved.length > 0) {
      findings.push(
        finding("SCHEMA_REQUIRED_REMOVED_REQUEST", "SCHEMA_REQUIRED_REMOVED_RESPONSE", childPointer(pointerBefore, "required"), childPointer(pointerAfter, "required"), {
          removed: requiredRemoved,
        }),
      );
    }

    const beforeProps = isObject(nodeBefore.properties) ? nodeBefore.properties : {};
    const afterProps = isObject(nodeAfter.properties) ? nodeAfter.properties : {};
    const beforePropNames = new Set(Object.keys(beforeProps));
    const afterPropNames = new Set(Object.keys(afterProps));
    for (const name of [...beforePropNames].sort()) {
      if (!afterPropNames.has(name)) {
        findings.push(
          finding("SCHEMA_PROPERTY_REMOVED_REQUEST", "SCHEMA_PROPERTY_REMOVED_RESPONSE", childPointer(pointerBefore, "properties", name), childPointer(pointerAfter, "properties"), {
            property: name,
          }),
        );
      }
    }
    for (const name of [...afterPropNames].sort()) {
      if (!beforePropNames.has(name)) {
        findings.push(
          finding("SCHEMA_PROPERTY_ADDED", "SCHEMA_PROPERTY_ADDED", childPointer(pointerBefore, "properties"), childPointer(pointerAfter, "properties", name), {
            property: name,
            required: afterRequired.has(name),
          }),
        );
      }
    }
    for (const name of [...beforePropNames].sort()) {
      if (afterPropNames.has(name)) {
        compareNode(beforeProps[name], afterProps[name], childPointer(pointerBefore, "properties", name), childPointer(pointerAfter, "properties", name));
      }
    }

    if (isObject(nodeBefore.items) || isObject(nodeAfter.items)) {
      compareNode(nodeBefore.items ?? {}, nodeAfter.items ?? {}, childPointer(pointerBefore, "items"), childPointer(pointerAfter, "items"));
    }

    compareComposition("allOf", nodeBefore, nodeAfter, pointerBefore, pointerAfter, findings, compareNode);
    compareComposition("oneOf", nodeBefore, nodeAfter, pointerBefore, pointerAfter, findings, compareNode);
    compareComposition("anyOf", nodeBefore, nodeAfter, pointerBefore, pointerAfter, findings, compareNode);

    if (isObject(nodeBefore.additionalProperties) || isObject(nodeAfter.additionalProperties)) {
      const beforeAp = isObject(nodeBefore.additionalProperties) ? nodeBefore.additionalProperties : null;
      const afterAp = isObject(nodeAfter.additionalProperties) ? nodeAfter.additionalProperties : null;
      if (beforeAp || afterAp) {
        compareNode(beforeAp ?? {}, afterAp ?? {}, childPointer(pointerBefore, "additionalProperties"), childPointer(pointerAfter, "additionalProperties"));
      }
    }
  };

  compareNode(before, after, baseBefore, baseAfter);
  return findings;
}

export function materializeFinding(findingItem, direction) {
  const ruleCode = direction === "response" ? findingItem.ruleCodeResponse : findingItem.ruleCodeRequest;
  const rule = rules[ruleCode];
  return {
    ruleCode,
    ruleNumber: rule.number,
    severity: rule.severity,
    message: rule.message,
    pointerBefore: findingItem.pointerBefore,
    pointerAfter: findingItem.pointerAfter,
    detail: findingItem.detail,
  };
}

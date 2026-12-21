import { z } from "zod";
import { ContractExtractionSchema } from "./extractionSchema";

// Preserve real enum constraints, but omit Zod's numeric/string bounds that the
// structured output API doesn't support. Field names are not schema keywords.
function strictNode(node: z.core.JSONSchema.BaseSchema | boolean): Record<string, unknown> {
  if (typeof node === "boolean" || !node.type || Array.isArray(node.type)) {
    throw new Error("Contract output requires an inline schema with one type per field.");
  }
  const result: Record<string, unknown> = { type: node.type };
  if (node.description) result.description = node.description;
  if (node.enum) result.enum = node.enum;
  if (node.type === "object") {
    const entries = Object.entries(node.properties ?? {});
    result.properties = Object.fromEntries(entries.map(([key, schema]) => [key, strictNode(schema)]));
    result.required = entries.map(([key]) => key);
    result.additionalProperties = false;
  } else if (node.type === "array" && node.items && !Array.isArray(node.items)) {
    result.items = strictNode(node.items);
  }
  return result;
}

export function toStrictJsonSchema(schema: z.ZodType) {
  return strictNode(z.toJSONSchema(schema, { reused: "inline", cycles: "throw" }));
}

export const CONTRACT_OUTPUT_FORMAT = {
  type: "json_schema" as const,
  schema: toStrictJsonSchema(ContractExtractionSchema),
};

// The API rejects the full grammar with a 400. Hoist the repeated source
// envelope into a single array while retaining every typed value and enum.
type Node = { properties?: Record<string, Node>; required?: string[] };
const compact = structuredClone(CONTRACT_OUTPUT_FORMAT.schema);
const paths: string[] = [];
function compactSources(node: Node, prefix = "") {
  for (const [name, child] of Object.entries(node.properties ?? {})) {
    const path = prefix + name;
    if (child.properties?.found && child.properties.value) {
      paths.push(path);
      if (child.properties.basis) {
        child.properties = { basis: child.properties.basis, value: child.properties.value };
        child.required = ["basis", "value"];
      } else {
        node.properties![name] = child.properties.value;
      }
    } else compactSources(child, `${path}.`);
  }
}
compactSources(compact);
const Sources = z.array(z.object({
  field: z.enum(paths), found: z.boolean(), page: z.int(), quote: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
}));
(compact.properties as Record<string, unknown>).sources = toStrictJsonSchema(Sources);
(compact.required as string[]).push("sources");
export const COMPACT_OUTPUT_FORMAT = { type: "json_schema" as const, schema: compact };

export function parseCompactExtraction(raw: unknown) {
  const { sources, ...values } = z.looseObject({ sources: Sources }).parse(raw);
  const byPath = new Map(sources.map((source) => [source.field, source]));
  if (byPath.size !== sources.length) throw new Error("Duplicate source.");
  for (const path of paths) {
    const [group, key] = path.split(".");
    const parent = key ? values[group] as Record<string, unknown> : values;
    const value = parent[key ?? group];
    const evidence = byPath.get(path) ?? { found: false, page: 0, quote: "", confidence: "low" };
    const data = value && typeof value === "object" && "basis" in value ? value : { value };
    parent[key ?? group] = { ...data, ...evidence };
  }
  return ContractExtractionSchema.parse(values);
}

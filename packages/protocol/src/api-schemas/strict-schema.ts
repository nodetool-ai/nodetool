import { z } from "zod";

type Schema = z.core.$ZodType;
type Def = Record<string, unknown> & { type: string };

/**
 * A copy of `schema` in which every object without a catchall refuses keys it
 * does not declare. An object with a catchall, such as a passthrough object,
 * keeps it. Checks, defaults and transforms stay as they are.
 */
export function strictSchema<T extends Schema>(schema: T): T {
  return convert(schema, new Map()) as T;
}

function convert(schema: Schema, done: Map<Schema, Schema>): Schema {
  const known = done.get(schema);
  if (known) return known;
  const def = schema._zod.def as unknown as Def;
  const child = (value: unknown): Schema => convert(value as Schema, done);
  let next: Partial<Def> | null = null;
  switch (def.type) {
    case "object": {
      const shape = Object.fromEntries(
        Object.entries(def.shape as Record<string, Schema>).map(([key, field]) => [key, child(field)])
      );
      next = { shape, catchall: def.catchall ? child(def.catchall) : z.never() };
      break;
    }
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "nonoptional":
    case "readonly":
    case "catch":
      next = { innerType: child(def.innerType) };
      break;
    case "array":
      next = { element: child(def.element) };
      break;
    case "record":
      next = { keyType: child(def.keyType), valueType: child(def.valueType) };
      break;
    case "tuple":
      next = { items: (def.items as Schema[]).map(child), rest: def.rest ? child(def.rest) : null };
      break;
    case "union":
      next = { options: (def.options as Schema[]).map(child) };
      break;
    case "pipe":
      next = { in: child(def.in), out: child(def.out) };
      break;
    case "lazy": {
      const getter = def.getter as () => Schema;
      next = { getter: () => child(getter()) };
      break;
    }
    case "intersection":
      // Each side of an intersection sees the keys of the other side.
      throw new Error("strictSchema does not support an intersection");
    default:
      done.set(schema, schema);
      return schema;
  }
  // A spread would read the getter of a factory default once and keep its value.
  const nextDef = Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors(def),
      ...Object.fromEntries(
        Object.entries(next).map(([key, value]) => [key, { value, enumerable: true, writable: true, configurable: true }])
      )
    }
  );
  const copy = (schema as unknown as { clone(def: unknown): Schema }).clone(nextDef);
  done.set(schema, copy);
  return copy;
}

interface IssueLike {
  code: string;
  path: readonly PropertyKey[];
  keys?: readonly string[];
  errors?: readonly (readonly IssueLike[])[];
}

/** `clips[3].lut` for the path `["clips", 3, "lut"]`. */
function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const part of path) {
    out += typeof part === "number" ? `[${part}]` : `${out ? "." : ""}${String(part)}`;
  }
  return out;
}

/**
 * The paths of the keys a strict schema refused, or null when any issue has
 * another cause. A union branch counts when unknown keys are its only issues.
 */
export function unknownFieldPaths(issues: readonly IssueLike[]): string[] | null {
  const found: string[] = [];
  const collect = (list: readonly IssueLike[], prefix: readonly PropertyKey[]): boolean => {
    for (const issue of list) {
      const at = [...prefix, ...issue.path];
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys ?? []) found.push(formatPath([...at, key]));
      } else if (issue.code === "invalid_union" && issue.errors) {
        const before = found.length;
        const branch = issue.errors.find((errors) => {
          found.length = before;
          return errors.length > 0 && collect(errors, at);
        });
        if (!branch) return false;
      } else {
        return false;
      }
    }
    return true;
  };
  return collect(issues, []) && found.length > 0 ? [...new Set(found)].sort() : null;
}

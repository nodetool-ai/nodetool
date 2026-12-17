// Compiles a Zod 4 schema to one plain parse function. The schema stays the
// only rule: every check the compiler does not know runs the schema's own
// check, every type it does not know runs the schema's own safeParse, and a
// value that fails goes to the full Zod parse, which makes the error.
//
// parse(value) returns the output, or FAIL. `state.unknown` is true after a
// parse that dropped an undeclared key, and only then does a caller need the
// stripped-path walk.
export const FAIL = Symbol("fail");

export function compileSchema(root) {
  const constants = [];
  const constant = (value) => `c[${constants.push(value) - 1}]`;
  const functions = [];
  const names = new Map();
  const stats = { functions: 0, zodTypes: 0, zodChecks: 0 };

  const viaZod = (schema) => {
    stats.zodTypes++;
    const c = constant(schema);
    return `const r = ${c}.safeParse(v); return r.success ? r.data : F;`;
  };

  /** Code that checks `x` in place. Returns null for a check that only Zod can run. */
  function inlineCheck(check, x) {
    const d = check._zod.def;
    switch (d.check) {
      case "number_format":
        return d.format === "safeint" ? `if (!Number.isSafeInteger(${x})) return F;` : null;
      case "greater_than":
        return `if (!(${x} ${d.inclusive ? ">=" : ">"} ${d.value})) return F;`;
      case "less_than":
        return `if (!(${x} ${d.inclusive ? "<=" : "<"} ${d.value})) return F;`;
      case "max_length":
        return `if (${x}.length > ${d.maximum}) return F;`;
      case "min_length":
        return `if (${x}.length < ${d.minimum}) return F;`;
      default:
        return null;
    }
  }
  function checks(schema, x) {
    let code = "";
    // A number or string format schema is its own first check.
    const list = [...(schema._zod.traits?.has("$ZodCheck") ? [schema] : []), ...(schema._zod.def.checks ?? [])];
    for (const check of list) {
      const inline = inlineCheck(check, x);
      if (inline !== null) {
        code += inline;
        continue;
      }
      stats.zodChecks++;
      const c = constant(check);
      code += `{ const p = { value: ${x}, issues: [] }; const w = ${c}._zod.def.when; if (!w || w(p)) { if (${c}._zod.check(p) instanceof Promise) return F; if (p.issues.length) return F; ${x} = p.value; } }`;
    }
    return code;
  }

  /** Primitive types inline into their parent. */
  function primitive(schema, x) {
    const d = schema._zod.def;
    if (d.coerce) return null;
    switch (d.type) {
      case "string":
        return `if (typeof ${x} !== "string") return F;${checks(schema, x)}`;
      case "number":
        return `if (typeof ${x} !== "number" || !Number.isFinite(${x})) return F;${checks(schema, x)}`;
      case "boolean":
        return d.checks?.length ? null : `if (typeof ${x} !== "boolean") return F;`;
      case "enum":
      case "literal": {
        const values = d.type === "enum" ? Object.values(d.entries) : d.values;
        if (d.checks?.length) return null;
        return values.length <= 3
          ? `if (${values.map((v) => `${x} !== ${JSON.stringify(v)}`).join(" && ")}) return F;`
          : `if (!${constant(new Set(values))}.has(${x})) return F;`;
      }
      case "unknown":
      case "any":
        return d.checks?.length ? null : "";
      case "nullable": {
        const inner = primitive(d.innerType, x);
        return inner === null || d.checks?.length ? null : `if (${x} !== null) { ${inner} }`;
      }
      default:
        return null;
    }
  }
  const use = (schema, x) => primitive(schema, x) ?? `${x} = ${fn(schema)}(${x}); if (${x} === F) return F;`;

  function body(schema) {
    const d = schema._zod.def;
    switch (d.type) {
      case "optional":
      case "exactOptional":
        return d.checks?.length ? viaZod(schema) : `if (v === undefined) return undefined; ${use(d.innerType, "v")} return v;`;
      case "nullable":
        return d.checks?.length ? viaZod(schema) : `if (v === null) return null; ${use(d.innerType, "v")} return v;`;
      case "array":
        return `if (!Array.isArray(v)) return F; const n = v.length; const o = new Array(n); for (let i = 0; i < n; i++) { let x = v[i]; ${use(d.element, "x")} o[i] = x; } v = o; ${checks(schema, "v")} return v;`;
      case "record":
        // Only a plain string key, as in every record of the document.
        if (d.keyType._zod.def.type !== "string" || d.keyType._zod.def.checks?.length) return viaZod(schema);
        return `if (typeof v !== "object" || v === null || Array.isArray(v)) return F; const o = {}; for (const k of Object.keys(v)) { if (k === "__proto__") return F; let x = v[k]; ${use(d.valueType, "x")} o[k] = x; } v = o; ${checks(schema, "v")} return v;`;
      case "union": {
        if (d.checks?.length) return viaZod(schema);
        if (d.discriminator) {
          const map = new Map();
          for (const option of d.options) {
            const tag = option._zod.def.shape?.[d.discriminator]?._zod.def;
            if (tag?.type !== "literal") return viaZod(schema);
            for (const value of tag.values) map.set(value, option);
          }
          return `if (typeof v !== "object" || v === null) return F; switch (v[${JSON.stringify(d.discriminator)}]) { ${[...map].map(([value, option]) => `case ${JSON.stringify(value)}: return ${fn(option)}(v);`).join(" ")} } return F;`;
        }
        return `let r; const u = s.unknown; ${d.options.map((option) => `s.unknown = u; r = ${fn(option)}(v); if (r !== F) return r;`).join(" ")} return F;`;
      }
      case "object": {
        if (d.catchall && !["never", "unknown"].includes(d.catchall._zod.def.type)) return viaZod(schema);
        const keys = Object.keys(d.shape);
        let code = `if (typeof v !== "object" || v === null || Array.isArray(v)) return F; const o = {}; let x, n = 0;`;
        for (const key of keys) {
          const k = JSON.stringify(key);
          let field = d.shape[key];
          let absent;
          const kind = field._zod.def.type;
          if ((kind === "optional" || kind === "exactOptional") && !field._zod.def.checks?.length) {
            absent = `if (${k} in v) { n++; o[${k}] = undefined; }`;
            field = field._zod.def.innerType;
          } else if (kind === "default") {
            absent = `if (${k} in v) n++; o[${k}] = ${constant(field._zod.def)}.defaultValue;`;
            field = field._zod.def.innerType;
          } else if (kind === "unknown" || kind === "any") {
            absent = `if (${k} in v) { n++; o[${k}] = undefined; }`;
          } else absent = "return F;";
          code += `x = v[${k}]; if (x !== undefined) { n++; ${use(field, "x")} o[${k}] = x; } else { ${absent} }`;
        }
        const type = d.catchall?._zod.def.type;
        if (type === "never") code += "if (Object.keys(v).length !== n) return F;";
        else if (type === "unknown") code += `if (Object.keys(v).length !== n) for (const k of Object.keys(v)) if (!${constant(new Set(keys))}.has(k)) o[k] = v[k];`;
        else code += "if (Object.keys(v).length !== n) s.unknown = true;";
        return `${code} v = o; ${checks(schema, "v")} return v;`;
      }
      default: {
        const inline = primitive(schema, "v");
        return inline === null ? viaZod(schema) : `${inline} return v;`;
      }
    }
  }
  function fn(schema) {
    let name = names.get(schema);
    if (!name) {
      name = `f${names.size}`;
      names.set(schema, name);
      functions.push(`function ${name}(v) { ${body(schema)} }`);
      stats.functions++;
    }
    return name;
  }
  const entry = fn(root);
  const state = { unknown: false };
  const source = `"use strict"; ${functions.join("\n")}\nreturn ${entry};`;
  const run = new Function("c", "F", "s", source)(constants, FAIL, state);
  return {
    state,
    stats: { ...stats, sourceBytes: source.length },
    parse(value) {
      state.unknown = false;
      return run(value);
    }
  };
}

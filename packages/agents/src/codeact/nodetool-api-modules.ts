/**
 * Static-analysis-driven virtual ES modules for the `nodetool.*` object model
 * and the retired `tools.*` migration trap.
 *
 * Replaces the monolithic string prelude (`NODETOOL_PRELUDE` /
 * `NODETOOL_API_PRELUDE_FULL` / `TOOLS_PRELUDE`). Ordinary Code nodes and
 * scripts that never reference `nodetool` or `tools` mount zero virtual
 * modules, inject zero imports, and skip toolbelt assembly completely.
 *
 * Dynamic property access (`nodetool[k]`), reflection (`Object.keys(nodetool)`)
 * and bare references mount every member, because analysis cannot name the one
 * they reach.
 */
import {
  analyzeNodetoolSurfaceFromCode,
  type NodetoolSurfaceAnalysis
} from "@nodetool-ai/node-sdk/code-analysis";

import { GRAPH_JSON_PRELUDE } from "../graph-dsl-core.js";
import { DSL_SOURCE_LINES_PRELUDE } from "../graph-dsl-source-lines.js";
import {
  CODEACT_GUEST_BINARY_TIMEOUT_MAX_S,
  CODEACT_GUEST_WAIT_MAX_MS,
  NODETOOL_API_NAMESPACE_TOOLS
} from "./nodetool-api.js";
import {
  NODETOOL_API_MEMBER_NAMES,
  NODETOOL_API_MEMBER_SOURCES
} from "./nodetool-api-members.js";

export const NODETOOL_API_SPECIFIER_PREFIX = "nodetool:api/";
export const NODETOOL_ROOT_SPECIFIER = `${NODETOOL_API_SPECIFIER_PREFIX}nodetool`;
export const NODETOOL_TOOLS_SPECIFIER = `${NODETOOL_API_SPECIFIER_PREFIX}tools`;
const RUNTIME_SPECIFIER = `${NODETOOL_API_SPECIFIER_PREFIX}runtime`;
const GRAPH_DSL_SPECIFIER = `${NODETOOL_API_SPECIFIER_PREFIX}graph-dsl`;
const WORKFLOWS_CAPABILITY_SPECIFIER = "@nodetool-ai/sandbox-nodetool/workflows";

/** Members that work purely on sandbox globals without the host toolbelt. */
const BELTLESS_MEMBERS: ReadonlySet<string> = new Set(["secrets", "batch"]);

const RUNTIME_MODULE_SOURCE = `
export const __WAIT_MAX_MS = ${CODEACT_GUEST_WAIT_MAX_MS};
export const __BINARY_TIMEOUT_MAX_S = ${CODEACT_GUEST_BINARY_TIMEOUT_MAX_S};

export const __callBeltTool = (name) => async (args) => {
  if (typeof __callTool !== "function") {
    throw new Error("tool call failed: " + name + " (no tools in this environment)");
  }
  const __r = await __callTool(
    name,
    JSON.stringify(args === undefined ? {} : args)
  );
  if (!__r || __r.ok !== true) {
    throw new Error(__r && __r.error ? __r.error : "tool call failed: " + name);
  }
  return __r.result;
};

const __belt = new Set(typeof __toolNames !== "undefined" && Array.isArray(__toolNames) ? __toolNames : []);
export const __has = (name) => __belt.has(name);

export const __need = (name) => {
  if (!__belt.has(name)) {
    throw new Error(
      'nodetool: tool "' + name + '" is not in this toolbelt, so this ' +
      "method is unavailable here. nodetool.searchTools() lists what is."
    );
  }
  return __callBeltTool(name);
};

export const __merge = (a, b) => Object.assign({}, a || {}, b || {});

export const __binaryArgs = (args) => {
  if (typeof args.timeout_seconds === "number") {
    args.timeout_seconds = Math.min(args.timeout_seconds, __BINARY_TIMEOUT_MAX_S);
  }
  return args;
};

export const __vector = (name, method) => {
  if (!__belt.has(name)) {
    throw new Error(
      "nodetool.collections." + method + ": this session has no collection " +
      "bound for indexing or direct search, so only list() and " +
      "query(collection, text) work here. Index documents with the vector " +
      "nodes in a workflow or in the collections UI " +
      "(skill: nodetool-rag-indexing)."
    );
  }
  return __callBeltTool(name);
};

export const __named = (nameOrOpts, opts, method) => {
  const args =
    nameOrOpts && typeof nameOrOpts === "object"
      ? __merge(nameOrOpts, opts)
      : __merge(opts, { name: nameOrOpts });
  if (typeof args.name !== "string" || args.name.trim() === "") {
    throw new Error(
      "nodetool." + method + ": a name is required. Pass it first — " +
      "nodetool." + method + '("My name", {...}) — or in the options ' +
      'object as {name: "My name"}.'
    );
  }
  return args;
};

export const __jobId = (idOrJob, method) => {
  if (typeof idOrJob === "string" && idOrJob) return idOrJob;
  if (idOrJob && typeof idOrJob === "object") {
    const id = idOrJob.job_id || idOrJob.id;
    if (typeof id === "string" && id) return id;
  }
  throw new Error(
    "nodetool.jobs." + method + ": no job id. Pass the id string, or the " +
    "record nodetool.workflows.start() returned (its id is job_id)."
  );
};

export const __generationId = (idOrRecord, method) => {
  if (typeof idOrRecord === "string" && idOrRecord) return idOrRecord;
  if (idOrRecord && typeof idOrRecord === "object") {
    const id = idOrRecord.generation_id;
    if (typeof id === "string" && id) return id;
  }
  throw new Error(
    "nodetool.generations." + method + ": no generation id. Pass the id " +
    "string, or the record a generate* call returned (its id is generation_id)."
  );
};

export const __webArgs = (opts, aliases, field, query) => {
  const args = __merge(opts);
  const provider = args.provider;
  delete args.provider;
  if (provider !== undefined) args.backend = aliases[provider] || provider;
  args[field] = String(query === undefined || query === null ? "" : query);
  return args;
};

export const __model = (m) => {
  if (m && typeof m === "object") {
    const id = m.model_id || m.model || m.id;
    if (m.provider && id) return { provider: m.provider, model: id };
  }
  if (typeof m === "string" && m.indexOf("/") > 0) {
    return {
      provider: m.slice(0, m.indexOf("/")),
      model: m.slice(m.indexOf("/") + 1)
    };
  }
  throw new Error(
    "nodetool: a model is required — pass a nodetool.models.find/pick " +
    'result, {provider, model_id}, or "provider/model_id". Use ' +
    'await nodetool.models.pick("<capability>") to resolve one.'
  );
};

const __GUEST_GLOBALS = {
  image: "Probing and editing pixels is \`image.*\`; generating a picture is \`nodetool.media.generateImage\`.",
  audio: "Sample-level work is \`audio.*\`; generating speech or music is \`nodetool.media.speak\`/\`generateMusic\`.",
  video: "Frame and container work is \`video.*\`; generating a clip is \`nodetool.media.generateVideo\`, and probing or editing a workspace file is \`nodetool.media.probe\`/\`edit\`.",
  canvas: "Drawing is \`canvas.*\`.",
  media: "The bare \`media.*\` global holds byte helpers; the tools are \`nodetool.media.*\`.",
  format: "Text and table formatting is \`format.*\`.",
  workspace: "Run files are \`workspace.*\`; the library is \`nodetool.assets.*\`.",
  fetch: "The network is the \`fetch\` global, or \`nodetool.web.fetch\`."
};

// A capability module whose name the model used as a namespace, such as
// \`nodetool.entities\`: name the import that serves it.
const __moduleHint = (prop) => {
  if (typeof __toolModules !== "object" || __toolModules === null) return "";
  const names = Object.keys(__toolModules)
    .filter((name) => __toolModules[name] === prop)
    .sort();
  if (names.length === 0) return "";
  return ". \`" + prop + "\` is a capability module, not a nodetool namespace: " +
    "import { " + names.slice(0, 6).join(", ") + " } from " +
    '"@nodetool-ai/sandbox-nodetool/' + prop + '"' +
    (names.length > 6 ? " (" + names.length + " exports)" : "") + ".";
};

const __missing = (message) =>
  new Proxy(function () {}, {
    apply() {
      throw new Error(message);
    },
    get(target, prop) {
      if (typeof prop !== "string" || prop === "then") return target[prop];
      return __missing(message);
    }
  });

const __nearest = (prop, names) => {
  const flatten = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const want = flatten(prop);
  let best = null;
  for (const name of names) {
    const have = flatten(name);
    if (have === want) return name;
    if (have.length === 0) continue;
    const near = want.indexOf(have) === 0 || have.indexOf(want) === 0;
    if (near && (best === null || have.length > flatten(best).length)) {
      best = name;
    }
  }
  return best;
};

export const __guard = (path, obj, knownNames) => {
  const wrapped = Object.create(null);
  const rawKeys = Object.keys(obj);
  for (const key of rawKeys) {
    const value = obj[key];
    wrapped[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? __guard(path + "." + key, value)
        : value;
  }
  const names = (knownNames || rawKeys).slice().sort();
  return new Proxy(wrapped, {
    get(target, prop) {
      if (
        typeof prop !== "string" ||
        prop === "then" ||
        prop === "toJSON" ||
        prop === "inspect" ||
        Object.prototype.hasOwnProperty.call(target, prop)
      ) {
        return target[prop];
      }
      const nearest = __nearest(prop, names);
      const global = path === "nodetool" ? __GUEST_GLOBALS[prop] : undefined;
      const module = path === "nodetool" && !global ? __moduleHint(prop) : "";
      return __missing(
        path + "." + prop + " does not exist" +
          (module
            ? module
            : global
            ? ". \`" + prop + "\` is a global in this sandbox — call \`" +
              prop + ".*\` with no \`nodetool.\` prefix. " + global
            : nearest
              ? ". Did you mean " + path + "." + nearest + "?"
              : ".") +
          " " + path + " has: " + names.join(", ") + "." +
          (path === "nodetool"
            ? ""
            : ' nodetool.searchTools("' + prop + '") finds the tool ' +
              "behind a name if it is one.")
      );
    }
  });
};
`;

const GRAPH_DSL_MODULE_SOURCE = `
${GRAPH_JSON_PRELUDE}
${DSL_SOURCE_LINES_PRELUDE}
export const __graphJson = __graphJsonOf;
export { __dslAnnotateNodeLines };
`;

const TOOLS_MODULE_SOURCE = `
export const tools = new Proxy({}, {
  get(target, prop) {
    if (typeof prop !== "string" || prop === "then") return undefined;
    return () => {
      const __module =
        typeof __toolModules === "object" && __toolModules !== null
          ? __toolModules[prop]
          : undefined;
      throw new Error(
        __module
          ? "tools." + prop + " is gone. Import it instead: " +
            "import { " + prop + " } from " +
            '"@nodetool-ai/sandbox-nodetool/' + __module + '";'
          : "tools." + prop + " is gone — every capability is an import now. " +
            'nodetool.searchTools("' + prop + '") reports the module to ' +
            "import it from."
      );
    };
  }
});
`;

const NAMESPACE_TOOLS_JSON = JSON.stringify(NODETOOL_API_NAMESPACE_TOOLS);
const ALL_MEMBER_NAMES_JSON = JSON.stringify(NODETOOL_API_MEMBER_NAMES);

function memberModuleSource(member: string): string {
  const expr = NODETOOL_API_MEMBER_SOURCES[member];
  if (expr === undefined) {
    throw new Error(`Unknown nodetool API member: ${member}`);
  }
  const lines: string[] = [
    `import { __has, __need, __merge, __named, __jobId, __generationId, __webArgs, __model, __binaryArgs, __vector, __WAIT_MAX_MS } from "${RUNTIME_SPECIFIER}";`
  ];
  if (member === "workflows") {
    lines.push(
      `import { __graphJson, __dslAnnotateNodeLines } from "${GRAPH_DSL_SPECIFIER}";`
    );
  }
  if (member === "capabilities") {
    lines.push(`const __NT_NAMESPACE_TOOLS = ${NAMESPACE_TOOLS_JSON};`);
  }
  lines.push(`export const member = ${expr};`);
  return lines.join("\n");
}

function rootNodetoolModuleSource(knownMembers: readonly string[]): string {
  const imports = [`import { __guard } from "${RUNTIME_SPECIFIER}";`];
  const props: string[] = [];
  for (const member of knownMembers) {
    const spec = `${NODETOOL_API_SPECIFIER_PREFIX}${member}`;
    imports.push(`import { member as __m_${member} } from "${spec}";`);
    props.push(`  ${member}: __m_${member}`);
  }
  return `${imports.join("\n")}
const __api = {
${props.join(",\n")}
};
export const nodetool = __guard("nodetool", __api, ${ALL_MEMBER_NAMES_JSON});
`;
}

export type PreparedNodetoolModules =
  | {
      readonly ok: true;
      /** Synthetic static import header to prepend before user code ("" if none). */
      readonly imports: string;
      /** Virtual ES modules to register in `RunSandboxOptions.capabilities.facades`. */
      readonly facades: ReadonlyMap<string, string>;
      /** Whether this run requires host toolbelt globals (`__callTool`, `__toolNames`, `__toolModules`). */
      readonly needsToolbelt: boolean;
      readonly analysis: NodetoolSurfaceAnalysis;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/**
 * Statically analyze `code` and build only the virtual ES modules needed for
 * its `nodetool.<member>` and `tools.<name>` accesses.
 */
export function prepareNodetoolModules(code: string): PreparedNodetoolModules {
  const analysis = analyzeNodetoolSurfaceFromCode(code);
  if (analysis.errors.length > 0) {
    return { ok: false, error: analysis.errors.join(" ") };
  }

  const facades = new Map<string, string>();
  const importLines: string[] = [];

  if (analysis.usesNodetool) {
    facades.set(RUNTIME_SPECIFIER, RUNTIME_MODULE_SOURCE);
    const knownMembers = analysis.usesWholeNodetool
      ? NODETOOL_API_MEMBER_NAMES
      : analysis.nodetoolMembers.filter(
          (member) => NODETOOL_API_MEMBER_SOURCES[member] !== undefined
        );
    if (knownMembers.includes("workflows")) {
      facades.set(GRAPH_DSL_SPECIFIER, GRAPH_DSL_MODULE_SOURCE);
    }
    for (const member of knownMembers) {
      facades.set(
        `${NODETOOL_API_SPECIFIER_PREFIX}${member}`,
        memberModuleSource(member)
      );
    }
    facades.set(NODETOOL_ROOT_SPECIFIER, rootNodetoolModuleSource(knownMembers));
    importLines.push(`import { nodetool } from "${NODETOOL_ROOT_SPECIFIER}";`);
  }

  // A verb imported from the workflows capability reads its source lines from
  // a hook this module installs, with or without `nodetool.workflows`.
  if (code.includes(WORKFLOWS_CAPABILITY_SPECIFIER)) {
    facades.set(GRAPH_DSL_SPECIFIER, GRAPH_DSL_MODULE_SOURCE);
    importLines.push(`import "${GRAPH_DSL_SPECIFIER}";`);
  }

  if (analysis.usesTools) {
    facades.set(NODETOOL_TOOLS_SPECIFIER, TOOLS_MODULE_SOURCE);
    importLines.push(`import { tools } from "${NODETOOL_TOOLS_SPECIFIER}";`);
  }

  const needsToolbelt =
    analysis.usesToolNames ||
    analysis.usesTools ||
    analysis.usesWholeNodetool ||
    analysis.nodetoolMembers.some((member) => !BELTLESS_MEMBERS.has(member));

  return {
    ok: true,
    imports: importLines.length > 0 ? `${importLines.join("\n")}\n` : "",
    facades,
    needsToolbelt,
    analysis
  };
}

export interface MinimalCapabilityMount {
  readonly facades: ReadonlyMap<string, string>;
  call(specifier: string, name: string, args: unknown): Promise<unknown>;
}

/** Merge extra virtual module facades onto an existing capability mount. */
export function mergeCapabilityFacades<T extends MinimalCapabilityMount>(
  base: T | undefined,
  extra: ReadonlyMap<string, string>
): T | MinimalCapabilityMount | undefined {
  if (extra.size === 0) return base;
  if (!base) {
    return {
      facades: extra,
      call: async (specifier: string) => {
        throw new Error(`No capability modules were declared for "${specifier}"`);
      }
    };
  }
  const merged = new Map<string, string>(base.facades);
  for (const [specifier, source] of extra) {
    merged.set(specifier, source);
  }
  return {
    ...base,
    facades: merged,
    call: base.call
  };
}

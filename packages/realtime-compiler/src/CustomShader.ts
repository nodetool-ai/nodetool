/**
 * Custom WGSL fragment shader lowering and deterministic wrapper generation
 * (realtime design section 9.6, RT-F44, RT-R7).
 *
 * Wraps user WGSL defining `fn fragment(uv: vec2f) -> vec4f` with the
 * fullscreen vertex shader, standard uniforms (`time`, `dt`, `resolution`,
 * `beats`, `frame`) plus descriptor uniform parameters, a linear sampler, and
 * declared texture bindings. Records `sourceLineOffset` and `sourceLineCount`
 * so native WGSL compilation diagnostics map back to the user's source
 * line/column without guessing.
 */

import type { NodeDescriptor } from "@nodetool-ai/protocol";
import { compareNames, fail, hash } from "./CompilerSupport.js";
import type {
  CustomShaderDescriptor,
  CustomShaderInputSpec,
  CustomShaderSpec,
  CustomShaderUniformField,
  CustomShaderUniformType,
  ExpressionBinding,
  ValueBinding
} from "./Types.js";

export const CUSTOM_SHADER_VERTEX_ENTRY = "vs_main";
export const CUSTOM_SHADER_FRAGMENT_ENTRY = "fs_main";

const MAX_SOURCE_BYTES = 262144;
const MAX_WRAPPED_BYTES = 524288;
const MAX_SOURCE_LINES = 100000;
const MAX_TEXTURE_INPUTS = 16;
const MAX_UNIFORM_FIELDS = 64;
const MAX_UNIFORM_BYTES = 65536;

const WGSL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const RESERVED_STANDARD_UNIFORMS = new Set([
  "time",
  "dt",
  "resolution",
  "beats",
  "frame"
]);

const RESERVED_WRAPPER_IDENTIFIERS = new Set([
  "CustomVertexOutput",
  "CustomUniforms",
  "uniforms",
  "linearSampler",
  CUSTOM_SHADER_VERTEX_ENTRY,
  CUSTOM_SHADER_FRAGMENT_ENTRY,
  "fragment"
]);

export const STANDARD_CUSTOM_SHADER_UNIFORMS: readonly ExpressionBinding[] = [
  {
    field: "time",
    expression: { kind: "operation", op: "time.seconds", inputs: [] }
  },
  {
    field: "dt",
    expression: { kind: "operation", op: "time.dt", inputs: [] }
  },
  {
    field: "resolution",
    expression: {
      kind: "operation",
      op: "vec2",
      inputs: [
        { kind: "operation", op: "output.width", inputs: [] },
        { kind: "operation", op: "output.height", inputs: [] }
      ]
    }
  },
  {
    field: "beats",
    expression: { kind: "operation", op: "time.beats", inputs: [] }
  },
  {
    field: "frame",
    expression: { kind: "operation", op: "time.frame", inputs: [] }
  }
];

interface FieldLayout {
  readonly size: number;
  readonly align: number;
}

const UNIFORM_LAYOUT: Readonly<Record<CustomShaderUniformType, FieldLayout>> = {
  f32: { size: 4, align: 4 },
  i32: { size: 4, align: 4 },
  u32: { size: 4, align: 4 },
  vec2f: { size: 8, align: 8 },
  vec3f: { size: 12, align: 16 },
  vec4f: { size: 16, align: 16 }
};

function roundUp(value: number, align: number): number {
  return Math.ceil(value / align) * align;
}

function wgslTypeForWidth(width: number, node: string, field: string): CustomShaderUniformType {
  if (width === 1) { return "f32"; }
  if (width === 2) { return "vec2f"; }
  if (width === 3) { return "vec3f"; }
  if (width === 4) { return "vec4f"; }
  return fail(node, "custom_shader", `Unsupported uniform width ${width} for ${field}`);
}

function normalizeNewlines(source: string): string {
  return source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Strip `//` line comments and nested WGSL `/* ... *\/` block comments while
 * replacing each comment with whitespace and keeping newlines intact, so
 * adjacent tokens like `@vertex\/**\/fn` do not concatenate and bypass checks.
 */
function stripWgslComments(source: string): string {
  let out = "";
  let i = 0;
  let blockDepth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (blockDepth > 0) {
      if (ch === "/" && next === "*") {
        blockDepth += 1;
        i += 2;
      } else if (ch === "*" && next === "/") {
        blockDepth -= 1;
        if (blockDepth === 0) { out += " "; }
        i += 2;
      } else {
        if (ch === "\n") { out += "\n"; }
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      out += " ";
      i += 2;
      while (i < source.length && source[i] !== "\n") { i += 1; }
      continue;
    }
    if (ch === "/" && next === "*") {
      blockDepth = 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function validateIdentifier(name: string, kind: string, node: string): void {
  if (!WGSL_IDENTIFIER.test(name)) {
    fail(node, "custom_shader", `Invalid WGSL ${kind} identifier: ${name}`);
  }
  if (RESERVED_WRAPPER_IDENTIFIERS.has(name)) {
    fail(node, "custom_shader", `Custom shader ${kind} '${name}' collides with a reserved wrapper symbol`);
  }
}

export interface WrappedCustomShader {
  readonly source: string;
  readonly wgsl: string;
  readonly vertexEntryPoint: string;
  readonly entryPoint: string;
  readonly sourceLineOffset: number;
  readonly sourceLineCount: number;
  readonly uniforms: readonly CustomShaderUniformField[];
  readonly uniformSize: number;
}

export interface MappedShaderLocation {
  readonly line: number;
  readonly column?: number;
  readonly region: "user" | "preamble" | "epilogue";
}

/**
 * Map a 1-based line (and optional 1-based column) from wrapped WGSL back to
 * the user's fragment snippet using `sourceLineOffset` and `sourceLineCount`.
 */
export function mapWrappedWgslLocation(
  wrappedLine: number,
  wrappedColumn: number | undefined,
  sourceLineOffset: number,
  sourceLineCount: number
): MappedShaderLocation {
  if (wrappedLine <= sourceLineOffset) {
    return { line: 1, column: wrappedColumn, region: "preamble" };
  }
  const userLine = wrappedLine - sourceLineOffset;
  if (userLine > sourceLineCount) {
    return { line: Math.max(1, sourceLineCount), column: wrappedColumn, region: "epilogue" };
  }
  return { line: userLine, column: wrappedColumn, region: "user" };
}

/**
 * Wrap a user WGSL fragment snippet (`fn fragment(uv: vec2f) -> vec4f`) with
 * the fullscreen vertex shader, uniform struct, linear sampler, texture
 * bindings, and `@fragment fn fs_main` entry point.
 */
export function wrapCustomFragmentWgsl(
  nodeId: string,
  rawSource: string,
  textureInputNames: readonly string[],
  uniformEntries: readonly { readonly name: string; readonly type: CustomShaderUniformType }[]
): WrappedCustomShader {
  const source = normalizeNewlines(rawSource);
  if (source.trim().length === 0) {
    fail(nodeId, "custom_shader", "Custom shader WGSL source must not be empty");
  }
  if (utf8ByteLength(source) > MAX_SOURCE_BYTES) {
    fail(nodeId, "custom_shader", `Custom shader source exceeds ${MAX_SOURCE_BYTES} UTF-8 bytes`);
  }
  if (textureInputNames.length > MAX_TEXTURE_INPUTS) {
    fail(nodeId, "custom_shader", `Custom shader supports at most ${MAX_TEXTURE_INPUTS} texture inputs`);
  }
  if (uniformEntries.length > MAX_UNIFORM_FIELDS) {
    fail(nodeId, "custom_shader", `Custom shader supports at most ${MAX_UNIFORM_FIELDS} uniform fields`);
  }

  const stripped = stripWgslComments(source);
  if (/@\s*compute\b/.test(stripped)) {
    fail(nodeId, "unsupported", "Compute shaders are out of scope for custom shader nodes");
  }
  if (/@\s*vertex\b/.test(stripped)) {
    fail(nodeId, "custom_shader", "Custom shader source must define fn fragment(uv: vec2f) -> vec4f without @vertex");
  }
  if (/@\s*fragment\b/.test(stripped)) {
    fail(nodeId, "custom_shader", "Custom shader source must define fn fragment(uv: vec2f) -> vec4f without @fragment");
  }

  const seenNames = new Set<string>();
  let offset = 0;
  let maxAlign = 4;
  const uniforms: CustomShaderUniformField[] = [];
  for (const field of uniformEntries) {
    validateIdentifier(field.name, "uniform", nodeId);
    if (seenNames.has(field.name)) {
      fail(nodeId, "custom_shader", `Duplicate custom shader uniform field: ${field.name}`);
    }
    seenNames.add(field.name);
    const layout = UNIFORM_LAYOUT[field.type];
    offset = roundUp(offset, layout.align);
    uniforms.push({ name: field.name, type: field.type, offset });
    offset += layout.size;
    maxAlign = Math.max(maxAlign, layout.align);
  }
  const uniformSize = uniforms.length === 0 ? 0 : roundUp(offset, maxAlign);
  if (uniformSize > MAX_UNIFORM_BYTES) {
    fail(nodeId, "custom_shader", `Custom shader uniform block exceeds ${MAX_UNIFORM_BYTES} bytes`);
  }

  const sortedTextures = [...textureInputNames].sort(compareNames);
  for (const texName of sortedTextures) {
    validateIdentifier(texName, "texture input", nodeId);
  }

  const preambleLines: string[] = [
    "struct CustomVertexOutput {",
    "  @builtin(position) position: vec4f,",
    "  @location(0) uv: vec2f,",
    "};",
    "",
    "@vertex",
    `fn ${CUSTOM_SHADER_VERTEX_ENTRY}(@builtin(vertex_index) vertexIndex: u32) -> CustomVertexOutput {`,
    "  var positions = array<vec2f, 3>(",
    "    vec2f(-1.0, -1.0),",
    "    vec2f( 3.0, -1.0),",
    "    vec2f(-1.0,  3.0),",
    "  );",
    "  let pos = positions[vertexIndex];",
    "  var out: CustomVertexOutput;",
    "  out.position = vec4f(pos, 0.0, 1.0);",
    "  out.uv = vec2f((pos.x + 1.0) * 0.5, (1.0 - pos.y) * 0.5);",
    "  return out;",
    "}",
    "",
    "struct CustomUniforms {"
  ];
  for (const field of uniforms) {
    preambleLines.push(`  ${field.name}: ${field.type},`);
  }
  preambleLines.push(
    "};",
    "",
    "@group(0) @binding(0) var<uniform> uniforms: CustomUniforms;",
    "@group(0) @binding(1) var linearSampler: sampler;"
  );
  for (let i = 0; i < sortedTextures.length; i++) {
    preambleLines.push(`@group(0) @binding(${i + 2}) var ${sortedTextures[i]}: texture_2d<f32>;`);
  }
  preambleLines.push("");

  const sourceLineOffset = preambleLines.length;
  const sourceLines = source.split("\n");
  const sourceLineCount = sourceLines.length;
  if (sourceLineOffset > MAX_SOURCE_LINES || sourceLineCount > MAX_SOURCE_LINES) {
    fail(nodeId, "custom_shader", `Custom shader source exceeds ${MAX_SOURCE_LINES} lines`);
  }
  const epilogueLines: string[] = [
    "",
    "@fragment",
    `fn ${CUSTOM_SHADER_FRAGMENT_ENTRY}(in: CustomVertexOutput) -> @location(0) vec4f {`,
    "  return fragment(in.uv);",
    "}"
  ];

  const wgsl = [...preambleLines, ...sourceLines, ...epilogueLines].join("\n");
  if (utf8ByteLength(wgsl) > MAX_WRAPPED_BYTES) {
    fail(nodeId, "custom_shader", `Wrapped custom shader exceeds ${MAX_WRAPPED_BYTES} UTF-8 bytes`);
  }

  return {
    source,
    wgsl,
    vertexEntryPoint: CUSTOM_SHADER_VERTEX_ENTRY,
    entryPoint: CUSTOM_SHADER_FRAGMENT_ENTRY,
    sourceLineOffset,
    sourceLineCount,
    uniforms,
    uniformSize
  };
}

export function extractCustomShaderSource(
  node: NodeDescriptor,
  descriptor: CustomShaderDescriptor
): string {
  if (!descriptor.sourceProperty) {
    fail(node.id, "descriptor", "Custom shader descriptor requires a non-empty sourceProperty");
  }
  const hasOwn = Boolean(node.properties && Object.hasOwn(node.properties, descriptor.sourceProperty));
  const raw: unknown = hasOwn ? node.properties?.[descriptor.sourceProperty] : descriptor.defaultSource;
  if (typeof raw !== "string") {
    fail(node.id, "custom_shader", `Expected string WGSL source in property '${descriptor.sourceProperty}'`);
  }
  return raw;
}

export function buildCustomShaderSpec(
  node: NodeDescriptor,
  descriptor: CustomShaderDescriptor,
  loweredUniforms: readonly { readonly binding: ValueBinding | ExpressionBinding; readonly width: number }[]
): CustomShaderSpec {
  const rawSource = extractCustomShaderSource(node, descriptor);

  const customFieldNames = new Set<string>();
  const uniformEntries: { name: string; type: CustomShaderUniformType }[] = [];
  for (let i = 0; i < STANDARD_CUSTOM_SHADER_UNIFORMS.length; i++) {
    const std = STANDARD_CUSTOM_SHADER_UNIFORMS[i];
    const lowered = loweredUniforms[i];
    if (!lowered) {
      fail(node.id, "custom_shader", `Missing lowered standard uniform '${std.field}'`);
    }
    uniformEntries.push({
      name: std.field,
      type: wgslTypeForWidth(lowered.width, node.id, std.field)
    });
  }
  for (let i = STANDARD_CUSTOM_SHADER_UNIFORMS.length; i < loweredUniforms.length; i++) {
    const lowered = loweredUniforms[i];
    const name = "expression" in lowered.binding ? lowered.binding.field : lowered.binding.property;
    if (RESERVED_STANDARD_UNIFORMS.has(name)) {
      fail(node.id, "descriptor", `Custom shader uniform '${name}' collides with a standard uniform`);
    }
    if (customFieldNames.has(name)) {
      fail(node.id, "descriptor", `Duplicate custom shader uniform '${name}'`);
    }
    customFieldNames.add(name);
    uniformEntries.push({
      name,
      type: wgslTypeForWidth(lowered.width, node.id, name)
    });
  }

  const inputNames = Object.keys(descriptor.textureInputs).sort(compareNames);
  const inputs: CustomShaderInputSpec[] = inputNames.map((name) => {
    const contract = descriptor.textureInputs[name];
    return contract.optional
      ? { name, colorSpace: contract.colorSpace, alpha: contract.alpha, optional: true }
      : { name, colorSpace: contract.colorSpace, alpha: contract.alpha };
  });

  const wrapped = wrapCustomFragmentWgsl(node.id, rawSource, inputNames, uniformEntries);
  const digest = hash([
    "custom-shader-v1",
    wrapped.wgsl,
    wrapped.sourceLineOffset,
    wrapped.sourceLineCount,
    inputs.map((inp) => [inp.name, inp.colorSpace, inp.alpha, Boolean(inp.optional)]),
    wrapped.uniforms.map((u) => [u.name, u.type, u.offset]),
    wrapped.uniformSize
  ]).slice(0, 16);
  const module = `custom:${encodeURIComponent(node.id)}@${digest}`;

  return {
    module,
    node: node.id,
    source: wrapped.source,
    wgsl: wrapped.wgsl,
    vertexEntryPoint: wrapped.vertexEntryPoint,
    entryPoint: wrapped.entryPoint,
    sourceLineOffset: wrapped.sourceLineOffset,
    sourceLineCount: wrapped.sourceLineCount,
    inputs,
    uniforms: wrapped.uniforms,
    uniformSize: wrapped.uniformSize
  };
}

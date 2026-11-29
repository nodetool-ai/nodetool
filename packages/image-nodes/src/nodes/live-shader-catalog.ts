/**
 * Generated node classes from `@nodetool-ai/gpu/pool` (realtime design 6.1,
 * RT-Q5). Each `surface: "published"` shader module produces one node type
 * whose properties, defaults, UI hints, texture inputs, and `liveDescriptor`
 * derive directly from the catalog module so the two cannot drift.
 */

import {
  ALL_SHADERS,
  moduleKey,
  type ShaderModule
} from "@nodetool-ai/gpu/pool";
import {
  BaseNode,
  isBoolean,
  isRecord,
  registerDeclaredProperty,
  type LiveColorSpace,
  type LiveControlValue,
  type LiveShaderDescriptor,
  type LiveTextureInput,
  type LiveTextureSize,
  type LiveValueBinding,
  type NodeClass,
  type PropOptions
} from "@nodetool-ai/node-sdk";
import { tagAsBrowserGpu } from "@nodetool-ai/nodes-utils";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import * as d from "typegpu/data";
import { extraImageProp, floatProp, intProp, runShaderNode } from "./lib-shader-utils.js";

/** A generated shader node class also carries its pinned catalog module key. */
export type CatalogShaderNodeClass = NodeClass & {
  readonly shaderModuleKey: string;
  readonly liveDescriptor: LiveShaderDescriptor;
};

/** Published single-pass shader modules exported by `@nodetool-ai/gpu/pool`. */
export const PUBLISHED_SHADER_MODULES: readonly ShaderModule[] = ALL_SHADERS.filter(
  (module) => module.surface === "published"
);

/** Stable node type id for a published shader catalog module. */
export function catalogShaderNodeType(id: string, version: number): string {
  return version === 1 ? `nodetool.shader.${id}` : `nodetool.shader.${id}.v${version}`;
}

function humanizeToken(token: string): string {
  return token
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function titleForModule(module: ShaderModule): string {
  const parts = module.id.split(".");
  const base = humanizeToken(parts[parts.length - 1] ?? module.id);
  return module.version === 1 ? base : `${base} v${module.version}`;
}

function normalizeDefault(
  raw: unknown,
  wgslType: string
): LiveControlValue {
  if (wgslType === "vec2f" || wgslType === "vec3f" || wgslType === "vec4f") {
    const expected = wgslType === "vec2f" ? 2 : wgslType === "vec3f" ? 3 : 4;
    if (Array.isArray(raw) && raw.length === expected) {
      return raw.map((entry) => Number(entry));
    }
    if (isRecord(raw)) {
      const keys = expected === 2 ? ["x", "y"] : expected === 3 ? ["x", "y", "z"] : ["x", "y", "z", "w"];
      return keys.map((key) => Number(raw[key] ?? 0));
    }
    return Array.from({ length: expected }, () => 0);
  }
  if (isBoolean(raw)) {
    return raw;
  }
  return Number(raw ?? 0);
}

function propOptionsForField(
  fieldName: string,
  wgslType: string,
  defaultValue: LiveControlValue,
  ui?: { min?: number; max?: number; step?: number; label?: string; notes?: string }
): PropOptions {
  const label = ui?.label ?? humanizeToken(fieldName);
  const notes = ui?.notes ?? "";
  if (wgslType === "i32" || wgslType === "u32") {
    return intProp(Number(defaultValue), {
      label,
      notes,
      min: ui?.min,
      max: ui?.max,
      step: ui?.step
    });
  }
  if (wgslType === "vec2f" || wgslType === "vec3f" || wgslType === "vec4f") {
    const tuple = Array.isArray(defaultValue) ? [...defaultValue] : [Number(defaultValue)];
    return {
      type: "list[float]",
      default: tuple,
      title: label,
      description: notes
    };
  }
  return floatProp(Number(defaultValue), {
    label,
    notes,
    min: ui?.min,
    max: ui?.max,
    step: ui?.step
  });
}

function packRuntimeUniform(value: unknown, wgslType: string, fallback: LiveControlValue): unknown {
  if (wgslType === "vec2f") {
    const arr = Array.isArray(value) ? value : (fallback as readonly number[]);
    return d.vec2f(Number(arr[0] ?? 0), Number(arr[1] ?? 0));
  }
  if (wgslType === "vec3f") {
    const arr = Array.isArray(value) ? value : (fallback as readonly number[]);
    return d.vec3f(Number(arr[0] ?? 0), Number(arr[1] ?? 0), Number(arr[2] ?? 0));
  }
  if (wgslType === "vec4f") {
    const arr = Array.isArray(value) ? value : (fallback as readonly number[]);
    return d.vec4f(
      Number(arr[0] ?? 0),
      Number(arr[1] ?? 0),
      Number(arr[2] ?? 0),
      Number(arr[3] ?? 0)
    );
  }
  if (wgslType === "i32" || wgslType === "u32") {
    return Math.round(Number(value ?? fallback));
  }
  return Number(value ?? fallback);
}

function mapDimensions(dimensions: string): LiveTextureSize {
  if (dimensions.startsWith("same-as:")) {
    return { kind: "input", input: dimensions.slice("same-as:".length), scale: 1 };
  }
  return { kind: "session" };
}

/**
 * Derive a `LiveShaderDescriptor` directly from a catalog `ShaderModule`.
 * Uniform bindings keep the exact field order declared by `module.params.propTypes`.
 */
export function buildShaderDescriptorFromModule(
  module: ShaderModule
): LiveShaderDescriptor {
  const textureInputs: Record<string, LiveTextureInput> = {};
  for (const [inputName, contract] of Object.entries(module.io.inputs)) {
    const alpha = contract.alpha === "straight" ? "straight" : "premultiplied";
    textureInputs[inputName] = contract.optional
      ? { colorSpace: contract.colorSpace as LiveColorSpace, alpha, optional: true }
      : { colorSpace: contract.colorSpace as LiveColorSpace, alpha };
  }

  const defaults = module.paramDefaults as Record<string, unknown>;
  const propTypes = (module.params as { propTypes: Record<string, { type: string }> }).propTypes;
  const uniforms: LiveValueBinding[] = [];
  for (const [fieldName, schemaType] of Object.entries(propTypes)) {
    uniforms.push({
      property: fieldName,
      default: normalizeDefault(defaults[fieldName], schemaType.type)
    });
  }

  return {
    kind: "shader",
    module: moduleKey(module.id, module.version),
    output: "output",
    textureInputs,
    uniforms,
    texture: {
      format: module.io.output.format === "rgba16float" ? "rgba16float" : "rgba8unorm",
      colorSpace: module.io.output.colorSpace as LiveColorSpace,
      alpha: "premultiplied",
      size: mapDimensions(module.io.output.dimensions)
    },
    retention: "retained"
  };
}

/**
 * Generate a `BaseNode` subclass for a published shader catalog module.
 */
export function createCatalogShaderNode(
  module: ShaderModule
): CatalogShaderNodeClass {
  const nodeType = catalogShaderNodeType(module.id, module.version);
  const title = titleForModule(module);
  const pinnedKey = moduleKey(module.id, module.version);
  const liveDescriptor = buildShaderDescriptorFromModule(module);
  const textureInputNames = Object.keys(module.io.inputs);
  const primaryInput = textureInputNames[0];
  const extraInputNames = textureInputNames.slice(1);
  const propTypes = (module.params as { propTypes: Record<string, { type: string }> }).propTypes;
  const defaults = module.paramDefaults as Record<string, unknown>;
  const fieldSpecs = Object.entries(propTypes).map(([fieldName, schemaType]) => ({
    fieldName,
    wgslType: schemaType.type,
    defaultValue: normalizeDefault(defaults[fieldName], schemaType.type)
  }));

  const GeneratedShaderNode = class extends BaseNode {
    static readonly nodeType = nodeType;
    static readonly title = title;
    static readonly description = `Generated GPU shader node for catalog module ${pinnedKey}.\n    shader, gpu, live, ${module.category}`;
    static readonly shaderModuleKey = pinnedKey;
    static readonly liveDescriptor = liveDescriptor;
    static readonly inlineFields: string[] = [];
    static readonly inputFields: string[] = [...textureInputNames];
    static readonly metadataOutputTypes = { output: "image" };

    async process(
      context?: ProcessingContext
    ): Promise<Record<string, unknown>> {
      const props = this.serialize();
      const packedParams: Record<string, unknown> = {};
      for (const spec of fieldSpecs) {
        packedParams[spec.fieldName] = packRuntimeUniform(
          props[spec.fieldName],
          spec.wgslType,
          spec.defaultValue
        );
      }
      const extraInputs: Record<string, unknown> = {};
      for (const extraName of extraInputNames) {
        if (props[extraName] !== undefined) {
          extraInputs[extraName] = props[extraName];
        }
      }
      const primary = primaryInput ? props[primaryInput] : undefined;
      return {
        output: await runShaderNode(
          module,
          packedParams,
          primary,
          extraInputNames.length > 0 ? { extraInputs } : {},
          context
        )
      };
    }
  };

  for (const inputName of textureInputNames) {
    const contract = module.io.inputs[inputName];
    const hint = contract?.optional
      ? `Optional ${inputName} texture input (${contract.colorSpace}, ${contract.alpha}).`
      : `${humanizeToken(inputName)} texture input (${contract?.colorSpace ?? "encoded-sdr"}, ${contract?.alpha ?? "premultiplied"}).`;
    registerDeclaredProperty(
      GeneratedShaderNode,
      inputName,
      extraImageProp(humanizeToken(inputName), hint)
    );
  }

  for (const spec of fieldSpecs) {
    const ui = module.paramUi?.[spec.fieldName];
    registerDeclaredProperty(
      GeneratedShaderNode,
      spec.fieldName,
      propOptionsForField(spec.fieldName, spec.wgslType, spec.defaultValue, ui)
    );
  }

  tagAsBrowserGpu([GeneratedShaderNode]);
  return GeneratedShaderNode as CatalogShaderNodeClass;
}

/** Generate one node class for each published shader catalog module. */
export function generateCatalogShaderNodes(
  modules: readonly ShaderModule[] = PUBLISHED_SHADER_MODULES
): readonly CatalogShaderNodeClass[] {
  return modules.map((module) => createCatalogShaderNode(module));
}

export const LIVE_SHADER_CATALOG_NODES: readonly CatalogShaderNodeClass[] =
  generateCatalogShaderNodes();

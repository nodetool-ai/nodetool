import { describe, it, expect } from "vitest";
import { applyConfig } from "../src/node-generator.js";
import type { NodeSpec, FieldDef, EnumDef } from "../src/types.js";

function makeField(overrides: Partial<FieldDef> & { name: string }): FieldDef {
  return {
    tsType: "string",
    propType: "str",
    default: "",
    description: "",
    fieldType: "input",
    required: false,
    ...overrides
  };
}

function makeSpec(overrides: Partial<NodeSpec> = {}): NodeSpec {
  return {
    endpointId:
      "stability-ai/sdxl:7762fd07cf82c948538e41f63f77d685e02b063e68b3c9e1d0d8f37e2f4b09bb",
    className: "StabilityAiSdxl",
    docstring: "A text-to-image generative AI model.",
    tags: ["image", "generation", "sdxl"],
    useCases: [],
    inputFields: [makeField({ name: "prompt", propType: "str", default: "" })],
    outputType: "image",
    outputFields: [],
    enums: [],
    ...overrides
  };
}

describe("applyConfig()", () => {
  it("overrides className", () => {
    const spec = makeSpec({ className: "StabilityAiSdxl" });
    const result = applyConfig(spec, { className: "Sdxl" });
    expect(result.className).toBe("Sdxl");
  });

  it("overrides docstring", () => {
    const spec = makeSpec({ docstring: "Old doc" });
    const result = applyConfig(spec, { docstring: "New doc" });
    expect(result.docstring).toBe("New doc");
  });

  it("overrides tags", () => {
    const spec = makeSpec({ tags: ["old"] });
    const result = applyConfig(spec, { tags: ["image", "text-to-image"] });
    expect(result.tags).toEqual(["image", "text-to-image"]);
  });

  it("overrides returnType (outputType)", () => {
    const spec = makeSpec({ outputType: "str" });
    const result = applyConfig(spec, { returnType: "image" });
    expect(result.outputType).toBe("image");
  });

  it("applies field override — description", () => {
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "seed",
          propType: "int",
          default: 0,
          description: "Old description"
        })
      ]
    });
    const result = applyConfig(spec, {
      fieldOverrides: { seed: { description: "New description" } }
    });
    expect(result.inputFields[0].description).toBe("New description");
  });

  it("applies field override — default value", () => {
    const spec = makeSpec({
      inputFields: [makeField({ name: "seed", propType: "int", default: 0 })]
    });
    const result = applyConfig(spec, {
      fieldOverrides: { seed: { default: -1 } }
    });
    expect(result.inputFields[0].default).toBe(-1);
  });

  it("applies field override — propType change to media updates tsType and default", () => {
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "image_path",
          propType: "str",
          tsType: "string",
          default: ""
        }),
        makeField({
          name: "video_url",
          propType: "str",
          tsType: "string",
          default: "https://example.com/clip.mp4"
        }),
        makeField({
          name: "audio_url",
          propType: "str",
          tsType: "string",
          default: ""
        })
      ]
    });
    const result = applyConfig(spec, {
      fieldOverrides: {
        image_path: { propType: "image" },
        video_url: { propType: "video" },
        audio_url: { propType: "audio" }
      }
    });
    expect(result.inputFields[0]).toMatchObject({
      propType: "image",
      tsType: "image",
      default: null
    });
    expect(result.inputFields[1]).toMatchObject({
      propType: "video",
      tsType: "video",
      default: null
    });
    expect(result.inputFields[2]).toMatchObject({
      propType: "audio",
      tsType: "audio",
      default: null
    });
  });

  it("applies field override — propType change to list updates tsType and default", () => {
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "image_input",
          propType: "list[str]",
          tsType: "string[]",
          default: ["https://example.com/a.png"]
        }),
        makeField({
          name: "videos",
          propType: "str",
          tsType: "string",
          default: ""
        })
      ]
    });
    const result = applyConfig(spec, {
      fieldOverrides: {
        image_input: { propType: "list[image]" },
        videos: { propType: "list[video]" }
      }
    });
    expect(result.inputFields[0]).toMatchObject({
      propType: "list[image]",
      tsType: "image[]",
      default: []
    });
    expect(result.inputFields[1]).toMatchObject({
      propType: "list[video]",
      tsType: "video[]",
      default: []
    });
  });

  it("preserves explicit default and tsType when provided alongside propType override", () => {
    const spec = makeSpec({
      inputFields: [
        makeField({ name: "mask", propType: "str", tsType: "string", default: "" })
      ]
    });
    const result = applyConfig(spec, {
      fieldOverrides: {
        mask: { propType: "image", tsType: "custom", default: "explicit" }
      }
    });
    expect(result.inputFields[0]).toMatchObject({
      propType: "image",
      tsType: "custom",
      default: "explicit"
    });
  });

  it("clears stale enumRef and enumValues when overriding enum propType to non-enum", () => {
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "source",
          propType: "enum",
          tsType: "enum",
          default: "a",
          enumRef: "Source",
          enumValues: ["a", "b"]
        })
      ]
    });
    const result = applyConfig(spec, {
      fieldOverrides: { source: { propType: "image" } }
    });
    expect(result.inputFields[0]).toMatchObject({
      propType: "image",
      tsType: "image",
      default: null
    });
    expect(result.inputFields[0].enumRef).toBeUndefined();
    expect(result.inputFields[0].enumValues).toBeUndefined();
  });

  it("renames enum via enumOverrides", () => {
    const enumDef: EnumDef = {
      name: "Scheduler",
      values: [
        ["DDIM", "DDIM"],
        ["K_EULER", "K_EULER"]
      ]
    };
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "scheduler",
          propType: "enum",
          enumRef: "Scheduler",
          enumValues: ["DDIM"]
        })
      ],
      enums: [enumDef]
    });
    const result = applyConfig(spec, {
      enumOverrides: { Scheduler: "SchedulerType" }
    });
    expect(result.enums[0].name).toBe("SchedulerType");
    expect(result.inputFields[0].enumRef).toBe("SchedulerType");
  });

  it("applies enumValueOverrides to rename enum keys", () => {
    const enumDef: EnumDef = {
      name: "Refine",
      values: [
        ["NO_REFINER", "no_refiner"],
        ["BASE_IMAGE_REFINER", "base_image_refiner"]
      ]
    };
    const spec = makeSpec({
      inputFields: [
        makeField({
          name: "refine",
          propType: "enum",
          enumRef: "Refine",
          enumValues: ["no_refiner", "base_image_refiner"]
        })
      ],
      enums: [enumDef]
    });
    const result = applyConfig(spec, {
      enumValueOverrides: {
        Refine: { NO_REFINER: "NONE", BASE_IMAGE_REFINER: "BASE" }
      }
    });
    const keys = result.enums[0].values.map(([k]) => k);
    expect(keys).toContain("NONE");
    expect(keys).toContain("BASE");
    expect(keys).not.toContain("NO_REFINER");
  });

  it("does not mutate the original spec", () => {
    const spec = makeSpec({ className: "StabilityAiSdxl" });
    applyConfig(spec, { className: "Sdxl" });
    expect(spec.className).toBe("StabilityAiSdxl");
  });

  it("does not mutate original inputFields array", () => {
    const original = makeField({
      name: "prompt",
      propType: "str",
      default: ""
    });
    const spec = makeSpec({ inputFields: [original] });
    applyConfig(spec, {
      fieldOverrides: { prompt: { description: "Changed" } }
    });
    expect(original.description).toBe("");
  });
});

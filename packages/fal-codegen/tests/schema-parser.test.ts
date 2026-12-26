import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SchemaParser } from "../src/schema-parser.js";
import type { FieldDef } from "../src/types.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fluxDevSchema: Record<string, any>;
let parser: SchemaParser;

beforeAll(async () => {
  const raw = await readFile(
    join(__dirname, "fixtures", "flux-dev-schema.json"),
    "utf-8"
  );
  fluxDevSchema = JSON.parse(raw);
  parser = new SchemaParser();
});

// ---------------------------------------------------------------------------
// toEnumValue — UPPER_SNAKE_CASE normalization
// ---------------------------------------------------------------------------

describe("toEnumValue", () => {
  it('converts ratio "16:9" → "RATIO_16_9"', () => {
    expect(parser.toEnumValue("16:9")).toBe("RATIO_16_9");
  });

  it('converts ratio "9:16" → "RATIO_9_16"', () => {
    expect(parser.toEnumValue("9:16")).toBe("RATIO_9_16");
  });

  it('converts snake_case "square_hd" → "SQUARE_HD"', () => {
    expect(parser.toEnumValue("square_hd")).toBe("SQUARE_HD");
  });

  it('converts numeric string "5" → "VALUE_5"', () => {
    expect(parser.toEnumValue("5")).toBe("VALUE_5");
  });

  it('converts "DPM++ 2M" → "DPM_PLUS_PLUS_2M"', () => {
    expect(parser.toEnumValue("DPM++ 2M")).toBe("DPM_PLUS_PLUS_2M");
  });

  it('converts "Digital Art" → "DIGITAL_ART"', () => {
    expect(parser.toEnumValue("Digital Art")).toBe("DIGITAL_ART");
  });

  it('converts "(No style)" → "NO_STYLE"', () => {
    expect(parser.toEnumValue("(No style)")).toBe("NO_STYLE");
  });

  it('converts "realistic_image/b_and_w" → "REALISTIC_IMAGE_B_AND_W"', () => {
    // Slash becomes __ which then gets collapsed to _ by the dedup pass
    expect(parser.toEnumValue("realistic_image/b_and_w")).toBe(
      "REALISTIC_IMAGE_B_AND_W"
    );
  });

  it('converts "X264 (.mp4)" → "X264_MP4"', () => {
    // parens removed, dot replaced with underscore, collapsed
    expect(parser.toEnumValue("X264 (.mp4)")).toBe("X264_MP4");
  });

  it('converts plain lowercase "none" → "NONE"', () => {
    expect(parser.toEnumValue("none")).toBe("NONE");
  });

  it('converts hyphenated "landscape_4_3" → "LANDSCAPE_4_3"', () => {
    expect(parser.toEnumValue("landscape_4_3")).toBe("LANDSCAPE_4_3");
  });
});

// ---------------------------------------------------------------------------
// generateClassName
// ---------------------------------------------------------------------------

describe("generateClassName", () => {
  it('"fal-ai/flux/dev" → "FluxDev"', () => {
    expect(parser.generateClassName("fal-ai/flux/dev")).toBe("FluxDev");
  });

  it('"fal-ai/luma-dream-machine/image-to-video" → "LumaDreamMachineImageToVideo"', () => {
    expect(
      parser.generateClassName("fal-ai/luma-dream-machine/image-to-video")
    ).toBe("LumaDreamMachineImageToVideo");
  });

  it("strips dots in version segments", () => {
    // fal-ai/model/v5.6 -> ModelV56
    expect(parser.generateClassName("fal-ai/model/v5.6")).toBe("ModelV56");
  });

  it("handles single-segment endpoint without fal-ai prefix", () => {
    expect(parser.generateClassName("some-model")).toBe("SomeModel");
  });

  it("strips non-fal-ai vendor prefixes", () => {
    expect(parser.generateClassName("openai/gpt-image-2")).toBe("GptImage2");
    expect(parser.generateClassName("openai/gpt-image-2/edit")).toBe(
      "GptImage2Edit"
    );
    expect(
      parser.generateClassName("openrouter/router/openai/v1/responses")
    ).toBe("RouterOpenaiV1Responses");
  });
});

// ---------------------------------------------------------------------------
// parse() — full flux/dev schema
// ---------------------------------------------------------------------------

describe("parse() with flux-dev schema", () => {
  it("extracts the correct endpoint ID", () => {
    const spec = parser.parse(fluxDevSchema);
    expect(spec.endpointId).toBe("fal-ai/flux/dev");
  });

  it("generates correct class name from endpoint", () => {
    const spec = parser.parse(fluxDevSchema);
    expect(spec.className).toBe("FluxDev");
  });

  it("extracts input fields", () => {
    const spec = parser.parse(fluxDevSchema);
    expect(spec.inputFields.length).toBeGreaterThan(0);
  });

  it('finds the "prompt" field as a string input', () => {
    const spec = parser.parse(fluxDevSchema);
    const prompt = spec.inputFields.find((f) => f.name === "prompt");
    expect(prompt).toBeDefined();
    expect(prompt?.tsType).toBe("string");
    expect(prompt?.propType).toBe("str");
    expect(prompt?.required).toBe(true);
  });

  it('finds "num_inference_steps" as an integer field', () => {
    const spec = parser.parse(fluxDevSchema);
    const field = spec.inputFields.find(
      (f) => f.name === "num_inference_steps"
    );
    expect(field).toBeDefined();
    expect(field?.propType).toBe("int");
    expect(field?.tsType).toBe("number");
    expect(field?.default).toBe(28);
  });

  it('finds "guidance_scale" as a float field', () => {
    const spec = parser.parse(fluxDevSchema);
    const field = spec.inputFields.find((f) => f.name === "guidance_scale");
    expect(field).toBeDefined();
    expect(field?.propType).toBe("float");
    expect(field?.default).toBe(3.5);
  });

  it('finds "sync_mode" as a boolean field', () => {
    const spec = parser.parse(fluxDevSchema);
    const field = spec.inputFields.find((f) => f.name === "sync_mode");
    expect(field).toBeDefined();
    expect(field?.tsType).toBe("boolean");
    expect(field?.propType).toBe("bool");
    expect(field?.default).toBe(false);
  });

  it('detects "output_format" as an enum and extracts values', () => {
    const spec = parser.parse(fluxDevSchema);

    const field = spec.inputFields.find((f) => f.name === "output_format");
    expect(field).toBeDefined();
    expect(field?.tsType).toBe("enum");
    expect(field?.enumRef).toBe("OutputFormat");

    const enumDef = spec.enums.find((e) => e.name === "OutputFormat");
    expect(enumDef).toBeDefined();
    expect(enumDef?.values.map(([k]) => k)).toContain("JPEG");
    expect(enumDef?.values.map(([k]) => k)).toContain("PNG");
    // raw values preserved
    expect(enumDef?.values.map(([, v]) => v)).toContain("jpeg");
    expect(enumDef?.values.map(([, v]) => v)).toContain("png");
  });

  it('detects "acceleration" as an enum', () => {
    const spec = parser.parse(fluxDevSchema);
    const field = spec.inputFields.find((f) => f.name === "acceleration");
    expect(field).toBeDefined();
    expect(field?.enumRef).toBe("Acceleration");
  });

  it("determines output type as image (images array in output)", () => {
    const spec = parser.parse(fluxDevSchema);
    // FluxDevOutput has "images" property → output type should be "image"
    expect(spec.outputType).toBe("image");
  });

  it("returns empty tags and useCases (filled later by config)", () => {
    const spec = parser.parse(fluxDevSchema);
    expect(spec.tags).toEqual([]);
    expect(spec.useCases).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// jsonTypeToTs — type mapping
// ---------------------------------------------------------------------------

describe("jsonTypeToTs", () => {
  it("maps string type to str", () => {
    const result = parser.jsonTypeToTs({ type: "string" }, undefined, "prompt");
    expect(result).toEqual({ tsType: "string", propType: "str" });
  });

  it("maps integer type to int", () => {
    const result = parser.jsonTypeToTs({ type: "integer" }, undefined, "steps");
    expect(result).toEqual({ tsType: "number", propType: "int" });
  });

  it("maps number type to float", () => {
    const result = parser.jsonTypeToTs({ type: "number" }, undefined, "scale");
    expect(result).toEqual({ tsType: "number", propType: "float" });
  });

  it("maps boolean type to bool", () => {
    const result = parser.jsonTypeToTs(
      { type: "boolean" },
      undefined,
      "enabled"
    );
    expect(result).toEqual({ tsType: "boolean", propType: "bool" });
  });

  it("maps image_url field to image", () => {
    const result = parser.jsonTypeToTs(
      { type: "string" },
      undefined,
      "image_url"
    );
    expect(result).toEqual({ tsType: "image", propType: "image" });
  });

  it("maps video_url field to video", () => {
    const result = parser.jsonTypeToTs(
      { type: "string" },
      undefined,
      "video_url"
    );
    expect(result).toEqual({ tsType: "video", propType: "video" });
  });

  it("maps audio_url field to audio", () => {
    const result = parser.jsonTypeToTs(
      { type: "string" },
      undefined,
      "audio_url"
    );
    expect(result).toEqual({ tsType: "audio", propType: "audio" });
  });

  it('maps field named "image" to image type', () => {
    const result = parser.jsonTypeToTs({ type: "string" }, undefined, "image");
    expect(result).toEqual({ tsType: "image", propType: "image" });
  });

  it('maps field named "mask" to image type', () => {
    const result = parser.jsonTypeToTs({ type: "string" }, undefined, "mask");
    expect(result).toEqual({ tsType: "image", propType: "image" });
  });

  it('maps field named "video" to video type', () => {
    const result = parser.jsonTypeToTs({ type: "string" }, undefined, "video");
    expect(result).toEqual({ tsType: "video", propType: "video" });
  });

  it("maps enum ref to enum type", () => {
    const result = parser.jsonTypeToTs({ type: "string" }, "MyEnum", "field");
    expect(result).toEqual({ tsType: "enum", propType: "enum" });
  });

  it("maps array of strings to list[str]", () => {
    const result = parser.jsonTypeToTs(
      { type: "array", items: { type: "string" } },
      undefined,
      "tags"
    );
    expect(result).toEqual({ tsType: "string[]", propType: "list[str]" });
  });

  it("maps object type to dict", () => {
    const result = parser.jsonTypeToTs({ type: "object" }, undefined, "meta");
    expect(result).toEqual({ tsType: "object", propType: "dict[str, any]" });
  });

  it("maps unknown type to any", () => {
    const result = parser.jsonTypeToTs({ type: "null" }, undefined, "field");
    expect(result).toEqual({ tsType: "any", propType: "any" });
  });
});

// ---------------------------------------------------------------------------
// Array of asset-wrapper structs → list[image]/list[video]/list[audio]
// ---------------------------------------------------------------------------

describe("array of single-asset wrapper structs", () => {
  function schemaWith(properties: Record<string, unknown>, schemas: Record<string, unknown>) {
    return {
      paths: {
        "/fal-ai/test": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TestInput" }
                }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          TestInput: { type: "object", properties },
          ...schemas
        }
      }
    };
  }

  it("collapses a list of pure {image_url} wrappers to list[image] with a nestedAssetKey hint", () => {
    const p = new SchemaParser();
    const spec = p.parse(
      schemaWith(
        {
          ref_images: {
            type: "array",
            items: { $ref: "#/components/schemas/ImageInput" },
            description: "Reference images",
            maxItems: 7
          }
        },
        {
          ImageInput: {
            type: "object",
            title: "ImageInput",
            properties: { image_url: { type: "string" } }
          }
        }
      )
    );
    const field = spec.inputFields.find((f) => f.name === "ref_images");
    expect(field).toMatchObject({
      name: "ref_images",
      propType: "list[image]",
      tsType: "image[]",
      nestedAssetKey: "image_url",
      max: 7
    });
  });

  it("collapses a list of pure {video_url} wrappers to list[video]", () => {
    const p = new SchemaParser();
    const spec = p.parse(
      schemaWith(
        {
          clips: {
            type: "array",
            items: { $ref: "#/components/schemas/VideoInput" }
          }
        },
        {
          VideoInput: {
            type: "object",
            title: "VideoInput",
            properties: { video_url: { type: "string" } }
          }
        }
      )
    );
    expect(spec.inputFields.find((f) => f.name === "clips")).toMatchObject({
      propType: "list[video]",
      nestedAssetKey: "video_url"
    });
  });

  it("does NOT collapse a wrapper carrying extra fields — keeps list[Struct]", () => {
    const p = new SchemaParser();
    const spec = p.parse(
      schemaWith(
        {
          conditioned: {
            type: "array",
            items: { $ref: "#/components/schemas/ImageConditioningInput" }
          }
        },
        {
          ImageConditioningInput: {
            type: "object",
            title: "ImageConditioningInput",
            properties: {
              image_url: { type: "string" },
              conditioning_scale: { type: "number" }
            }
          }
        }
      )
    );
    const field = spec.inputFields.find((f) => f.name === "conditioned");
    expect(field?.propType).toBe("list[ImageConditioningInput]");
    expect(field?.nestedAssetKey).toBeUndefined();
  });

  it("does NOT collapse a wrapper carrying a non-media *_url sub-field and preserves it on nested objects", () => {
    const p = new SchemaParser();
    const spec = p.parse(
      schemaWith(
        {
          single_item: { $ref: "#/components/schemas/ImageWithWebhook" },
          items_list: {
            type: "array",
            items: { $ref: "#/components/schemas/ImageWithWebhook" }
          }
        },
        {
          ImageWithWebhook: {
            type: "object",
            title: "ImageWithWebhook",
            properties: {
              image_url: { type: "string" },
              webhook_url: { type: "string", description: "Callback URL" }
            }
          }
        }
      )
    );
    const listField = spec.inputFields.find((f) => f.name === "items_list");
    expect(listField?.propType).toBe("list[ImageWithWebhook]");
    expect(listField?.nestedAssetKey).toBeUndefined();

    const singleField = spec.inputFields.find((f) => f.name === "single_item");
    expect(singleField?.nestedAssetKey).toBe("image_url");
    const subField = spec.inputFields.find((f) => f.name === "webhook_url");
    expect(subField).toMatchObject({
      name: "webhook_url",
      propType: "str",
      parentField: "single_item"
    });
  });

  it("does NOT collapse a wrapper with multiple media *_url fields and preserves additional media *_url sub-fields", () => {
    const p = new SchemaParser();
    const spec = p.parse(
      schemaWith(
        {
          single_pair: { $ref: "#/components/schemas/FramePair" },
          pair_list: {
            type: "array",
            items: { $ref: "#/components/schemas/FramePair" }
          }
        },
        {
          FramePair: {
            type: "object",
            title: "FramePair",
            properties: {
              start_image_url: { type: "string" },
              end_image_url: { type: "string", description: "End frame URL" }
            }
          }
        }
      )
    );
    const listField = spec.inputFields.find((f) => f.name === "pair_list");
    expect(listField?.propType).toBe("list[FramePair]");
    expect(listField?.nestedAssetKey).toBeUndefined();

    const singleField = spec.inputFields.find((f) => f.name === "single_pair");
    expect(singleField?.nestedAssetKey).toBe("start_image_url");
    const subField = spec.inputFields.find((f) => f.name === "end_image_url");
    expect(subField).toMatchObject({
      name: "end_image_url",
      propType: "str",
      parentField: "single_pair"
    });
  });
});

// ---------------------------------------------------------------------------
// normalizeAssetUrlFields
// ---------------------------------------------------------------------------

describe("normalizeAssetUrlFields", () => {
  let p: SchemaParser;
  beforeEach(() => {
    p = new SchemaParser();
  });

  function makeField(
    overrides: Partial<FieldDef> & { name: string }
  ): FieldDef {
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

  it("renames image_url → image and records apiParamName", () => {
    const fields = [
      makeField({
        name: "image_url",
        propType: "image",
        tsType: "image",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("image");
    expect(result[0].apiParamName).toBe("image_url");
    expect(result[0].propType).toBe("image");
  });

  it("renames video_url → video and records apiParamName", () => {
    const fields = [
      makeField({
        name: "video_url",
        propType: "video",
        tsType: "video",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("video");
    expect(result[0].apiParamName).toBe("video_url");
    expect(result[0].propType).toBe("video");
  });

  it("renames audio_url → audio and records apiParamName", () => {
    const fields = [
      makeField({
        name: "audio_url",
        propType: "audio",
        tsType: "audio",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("audio");
    expect(result[0].apiParamName).toBe("audio_url");
    expect(result[0].propType).toBe("audio");
  });

  it("renames mask_url → mask and records apiParamName", () => {
    const fields = [
      makeField({
        name: "mask_url",
        propType: "str",
        tsType: "string",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("mask");
    expect(result[0].apiParamName).toBe("mask_url");
    expect(result[0].propType).toBe("image");
  });

  it("keeps non-canonical mask url fields distinct", () => {
    const fields = [
      makeField({
        name: "static_mask_url",
        propType: "str",
        tsType: "string",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("static_mask_url");
    expect(result[0].apiParamName).toBeUndefined();
    expect(result[0].propType).toBe("str");
  });

  it("renames compound prefix: input_image_url → input_image", () => {
    const fields = [
      makeField({
        name: "input_image_url",
        propType: "image",
        tsType: "image",
        default: null
      })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("input_image");
    expect(result[0].apiParamName).toBe("input_image_url");
  });

  it("does not rename non-asset _url fields (e.g. webhook_url)", () => {
    const fields = [makeField({ name: "webhook_url", propType: "str" })];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("webhook_url");
    expect(result[0].apiParamName).toBeUndefined();
  });

  it("does not rename fields without _url suffix", () => {
    const fields = [makeField({ name: "prompt", propType: "str" })];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("prompt");
    expect(result[0].apiParamName).toBeUndefined();
  });

  it("leaves unrelated fields in the array unchanged", () => {
    const fields = [
      makeField({
        name: "image_url",
        propType: "image",
        tsType: "image",
        default: null
      }),
      makeField({ name: "prompt", propType: "str" })
    ];
    const result = p.normalizeAssetUrlFields(fields);
    expect(result[0].name).toBe("image");
    expect(result[1].name).toBe("prompt");
  });
});

// ---------------------------------------------------------------------------
// normalizeImageUrlsFields
// ---------------------------------------------------------------------------

describe("normalizeImageUrlsFields", () => {
  let p: SchemaParser;
  beforeEach(() => {
    p = new SchemaParser();
  });

  function makeField(
    overrides: Partial<FieldDef> & { name: string }
  ): FieldDef {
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

  it("renames image_urls → images and sets list[image] type", () => {
    const fields = [
      makeField({
        name: "image_urls",
        propType: "list[image]",
        tsType: "image[]",
        default: []
      })
    ];
    const result = p.normalizeImageUrlsFields(fields);
    expect(result[0].name).toBe("images");
    expect(result[0].apiParamName).toBe("image_urls");
    expect(result[0].propType).toBe("list[image]");
    expect(result[0].tsType).toBe("image[]");
  });

  it("does not rename video_urls (only handles image_urls)", () => {
    const fields = [
      makeField({
        name: "video_urls",
        propType: "list[video]",
        tsType: "video[]",
        default: []
      })
    ];
    const result = p.normalizeImageUrlsFields(fields);
    expect(result[0].name).toBe("video_urls");
    expect(result[0].apiParamName).toBeUndefined();
  });

  it("does not rename fields that do not end with _urls", () => {
    const fields = [
      makeField({
        name: "image_url",
        propType: "image",
        tsType: "image",
        default: null
      })
    ];
    const result = p.normalizeImageUrlsFields(fields);
    expect(result[0].name).toBe("image_url");
  });

  it("leaves unrelated fields unchanged", () => {
    const fields = [
      makeField({
        name: "image_urls",
        propType: "list[image]",
        tsType: "image[]",
        default: []
      }),
      makeField({ name: "prompt", propType: "str" })
    ];
    const result = p.normalizeImageUrlsFields(fields);
    expect(result[0].name).toBe("images");
    expect(result[1].name).toBe("prompt");
  });
});

// ---------------------------------------------------------------------------
// parse() — edge cases with minimal synthetic schemas
// ---------------------------------------------------------------------------

describe("parse() — synthetic schema edge cases", () => {
  let p: SchemaParser;
  beforeEach(() => {
    p = new SchemaParser();
  });

  function makeMinimalSchema(
    overrides: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      openapi: "3.0.0",
      info: {
        title: "Test",
        version: "1.0.0",
        "x-fal-metadata": { endpointId: "fal-ai/test/model" }
      },
      paths: {
        "/fal-ai/test/model": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {},
                    required: []
                  }
                }
              }
            }
          },
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {}
                    }
                  }
                }
              }
            }
          }
        }
      },
      ...overrides
    };
  }

  it("extracts endpoint ID from path when x-fal-metadata is absent", () => {
    const schema = {
      openapi: "3.0.0",
      info: { title: "Test" },
      paths: {
        "/fal-ai/some/model": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { type: "object", properties: {}, required: [] }
                }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.endpointId).toBe("fal-ai/some/model");
  });

  it("returns empty string when no paths are present", () => {
    const schema = { openapi: "3.0.0", info: { title: "Test" }, paths: {} };
    const spec = p.parse(schema);
    expect(spec.endpointId).toBe("");
  });

  it("determines video output type from 'video' key", () => {
    const schema = makeMinimalSchema();
    // Inject video property into the response schema
    (
      (schema["paths"] as Record<string, unknown>)[
        "/fal-ai/test/model"
      ] as Record<string, unknown>
    )["get"] = {
      responses: {
        "200": {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { video: { type: "object" } }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.outputType).toBe("video");
  });

  it("determines audio output type from 'audio' key", () => {
    const schema = makeMinimalSchema();
    (
      (schema["paths"] as Record<string, unknown>)[
        "/fal-ai/test/model"
      ] as Record<string, unknown>
    )["get"] = {
      responses: {
        "200": {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { audio: { type: "object" } }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.outputType).toBe("audio");
  });

  it("determines dict output type for multiple output fields", () => {
    const schema = makeMinimalSchema();
    (
      (schema["paths"] as Record<string, unknown>)[
        "/fal-ai/test/model"
      ] as Record<string, unknown>
    )["get"] = {
      responses: {
        "200": {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  result: { type: "string" },
                  metadata: { type: "object" }
                }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.outputType).toBe("dict");
  });

  it("determines image output type from single 'image' key", () => {
    const schema = makeMinimalSchema();
    (
      (schema["paths"] as Record<string, unknown>)[
        "/fal-ai/test/model"
      ] as Record<string, unknown>
    )["get"] = {
      responses: {
        "200": {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { image: { type: "object" } }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.outputType).toBe("image");
  });

  it("resolves inline $ref in input schema", () => {
    const schema = {
      openapi: "3.0.0",
      info: {
        "x-fal-metadata": { endpointId: "fal-ai/test" }
      },
      components: {
        schemas: {
          TestInput: {
            type: "object",
            properties: {
              prompt: { type: "string", description: "Text prompt" }
            },
            required: ["prompt"]
          }
        }
      },
      paths: {
        "/fal-ai/test": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/TestInput" }
                }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    const promptField = spec.inputFields.find((f) => f.name === "prompt");
    expect(promptField).toBeDefined();
    expect(promptField?.required).toBe(true);
    expect(promptField?.propType).toBe("str");
  });

  it("resolves allOf in input schema by merging properties", () => {
    const schema = {
      openapi: "3.0.0",
      info: { "x-fal-metadata": { endpointId: "fal-ai/test" } },
      components: {
        schemas: {
          Base: {
            type: "object",
            properties: { seed: { type: "integer", default: -1 } },
            required: []
          },
          Extra: {
            type: "object",
            properties: { prompt: { type: "string" } },
            required: ["prompt"]
          }
        }
      },
      paths: {
        "/fal-ai/test": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: {
                    allOf: [
                      { $ref: "#/components/schemas/Base" },
                      { $ref: "#/components/schemas/Extra" }
                    ]
                  }
                }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.inputFields.find((f) => f.name === "seed")).toBeDefined();
    expect(spec.inputFields.find((f) => f.name === "prompt")).toBeDefined();
  });

  it("normalizes image_url fields during parse", () => {
    const schema = makeMinimalSchema();
    (
      (
        (schema["paths"] as Record<string, unknown>)[
          "/fal-ai/test/model"
        ] as Record<string, unknown>
      )["post"] as Record<string, unknown>
    )["requestBody"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              image_url: { type: "string", description: "Input image URL" }
            },
            required: []
          }
        }
      }
    };
    const spec = p.parse(schema);
    // Should be renamed from image_url → image
    const imageField = spec.inputFields.find((f) => f.name === "image");
    expect(imageField).toBeDefined();
    expect(imageField?.apiParamName).toBe("image_url");
    expect(imageField?.propType).toBe("image");
  });

  it("generates default -1 for seed-named integer fields", () => {
    const schema = makeMinimalSchema();
    (
      (
        (schema["paths"] as Record<string, unknown>)[
          "/fal-ai/test/model"
        ] as Record<string, unknown>
      )["post"] as Record<string, unknown>
    )["requestBody"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              seed: {
                type: "integer",
                description: "Random seed for reproducibility"
              }
            },
            required: []
          }
        }
      }
    };
    const spec = p.parse(schema);
    const seedField = spec.inputFields.find((f) => f.name === "seed");
    expect(seedField).toBeDefined();
    expect(seedField?.default).toBe(-1);
  });

  it("maps schema length and item bounds to field min max metadata", () => {
    const schema = makeMinimalSchema();
    (
      (
        (schema["paths"] as Record<string, unknown>)[
          "/fal-ai/test/model"
        ] as Record<string, unknown>
      )["post"] as Record<string, unknown>
    )["requestBody"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              prompt: {
                type: "string",
                minLength: 3,
                maxLength: 5000
              },
              image_urls: {
                type: "array",
                items: { type: "string" },
                minItems: 1,
                maxItems: 4
              }
            },
            required: []
          }
        }
      }
    };

    const spec = p.parse(schema);
    expect(spec.inputFields.find((f) => f.name === "prompt")).toMatchObject({
      min: 3,
      max: 5000
    });
    expect(spec.inputFields.find((f) => f.name === "images")).toMatchObject({
      min: 1,
      max: 4
    });
  });

  it("maps documented minimum maximum values to field min max metadata", () => {
    const schema = makeMinimalSchema();
    (
      (
        (schema["paths"] as Record<string, unknown>)[
          "/fal-ai/test/model"
        ] as Record<string, unknown>
      )["post"] as Record<string, unknown>
    )["requestBody"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              duration: {
                type: "integer",
                description: "Video duration. Minimum: 4, Maximum: 15"
              }
            },
            required: []
          }
        }
      }
    };

    const spec = p.parse(schema);
    expect(spec.inputFields.find((f) => f.name === "duration")).toMatchObject({
      propType: "int",
      min: 4,
      max: 15
    });
  });

  it("keeps duration enums as enums when the schema defines options", () => {
    const schema = makeMinimalSchema();
    (
      (
        (schema["paths"] as Record<string, unknown>)[
          "/fal-ai/test/model"
        ] as Record<string, unknown>
      )["post"] as Record<string, unknown>
    )["requestBody"] = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              duration: {
                type: "string",
                enum: ["5", "10"],
                description: "Video duration."
              }
            },
            required: []
          }
        }
      }
    };

    const spec = p.parse(schema);
    expect(spec.inputFields.find((f) => f.name === "duration")).toMatchObject({
      propType: "enum",
      enumValues: ["5", "10"]
    });
  });

  it("skips queue-status paths when finding the output schema", () => {
    const schema = {
      openapi: "3.0.0",
      info: { "x-fal-metadata": { endpointId: "fal-ai/test" } },
      paths: {
        "/fal-ai/test/requests/{request_id}": {
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        images: { type: "array", items: { type: "object" } }
                      }
                    }
                  }
                }
              }
            }
          }
        },
        "/fal-ai/test/requests/{request_id}/status": {
          get: {
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      title: "QueueStatus",
                      properties: {
                        status: { type: "string" },
                        request_id: { type: "string" }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    };
    const spec = p.parse(schema);
    expect(spec.outputType).toBe("image");
  });
});

// ---------------------------------------------------------------------------
// JSON Schema `const` — an enum of one
// ---------------------------------------------------------------------------

/** A minimal FAL-shaped OpenAPI document around one Input schema. */
const schemaAround = (properties: Record<string, unknown>) => ({
  info: { "x-fal-metadata": { endpointId: "fal-ai/test/const" } },
  paths: {
    "/": {
      post: {
        requestBody: {
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Input" }
            }
          }
        }
      }
    }
  },
  components: {
    schemas: {
      Input: { type: "object", properties },
      Output: { type: "object", properties: { video: { type: "object" } } }
    }
  }
});

describe("const-valued properties", () => {
  it("reads `const` as a one-value enum", () => {
    // What `fal-ai/veo3.1/reference-to-video` publishes: the endpoint sells
    // exactly one clip length, stated as a const rather than a one-item enum.
    const spec = parser.parse(
      schemaAround({
        duration: {
          title: "Duration",
          const: "8s",
          type: "string",
          description: "The duration of the generated video.",
          default: "8s"
        }
      })
    );
    const field = spec.inputFields.find((f) => f.name === "duration");
    expect(field?.tsType).toBe("enum");
    const enumDef = spec.enums.find((e) => e.name === field?.enumRef);
    expect(enumDef?.values.map(([, v]) => v)).toEqual(["8s"]);
  });

  it("reads `const` nested in an anyOf variant", () => {
    const spec = parser.parse(
      schemaAround({
        duration: {
          title: "Duration",
          anyOf: [{ type: "null" }, { type: "string", const: "5s" }],
          default: "5s"
        }
      })
    );
    const field = spec.inputFields.find((f) => f.name === "duration");
    const enumDef = spec.enums.find((e) => e.name === field?.enumRef);
    expect(enumDef?.values.map(([, v]) => v)).toEqual(["5s"]);
  });

  it("still prefers an explicit enum over a sibling const", () => {
    const spec = parser.parse(
      schemaAround({
        duration: { type: "string", enum: ["4s", "6s", "8s"], default: "8s" }
      })
    );
    const field = spec.inputFields.find((f) => f.name === "duration");
    const enumDef = spec.enums.find((e) => e.name === field?.enumRef);
    expect(enumDef?.values.map(([, v]) => v)).toEqual(["4s", "6s", "8s"]);
  });

  it("collects all values from multi-const anyOf and oneOf unions", () => {
    const spec = parser.parse(
      schemaAround({
        duration: {
          anyOf: [
            { type: "string", const: "4s" },
            { type: "string", const: "6s" },
            { type: "string", const: "8s" },
            { type: "null" }
          ]
        },
        quality: {
          oneOf: [
            { type: "string", const: "low" },
            { type: "string", const: "high" }
          ]
        }
      })
    );
    const duration = spec.inputFields.find((f) => f.name === "duration");
    expect(duration?.propType).toBe("enum");
    expect(duration?.enumValues).toEqual(["4s", "6s", "8s"]);

    const quality = spec.inputFields.find((f) => f.name === "quality");
    expect(quality?.propType).toBe("enum");
    expect(quality?.enumValues).toEqual(["low", "high"]);
  });

  it("resolves $ref enums both top-level and inside anyOf/oneOf", () => {
    const doc = schemaAround({
      aspect_ratio: { $ref: "#/components/schemas/AspectRatio" },
      optional_ratio: {
        anyOf: [
          { $ref: "#/components/schemas/AspectRatio" },
          { type: "null" }
        ]
      }
    });
    (doc.components.schemas as Record<string, unknown>)["AspectRatio"] = {
      type: "string",
      enum: ["16:9", "9:16", "1:1"]
    };

    const spec = parser.parse(doc);
    const direct = spec.inputFields.find((f) => f.name === "aspect_ratio");
    expect(direct?.propType).toBe("enum");
    expect(direct?.enumValues).toEqual(["16:9", "9:16", "1:1"]);

    const optional = spec.inputFields.find((f) => f.name === "optional_ratio");
    expect(optional?.propType).toBe("enum");
    expect(optional?.enumValues).toEqual(["16:9", "9:16", "1:1"]);
  });

  it("ignores const: null and empty enum arrays instead of creating invalid enums", () => {
    const spec = parser.parse(
      schemaAround({
        nullable_text: {
          anyOf: [{ const: null }, { type: "string" }]
        },
        only_null: {
          const: null
        },
        empty_enum: {
          type: "string",
          enum: []
        },
        null_only_enum: {
          type: "string",
          enum: [null]
        },
        nullable_enum: {
          type: "string",
          enum: ["fast", "quality", null]
        }
      })
    );

    for (const fieldName of [
      "nullable_text",
      "only_null",
      "empty_enum",
      "null_only_enum"
    ]) {
      const field = spec.inputFields.find((f) => f.name === fieldName);
      expect(field?.propType).not.toBe("enum");
      expect(field?.enumRef).toBeUndefined();
      expect(field?.enumValues).toBeUndefined();
    }

    const nullableEnum = spec.inputFields.find(
      (f) => f.name === "nullable_enum"
    );
    expect(nullableEnum?.propType).toBe("enum");
    expect(nullableEnum?.enumValues).toEqual(["fast", "quality"]);
  });
});

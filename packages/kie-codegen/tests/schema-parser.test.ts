import { describe, expect, it } from "vitest";
import { KieSchemaFetcher } from "../src/schema-fetcher.js";
import { parseKieSchema } from "../src/schema-parser.js";

const seedanceDocs = `# Bytedance Seedance 2.0

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      summary: Bytedance Seedance 2.0
      operationId: bytedance-seedance-2
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - model
                - input
              properties:
                model:
                  type: string
                  enum:
                    - bytedance/seedance-2
                  default: bytedance/seedance-2
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: The text prompt used to generate the video.
                      minLength: 3
                      maxLength: 5000
                    first_frame_url:
                      type: string
                      description: First frame image url or asset://{assetId}
                    last_frame_url:
                      type: string
                      description: End frame image url or asset://{assetId}
                    reference_image_urls:
                      type: array
                      items:
                        type: string
                        format: uri
                      description: Enter a list of image URLs or asset://{assetId}.
                      maxItems: 9
                    reference_video_urls :
                      type: array
                      items:
                        type: string
                        format: uri
                      description: Enter a list of video URLs or asset://{assetId}.
                      maxItems: 3
                    reference_audio_urls:
                      type: array
                      items:
                        type: string
                        format: uri
                      description: Enter a list of audio URLs or asset://{assetId}.
                      maxItems: 3
                    return_last_frame:
                      type: boolean
                      deprecated: true
                    generate_audio:
                      type: boolean
                      default: true
                    resolution:
                      type: string
                      enum:
                        - 480p
                        - 720p
                        - 1080p
                      default: 720p
                    duration:
                      type: integer
                      default: 5
                      description: Video duration in 4-15 seconds.
                    nsfw_checker:
                      type: boolean
                      default: false
\`\`\`
`;

const sunoDocs = `# Generate Music

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/generate:
    post:
      summary: Generate Music
      operationId: generate-music
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - prompt
                - customMode
              properties:
                prompt:
                  type: string
                  description: Music description.
                customMode:
                  type: boolean
                  description: Advanced mode.
                instrumental:
                  type: boolean
                  description: Instrumental only.
                model:
                  type: string
                  enum:
                    - V4
                    - V5
                  default: V5
                callBackUrl:
                  type: string
                  format: uri
\`\`\`
`;

const oneOfDocs = `# Vocal & Instrument Stem Separation

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/vocal-removal/generate:
    post:
      summary: Vocal & Instrument Stem Separation
      operationId: separate-vocals
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - stemName
                - callBackUrl
              oneOf:
                - title: Separate using existing audio
                  required:
                    - taskId
                    - audioId
                  properties:
                    taskId:
                      type: string
                      description: Music generation task id.
                    audioId:
                      type: string
                      description: Audio track id.
                - title: Separate using user-uploaded audio
                  required:
                    - audioUrl
                    - audioId
                  properties:
                    audioUrl:
                      type: string
                      format: uri
                      description: Custom audio URL.
                    audioId:
                      type: string
                      description: Audio track id.
              properties:
                stemName:
                  type: string
                  description: Stem to extract.
                callBackUrl:
                  type: string
                  format: uri
\`\`\`
`;

const playgroundDocs = `# HappyHorse 1.1 图生视频

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      summary: HappyHorse-1-1 image-to-video
      operationId: playground-252
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - model
                - input
              properties:
                model:
                  type: string
                  enum:
                    - happyhorse-1-1/image-to-video
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: The text prompt.
\`\`\`
`;

describe("KieSchemaFetcher", () => {
  it("extracts English API docs entries from llms.txt", () => {
    const fetcher = new KieSchemaFetcher();
    const entries = fetcher.parseLlmsEntries(`## Docs
- [Quickstart](https://docs.kie.ai/quickstart.md):

## API Docs
- Video Models > Bytedance [bytedance-seedance-2](https://docs.kie.ai/market/bytedance/seedance-2.md): ## Query Task Status
- Video Models > Bytedance [中文](https://docs.kie.ai/cn/market/bytedance/seedance-2.md): ## 查询任务状态
`);

    expect(entries).toEqual([
      {
        category: "Video Models > Bytedance",
        title: "bytedance-seedance-2",
        url: "https://docs.kie.ai/market/bytedance/seedance-2.md",
        summary: "## Query Task Status"
      }
    ]);
  });
});

const geminiOmniVideoDocs = `# Gemini Omni Video

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: gemini-omni-video
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - gemini-omni-video
                input:
                  type: object
                  required:
                    - prompt
                    - duration
                  properties:
                    prompt:
                      type: string
                    image_urls:
                      type: array
                      items:
                        type: string
                        format: uri
                    audio_ids:
                      type: array
                      items:
                        type: string
                    character_ids:
                      type: array
                      items:
                        type: string
                    video_list:
                      type: array
                      items:
                        type: object
                        required:
                          - url
                          - start
                          - ends
                        properties:
                          url:
                            type: string
                            format: uri
                          start:
                            type: number
                          ends:
                            type: number
                    duration:
                      type: string
                      enum:
                        - "4"
                        - "8"
                    aspect_ratio:
                      type: string
\`\`\`
`;

const geminiOmniAudioDocs = `# Gemini Omni Audio

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/omni/audio/create:
    post:
      operationId: gemini-omni-audio-create
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - name
              properties:
                audio_id:
                  type: string
                  enum:
                    - achernar
                    - charon
                name:
                  type: string
                voice_description:
                  type: string
                example_dialogue:
                  type: string
\`\`\`
`;

const geminiOmniCharacterDocs = `# Gemini Omni Character

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/omni/character/create:
    post:
      operationId: gemini-omni-character-create
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required:
                - descriptions
                - image_urls
              properties:
                character_name:
                  type: string
                descriptions:
                  type: string
                image_urls:
                  type: array
                  maxItems: 1
                  items:
                    type: string
                    format: uri
                audio_ids:
                  type: array
                  items:
                    type: string
\`\`\`
`;

describe("parseKieSchema", () => {
  it.each(["\n", "\r\n"])("maps KIE OpenAPI media URL fields with %j line endings", (newline) => {
    const node = parseKieSchema(seedanceDocs.replace(/\r?\n/g, newline), {
      category: "Video Models > Bytedance",
      title: "bytedance-seedance-2",
      url: "https://docs.kie.ai/market/bytedance/seedance-2.md",
      summary: "Seedance 2"
    });

    expect(node).toMatchObject({
      className: "BytedanceSeedance2",
      modelId: "bytedance/seedance-2",
      outputType: "video",
      fields: expect.arrayContaining([
        expect.objectContaining({ name: "first_frame", type: "image" }),
        expect.objectContaining({ name: "last_frame", type: "image" }),
        expect.objectContaining({ name: "reference_images", type: "list[image]" }),
        expect.objectContaining({ name: "reference_videos", type: "list[video]" }),
        expect.objectContaining({ name: "reference_audios", type: "list[audio]" }),
        expect.objectContaining({ name: "prompt", type: "str", min: 3, max: 5000 }),
        expect.objectContaining({ name: "reference_images", type: "list[image]", max: 9 }),
        expect.objectContaining({ name: "reference_videos", type: "list[video]", max: 3 }),
        expect.objectContaining({ name: "reference_audios", type: "list[audio]", max: 3 }),
        expect.objectContaining({ name: "duration", type: "int", min: 4, max: 15 }),
        expect.objectContaining({
          name: "resolution",
          type: "enum",
          values: ["480p", "720p", "1080p"]
        }),
        expect.objectContaining({ name: "nsfw_checker", type: "bool", default: false })
      ]),
      uploads: expect.arrayContaining([
        expect.objectContaining({ field: "first_frame", kind: "image", paramName: "first_frame_url" }),
        expect.objectContaining({ field: "last_frame", kind: "image", paramName: "last_frame_url" }),
        expect.objectContaining({
          field: "reference_images",
          kind: "image",
          isList: true,
          paramName: "reference_image_urls"
        }),
        expect.objectContaining({
          field: "reference_videos",
          kind: "video",
          isList: true,
          paramName: "reference_video_urls"
        }),
        expect.objectContaining({
          field: "reference_audios",
          kind: "audio",
          isList: true,
          paramName: "reference_audio_urls"
        })
      ])
    });
    expect(node?.fields.some((field) => field.name === "return_last_frame")).toBe(false);
  });

  it("maps direct Suno endpoints to audio useSuno configs", () => {
    const node = parseKieSchema(sunoDocs, {
      category: "Suno API > Music Generation",
      title: "Generate Music",
      url: "https://docs.kie.ai/suno-api/generate-music.md",
      summary: "Generate music"
    });

    expect(node).toMatchObject({
      className: "GenerateMusic",
      modelId: "generate-music",
      outputType: "audio",
      useSuno: true,
      sunoEndpoint: "/api/v1/generate",
      fields: expect.arrayContaining([
        expect.objectContaining({ name: "prompt", type: "str" }),
        expect.objectContaining({ name: "customMode", type: "bool" }),
        expect.objectContaining({ name: "model", type: "enum", values: ["V4", "V5"] })
      ])
    });
    expect(node?.fields.some((field) => field.name === "callBackUrl")).toBe(false);
  });

  it("maps gemini omni video ID and clip fields", () => {
    const node = parseKieSchema(geminiOmniVideoDocs, {
      category: "Video Models > Gemini",
      title: "gemini-omni-video",
      url: "https://docs.kie.ai/market/gemini-omni-video.md",
      summary: "Create Task"
    });

    expect(node).toMatchObject({
      className: "GeminiOmniVideo",
      modelId: "gemini-omni-video",
      outputType: "video",
      moduleName: "video",
      fields: expect.arrayContaining([
        expect.objectContaining({ name: "audio_ids", type: "list[str]" }),
        expect.objectContaining({ name: "character_ids", type: "list[str]" }),
        expect.objectContaining({ name: "video_list", type: "list[video]" })
      ]),
      uploads: expect.arrayContaining([
        expect.objectContaining({
          field: "video_list",
          kind: "video",
          isVideoClip: true,
          paramName: "video_list"
        })
      ])
    });
  });

  it("maps gemini omni audio direct endpoint to text output", () => {
    const node = parseKieSchema(geminiOmniAudioDocs, {
      category: "Video Models > Gemini",
      title: "gemini-omni-audio",
      url: "https://docs.kie.ai/market/gemini-omni-audio.md",
      summary: "Create voice profile"
    });

    expect(node).toMatchObject({
      className: "GeminiOmniAudio",
      modelId: "gemini-omni-audio",
      outputType: "text",
      moduleName: "video",
      useOmniDirect: true,
      submitEndpoint: "/api/v1/omni/audio/create",
      responseIdKey: "audioId",
      fields: expect.arrayContaining([
        expect.objectContaining({
          name: "audio_id",
          type: "enum",
          values: ["achernar", "charon"]
        }),
        expect.objectContaining({ name: "name", type: "str", required: true })
      ])
    });
  });

  it("maps gemini omni character direct endpoint to text output", () => {
    const node = parseKieSchema(geminiOmniCharacterDocs, {
      category: "Video Models > Gemini",
      title: "gemini-omni-character",
      url: "https://docs.kie.ai/market/gemini-omni-character.md",
      summary: "Create character profile"
    });

    expect(node).toMatchObject({
      className: "GeminiOmniCharacter",
      modelId: "gemini-omni-character",
      outputType: "text",
      moduleName: "video",
      useOmniDirect: true,
      submitEndpoint: "/api/v1/omni/character/create",
      responseIdKey: "characterId",
      fields: expect.arrayContaining([
        expect.objectContaining({ name: "descriptions", type: "str", required: true }),
        expect.objectContaining({ name: "images", type: "list[image]" }),
        expect.objectContaining({ name: "audio_ids", type: "list[str]" })
      ]),
      uploads: expect.arrayContaining([
        expect.objectContaining({
          field: "images",
          kind: "image",
          isList: true,
          paramName: "image_urls"
        })
      ])
    });
  });

  it("collects fields from oneOf request-body branches", () => {
    const node = parseKieSchema(oneOfDocs, {
      category: "Suno API > Vocal Removal",
      title: "Vocal & Instrument Stem Separation",
      url: "https://docs.kie.ai/suno-api/separate-vocals.md",
      summary: "Separate vocals"
    });

    expect(node?.fields.map((field) => field.name)).toEqual([
      "stemName",
      "taskId",
      "audioId",
      "audioUrl"
    ]);
    expect(
      node?.fields.find((field) => field.name === "stemName")?.required
    ).toBe(true);
    // The first branch is the node's primary input mode; the second branch's
    // alternative stays optional.
    expect(node?.fields.find((field) => field.name === "taskId")?.required).toBe(
      true
    );
    expect(
      node?.fields.find((field) => field.name === "audioUrl")?.required
    ).toBe(false);
  });

  it("names a node after its model when the operationId is autogenerated", () => {
    const node = parseKieSchema(playgroundDocs, {
      category: "Video Models > HappyHorse",
      title: "HappyHorse 1.1 图生视频",
      url: "https://docs.kie.ai/market/happyhorse/1-1-image-to-video.md",
      summary: "HappyHorse-1-1 image-to-video"
    });

    expect(node?.className).toBe("Happyhorse11ImageToVideo");
  });

  it("reads the model from examples when it has no enum or default", () => {
    const node = parseKieSchema(exampleModelDocs, {
      category: "Video Models > Veo3.1 API",
      title: "Get 1080P Video",
      url: "https://docs.kie.ai/veo3-api/get-veo-3-1080-p-video.md",
      summary: ""
    });

    expect(node?.modelId).toBe("veo/get-1080p-video");
  });
});

const exampleModelDocs = `# Get 1080P Video

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: get-veo3-1-1080p-video
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  examples:
                    - veo/get-1080p-video
                input:
                  type: object
                  properties:
                    taskId:
                      type: string
\`\`\`
`;

const valueArrayDocs = `# Kling 3.0 Omni Text to Video

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      summary: Kling 3.0 Omni Text to Video
      operationId: kling-3.0-omni-text-to-video
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - kling-3.0-omni/text-to-video
                  default: kling-3.0-omni/text-to-video
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
                      description: Video description.
                    multi_prompt:
                      type: array
                      description: List of custom shots.
                      maxItems: 6
                      items:
                        type: object
                        properties:
                          prompt:
                            type: string
                          duration:
                            type: integer
                    mask_indexs:
                      type: array
                      description: Index numbers of the segment array items to use.
                      items:
                        type: integer
                    weights:
                      type: array
                      items:
                        type: number
                    tags:
                      type: array
                      items:
                        type: string
\`\`\`
`;

const anchoredUrlDocs = `# Wan 3.0 - Video

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      summary: Wan 3.0 - Video
      operationId: wan-3-0-video
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - wan/3-0-video
                  default: wan/3-0-video
                input:
                  type: object
                  properties:
                    first_frame_url: &ref_0
                      description: >-
                        URL of the first-frame image, used strictly as the first
                        frame of the video. Formats: JPEG/JPG, PNG, BMP, WEBP.
                      type: object
                      properties: {}
                    last_frame_url: *ref_0
                    reference_file_urls:
                      type: array
                      maxItems: 1
                      items: *ref_0
                      description: >-
                        File-to-video generation. Formats:
                        docx/xlsx/pptx/pdf/txt/md.
                    reference_link_urls:
                      type: array
                      maxItems: 1
                      items: *ref_0
                      description: >-
                        Link-to-video generation. One publicly accessible
                        webpage that does not require login.
\`\`\`
`;

const mediaNameArrayDocs = `# happyhorse/reference-to-video

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      summary: happyhorse/reference-to-video
      operationId: happyhorse-reference-to-video
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - happyhorse/reference-to-video
                  default: happyhorse/reference-to-video
                input:
                  type: object
                  properties:
                    reference_image:
                      type: array
                      maxItems: 9
                      items:
                        type: string
                      description: Reference image URL list. Provide 1-9 images.
\`\`\`
`;

describe("parseKieSchema value arrays", () => {
  const parse = (docs: string, modelId: string) =>
    parseKieSchema(docs, {
      category: "Video Models",
      title: modelId,
      url: `https://docs.kie.ai/market/${modelId}.md`,
      summary: modelId
    });

  it("types a non-media array by its item schema", () => {
    const node = parse(valueArrayDocs, "kling-3.0-omni/text-to-video");
    const typeOf = (name: string) =>
      node?.fields.find((field) => field.name === name)?.type;

    // Kling 3.0's shot list takes the Shot node's values, not raw objects.
    expect(typeOf("multi_prompt")).toBe("list[shot]");
    expect(typeOf("mask_indexs")).toBe("list[int]");
    expect(typeOf("weights")).toBe("list[float]");
    expect(typeOf("tags")).toBe("list[str]");
    // None of them is an asset, so none carries an upload the factory would
    // otherwise use to skip the parameter.
    expect(node?.uploads ?? []).toEqual([]);
  });

  it("reads a URL parameter KIE declares as a bare object", () => {
    const node = parse(anchoredUrlDocs, "wan/3-0-video");

    expect(node?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "first_frame", type: "image" }),
        expect.objectContaining({ name: "last_frame", type: "image" })
      ])
    );
    expect(node?.uploads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "first_frame",
          kind: "image",
          paramName: "first_frame_url"
        }),
        expect.objectContaining({
          field: "last_frame",
          kind: "image",
          paramName: "last_frame_url"
        })
      ])
    );
  });

  it("keeps document and web-page URL lists as plain strings", () => {
    const node = parse(anchoredUrlDocs, "wan/3-0-video");
    const typeOf = (name: string) =>
      node?.fields.find((field) => field.name === name)?.type;

    expect(typeOf("reference_file_urls")).toBe("list[str]");
    expect(typeOf("reference_link_urls")).toBe("list[str]");
    expect(
      node?.uploads?.some((upload) => /file|link/.test(upload.field))
    ).toBeFalsy();
  });

  it("maps a media-named string array onto an AssetRef list", () => {
    const node = parse(mediaNameArrayDocs, "happyhorse/reference-to-video");

    expect(node?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "reference_image", type: "list[image]" })
      ])
    );
    expect(node?.uploads).toEqual([
      expect.objectContaining({
        field: "reference_image",
        kind: "image",
        isList: true,
        paramName: "reference_image"
      })
    ]);
  });
});

describe("parseKieSchema bounds and null defaults", () => {
  const parse = (yamlProperties: string) =>
    parseKieSchema(
      `# Bounds Test\n\n\`\`\`yaml\nopenapi: 3.0.1\npaths:\n  /api/v1/jobs/createTask:\n    post:\n      operationId: bounds-test\n      requestBody:\n        content:\n          application/json:\n            schema:\n              type: object\n              properties:\n                model:\n                  type: string\n                  enum:\n                    - test/bounds\n                input:\n                  type: object\n                  properties:\n${yamlProperties}\`\`\`\n`,
      {
        category: "Video Models",
        title: "Bounds Test",
        url: "https://docs.kie.ai/market/test/bounds.md",
        summary: "Bounds Test"
      }
    );

  it("does not scrape prose bounds onto non-numeric, media, or list fields", () => {
    const node = parse(`                    image_url:
                      type: string
                      format: uri
                      description: "Source image. Total pixel range 262,144 - 16,777,216."
                    audio_url:
                      type: string
                      format: uri
                      description: "Audio URL. Duration: [4, 300] seconds."
                    video_urls:
                      type: array
                      maxItems: 1
                      items:
                        type: string
                        format: uri
                      description: "Single video URL. The duration must be between 3 to 30 seconds."
                    negative_prompt:
                      type: string
                      maxLength: 2496
                      description: "Negative prompt (Max length: 2,496 characters)."
                    duration_mode:
                      type: string
                      enum:
                        - short
                        - long
                      description: "Duration range 5-10 seconds."
`);

    const field = (name: string) =>
      node?.fields.find((item) => item.name === name);

    expect(field("image")?.min).toBeUndefined();
    expect(field("image")?.max).toBeUndefined();
    expect(field("audio")?.min).toBeUndefined();
    expect(field("audio")?.max).toBeUndefined();
    expect(field("videos")).toMatchObject({ type: "list[video]", max: 1 });
    expect(field("videos")?.min).toBeUndefined();
    expect(field("negative_prompt")).toMatchObject({ type: "str", max: 2496 });
    expect(field("negative_prompt")?.min).toBeUndefined();
    expect(field("duration_mode")?.min).toBeUndefined();
    expect(field("duration_mode")?.max).toBeUndefined();
  });

  it("parses comma-formatted numeric prose bounds and rejects inverted ranges", () => {
    const node = parse(`                    pixel_count:
                      type: integer
                      description: "Total pixel range 262,144 - 16,777,216."
                    seed:
                      type: integer
                      description: "Seed range [0, 2,147,483,647]."
                    steps:
                      type: integer
                      description: "Minimum: 1,000. Maximum: 5,000."
                    single_comma:
                      type: integer
                      description: "Max length: 2,496 characters."
                    inverted:
                      type: integer
                      description: "Duration 30 to 5 seconds."
                    conflicting_max:
                      type: integer
                      maximum: 5
                      description: "Duration 10-30 seconds."
`);

    const field = (name: string) =>
      node?.fields.find((item) => item.name === name);

    expect(field("pixel_count")).toMatchObject({ min: 262144, max: 16777216 });
    expect(field("seed")).toMatchObject({ min: 0, max: 2147483647 });
    expect(field("steps")).toMatchObject({ min: 1000, max: 5000 });
    expect(field("single_comma")?.min).toBeUndefined();
    expect(field("single_comma")?.max).toBeUndefined();
    expect(field("inverted")?.min).toBeUndefined();
    expect(field("inverted")?.max).toBeUndefined();
    expect(field("conflicting_max")).toMatchObject({ max: 5 });
    expect(field("conflicting_max")?.min).toBeUndefined();
  });

  it("treats null schema defaults as unset and falls back to typed defaults", () => {
    const node = parse(`                    soundTempo:
                      type: integer
                      minimum: 1
                      maximum: 300
                      default: null
                    scale:
                      type: number
                      default: null
                    enabled:
                      type: boolean
                      default: null
                    label:
                      type: string
                      default: null
`);

    const field = (name: string) =>
      node?.fields.find((item) => item.name === name);

    expect(field("soundTempo")).toMatchObject({
      type: "int",
      min: 1,
      max: 300,
      default: 0
    });
    expect(field("scale")).toMatchObject({ type: "float", default: 0 });
    expect(field("enabled")).toMatchObject({ type: "bool", default: false });
    expect(field("label")).toMatchObject({ type: "str", default: "" });
  });
});


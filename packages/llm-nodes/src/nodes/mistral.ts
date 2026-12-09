import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  modelIdOf,
  providerModelProp,
  type ModelFieldValue
} from "./provider-model-prop.js";
import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { ImageRef } from "@nodetool-ai/node-sdk";
import {
  loadMediaRefBytes,
  readCredentialEnv,
  safeFetch,
  type HostFetchInit,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import { tagAsServer } from "@nodetool-ai/nodes-utils";
import { isString } from "@nodetool-ai/node-sdk";

type ImageRefLike = { data?: unknown; uri?: string; asset_id?: string | null };

type ApiProvider = {
  postApi(
    endpoint: string,
    payload: { json: Record<string, unknown> },
    signal?: AbortSignal
  ): Promise<Response>;
};

function getApiKey(secrets: Record<string, string>): string {
  const key = secrets.MISTRAL_API_KEY || readCredentialEnv("MISTRAL_API_KEY") || "";
  if (!key) throw new Error("Mistral API key not configured");
  return key;
}

async function imageToDataUri(
  image: ImageRefLike,
  context?: ProcessingContext
): Promise<string> {
  if (isString(image.data)) {
    return image.data.startsWith("data:")
      ? image.data
      : `data:image/png;base64,${image.data}`;
  }
  if (image.data instanceof Uint8Array) {
    return `data:image/png;base64,${Buffer.from(image.data).toString("base64")}`;
  }
  if (context && (image.asset_id || (image.uri && !/^https?:\/\//i.test(image.uri)))) {
    const bytes = await loadMediaRefBytes({ type: "image", ...image }, context);
    if (bytes && bytes.length > 0) {
      return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
    }
  }
  if (image.uri) return image.uri;
  throw new Error("Image must include data or uri");
}

async function mistralPost(
  secrets: Record<string, string>,
  endpoint: string,
  body: Record<string, unknown>,
  context?: ProcessingContext
): Promise<Record<string, unknown>> {
  let res: Response;
  if (!secrets.MISTRAL_API_KEY && context && typeof context.getProvider === "function") {
    const provider = (await context.getProvider(PROVIDER_IDS.MISTRAL)) as Partial<ApiProvider>;
    if (typeof provider.postApi === "function") {
      res = await provider.postApi(endpoint, { json: body }, context.signal);
    } else {
      throw new Error("Mistral API key not configured");
    }
  } else {
    const apiKey = getApiKey(secrets);
    const url = `https://api.mistral.ai/v1/${endpoint}`;
    const init: HostFetchInit = {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(body)
    };
    res = context?.host
      ? await context.host.io.fetch(url, init)
      : await safeFetch(url, init);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Mistral API error ${res.status}: ${text}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

// ── Chat Completion ─────────────────────────────────────────────────────────

/** Output handles ChatComplete.process() emits. */
type ChatCompleteOutputs = {
  output: string;
};

export class ChatComplete extends BaseNode {
  static readonly nodeType = "mistral.text.ChatComplete";
  static readonly body = "content_card";
  static readonly title = "Chat Complete";
  static readonly description =
    "Generate text using Mistral AI's chat completion models.\n    mistral, chat, ai, text generation, llm, completion\n\n    Uses Mistral AI's chat models to generate responses from prompts.\n    Requires a Mistral API key.\n\n    Use cases:\n    - Generate text responses to prompts\n    - Build conversational AI applications\n    - Code generation with Codestral\n    - Multi-modal understanding with Pixtral";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["prompt", "system_prompt"];
  static readonly requiredSettings = ["MISTRAL_API_KEY"];

  @providerModelProp(
    "language_model",
    PROVIDER_IDS.MISTRAL,
    "mistral-small-latest",
    "The Mistral model to use for generation"
  )
  declare model: ModelFieldValue;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The prompt for text generation"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "System Prompt",
    description: "Optional system prompt to guide the model's behavior"
  })
  declare system_prompt: string;

  @prop({
    type: "float",
    default: 0.7,
    title: "Temperature",
    description: "Sampling temperature. Higher values make output more random.",
    min: 0,
    max: 1
  })
  declare temperature: number;

  @prop({
    type: "int",
    default: 1024,
    title: "Max Tokens",
    description: "Maximum number of tokens to generate",
    min: 1,
    max: 32768
  })
  declare max_tokens: number;

  async process(context?: ProcessingContext): Promise<ChatCompleteOutputs> {
    if (!context || typeof context.getProvider !== "function") getApiKey(this._secrets);
    const prompt = this.prompt;
    if (!prompt) throw new Error("Prompt cannot be empty");

    const model = modelIdOf(this.model);
    const systemPrompt = this.system_prompt;
    const temperature = this.temperature;
    const maxTokens = this.max_tokens;

    const messages: Record<string, unknown>[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: prompt });

    const data = await mistralPost(
      this._secrets,
      "chat/completions",
      {
        model,
        messages,
        temperature,
        max_tokens: maxTokens
      },
      context
    );

    const choices = data.choices as
      | { message: { content: string | null } }[]
      | undefined;
    if (!choices || choices.length === 0)
      throw new Error("No response from Mistral API");

    return { output: choices[0].message.content ?? "" };
  }
}

// ── Code Completion ─────────────────────────────────────────────────────────

/** Output handles CodeComplete.process() emits. */
type CodeCompleteOutputs = {
  output: string;
};

export class CodeComplete extends BaseNode {
  static readonly nodeType = "mistral.text.CodeComplete";
  static readonly body = "content_card";
  static readonly title = "Code Complete";
  static readonly description =
    "Generate code using Mistral AI's Codestral model.\n    mistral, code, codestral, ai, programming, completion\n\n    Uses Mistral AI's Codestral model specifically designed for code generation.\n    Supports fill-in-the-middle (FIM) for code completion tasks.\n    Requires a Mistral API key.\n\n    Use cases:\n    - Generate code from natural language descriptions\n    - Complete partial code snippets\n    - Fill in code between prefix and suffix\n    - Automated code generation for various programming languages";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields: string[] = ["prompt"];
  static readonly requiredSettings = ["MISTRAL_API_KEY"];

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "The prompt or code prefix for generation"
  })
  declare prompt: string;

  @prop({
    type: "str",
    default: "",
    title: "Suffix",
    description: "Optional suffix for fill-in-the-middle completion"
  })
  declare suffix: string;

  @prop({
    type: "float",
    default: 0,
    title: "Temperature",
    description: "Sampling temperature. Lower values for code generation.",
    min: 0,
    max: 1
  })
  declare temperature: number;

  @prop({
    type: "int",
    default: 2048,
    title: "Max Tokens",
    description: "Maximum number of tokens to generate",
    min: 1,
    max: 32768
  })
  declare max_tokens: number;

  async process(context?: ProcessingContext): Promise<CodeCompleteOutputs> {
    if (!context || typeof context.getProvider !== "function") getApiKey(this._secrets);
    const prompt = this.prompt;
    if (!prompt) throw new Error("Prompt cannot be empty");

    const suffix = this.suffix;
    const temperature = this.temperature;
    const maxTokens = this.max_tokens;
    const model = "codestral-latest";

    let data: Record<string, unknown>;

    if (suffix) {
      data = await mistralPost(
        this._secrets,
        "fim/completions",
        {
          model,
          prompt,
          suffix,
          temperature,
          max_tokens: maxTokens
        },
        context
      );
    } else {
      data = await mistralPost(
        this._secrets,
        "chat/completions",
        {
          model,
          messages: [{ role: "user", content: prompt }],
          temperature,
          max_tokens: maxTokens
        },
        context
      );
    }

    const choices = data.choices as
      | { message: { content: string | null } }[]
      | undefined;
    if (!choices || choices.length === 0)
      throw new Error("No response from Mistral API");

    return { output: choices[0].message.content ?? "" };
  }
}

// ── Embeddings ──────────────────────────────────────────────────────────────

/** Output handles Embedding.process() emits. */
type EmbeddingOutputs = {
  output: { data: number[]; shape: number[]; dtype: string };
};

export class Embedding extends BaseNode {
  static readonly nodeType = "mistral.embeddings.Embedding";
  static readonly title = "Embedding";
  static readonly description =
    "Generate vector embeddings using Mistral AI.\n    mistral, embeddings, vectors, semantic, similarity, search\n\n    Uses Mistral AI's embedding model to create dense vector representations of text.\n    These vectors capture semantic meaning, enabling:\n    - Semantic search\n    - Text clustering\n    - Document classification\n    - Recommendation systems\n    - Measuring text similarity\n\n    Requires a Mistral API key.";
  static readonly metadataOutputTypes = {
    output: "list"
  };
  static readonly inlineFields = ["input"];
  static readonly inputFields: string[] = [];
  static readonly requiredSettings = ["MISTRAL_API_KEY"];

  @prop({
    type: "str",
    default: "",
    title: "Input",
    description: "The text to embed"
  })
  declare input: string;

  @providerModelProp(
    "embedding_model",
    PROVIDER_IDS.MISTRAL,
    "mistral-embed",
    "The embedding model to use"
  )
  declare model: ModelFieldValue;

  @prop({
    type: "int",
    default: 4096,
    title: "Chunk Size",
    description: "Size of text chunks for embedding",
    min: 1,
    max: 8192
  })
  declare chunk_size: number;

  async process(context?: ProcessingContext): Promise<EmbeddingOutputs> {
    if (!context || typeof context.getProvider !== "function") getApiKey(this._secrets);
    const input = this.input;
    if (!input) throw new Error("Input text cannot be empty");

    const model = modelIdOf(this.model);
    const chunkSize = this.chunk_size;

    const chunks: string[] = [];
    for (let i = 0; i < input.length; i += chunkSize) {
      chunks.push(input.slice(i, i + chunkSize));
    }

    const data = await mistralPost(
      this._secrets,
      "embeddings",
      {
        model,
        input: chunks
      },
      context
    );

    const embData = data.data as { embedding: number[] }[] | undefined;
    if (!embData || embData.length === 0)
      throw new Error("No embeddings from Mistral API");

    // Average embeddings if multiple chunks
    const dim = embData[0].embedding.length;
    const avg = new Array<number>(dim).fill(0);
    for (const item of embData) {
      for (let i = 0; i < dim; i++) {
        avg[i] += item.embedding[i];
      }
    }
    if (embData.length > 1) {
      for (let i = 0; i < dim; i++) {
        avg[i] /= embData.length;
      }
    }

    return { output: { data: avg, shape: [dim], dtype: "float32" } };
  }
}

// ── Image to Text ───────────────────────────────────────────────────────────

/** Output handles ImageToText.process() emits. */
type ImageToTextOutputs = {
  output: string;
};

export class ImageToText extends BaseNode {
  static readonly nodeType = "mistral.vision.ImageToText";
  static readonly body = "content_card";
  static readonly title = "Image To Text";
  static readonly description =
    "Analyze images and generate text descriptions using Mistral AI's Pixtral models.\n    mistral, pixtral, vision, image, ocr, analysis, multimodal\n\n    Uses Mistral AI's Pixtral vision models to understand and describe images.\n    Can perform OCR, image analysis, and answer questions about images.\n    Requires a Mistral API key.\n\n    Use cases:\n    - Extract text from images (OCR)\n    - Describe image contents\n    - Answer questions about images\n    - Analyze charts and diagrams\n    - Document understanding";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["prompt", "image"];
  static readonly requiredSettings = ["MISTRAL_API_KEY"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to analyze"
  })
  declare image: ImageRef;

  @prop({
    type: "str",
    default: "Describe this image in detail.",
    title: "Prompt",
    description: "The prompt/question about the image"
  })
  declare prompt: string;

  @providerModelProp(
    "language_model",
    PROVIDER_IDS.MISTRAL,
    "pixtral-large-latest",
    "The Pixtral model to use for vision tasks"
  )
  declare model: ModelFieldValue;

  @prop({
    type: "float",
    default: 0.3,
    title: "Temperature",
    description: "Sampling temperature for response generation",
    min: 0,
    max: 1
  })
  declare temperature: number;

  @prop({
    type: "int",
    default: 1024,
    title: "Max Tokens",
    description: "Maximum number of tokens to generate",
    min: 1,
    max: 16384
  })
  declare max_tokens: number;

  async process(context?: ProcessingContext): Promise<ImageToTextOutputs> {
    if (!context || typeof context.getProvider !== "function") getApiKey(this._secrets);
    const image = this.image;
    if (!image.data && !image.uri && !image.asset_id) throw new Error("Image is required");

    const prompt = this.prompt;
    if (!prompt) throw new Error("Prompt cannot be empty");

    const model = modelIdOf(this.model);
    const temperature = this.temperature;
    const maxTokens = this.max_tokens;

    const dataUri = await imageToDataUri(image, context);

    const data = await mistralPost(
      this._secrets,
      "chat/completions",
      {
        model,
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: dataUri } },
              { type: "text", text: prompt }
            ]
          }
        ],
        temperature,
        max_tokens: maxTokens
      },
      context
    );

    const choices = data.choices as
      | { message: { content: string | null } }[]
      | undefined;
    if (!choices || choices.length === 0)
      throw new Error("No response from Mistral API");

    return { output: choices[0].message.content ?? "" };
  }
}

// ── OCR ─────────────────────────────────────────────────────────────────────

/** Output handles OCR.process() emits. */
type OCROutputs = {
  output: string;
};

export class OCR extends BaseNode {
  static readonly nodeType = "mistral.vision.OCR";
  static readonly body = "content_card";
  static readonly title = "OCR";
  static readonly description =
    "Extract text from images using Mistral AI's Pixtral models.\n    mistral, pixtral, ocr, text extraction, document, image\n\n    Specialized node for optical character recognition (OCR) using Pixtral.\n    Optimized for extracting text content from documents, screenshots, and images.\n    Requires a Mistral API key.\n\n    Use cases:\n    - Extract text from scanned documents\n    - Read text from screenshots\n    - Digitize printed materials\n    - Extract data from forms and receipts";
  static readonly metadataOutputTypes = {
    output: "str"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields = ["image"];
  static readonly requiredSettings = ["MISTRAL_API_KEY"];

  @prop({
    type: "image",
    default: {
      type: "image",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null
    },
    title: "Image",
    description: "The image to extract text from"
  })
  declare image: ImageRef;

  @providerModelProp(
    "language_model",
    PROVIDER_IDS.MISTRAL,
    "pixtral-large-latest",
    "The Pixtral model to use for OCR"
  )
  declare model: ModelFieldValue;

  async process(context?: ProcessingContext): Promise<OCROutputs> {
    if (!context || typeof context.getProvider !== "function") getApiKey(this._secrets);
    const image = this.image;
    if (!image.data && !image.uri && !image.asset_id) throw new Error("Image is required");

    const model = modelIdOf(this.model);
    const dataUri = await imageToDataUri(image, context);

    const data = await mistralPost(
      this._secrets,
      "chat/completions",
      {
        model,
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: dataUri } },
              {
                type: "text",
                text:
                  "Extract and return all text visible in this image. " +
                  "Preserve the original formatting and structure as much as possible. " +
                  "Return only the extracted text without any additional commentary."
              }
            ]
          }
        ],
        temperature: 0.0,
        max_tokens: 8192
      },
      context
    );

    const choices = data.choices as
      | { message: { content: string | null } }[]
      | undefined;
    if (!choices || choices.length === 0)
      throw new Error("No response from Mistral API");

    return { output: choices[0].message.content ?? "" };
  }
}

// ── Export ───────────────────────────────────────────────────────────────────

export const MISTRAL_NODES = tagAsServer([
  ChatComplete,
  CodeComplete,
  Embedding,
  ImageToText,
  OCR
]);

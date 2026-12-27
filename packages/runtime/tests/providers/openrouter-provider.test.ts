import { describe, it, expect, vi } from "vitest";
import { OpenRouterProvider } from "../../src/providers/openrouter-provider.js";
import type { Message, TextToImageParams } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

describe("OpenRouterProvider", () => {
  it("throws if OPENROUTER_API_KEY is missing", () => {
    expect(() => new OpenRouterProvider({})).toThrow(
      "OPENROUTER_API_KEY is required"
    );
  });

  it("reports provider id as openrouter", () => {
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { client: {} as any }
    );
    expect(provider.provider).toBe("openrouter");
  });

  it("returns required secrets", () => {
    expect(OpenRouterProvider.requiredSecrets()).toEqual([
      "OPENROUTER_API_KEY"
    ]);
  });

  it("returns container env with OPENROUTER_API_KEY", () => {
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "test-key" },
      { client: {} as any }
    );
    expect(provider.getContainerEnv()).toEqual({
      OPENROUTER_API_KEY: "test-key"
    });
  });

  it("reports tool support with o1/o3 exceptions", async () => {
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { client: {} as any }
    );
    expect(await provider.hasToolSupport("gpt-4o")).toBe(true);
    expect(await provider.hasToolSupport("claude-3-opus")).toBe(true);
    expect(await provider.hasToolSupport("openai/o1-mini")).toBe(false);
    expect(await provider.hasToolSupport("openai/o3-mini")).toBe(false);
  });

  it("reads tool support from the listing's supported_parameters", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            id: "meta-llama/llama-3.3-70b-instruct:free",
            supported_parameters: ["max_tokens", "temperature"]
          },
          {
            id: "openai/o3-mini",
            supported_parameters: ["tools", "tool_choice", "max_tokens"]
          },
          { id: "vendor/unlisted-parameters" }
        ]
      })
    });
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    await provider.getAvailableLanguageModels();

    expect(
      await provider.hasToolSupport("meta-llama/llama-3.3-70b-instruct:free")
    ).toBe(false);
    // The listing wins over the o1/o3 name rule.
    expect(await provider.hasToolSupport("openai/o3-mini")).toBe(true);
    // A row without supported_parameters keeps the name rule.
    expect(await provider.hasToolSupport("vendor/unlisted-parameters")).toBe(
      true
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("fetches available language models with extra headers", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: "openai/gpt-4o", name: "GPT-4o" },
          { id: "anthropic/claude-3-opus" }
        ]
      })
    });

    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const models = await provider.getAvailableLanguageModels();
    expect(models).toEqual([
      { id: "openai/gpt-4o", name: "GPT-4o", provider: "openrouter" },
      {
        id: "anthropic/claude-3-opus",
        name: "anthropic/claude-3-opus",
        provider: "openrouter"
      }
    ]);

    expect(mockFetch).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer k",
          "HTTP-Referer": "https://nodetool.ai",
          "X-Title": "NodeTool"
        })
      })
    );
  });

  it("returns empty list when model fetch fails", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: false });
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const models = await provider.getAvailableLanguageModels();
    expect(models).toEqual([]);
  });

  it("names the upstream reason when an image request fails on a 200", async () => {
    // The `view_image` and `understand_video` symptom: OpenRouter answers 200
    // and puts the refusal in the body, so the decoder used to report
    // "openrouter returned no choices" — a diagnosis that names neither the
    // image nor the endpoint that refused it.
    const fetchMock = mockChatFetch(
      chatJsonResponse({
        error: {
          code: 404,
          message: "No endpoints found that support image input"
        }
      })
    );
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );

    const messages: Message[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "what is in this image?" },
          {
            type: "image_url",
            image: {
              uri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
              mimeType: "image/png"
            }
          }
        ]
      }
    ];

    const error = await provider
      .generateMessage({ messages, model: "openai/gpt-5.4-mini" })
      .catch((e) => e);

    expect(String(error)).toContain(
      "No endpoints found that support image input"
    );
    expect(String(error)).not.toContain("returned no choices");
  });

  it("generates non-streaming message via the compat chat client", async () => {
    const fetchMock = mockChatFetch(
      chatJsonResponse({
        choices: [
          {
            message: {
              content: "routed response",
              tool_calls: null
            }
          }
        ]
        })
    );

    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );

    const messages: Message[] = [{ role: "user", content: "hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "openai/gpt-4o"
    });

    expect(result.role).toBe("assistant");
    expect(result.content).toBe("routed response");
  });

  it("streams messages via the compat chat client", async () => {
    const chunks = [
      {
        choices: [
          {
            delta: { content: "streamed" },
            finish_reason: null
          }
        ]
      },
      {
        choices: [
          {
            delta: { content: "" },
            finish_reason: "stop"
          }
        ]
      }
    ];

    const fetchMock = mockChatFetch(() => chatSSEResponse(chunks));

    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "k" },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );

    const messages: Message[] = [{ role: "user", content: "hi" }];
    const items: unknown[] = [];
    for await (const item of provider.generateMessages({
      messages,
      model: "openai/gpt-4o"
    })) {
      items.push(item);
    }

    expect(items.length).toBeGreaterThanOrEqual(1);
  });

  describe("o1/o3 system message conversion", () => {
    it("converts system messages to user with Instructions prefix for o1 models", async () => {
      const fetchMock = mockChatFetch(
        chatJsonResponse({
          choices: [
            {
              message: { content: "ok", tool_calls: null }
            }
          ]
          })
      );

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        { fetchFn: fetchMock as unknown as typeof fetch }
      );

      const messages: Message[] = [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hello" }
      ];

      await provider.generateMessage({
        messages,
        model: "openai/o1-preview"
      });

      // The first message should have been converted from system to user
      const sentMessages = requestBodyOf(fetchMock).messages as Array<{ role: string; content: string }>;
      expect(sentMessages[0].role).toBe("user");
      expect(sentMessages[0].content).toBe("Instructions: You are helpful.");
    });

    it("converts system messages to user for o3 models in streaming", async () => {
      const chunks = [
        {
          choices: [
            {
              delta: { content: "ok" },
              finish_reason: "stop"
            }
          ]
        }
      ];

      const fetchMock = mockChatFetch(() => chatSSEResponse(chunks));

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        { fetchFn: fetchMock as unknown as typeof fetch }
      );

      const messages: Message[] = [
        { role: "system", content: "Be concise." },
        { role: "user", content: "hi" }
      ];

      const items: unknown[] = [];
      for await (const item of provider.generateMessages({
        messages,
        model: "openai/o3-mini"
      })) {
        items.push(item);
      }

      const sentMessages = requestBodyOf(fetchMock).messages as Array<{ role: string; content: string }>;
      expect(sentMessages[0].role).toBe("user");
      expect(sentMessages[0].content).toBe("Instructions: Be concise.");
    });

    it("does not convert system messages for non-o1/o3 models", async () => {
      const fetchMock = mockChatFetch(
        chatJsonResponse({
          choices: [
            {
              message: { content: "ok", tool_calls: null }
            }
          ]
          })
      );

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        { fetchFn: fetchMock as unknown as typeof fetch }
      );

      const messages: Message[] = [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "hello" }
      ];

      await provider.generateMessage({
        messages,
        model: "anthropic/claude-3-opus"
      });

      const sentMessages = requestBodyOf(fetchMock).messages as Array<{ role: string; content: string }>;
      expect(sentMessages[0].role).toBe("system");
    });
  });

  describe("image generation", () => {
    it("generates images via OpenAI images API", async () => {
      const imageGenerate = vi.fn().mockResolvedValue({
        data: [
          {
            b64_json: Buffer.from("fake-image-data").toString("base64")
          }
        ]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any
        }
      );

      const params: TextToImageParams = {
        model: {
          id: "openai/dall-e-3",
          name: "GPT-Image 3",
          provider: "openrouter"
        },
        prompt: "A cat in a hat"
      };

      const result = await provider.textToImage(params);
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.length).toBeGreaterThan(0);
      expect(imageGenerate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "openai/dall-e-3",
          prompt: "A cat in a hat"
        }),
        { signal: undefined }
      );
    });

    it("fetches image from URL when b64_json is not available", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8)
      });

      const imageGenerate = vi.fn().mockResolvedValue({
        data: [{ url: "https://example.com/image.png" }]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any,
          fetchFn: mockFetch as any
        }
      );

      const result = await provider.textToImage({
        model: {
          id: "openai/dall-e-3",
          name: "GPT-Image 3",
          provider: "openrouter"
        },
        prompt: "A cat"
      });

      expect(result).toBeInstanceOf(Uint8Array);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://example.com/image.png",
        expect.objectContaining({ redirect: "manual" })
      );
    });

    it("forwards params.signal to images.generate and image URL fetch", async () => {
      const controller = new AbortController();
      const mockFetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
      const imageGenerate = vi.fn().mockResolvedValue({
        data: [{ url: "https://example.com/image.png" }]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any,
          fetchFn: mockFetch as any
        }
      );

      const result = await provider.textToImage({
        model: {
          id: "openai/dall-e-3",
          name: "GPT-Image 3",
          provider: "openrouter"
        },
        prompt: "A cat",
        signal: controller.signal
      });

      expect(Array.from(result)).toEqual([1, 2, 3]);
      expect(imageGenerate).toHaveBeenCalledWith(
        expect.objectContaining({ model: "openai/dall-e-3", prompt: "A cat" }),
        { signal: controller.signal }
      );
      expect(mockFetch).toHaveBeenCalledWith(
        "https://example.com/image.png",
        expect.objectContaining({ signal: controller.signal, redirect: "manual" })
      );
    });

    it("refuses unsafe private or non-https image URLs via safeFetch", async () => {
      const mockFetch = vi.fn();
      const imageGenerate = vi.fn().mockResolvedValue({
        data: [{ url: "http://169.254.169.254/latest/meta-data" }]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any,
          fetchFn: mockFetch as any
        }
      );

      await expect(
        provider.textToImage({
          model: {
            id: "openai/dall-e-3",
            name: "GPT-Image 3",
            provider: "openrouter"
          },
          prompt: "A cat"
        })
      ).rejects.toThrow(/Refusing to fetch unsafe URL/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("rejects oversized image URL responses via readBoundedResponseBytes", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response(null, {
          status: 200,
          headers: { "content-length": String(200 * 1024 * 1024) }
        })
      );
      const imageGenerate = vi.fn().mockResolvedValue({
        data: [{ url: "https://example.com/huge.png" }]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any,
          fetchFn: mockFetch as any
        }
      );

      await expect(
        provider.textToImage({
          model: {
            id: "openai/dall-e-3",
            name: "GPT-Image 3",
            provider: "openrouter"
          },
          prompt: "A cat"
        })
      ).rejects.toThrow(/exceeds .* limit/);
    });

    it("throws on empty prompt for textToImage", async () => {
      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: vi.fn() }
          } as any
        }
      );

      await expect(
        provider.textToImage({
          model: {
            id: "openai/dall-e-3",
            name: "GPT-Image 3",
            provider: "openrouter"
          },
          prompt: ""
        })
      ).rejects.toThrow("The input prompt cannot be empty.");
    });

    it("appends negative prompt to main prompt", async () => {
      const imageGenerate = vi.fn().mockResolvedValue({
        data: [
          {
            b64_json: Buffer.from("fake").toString("base64")
          }
        ]
      });

      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {
            chat: { completions: { create: vi.fn() } },
            images: { generate: imageGenerate }
          } as any
        }
      );

      await provider.textToImage({
        model: {
          id: "openai/dall-e-3",
          name: "GPT-Image 3",
          provider: "openrouter"
        },
        prompt: "A landscape",
        negativePrompt: "blurry"
      });

      const call = imageGenerate.mock.calls[0][0];
      expect(call.prompt).toContain("A landscape");
      expect(call.prompt).toContain("Do not include: blurry");
    });

    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const gemini = {
      id: "google/gemini-2.5-flash-image",
      name: "Gemini 2.5 Flash Image",
      provider: "openrouter"
    };
    const providerWith = (imageGenerate: ReturnType<typeof vi.fn>) =>
      new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        { client: { images: { generate: imageGenerate } } as any }
      );
    const generated = () =>
      vi.fn().mockResolvedValue({
        data: [{ b64_json: Buffer.from("out").toString("base64") }]
      });

    it("forwards the aspect ratio and resolution on textToImage", async () => {
      const imageGenerate = generated();
      await providerWith(imageGenerate).textToImage({
        model: gemini,
        prompt: "a dog",
        aspectRatio: "9:16",
        resolution: "1K"
      });
      expect(imageGenerate.mock.calls[0][0]).toMatchObject({
        aspect_ratio: "9:16",
        resolution: "1K"
      });
      expect(imageGenerate.mock.calls[0][0].input_references).toBeUndefined();
    });

    it("omits size when a resolution or aspect ratio preset is set", async () => {
      const imageGenerate = generated();
      const provider = providerWith(imageGenerate);
      await provider.textToImage({
        model: gemini,
        prompt: "a dog",
        width: 1536,
        height: 1024,
        resolution: "1K"
      });
      await provider.textToImage({
        model: gemini,
        prompt: "a dog",
        width: 1536,
        height: 1024,
        aspectRatio: "3:2"
      });
      await provider.imageToImage([PNG], {
        model: gemini,
        prompt: "a dog",
        targetWidth: 1536,
        targetHeight: 1024,
        resolution: "1K"
      });
      expect(imageGenerate.mock.calls[0][0].size).toBeUndefined();
      expect(imageGenerate.mock.calls[0][0].resolution).toBe("1K");
      expect(imageGenerate.mock.calls[1][0].size).toBeUndefined();
      expect(imageGenerate.mock.calls[1][0].aspect_ratio).toBe("3:2");
      expect(imageGenerate.mock.calls[2][0].size).toBeUndefined();
    });

    it("sends the snapped size when no preset is set", async () => {
      const imageGenerate = generated();
      await providerWith(imageGenerate).textToImage({
        model: gemini,
        prompt: "a dog",
        width: 1536,
        height: 1024
      });
      expect(imageGenerate.mock.calls[0][0].size).toBe("1536x1024");
    });

    it("sends source and entity images as input_references on imageToImage", async () => {
      const imageGenerate = generated();
      const out = await providerWith(imageGenerate).imageToImage([], {
        model: gemini,
        prompt: "a dog on a beach",
        aspectRatio: "9:16",
        entities: [{ name: "Rex", descriptor: "a corgi", image: PNG }]
      });
      expect(out).toEqual(new Uint8Array(Buffer.from("out")));
      const call = imageGenerate.mock.calls[0][0];
      expect(call.aspect_ratio).toBe("9:16");
      expect(call.input_references).toEqual([
        {
          type: "image_url",
          image_url: {
            url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`
          }
        }
      ]);
      expect(call.prompt).toContain("- Image 1 (Rex): a corgi");
    });
  });

  describe("image models", () => {
    it("returns available image models", async () => {
      const provider = new OpenRouterProvider(
        { OPENROUTER_API_KEY: "k" },
        {
          client: {} as any,
          fetchFn: (async () =>
            new Response("down", { status: 503 })) as unknown as typeof fetch
        }
      );

      const models = await provider.getAvailableImageModels();
      expect(models.length).toBeGreaterThan(0);
      expect(models[0].provider).toBe("openrouter");
      expect(models.every((m) => m.id && m.name)).toBe(true);
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { isCloudProvider, PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  buildSpeechStyle,
  buildStylePrompt,
  extractClipIds,
  findFileUrl,
  resetSunoClipRegistry,
  resolveSunoModelSpec,
  stemNameOf,
  SunoProvider,
  type SunoProviderOptions
} from "../../src/providers/suno-provider.js";
import { SunoAuthError } from "../../src/providers/suno-mcp-client.js";
import {
  SUNO_SOUNDS_MODEL,
  SUNO_SPEECH_MODEL,
  SUNO_STEMS_VOCALS_MODEL
} from "../../src/providers/suno-models.js";
import type { MusicModel } from "../../src/providers/types.js";

const MCP_URL = "https://mcp.test/mcp";
const SONG_MODEL: MusicModel = {
  id: "chirp-junco",
  name: "Suno v6.1",
  provider: PROVIDER_IDS.SUNO
};
/** An MP3 frame header, so the provider sniffs `audio/mpeg`. */
const MP3_BYTES = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 1, 2, 3]);

type ToolHandler = (args: Record<string, unknown>) => unknown;

interface FakeServer {
  fetchImpl: typeof fetch;
  downloadFetch: typeof fetch;
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  headers: Array<Record<string, string>>;
  downloads: string[];
}

/** A Suno MCP server: each tool answers from its handler (a JSON object becomes structuredContent). */
function fakeServer(
  tools: Record<string, ToolHandler>,
  options: {
    sse?: boolean;
    status?: number;
    files?: Record<string, Uint8Array>;
  } = {}
): FakeServer {
  const calls: FakeServer["calls"] = [];
  const headers: FakeServer["headers"] = [];
  const downloads: string[] = [];
  const respond = (body: unknown): Response => {
    if (options.sse) {
      return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "mcp-session-id": "sess-1"
        }
      });
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "mcp-session-id": "sess-1"
      }
    });
  };
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    expect(String(input)).toBe(MCP_URL);
    headers.push({ ...(init?.headers as Record<string, string>) });
    if (options.status) {
      return new Response("nope", { status: options.status });
    }
    const message = JSON.parse(String(init?.body)) as {
      id?: number;
      method: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    if (message.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (message.method === "initialize") {
      return respond({
        jsonrpc: "2.0",
        id: message.id,
        result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
      });
    }
    const name = message.params?.name ?? "";
    const args = message.params?.arguments ?? {};
    calls.push({ name, args });
    const handler = tools[name];
    if (!handler) {
      return respond({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          isError: true,
          content: [{ type: "text", text: `unknown tool ${name}` }]
        }
      });
    }
    const out = handler(args);
    const result =
      out && typeof out === "object" && "isError" in out
        ? out
        : {
            content: [{ type: "text", text: JSON.stringify(out) }],
            structuredContent: out
          };
    return respond({ jsonrpc: "2.0", id: message.id, result });
  }) as typeof fetch;
  const downloadFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    downloads.push(url);
    const bytes = options.files?.[url] ?? MP3_BYTES;
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": "audio/mpeg" }
    });
  }) as typeof fetch;
  return { fetchImpl, downloadFetch, calls, headers, downloads };
}

function provider(
  server: FakeServer,
  uploadAudio?: SunoProviderOptions["uploadAudio"]
): SunoProvider {
  return new SunoProvider(
    { SUNO_ACCESS_TOKEN: "tok-123" },
    {
      mcpUrl: MCP_URL,
      fetchImpl: server.fetchImpl,
      downloadFetch: server.downloadFetch,
      pollDelayMs: 0,
      uploadAudio
    }
  );
}

/** Tools for one finished song: create -> wait -> download. */
function songTools(
  overrides: Record<string, ToolHandler> = {}
): Record<string, ToolHandler> {
  return {
    "audio-create": () => ({
      id: "req-1",
      status: "submitted",
      clip_ids: ["clip-a", "clip-b"]
    }),
    "audio-wait": (args) => ({
      clips: (args.ids as string[]).map((id) => ({ id, status: "complete" }))
    }),
    "audio-download": (args) => ({
      url: `https://cdn.test/${String(args.id)}.mp3`
    }),
    ...overrides
  };
}

afterEach(() => {
  resetSunoClipRegistry();
});

describe("Suno helpers", () => {
  it("appends tempo, key and meter to a style unless it names them", () => {
    expect(
      buildStylePrompt("lofi", { bpm: 84.4, key: "A minor", timeSignature: 3 })
    ).toBe("lofi, 84 BPM, A minor, 3/4");
    expect(
      buildStylePrompt("lofi 90 bpm in A minor", { bpm: 84, key: "a minor" })
    ).toBe("lofi 90 bpm in A minor");
  });

  it("builds a speech style from voice, instructions, language and speed", () => {
    expect(
      buildSpeechStyle({
        text: "hi",
        model: SUNO_SPEECH_MODEL,
        voice: "warm narrator",
        instructions: "calm",
        language: "German",
        speed: 0.7
      })
    ).toBe("warm narrator, calm, spoken in German, slow deliberate pacing");
  });

  it("resolves model ids, version names and the default", () => {
    expect(resolveSunoModelSpec(undefined).mcpModel).toBe("v6.1");
    expect(resolveSunoModelSpec("chirp-goose").mcpModel).toBe("v6-mini");
    expect(resolveSunoModelSpec("v6-wild").id).toBe("chirp-hawk-wild");
    expect(() => resolveSunoModelSpec("v3")).toThrow(/Unknown Suno model: v3/);
  });

  it("reads clip ids from every answer shape", () => {
    expect(extractClipIds({ clip_ids: ["a", "b"] })).toEqual(["a", "b"]);
    expect(extractClipIds({ clips: [{ id: "c" }, { id: "d" }] })).toEqual([
      "c",
      "d"
    ]);
    expect(extractClipIds({ id: "e" })).toEqual(["e"]);
    expect(extractClipIds({})).toEqual([]);
  });

  it("finds a nested https file URL or a bare URL text block", () => {
    expect(
      findFileUrl({
        structuredContent: { file: { download_url: "https://x.test/a.mp3" } }
      })
    ).toBe("https://x.test/a.mp3");
    expect(
      findFileUrl({ content: [{ type: "text", text: "https://x.test/b.wav" }] })
    ).toBe("https://x.test/b.wav");
    expect(
      findFileUrl({ structuredContent: { url: "http://x.test/c.mp3" } })
    ).toBeNull();
  });

  it("names stems from their titles", () => {
    expect(stemNameOf({ title: "My Song - Backing Vocals" }, 0)).toBe(
      "backing_vocals"
    );
    expect(stemNameOf({}, 2)).toBe("stem_3");
  });
});

describe("SunoProvider", () => {
  it("needs the Suno sign-in, stays off the cloud profile and rejects chat", async () => {
    expect(SunoProvider.requiredSecrets()).toEqual(["SUNO_ACCESS_TOKEN"]);
    expect(() => new SunoProvider({})).toThrow(/not signed in/);
    expect(isCloudProvider(PROVIDER_IDS.SUNO)).toBe(false);

    const p = provider(fakeServer({}));
    expect(p.getCapabilities()).toEqual(
      expect.arrayContaining([
        "text_to_music",
        "text_to_sound",
        "text_to_speech",
        "music_cover",
        "music_extend",
        "stem_separation"
      ])
    );
    expect(p.getCapabilities()).not.toContain("music_inpaint");
    await expect(
      p.generateMessage({ messages: [], model: "x" } as never)
    ).rejects.toThrow(/does not support chat/);
    const models = await p.getAvailableMusicModels();
    expect(models.map((m) => m.id)).toContain("chirp-junco");
  });

  it("creates a custom-mode song, waits for the chosen take and confirms the download credit", async () => {
    let waits = 0;
    let downloads = 0;
    const server = fakeServer(
      songTools({
        "audio-wait": (args) => {
          waits += 1;
          const status = waits === 1 ? "streaming" : "complete";
          return {
            clips: (args.ids as string[]).map((id) => ({ id, status }))
          };
        },
        "audio-download": (args) => {
          downloads += 1;
          if (args.confirm !== true) return { status: "requires_credit" };
          return {
            status: "ready",
            url: `https://cdn.test/${String(args.id)}.mp3`
          };
        }
      }),
      { sse: true }
    );
    const result = await provider(server).textToMusic({
      model: SONG_MODEL,
      prompt: "dream pop",
      lyrics: "[Verse]\nhello",
      bpm: 100,
      durationSeconds: 5,
      providerOptions: { title: "Hello", clipIndex: 1 }
    });

    expect(result.mimeType).toBe("audio/mpeg");
    expect(Array.from(result.data)).toEqual(Array.from(MP3_BYTES));
    expect(result.providerData).toEqual({
      suno_clip_id: "clip-b",
      suno_clip_ids: ["clip-a", "clip-b"]
    });
    const create = server.calls.find((c) => c.name === "audio-create");
    expect(create?.args).toMatchObject({
      model: "v6.1",
      style: "dream pop, 100 BPM",
      lyrics: "[Verse]\nhello",
      title: "Hello",
      duration: 15,
      duration_strict: false
    });
    expect(typeof create?.args.idempotency_key).toBe("string");
    expect(create?.args.instrumental).toBeUndefined();
    expect(waits).toBe(2);
    expect(downloads).toBe(2);
    expect(server.calls.filter((c) => c.name === "audio-wait")[0].args).toEqual(
      {
        ids: ["clip-b"],
        until: "complete"
      }
    );
    expect(server.downloads).toEqual(["https://cdn.test/clip-b.mp3"]);
    expect(server.headers[0].authorization).toBe("Bearer tok-123");
    expect(server.headers.at(-1)?.["mcp-session-id"]).toBe("sess-1");
    expect(server.headers.at(-1)?.["mcp-protocol-version"]).toBe("2025-06-18");
  });

  it("makes an instrumental without lyrics and uses simple mode on request", async () => {
    const server = fakeServer(songTools());
    const p = provider(server);
    await p.textToMusic({ model: SONG_MODEL, prompt: "ambient drones" });
    await p.textToMusic({
      model: SONG_MODEL,
      prompt: "a song about rain",
      providerOptions: { mode: "simple" }
    });
    const creates = server.calls.filter((c) => c.name === "audio-create");
    expect(creates[0].args).toMatchObject({
      style: "ambient drones",
      instrumental: true
    });
    expect(creates[1].args).toMatchObject({ description: "a song about rain" });
    expect(creates[1].args.style).toBeUndefined();
  });

  it("reports a failed take", async () => {
    const server = fakeServer(
      songTools({
        "audio-wait": () => ({
          clips: [
            { id: "clip-a", status: "error", error_message: "moderation" }
          ]
        })
      })
    );
    await expect(
      provider(server).textToMusic({ model: SONG_MODEL, prompt: "x" })
    ).rejects.toThrow(/could not generate clip clip-a: moderation/);
  });

  it("raises SunoAuthError on HTTP 401", async () => {
    const server = fakeServer({}, { status: 401 });
    await expect(
      provider(server).textToMusic({ model: SONG_MODEL, prompt: "x" })
    ).rejects.toBeInstanceOf(SunoAuthError);
  });

  it("surfaces a tool error message", async () => {
    const server = fakeServer({
      "audio-create": () => ({
        isError: true,
        content: [{ type: "text", text: "insufficient credits" }]
      })
    });
    await expect(
      provider(server).textToMusic({ model: SONG_MODEL, prompt: "x" })
    ).rejects.toThrow(/audio-create failed: insufficient credits/);
  });

  it("covers a song it generated, recognized by its bytes, and uploads unknown audio", async () => {
    const server = fakeServer(
      songTools({
        "audio-covers-create": () => ({ clip_ids: ["cover-1", "cover-2"] })
      })
    );
    const uploads: Array<{ bytes: number[]; mime: string | null | undefined }> = [];
    const p = provider(server, async (bytes, mime) => {
      uploads.push({ bytes: [...bytes], mime });
      return "up-1";
    });
    const song = await p.textToMusic({
      model: SONG_MODEL,
      prompt: "folk",
      lyrics: "la la"
    });
    await p.musicCover(song.data, {
      model: SONG_MODEL,
      prompt: "metal",
      sourceLyrics: "la la",
      strength: 0.7
    });
    const cover = server.calls.find((c) => c.name === "audio-covers-create");
    expect(cover?.args).toMatchObject({
      id: "clip-a",
      style: "metal",
      lyrics: "la la",
      controls: { audio_influence: 0.7 },
      model: "v6.1"
    });

    expect(uploads).toEqual([]);

    const own = new Uint8Array([9, 9, 9]);
    await p.musicCover(own, {
      model: SONG_MODEL,
      prompt: "jazz",
      sourceMimeType: "audio/wav"
    });
    await p.musicCover(own, { model: SONG_MODEL, prompt: "blues" });
    expect(uploads).toEqual([{ bytes: [9, 9, 9], mime: "audio/wav" }]);

    await p.musicCover(own, {
      model: SONG_MODEL,
      prompt: "jazz",
      providerOptions: { clipId: "lib-7" }
    });
    expect(
      server.calls
        .filter((c) => c.name === "audio-covers-create")
        .map((c) => c.args.id)
    ).toEqual(["clip-a", "up-1", "up-1", "lib-7"]);
    expect(uploads).toHaveLength(1);
  });

  it("extends from a point and joins the chain into one song", async () => {
    const server = fakeServer(
      songTools({
        "audio-extensions-create": () => ({ clip_ids: ["ext-1", "ext-2"] }),
        "audio-full-song": () => ({ id: "full-1", status: "submitted" })
      })
    );
    const result = await provider(server).musicExtend(new Uint8Array(), {
      model: SONG_MODEL,
      prompt: "big outro",
      continueAtSeconds: 42.5,
      providerOptions: { clipId: "lib-1" }
    });
    const ext = server.calls.find((c) => c.name === "audio-extensions-create");
    expect(ext?.args).toMatchObject({
      id: "lib-1",
      continue_at: 42.5,
      style: "big outro"
    });
    expect(
      server.calls.find((c) => c.name === "audio-full-song")?.args.id
    ).toBe("ext-1");
    expect(server.downloads).toEqual(["https://cdn.test/full-1.mp3"]);
    expect(result.providerData).toMatchObject({
      suno_clip_id: "full-1",
      suno_extension_clip_id: "ext-1"
    });

    await expect(
      provider(server).musicExtend(new Uint8Array(), {
        model: SONG_MODEL,
        extendBeforeSeconds: 5,
        providerOptions: { clipId: "lib-1" }
      })
    ).rejects.toThrow(/forward/);
  });

  it("splits stems in two-stem mode and downloads each part", async () => {
    let polls = 0;
    const server = fakeServer({
      "audio-stems-create": () => ({ group_id: "grp-1", status: "pending" }),
      "audio-stems-retrieve": () => {
        polls += 1;
        if (polls === 1) return { status: "pending", stems: [] };
        return {
          status: "complete",
          stems: [
            { id: "s-1", title: "Song - Vocals", status: "complete" },
            { id: "s-2", title: "Song - Instrumental", status: "complete" }
          ]
        };
      },
      "audio-download": (args) => ({
        url: `https://cdn.test/${String(args.id)}.mp3`
      })
    });
    const result = await provider(server).separateStems(new Uint8Array(), {
      model: {
        id: SUNO_STEMS_VOCALS_MODEL,
        name: "x",
        provider: PROVIDER_IDS.SUNO
      },
      providerOptions: { clipId: "lib-2" }
    } as never);
    expect(server.calls[0]).toMatchObject({
      name: "audio-stems-create",
      args: { id: "lib-2", mode: "two" }
    });
    expect(server.calls[1].args).toEqual({ id: "lib-2", group_id: "grp-1" });
    expect(result.stems.map((s) => s.name)).toEqual(["vocals", "instrumental"]);
    expect(server.downloads).toEqual([
      "https://cdn.test/s-1.mp3",
      "https://cdn.test/s-2.mp3"
    ]);
  });

  it("sends sounds and speech to their tools", async () => {
    const server = fakeServer({
      ...songTools(),
      "sounds-create": () => ({ clip_ids: ["snd-1", "snd-2"] }),
      "speech-create": () => ({ clip_ids: ["sp-1", "sp-2"] })
    });
    const p = provider(server);
    await p.textToSound({
      model: { id: SUNO_SOUNDS_MODEL, name: "x", provider: PROVIDER_IDS.SUNO },
      prompt: "door slam",
      loop: true,
      bpm: 999
    });
    await p.textToSpeechEncoded({
      model: SUNO_SPEECH_MODEL,
      text: "Welcome back.",
      instructions: "whisper"
    });
    expect(
      server.calls.find((c) => c.name === "sounds-create")?.args
    ).toMatchObject({
      description: "door slam",
      loop: true,
      tempo: 300
    });
    expect(
      server.calls.find((c) => c.name === "speech-create")?.args
    ).toMatchObject({
      script: "Welcome back.",
      style: "whisper"
    });
    await expect(
      p.textToSpeechEncoded({ model: "eleven", text: "x" })
    ).rejects.toThrow(/Unknown Suno speech model/);
  });
});

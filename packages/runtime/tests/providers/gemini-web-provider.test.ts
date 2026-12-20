import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  findGeneratedVideo,
  GeminiWebProvider,
  parseChatIdFromPathname,
  parseChatTurn,
  setGeminiWebMaxConcurrency,
  setGeminiWebTab,
  setGeminiWebTabFactory
} from "../../src/providers/gemini-web-provider.js";
import {
  CLEAN_PAGE_SAFETY_SNAPSHOT,
  WebProviderContractError
} from "../../src/providers/web-provider-contract.js";
import type { ExtensionTab } from "../../src/providers/extension-tab.js";
import type { ProviderStreamItem } from "../../src/providers/types.js";

const CHAT_ID = "c_96c609d97426c188";
const IMAGE_URL = "https://lh3.googleusercontent.com/gg/AJWXcNfQVGVBO_f0Glno";
const VIDEO_URL = "https://contribution.usercontent.google.com/download?c=CgxiYXJkX3N0b3JhZ2U&filename=video.mp4";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const IMAGE_MODEL = { id: "gemini-web-image", provider: "gemini_web" } as never;
const VIDEO_MODEL = { id: "gemini-web-video", provider: "gemini_web" } as never;
const MODES = [{ id: "56fdd199312815e2", name: "3.8 Flash" }, { id: "e6fa609c3fa255c0", name: "3.1 Pro" }];

/** One `wrb.fr` frame line, the way batchexecute sends it. */
function frame(payload: unknown[], rpc: string | null = null): string {
  const line = JSON.stringify([["wrb.fr", rpc, JSON.stringify(payload)]]);
  return `${line.length + 1}\n${line}\n`;
}

/** A candidate in the observed layout: text parts at [1], generated images at [12][7][0]. */
function candidate(text: string, imageUrls: string[]): unknown[] {
  const entry = new Array<unknown>(13).fill(null);
  entry[0] = "rc_eb238634b4188b37";
  entry[1] = [text];
  const media = new Array<unknown>(8).fill(null);
  media[7] = [imageUrls.map((url, index) => [[null, null, null, [null, 1, "image.jpg", url]], [`http://googleusercontent.com/image_generation_content/${index}_751`], null, null, null, null, null, null, `im_${index}`])];
  entry[12] = media;
  return entry;
}

interface TurnOptions {
  images?: string[];
  /** Mark the turn as a started video with a `video_generation` entry. */
  video?: boolean;
  chatId?: string;
  turnId?: string;
}

/** An hNvQHb chat read whose newest turn holds `text`: ids at [0], the candidate at [3][0][0]. */
function turnRead(text: string, options: TurnOptions = {}): string {
  const turn: unknown[] = [[options.chatId ?? CHAT_ID, options.turnId ?? "r_11cae6b8f4a66a05"], null, [["the prompt"]], [[candidate(text, options.images ?? [])]]];
  if (options.video) turn.push([["video_generation", [null, null, "Video Generation", ""], 1]]);
  return `)]}'\n\n${frame([[turn]], "hNvQHb")}`;
}

/** The read of a chat Gemini has not stored yet: an error entry and no payload. */
const UNSTORED_READ = `)]}'\n\n188\n[["wrb.fr","hNvQHb",null,null,null,[5,null,[["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo",[1167]]]],"generic"]]\n`;

/** An hNvQHb chat read of a video turn, with the finished video under [12] when `videoUrl` is set. */
function chatRead(text: string, videoUrl: string | null): string {
  const entry = new Array<unknown>(25).fill(null);
  entry[2] = "video.mp4";
  entry[7] = ["https://lh3.googleusercontent.com/gg/thumbnail", videoUrl, "https://lh3.googleusercontent.com/gg/thumbnail"];
  entry[11] = "video/mp4";
  const cand = candidate(text, []);
  cand[12] = videoUrl ? [[null, ...new Array(59).fill(null), [[[entry]]]]] : null;
  const turn = [[CHAT_ID, "r_11cae6b8f4a66a05"], null, [["the prompt"]], [[cand]]];
  return `)]}'\n\n${frame([[turn]], "hNvQHb")}`;
}

interface FakePage {
  navigations: string[];
  sent: string[];
  attached: number;
  scripts: string[];
  downloads: string[];
  modePicked: string | null;
  /** Every script the provider ran in the page. */
  expressions: string[];
  /** The text typed by the last send script, sent once the page shows the turn. */
  typed?: string;
}

interface FakeOptions {
  signedIn?: boolean;
  /** Every chat read fails with this HTTP status. */
  readStatus?: number;
  /** Send attempts that start no request before one does. */
  unsentClicks?: number;
  /** Reads after a send that find the turn not stored yet. */
  unstoredReads?: number;
  /** Chat reads that show no video yet. */
  pendingReads?: number;
  videoReady?: boolean;
  /** Chats that redirect to a new one. */
  goneChats?: string[];
  /** The chat read of each sent turn, in order. Each turn gets its own turn id. */
  turns?: Array<{ text: string } & TurnOptions>;
  /** Pastes the page drops before its uploader is ready. */
  lostPastes?: number;
}

/**
 * A gemini.google.com tab: the composer is ready and the account is signed
 * in. A sent turn runs for one poll, and a new chat gets its id when it runs.
 */
function fakeTab(options: FakeOptions = {}): FakePage {
  const page: FakePage = { navigations: [], sent: [], attached: 0, scripts: [], downloads: [], modePicked: null, expressions: [] };
  let pathname = "/app";
  let runningPolls = 0;
  /** The current attempt clicked send and the page showed the turn. */
  let turnSent = false;
  let sends = 0;
  let readsSinceSend = 0;
  let videoReads = 0;
  let pastes = 0;
  let previews = 0;
  const turnBody = (index: number): string => {
    const turn = options.turns?.[index] ?? { text: "", images: [IMAGE_URL] };
    return turnRead(turn.text, { ...turn, turnId: turn.turnId ?? `r_${String(index).padStart(16, "0")}` });
  };
  const tab: ExtensionTab = {
    async navigate(url) {
      page.navigations.push(url);
      pathname = new URL(url).pathname;
      if (options.goneChats?.some((id) => pathname.endsWith(id.replace(/^c_/, "")))) pathname = "/app";
    },
    async download(url) {
      page.downloads.push(url);
      return url.includes("contribution") ? MP4 : JPEG;
    },
    async evaluate(expression) {
      const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
      page.scripts.push(op);
      page.expressions.push(expression);
      switch (op) {
        case "ready": return true;
        case "settled": return true;
        case "session": return options.signedIn ?? true;
        case "safety": return CLEAN_PAGE_SAFETY_SNAPSHOT;
        case "click": return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        case "history": return true;
        case "location": return pathname;
        case "modes": {
          const wanted = JSON.parse(/const wanted = ("[^"]*");/.exec(expression)![1]);
          if (MODES.some((m) => m.id === wanted)) page.modePicked = wanted;
          return MODES;
        }
        case "attach": {
          const count = JSON.parse(/const files = (\[.*?\]);/s.exec(expression)![1]).length;
          if (++pastes > (options.lostPastes ?? 0)) {
            page.attached += count;
            previews = count;
          }
          return true;
        }
        case "attached": return previews > 0;
        case "send":
          sends += 1;
          turnSent = false;
          page.typed = JSON.parse(/insertText", false, ("(?:[^"\\]|\\.)*")\)/.exec(expression)![1]);
          return true;
        case "sent":
          // A click that starts no request never shows a turn, however long the poll waits.
          if (sends <= (options.unsentClicks ?? 0)) return false;
          if (page.sent.length < sends - (options.unsentClicks ?? 0)) {
            page.sent.push(page.typed!);
            turnSent = true;
            runningPolls = 1;
            readsSinceSend = 0;
            if (pathname === "/app") {
              const chatId = options.turns?.[page.sent.length - 1]?.chatId ?? CHAT_ID;
              pathname = `/app/${chatId.replace(/^c_/, "")}`;
            }
          }
          return true;
        case "running":
          return runningPolls-- > 0;
        case "read": {
          if (options.readStatus) throw new Error(`Gemini chat read failed: HTTP ${options.readStatus}`);
          // Before the send, a continued chat shows its earlier turn.
          if (!turnSent) return page.sent.length > 0 ? turnBody(page.sent.length - 1) : UNSTORED_READ;
          readsSinceSend += 1;
          if (readsSinceSend <= (options.unstoredReads ?? 0)) return UNSTORED_READ;
          if (readsSinceSend === (options.unstoredReads ?? 0) + 1) return turnBody(page.sent.length - 1);
          videoReads += 1;
          return videoReads <= (options.pendingReads ?? 0) || options.videoReady === false
            ? chatRead("I'm generating your video.", null)
            : chatRead("Your video is ready!\n\nhttp://googleusercontent.com/generated_video_content/261", VIDEO_URL);
        }
        default:
          return true;
      }
    }
  };
  setGeminiWebTab(tab);
  return page;
}

async function collect(stream: AsyncGenerator<ProviderStreamItem>): Promise<ProviderStreamItem[]> {
  const items: ProviderStreamItem[] = [];
  for await (const item of stream) items.push(item);
  return items;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  setGeminiWebTab(null);
  setGeminiWebTabFactory(null);
  setGeminiWebMaxConcurrency(null);
  vi.useRealTimers();
});

describe("parseChatTurn", () => {
  it("reads the ids, the text and the generated image of the newest turn", () => {
    expect(parseChatTurn(turnRead("Here you go.\n\nhttp://googleusercontent.com/image_generation_content/0_751\n\n", { images: [IMAGE_URL] }))).toEqual({
      conversationId: CHAT_ID,
      turnId: "r_11cae6b8f4a66a05",
      text: "Here you go.",
      images: [IMAGE_URL],
      videoPending: false
    });
  });

  it("returns no images for a text-only reply", () => {
    expect(parseChatTurn(turnRead("I can't create that image."))).toMatchObject({ text: "I can't create that image.", images: [] });
  });

  it("marks a turn that started the video tool", () => {
    expect(parseChatTurn(turnRead("I'm generating your video.", { video: true }))).toMatchObject({ videoPending: true, images: [] });
  });

  it("marks a turn whose text holds a video placeholder", () => {
    expect(parseChatTurn(turnRead("Here it is.\n\nhttp://googleusercontent.com/generated_video_content/261"))).toMatchObject({ videoPending: true, text: "Here it is." });
  });

  it("returns no turn for a chat Gemini has not stored yet", () => {
    expect(parseChatTurn(UNSTORED_READ)).toEqual({ conversationId: null, turnId: null, text: "", images: [], videoPending: false });
  });
});

describe("findGeneratedVideo", () => {
  it("returns the file URL of a finished video, not its thumbnails", () => {
    expect(findGeneratedVideo(chatRead("Your video is ready!\n\nhttp://googleusercontent.com/generated_video_content/261", VIDEO_URL))).toEqual({
      url: VIDEO_URL,
      text: "Your video is ready!"
    });
  });

  it("returns no URL while the video renders", () => {
    expect(findGeneratedVideo(chatRead("I'm generating your video.", null))).toEqual({ url: null, text: "I'm generating your video." });
  });
});

describe("GeminiWebProvider", () => {
  it("does not navigate or submit a pre-cancelled request", async () => {
    const page = fakeTab();
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(new GeminiWebProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }], signal: controller.signal })).rejects.toThrow("cancelled");
    expect(page.navigations).toEqual([]);
    expect(page.sent).toEqual([]);
  });

  it("lists models without touching the tab", async () => {
    const untouched = () => { throw new Error("listing must not reach the tab"); };
    setGeminiWebTab({ evaluate: untouched, navigate: untouched, download: untouched });
    const provider = new GeminiWebProvider();
    // Before any call has read the picker, the known modes are listed.
    expect((await provider.getAvailableLanguageModels()).map((m) => m.id)).toEqual(["auto", "8c46e95b1a07cecc", "56fdd199312815e2", "e6fa609c3fa255c0", "95a4c0abcba24364"]);
    expect(await provider.getAvailableImageModels()).toMatchObject([
      { id: "gemini-web-image", supportedTasks: ["text_to_image", "image_to_image"] },
      { id: "gemini-web-image:8c46e95b1a07cecc", name: "Gemini Images (3.5 Flash-Lite)" },
      { id: "gemini-web-image:56fdd199312815e2", name: "Gemini Images (3.8 Flash)" },
      { id: "gemini-web-image:e6fa609c3fa255c0", name: "Gemini Images (3.1 Pro)" },
      { id: "gemini-web-image:95a4c0abcba24364", name: "Gemini Images (4 Argon)" }
    ]);
    expect(await provider.getAvailableVideoModels()).toMatchObject([{ id: "gemini-web-video", aspectRatios: ["16:9", "9:16"] }]);
    expect(provider.getCapabilities()).toEqual(expect.arrayContaining(["generate_message", "text_to_image", "image_to_image", "text_to_video", "image_to_video"]));
  });

  it("generates an image in a new chat and downloads it at full size", async () => {
    const page = fakeTab();
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "A lighthouse at sunrise", aspectRatio: "1:1" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual(JPEG);
    expect(page.navigations).toEqual(["https://gemini.google.com/app"]);
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toContain("A lighthouse at sunrise");
    expect(page.sent[0]).toContain("Aspect ratio: 1:1.");
    expect(page.downloads).toEqual([`${IMAGE_URL}=s0-d-I`]);
  });

  it("generates an image in the mode the image model names", async () => {
    const page = fakeTab();
    const pending = new GeminiWebProvider().textToImage({ model: { id: "gemini-web-image:e6fa609c3fa255c0", provider: "gemini_web" } as never, prompt: "x" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual(JPEG);
    expect(page.modePicked).toBe("e6fa609c3fa255c0");
    expect(page.scripts.indexOf("modes")).toBeLessThan(page.scripts.indexOf("send"));
  });

  it("keeps the current mode for the plain image model", async () => {
    const page = fakeTab();
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(page.scripts).not.toContain("modes");
  });

  it("pastes the source images for an edit", async () => {
    const page = fakeTab();
    const pending = new GeminiWebProvider().imageToImage([PNG, PNG], { model: IMAGE_MODEL, prompt: "Make it night" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual(JPEG);
    expect(page.attached).toBe(2);
    expect(page.sent[0]).toContain("Make it night");
  });

  it("pastes again when the page drops the first paste", async () => {
    const page = fakeTab({ lostPastes: 2 });
    const pending = new GeminiWebProvider().imageToImage([PNG], { model: IMAGE_MODEL, prompt: "Make it night" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await pending).toEqual(JPEG);
    expect(page.scripts.filter((op) => op === "attach")).toHaveLength(3);
    expect(page.attached).toBe(1);
  });

  it("fails when no paste shows a preview", async () => {
    const page = fakeTab({ lostPastes: 99 });
    const pending = new GeminiWebProvider().imageToImage([PNG], { model: IMAGE_MODEL, prompt: "Make it night" });
    const outcome = expect(pending).rejects.toThrow(/no attachment preview/);
    await vi.advanceTimersByTimeAsync(45_000);
    await outcome;
    expect(page.navigations).toEqual(["https://gemini.google.com/app", "https://gemini.google.com/app"]);
  });

  it("reloads and retries once when image attachment fails on the first pass", async () => {
    const page = fakeTab({ lostPastes: 5 });
    const pending = new GeminiWebProvider().imageToImage([PNG], { model: IMAGE_MODEL, prompt: "Make it night" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toEqual(JPEG);
    expect(page.navigations).toEqual(["https://gemini.google.com/app", "https://gemini.google.com/app"]);
    expect(page.attached).toBe(1);
  });

  it("reloads and sends once more when a click starts no request", async () => {
    const page = fakeTab({ unsentClicks: 1 });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    // The unsent click is detected after a 10 s poll for the request.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toEqual(JPEG);
    // The reload drops the pending click, so only the retried send counts.
    expect(page.navigations).toEqual(["https://gemini.google.com/app", "https://gemini.google.com/app"]);
    expect(page.sent).toHaveLength(1);
  });

  it("waits from Node and never on a timer inside the page", async () => {
    // Chrome throttles a hidden page's chained timers to one wake-up a minute.
    const page = fakeTab({ turns: [{ text: "I'm generating your video.", video: true }] });
    const pending = new GeminiWebProvider().textToVideo({ model: VIDEO_MODEL, prompt: "x", aspectRatio: "9:16" });
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(page.expressions.length).toBeGreaterThan(0);
    expect(page.expressions.filter((e) => e.includes("setTimeout"))).toEqual([]);
  });

  it("gives up after a second send that starts no request", async () => {
    fakeTab({ unsentClicks: 2 });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Gemini did not send the message from the background tab");
    await vi.advanceTimersByTimeAsync(30_000);
    await settled;
  });

  it("reports Gemini's reply and the chat link when no image comes back", async () => {
    fakeTab({ turns: [{ text: "I can't create images of that." }] });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Gemini finished without an image: I can't create images of that.. The chat is https://gemini.google.com/app/96c609d97426c188");
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;
  });

  it("refuses a signed-out tab before it sends", async () => {
    const page = fakeTab({ signedIn: false });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Gemini is not signed in");
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;
    expect(page.sent).toEqual([]);
  });

  it("fails when the chat read keeps failing", async () => {
    fakeTab({ readStatus: 429 });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Gemini chat read failed: HTTP 429");
    await vi.advanceTimersByTimeAsync(20_000);
    await settled;
  });

  it("reads the reply once Gemini has stored the turn", async () => {
    const page = fakeTab({ unstoredReads: 2, turns: [{ text: "Bananas are berries." }] });
    const pending = new GeminiWebProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "Tell me about bananas." }] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ role: "assistant", content: "Bananas are berries." });
    expect(page.scripts.filter((op) => op === "read")).toHaveLength(3);
  });

  it("returns the tool calls of a reply when the turn offers tools", async () => {
    fakeTab({ turns: [{ text: '<tool_call>{"name": "get_weather", "arguments": {"city": "Paris"}}</tool_call>' }] });
    const pending = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "Weather in Paris?" }],
      tools: [{ name: "get_weather", inputSchema: { type: "object" } }]
    });
    await vi.advanceTimersByTimeAsync(10_000);
    const message = await pending;
    expect(message.content).toBe("");
    expect(message.toolCalls).toMatchObject([{ name: "get_weather", args: { city: "Paris" } }]);
  });

  it("fails with the chat link when the turn ends but the chat shows no reply", async () => {
    fakeTab({ unstoredReads: 999 });
    const pending = new GeminiWebProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] });
    const settled = expect(pending).rejects.toThrow("Gemini ended the turn, but its chat shows no reply. The chat is https://gemini.google.com/app/96c609d97426c188");
    await vi.advanceTimersByTimeAsync(40_000);
    await settled;
  });

  it("generates a video with the video tool and waits for it in the chat", async () => {
    const page = fakeTab({ turns: [{ text: "I'm generating your video.", video: true }], pendingReads: 2 });
    const pending = new GeminiWebProvider().textToVideo({ model: VIDEO_MODEL, prompt: "A paper boat in the rain", aspectRatio: "9:16" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toEqual(MP4);
    expect(page.scripts).toEqual(expect.arrayContaining(["tool-open", "tool-chip", "aspect"]));
    expect(page.scripts.indexOf("aspect")).toBeLessThan(page.scripts.indexOf("send"));
    expect(page.scripts.filter((op) => op === "read")).toHaveLength(4);
    expect(page.downloads).toEqual([VIDEO_URL]);
  });

  it("pastes the start image for an image-to-video", async () => {
    const page = fakeTab({ turns: [{ text: "I'm generating your video.", video: true }] });
    const pending = new GeminiWebProvider().imageToVideo(PNG, { model: VIDEO_MODEL, prompt: "Snow falls" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await pending).toEqual(MP4);
    expect(page.attached).toBe(1);
    expect(page.sent[0]).toContain("Snow falls");
  });

  it("fails when Gemini answers without starting a video", async () => {
    fakeTab({ turns: [{ text: "You reached your video limit for today." }] });
    const pending = new GeminiWebProvider().textToVideo({ model: VIDEO_MODEL, prompt: "x" });
    const settled = expect(pending).rejects.toThrow("Gemini did not start a video: You reached your video limit for today.");
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;
  });

  it("times out a video that never appears", async () => {
    fakeTab({ turns: [{ text: "I'm generating your video.", video: true }], videoReady: false });
    const pending = new GeminiWebProvider().textToVideo({ model: VIDEO_MODEL, prompt: "x", timeoutSeconds: 60 });
    const settled = expect(pending).rejects.toThrow("Gemini did not finish the video within 60s (last reply: I'm generating your video.)");
    await vi.advanceTimersByTimeAsync(90_000);
    await settled;
  });

  it("chats in a new Gemini chat, then continues it with only the new message", async () => {
    const page = fakeTab({ turns: [{ text: "Noted: 42." }, { text: "42" }] });
    const provider = new GeminiWebProvider();
    const first = [{ role: "user" as const, content: "Remember 42." }];
    const turn1 = collect(provider.generateMessages({ model: "auto", messages: first, threadId: "t1" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await turn1).toEqual([
      { type: "session", session: expect.objectContaining({ providerId: "gemini_web", token: CHAT_ID, checkpoint: 1 }) },
      { type: "chunk", content: "Noted: 42.", content_type: "text", done: true }
    ]);
    // The mode picker read during the turn now backs the listing.
    expect((await provider.getAvailableLanguageModels()).map((m) => m.id)).toEqual(["auto", ...MODES.map((m) => m.id)]);
    expect((await provider.getAvailableImageModels()).map((m) => m.id)).toEqual(["gemini-web-image", ...MODES.map((m) => `gemini-web-image:${m.id}`)]);

    const second = [...first, { role: "assistant" as const, content: "Noted: 42." }, { role: "user" as const, content: "Which number?" }];
    const turn2 = collect(provider.generateMessages({ model: "auto", messages: second, threadId: "t1" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await turn2).at(-1)).toEqual({ type: "chunk", content: "42", content_type: "text", done: true });
    expect(page.navigations).toEqual(["https://gemini.google.com/app", "https://gemini.google.com/app/96c609d97426c188"]);
    expect(page.sent).toEqual(["Remember 42.", "Which number?"]);
  });

  it("picks the requested mode before it sends", async () => {
    const page = fakeTab({ turns: [{ text: "hi" }] });
    const pending = new GeminiWebProvider().generateMessage({ model: "e6fa609c3fa255c0", messages: [{ role: "user", content: "hi" }] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ role: "assistant", content: "hi" });
    expect(page.modePicked).toBe("e6fa609c3fa255c0");
  });

  it("rejects a mode the picker does not offer", async () => {
    const page = fakeTab();
    const pending = new GeminiWebProvider().generateMessage({ model: "nope", messages: [{ role: "user", content: "hi" }] });
    const settled = expect(pending).rejects.toThrow("Gemini has no mode nope");
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;
    expect(page.sent).toEqual([]);
  });

  it("loads full history when changed system instructions reject a delta", async () => {
    const page = fakeTab();
    const history = [{ role: "user" as const, content: "Remember 42" }, { role: "assistant" as const, content: "Noted" }, { role: "user" as const, content: "Which number?" }];
    const load = vi.fn().mockResolvedValue(history);
    const pending = new GeminiWebProvider().generateMessage({ model: "auto", messages: [{ role: "system", content: "New rules" }, { role: "user", content: "Which number?" }], providerSession: { providerId: "gemini_web", model: "auto", token: CHAT_ID, checkpoint: 1, systemHash: "stale" }, loadFullHistory: load });
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(load).toHaveBeenCalledOnce();
    expect(page.sent[0]).toContain("Remember 42");
  });

  it("starts a new chat with the whole conversation when the old one is gone", async () => {
    const page = fakeTab({ goneChats: [CHAT_ID], turns: [{ text: "42", chatId: "c_1111111111111111" }] });
    const provider = new GeminiWebProvider();
    const messages = [
      { role: "user" as const, content: "Remember 42." },
      { role: "assistant" as const, content: "Noted." },
      { role: "user" as const, content: "Which number?" }
    ];
    const prior = { providerId: "gemini_web", model: "auto", token: CHAT_ID, checkpoint: 1, systemHash: null };
    const pending = collect(provider.generateMessages({ model: "auto", messages, threadId: "t1", providerSession: prior }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending)[0]).toEqual({ type: "session", session: expect.objectContaining({ token: "c_1111111111111111", checkpoint: 3 }) });
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]).toContain("Conversation so far:");
  });
});

describe("GeminiWebProvider concurrent multi-tab generation", () => {
  function installConcurrentGeminiTabs(options: {
    runningPolls?: number;
    failPromptMatch?: RegExp;
  } = {}) {
    let activeSubmits = 0;
    let peakSubmits = 0;
    let activeWaits = 0;
    let peakWaits = 0;
    let nextChatSeq = 1;
    const slotCount = { created: 0, closed: 0, released: 0 };

    setGeminiWebTabFactory((slotIndex) => {
      slotCount.created += 1;
      let pathname = "/app";
      let inSubmit = false;
      let waiting = false;
      let runningRemaining = 0;
      let previews = 0;
      let lastPrompt = "";
      let activeChatId = "";
      let turnSeq = 0;

      const extractUserPrompt = (text: string): string => text.split("\n\n").at(1) ?? text;

      return {
        async release() {
          slotCount.released += 1;
        },
        async close() {
          slotCount.closed += 1;
        },
        async navigate(url) {
          if (!inSubmit) {
            inSubmit = true;
            activeSubmits += 1;
            peakSubmits = Math.max(peakSubmits, activeSubmits);
          }
          pathname = new URL(url).pathname;
          previews = 0;
        },
        async download(url) {
          const match = /\/gg\/img-([^=]+)=s0-d-I$/.exec(url);
          const decoded = match ? decodeURIComponent(match[1]!) : "unknown";
          return new Uint8Array([...PNG, ...Buffer.from(`GEMINI:${decoded}`)]);
        },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          switch (op) {
            case "ready":
            case "settled":
            case "session":
            case "clear-tools":
            case "send-ready":
            case "unstage":
            case "stage":
              return true;
            case "safety":
              return CLEAN_PAGE_SAFETY_SNAPSHOT;
            case "click":
              return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
            case "location":
              return pathname;
            case "attach": {
              const count = JSON.parse(/const files = (\[.*?\]);/s.exec(expression)![1]).length;
              previews = count;
              return true;
            }
            case "attached":
              return previews > 0;
            case "send":
              lastPrompt = extractUserPrompt(
                JSON.parse(/insertText", false, ("(?:[^"\\]|\\.)*")\)/.exec(expression)![1])
              );
              return true;
            case "sent":
              if (inSubmit) {
                inSubmit = false;
                activeSubmits -= 1;
              }
              activeChatId = `c_${(slotIndex + 1).toString(16).padStart(4, "0")}${(nextChatSeq++).toString(16).padStart(12, "0")}`;
              pathname = `/app/${activeChatId.slice(2)}`;
              runningRemaining = options.runningPolls ?? 3;
              if (!waiting) {
                waiting = true;
                activeWaits += 1;
                peakWaits = Math.max(peakWaits, activeWaits);
              }
              return true;
            case "running":
              return runningRemaining-- > 0;
            case "read": {
              if (waiting) {
                waiting = false;
                activeWaits -= 1;
              }
              turnSeq += 1;
              if (options.failPromptMatch?.test(lastPrompt)) {
                return turnRead(`Refused: ${lastPrompt}`, {
                  chatId: activeChatId,
                  turnId: `r_${slotIndex}_${turnSeq}`
                });
              }
              return turnRead("Done.", {
                chatId: activeChatId,
                turnId: `r_${slotIndex}_${turnSeq}`,
                images: [`https://lh3.googleusercontent.com/gg/img-${encodeURIComponent(lastPrompt)}`]
              });
            }
            default:
              return true;
          }
        }
      };
    });

    return {
      slotCount,
      getPeakSubmits: () => peakSubmits,
      getPeakWaits: () => peakWaits
    };
  }

  it("submits 4 concurrent textToImage and imageToImage calls back-to-back across isolated tabs and downloads exact images in parallel", async () => {
    const rig = installConcurrentGeminiTabs({ runningPolls: 4 });
    const provider = new GeminiWebProvider();

    const p1 = provider.textToImage({ model: IMAGE_MODEL, prompt: "gem-shot-1" });
    const p2 = provider.imageToImage([PNG], { model: IMAGE_MODEL, prompt: "gem-shot-2" });
    const p3 = provider.textToImage({ model: IMAGE_MODEL, prompt: "gem-shot-3" });
    const p4 = provider.imageToImage([PNG], { model: IMAGE_MODEL, prompt: "gem-shot-4" });

    await vi.runAllTimersAsync();
    const results = await Promise.all([p1, p2, p3, p4]);

    expect(results.map((b) => Buffer.from(b.subarray(PNG.length)).toString())).toEqual([
      "GEMINI:gem-shot-1",
      "GEMINI:gem-shot-2",
      "GEMINI:gem-shot-3",
      "GEMINI:gem-shot-4"
    ]);
    expect(rig.slotCount.created).toBe(4);
    expect(rig.getPeakSubmits()).toBe(1);
    expect(rig.getPeakWaits()).toBe(4);
    expect(rig.slotCount.released).toBe(4);
  });

  it("isolates errors and AbortSignal on one slot without breaking sibling Gemini generations", async () => {
    const rig = installConcurrentGeminiTabs({ runningPolls: 3, failPromptMatch: /refuse-me/ });
    const provider = new GeminiWebProvider();
    const controller = new AbortController();

    const ok1 = provider.textToImage({ model: IMAGE_MODEL, prompt: "ok-1" });
    const refused = provider.textToImage({ model: IMAGE_MODEL, prompt: "refuse-me" });
    const aborted = provider.textToImage({ model: IMAGE_MODEL, prompt: "abort-me", signal: controller.signal });
    const ok2 = provider.textToImage({ model: IMAGE_MODEL, prompt: "ok-2" });

    setTimeout(() => controller.abort(new Error("aborted gem")), 2_000);

    const settled = Promise.allSettled([ok1, refused, aborted, ok2]);
    await vi.runAllTimersAsync();
    const outcomes = await settled;

    expect(outcomes[0]).toEqual({ status: "fulfilled", value: new Uint8Array([...PNG, ...Buffer.from("GEMINI:ok-1")]) });
    expect(outcomes[1].status).toBe("rejected");
    expect((outcomes[1] as PromiseRejectedResult).reason.message).toMatch(/Refused: refuse-me/);
    expect(outcomes[2].status).toBe("rejected");
    expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/aborted gem/);
    expect(outcomes[3]).toEqual({ status: "fulfilled", value: new Uint8Array([...PNG, ...Buffer.from("GEMINI:ok-2")]) });
    expect(rig.slotCount.closed).toBeGreaterThanOrEqual(1);
  });
});

describe("GeminiWebProvider real DOM hardening (A21 & A22)", () => {
  function installJsdomGeminiTab(options: {
    videoAspectMountDelayMs?: number;
    ignorePasteEvents?: boolean;
    videoTurn?: boolean;
  }) {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <input-area-v2>
          <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
          <gem-icon-button class="menu-button"><button type="button">Tools</button></gem-icon-button>
          <button data-test-id="bard-mode-menu-button">Fast</button>
          <gem-icon-button class="send-button"><button type="button">Send</button></gem-icon-button>
          <input type="file" accept="image/*,video/*" class="hidden-file-input ng-star-inserted" multiple />
        </input-area-v2>
        <div class="cdk-overlay-container"></div>
      </body></html>`,
      { url: "https://gemini.google.com/app", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis & {
      WIZ_global_data?: { oPEP7c?: string };
      DataTransfer?: unknown;
      ClipboardEvent?: unknown;
    };
    const doc = win.document;
    win.WIZ_global_data = { oPEP7c: "user@example.com" };

    const inputFiles = new WeakMap<HTMLInputElement, File[]>();
    Object.defineProperty(win.HTMLInputElement.prototype, "files", {
      configurable: true,
      get(this: HTMLInputElement) {
        return (inputFiles.get(this) ?? []) as unknown as FileList;
      },
      set(this: HTMLInputElement, value: FileList) {
        inputFiles.set(this, Array.from(value ?? []));
      }
    });
    class FakeDataTransfer {
      private readonly list: File[] = [];
      readonly items = {
        add: (file: File) => {
          this.list.push(file);
        }
      };
      get files(): FileList {
        return this.list as unknown as FileList;
      }
    }
    win.DataTransfer = FakeDataTransfer;
    class FakeClipboardEvent extends win.Event {
      readonly clipboardData: unknown;
      constructor(type: string, init?: { clipboardData?: unknown; bubbles?: boolean; cancelable?: boolean }) {
        super(type, init);
        this.clipboardData = init?.clipboardData;
      }
    }
    win.ClipboardEvent = FakeClipboardEvent;

    (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
      cmd: string,
      _ui?: boolean,
      val?: string
    ) => {
      if (cmd === "insertText" && typeof val === "string") {
        const editor = doc.querySelector("rich-textarea .ql-editor") as HTMLElement | null;
        if (editor) editor.textContent = `${editor.textContent ?? ""}${val}`;
        return true;
      }
      return false;
    };

    const inputArea = doc.querySelector("input-area-v2")!;
    const overlay = doc.querySelector(".cdk-overlay-container")!;
    const editor = doc.querySelector("rich-textarea .ql-editor") as HTMLElement;
    const toolsBtn = doc.querySelector("gem-icon-button.menu-button button") as HTMLButtonElement;
    const sendBtn = doc.querySelector("gem-icon-button.send-button button") as HTMLButtonElement;
    const fileInput = doc.querySelector('input[type="file"]') as HTMLInputElement;

    let selectedAspect = "16:9";
    let fileInputAttachCount = 0;
    let pasteEventCount = 0;
    let runningPolls = 0;
    let videoReadCount = 0;
    let currentPathname = "/app";

    const addPreviews = (count: number) => {
      for (let i = 0; i < count; i++) {
        const preview = doc.createElement("uploader-file-preview");
        inputArea.appendChild(preview);
      }
    };

    editor.addEventListener("paste", (ev) => {
      pasteEventCount += 1;
      if (options.ignorePasteEvents) return;
      const dt = (ev as unknown as { clipboardData?: { files?: FileList } }).clipboardData;
      addPreviews(dt?.files?.length ?? 0);
    });

    fileInput.addEventListener("change", () => {
      const count = fileInput.files?.length ?? 0;
      if (count > 0) {
        fileInputAttachCount += count;
        addPreviews(count);
      }
    });

    toolsBtn.addEventListener("click", () => {
      overlay.innerHTML = `<button type="button" role="menuitemcheckbox" aria-checked="false"><mat-icon fonticon="movie"></mat-icon>Videos</button>`;
      const movieItem = overlay.querySelector('[role="menuitemcheckbox"]') as HTMLButtonElement;
      movieItem.addEventListener("click", () => {
        movieItem.setAttribute("aria-checked", "true");
        const chip = doc.createElement("button");
        chip.type = "button";
        chip.innerHTML = `<mat-icon fonticon="movie"></mat-icon>Videos`;
        inputArea.appendChild(chip);

        const mountAspectButton = () => {
          const aspectBtn = doc.createElement("button");
          aspectBtn.type = "button";
          aspectBtn.setAttribute("aria-label", "Aspect ratio, Landscape (16:9)");
          aspectBtn.innerHTML = `<mat-icon fonticon="crop_16_9"></mat-icon>16:9`;
          aspectBtn.addEventListener("click", () => {
            overlay.innerHTML = `
              <button type="button" role="menuitemradio"><mat-icon fonticon="crop_16_9"></mat-icon>16:9</button>
              <button type="button" role="menuitemradio"><mat-icon fonticon="crop_9_16"></mat-icon>9:16</button>
            `;
            for (const opt of overlay.querySelectorAll('[role="menuitemradio"]')) {
              opt.addEventListener("click", () => {
                const icon = opt.querySelector("mat-icon")?.getAttribute("fonticon") ?? "crop_16_9";
                selectedAspect = icon === "crop_9_16" ? "9:16" : "16:9";
                aspectBtn.innerHTML = `<mat-icon fonticon="${icon}"></mat-icon>${selectedAspect}`;
                overlay.innerHTML = "";
              });
            }
          });
          inputArea.appendChild(aspectBtn);
        };

        if (options.videoAspectMountDelayMs && options.videoAspectMountDelayMs > 0) {
          globalThis.setTimeout(mountAspectButton, options.videoAspectMountDelayMs);
        } else {
          mountAspectButton();
        }
      });
    });

    sendBtn.addEventListener("click", () => {
      const q = doc.createElement("user-query");
      q.textContent = editor.textContent ?? "";
      doc.body.appendChild(q);
      runningPolls = 1;
      currentPathname = `/app/${CHAT_ID.replace(/^c_/, "")}`;
    });

    const tab: ExtensionTab = {
      navigate: async (url: string) => {
        currentPathname = new URL(url).pathname;
      },
      download: async (url: string) => (url.includes("contribution") ? MP4 : JPEG),
      evaluate: async (expression: string) => {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return currentPathname;
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          if (options.videoTurn) {
            videoReadCount += 1;
            return videoReadCount === 1
              ? turnRead("I'm generating your video.", { video: true })
              : chatRead("Your video is ready!\n\nhttp://googleusercontent.com/generated_video_content/261", VIDEO_URL);
          }
          return turnRead("Done.", { images: [IMAGE_URL] });
        }
        return win.eval(expression);
      }
    };

    setGeminiWebTab(tab);
    return {
      getSelectedAspect: () => selectedAspect,
      getFileInputAttachCount: () => fileInputAttachCount,
      getPasteEventCount: () => pasteEventCount,
      cleanup: () => dom.window.close()
    };
  }

  it("polls for the asynchronously mounted video aspect ratio button instead of failing immediately (A21)", async () => {
    const rec = installJsdomGeminiTab({
      videoAspectMountDelayMs: 600,
      videoTurn: true
    });
    const pending = new GeminiWebProvider().textToVideo({
      model: VIDEO_MODEL,
      prompt: "Red paper boat on calm stream",
      aspectRatio: "9:16"
    });
    await vi.runAllTimersAsync();
    expect(await pending).toEqual(MP4);
    expect(rec.getSelectedAspect()).toBe("9:16");
    rec.cleanup();
  });

  it("falls back to Gemini's hidden file input when synthetic paste events are ignored (A22)", async () => {
    const rec = installJsdomGeminiTab({
      ignorePasteEvents: true
    });
    const pending = new GeminiWebProvider().imageToImage([PNG], {
      model: IMAGE_MODEL,
      prompt: "Dog on a sunny beach"
    });
    await vi.runAllTimersAsync();
    expect(await pending).toEqual(JPEG);
    expect(rec.getPasteEventCount()).toBe(1);
    expect(rec.getFileInputAttachCount()).toBe(1);
    rec.cleanup();
  });
});

describe("GeminiWebProvider contract validation and drift detection", () => {
  it("detects visible CAPTCHA challenges via page safety check without sending (CHALLENGE_DETECTED, drift: false)", async () => {
    const sent: string[] = [];
    const tab: ExtensionTab = {
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "ready" || op === "session") return true;
        if (op === "safety") {
          return {
            captchaVisible: true,
            cloudflareVisible: false,
            blockingDialog: null,
            errorBanner: null
          };
        }
        if (op === "send") sent.push(expression);
        return true;
      }
    };
    setGeminiWebTab(tab);

    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "test" });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;

    expect(error).toBeInstanceOf(WebProviderContractError);
    expect(error).toMatchObject({
      provider: "gemini-web",
      code: "CHALLENGE_DETECTED",
      drift: false
    });
    expect(sent).toEqual([]);
  });

  it("detects blocking consent/TOS modal dialogs via page safety check (CHALLENGE_DETECTED, drift: false)", async () => {
    const tab: ExtensionTab = {
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "ready" || op === "session") return true;
        if (op === "safety") {
          return {
            captchaVisible: false,
            cloudflareVisible: false,
            blockingDialog: "Before you continue to Google\nAccept all terms of service",
            errorBanner: null
          };
        }
        return true;
      }
    };
    setGeminiWebTab(tab);

    const pending = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hello" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;

    expect(error).toBeInstanceOf(WebProviderContractError);
    expect(error).toMatchObject({
      provider: "gemini-web",
      code: "CHALLENGE_DETECTED",
      drift: false
    });
    expect((error as Error).message).toContain("Before you continue to Google");
  });

  it("parses multi-account /u/<n>/app/<hex> routes and continues chats across account prefixes", async () => {
    expect(parseChatIdFromPathname("/app/96c609d97426c188")).toBe(CHAT_ID);
    expect(parseChatIdFromPathname("/u/0/app/96c609d97426c188")).toBe(CHAT_ID);
    expect(parseChatIdFromPathname("/u/1/app/abcdef0123456789")).toBe("c_abcdef0123456789");
    expect(parseChatIdFromPathname("/u/0/app")).toBeNull();
    expect(parseChatIdFromPathname("/app")).toBeNull();

    let pathname = "/u/0/app";
    let runningPolls = 0;
    let turnCount = 0;
    const tab: ExtensionTab = {
      async navigate(url) {
        const parsed = new URL(url).pathname;
        // Simulate Google redirecting /app/<hex> to /u/1/app/<hex>.
        pathname = parsed.startsWith("/app/") ? `/u/1${parsed}` : "/u/1/app";
      },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        switch (op) {
          case "location": return pathname;
          case "modes": return MODES;
          case "safety": return CLEAN_PAGE_SAFETY_SNAPSHOT;
          case "click": return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
          case "sent":
            turnCount += 1;
            runningPolls = 1;
            if (pathname === "/u/1/app") pathname = `/u/1/app/${CHAT_ID.slice(2)}`;
            return true;
          case "running": return runningPolls-- > 0;
          case "read":
            return turnRead(`Reply ${turnCount}`, { chatId: CHAT_ID, turnId: `r_multi_${turnCount}` });
          default:
            return true;
        }
      }
    };
    setGeminiWebTab(tab);

    const provider = new GeminiWebProvider();
    const first = [{ role: "user" as const, content: "First" }];
    const turn1 = collect(provider.generateMessages({ model: "auto", messages: first, threadId: "multi-acct" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await turn1).toEqual([
      { type: "session", session: expect.objectContaining({ token: CHAT_ID, checkpoint: 1 }) },
      { type: "chunk", content: "Reply 1", content_type: "text", done: true }
    ]);

    const second = [...first, { role: "assistant" as const, content: "Reply 1" }, { role: "user" as const, content: "Second" }];
    const turn2 = collect(provider.generateMessages({ model: "auto", messages: second, threadId: "multi-acct" }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await turn2).at(-1)).toEqual({ type: "chunk", content: "Reply 2", content_type: "text", done: true });
  });

  it("classifies malformed wrb.fr inner JSON and missing WIZ_global_data keys as API_CONTRACT_DRIFT (drift: true)", async () => {
    const brokenJsonBody = `)]}'\n\n60\n[["wrb.fr","hNvQHb","{not-valid-json"]]\n`;
    let brokenErr: unknown;
    try {
      parseChatTurn(brokenJsonBody);
    } catch (err) {
      brokenErr = err;
    }
    expect(brokenErr).toBeInstanceOf(WebProviderContractError);
    expect(brokenErr).toMatchObject({
      provider: "gemini-web",
      code: "API_CONTRACT_DRIFT",
      drift: true
    });

    const nonArrayBody = `)]}'\n\n60\n[["wrb.fr","hNvQHb","{\\"unexpected\\":true}"]]\n`;
    let nonArrayErr: unknown;
    try {
      parseChatTurn(nonArrayBody);
    } catch (err) {
      nonArrayErr = err;
    }
    expect(nonArrayErr).toBeInstanceOf(WebProviderContractError);
    expect(nonArrayErr).toMatchObject({
      provider: "gemini-web",
      code: "API_CONTRACT_DRIFT",
      drift: true
    });

    // Missing WIZ_global_data keys in readChat page script
    let pathname = "/app";
    let runningPolls = 0;
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: "https://gemini.google.com/app",
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & { WIZ_global_data?: Record<string, string> };
    win.WIZ_global_data = { oPEP7c: "user@example.com" }; // missing SNlM0e, cfb2h, FdrFJe
    const tab: ExtensionTab = {
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") return win.eval(expression);
        return true;
      }
    };
    setGeminiWebTab(tab);

    const pending = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const wizErr = await caught;
    dom.window.close();

    expect(wizErr).toBeInstanceOf(WebProviderContractError);
    expect(wizErr).toMatchObject({
      provider: "gemini-web",
      code: "API_CONTRACT_DRIFT",
      drift: true
    });
    expect((wizErr as Error).message).toContain("SNlM0e");
  });

  it("detects batchexecute BardErrorInfo and er frames instead of silently timing out", async () => {
    const rateLimitFrame = `)]}'\n\n188\n[["wrb.fr","hNvQHb",null,null,null,[8,null,[["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo",[1037]]]],"generic"]]\n`;
    expect(() => parseChatTurn(rateLimitFrame)).toThrow(WebProviderContractError);
    try {
      parseChatTurn(rateLimitFrame);
    } catch (err) {
      expect(err).toMatchObject({ provider: "gemini-web", code: "QUOTA_OR_RATE_LIMITED", drift: false });
    }

    const contractErrorFrame = `)]}'\n\n188\n[["wrb.fr","hNvQHb",null,null,null,[3,null,[["type.googleapis.com/assistant.boq.bard.application.BardErrorInfo",[1052]]]],"generic"]]\n`;
    try {
      parseChatTurn(contractErrorFrame);
      expect.unreachable("expected contractErrorFrame to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({ provider: "gemini-web", code: "API_CONTRACT_DRIFT", drift: true });
    }

    const erFrame = `)]}'\n\n40\n[["er",null,null,null,null,400]]\n`;
    try {
      parseChatTurn(erFrame);
      expect.unreachable("expected erFrame to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({ provider: "gemini-web", code: "API_CONTRACT_DRIFT", drift: true });
    }

    // Verify waitForReply fails immediately on an er frame rather than waiting 30s.
    let pathname = "/app";
    let runningPolls = 0;
    let readCalls = 0;
    const tab: ExtensionTab = {
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          readCalls += 1;
          return erFrame;
        }
        return true;
      }
    };
    setGeminiWebTab(tab);

    const pending = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await caught;

    expect(err).toBeInstanceOf(WebProviderContractError);
    expect(err).toMatchObject({ provider: "gemini-web", code: "API_CONTRACT_DRIFT", drift: true });
    expect(readCalls).toBe(1);
  });

  it("rejects downloaded HTML pages and empty media bytes with POSTCONDITION_FAILED", async () => {
    const htmlBytes = new Uint8Array(Buffer.from("<!doctype html><html><body>Please sign in</body></html>"));
    const makeDownloadTab = (payload: Uint8Array, video = false): ExtensionTab => {
      let pathname = "/app";
      let runningPolls = 0;
      let reads = 0;
      return {
        async navigate() { pathname = "/app"; },
        async download() { return payload; },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return pathname;
          if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
          if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
          if (op === "sent") {
            runningPolls = 1;
            pathname = `/app/${CHAT_ID.slice(2)}`;
            return true;
          }
          if (op === "running") return runningPolls-- > 0;
          if (op === "read") {
            reads += 1;
            if (video) {
              return reads === 1
                ? turnRead("Generating video.", { video: true })
                : chatRead("Video ready.", VIDEO_URL);
            }
            return turnRead("Done.", { images: [IMAGE_URL] });
          }
          return true;
        }
      };
    };

    // HTML instead of image
    setGeminiWebTab(makeDownloadTab(htmlBytes));
    const htmlImg = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await htmlImg).toMatchObject({
      name: "WebProviderContractError",
      provider: "gemini-web",
      code: "POSTCONDITION_FAILED",
      drift: false
    });

    // Empty bytes instead of image
    setGeminiWebTab(makeDownloadTab(new Uint8Array(0)));
    const emptyImg = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "x" }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await emptyImg).toMatchObject({
      name: "WebProviderContractError",
      provider: "gemini-web",
      code: "POSTCONDITION_FAILED",
      drift: false
    });

    // HTML instead of video
    setGeminiWebTab(makeDownloadTab(htmlBytes, true));
    const htmlVid = new GeminiWebProvider().textToVideo({ model: VIDEO_MODEL, prompt: "x" }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await htmlVid).toMatchObject({
      name: "WebProviderContractError",
      provider: "gemini-web",
      code: "POSTCONDITION_FAILED",
      drift: false
    });
  });

  it("does not double-append =s0-d-I when image URL already includes the full-size suffix", async () => {
    const page = fakeTab({ turns: [{ text: "", images: [`${IMAGE_URL}=s0-d-I`] }] });
    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "lighthouse" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual(JPEG);
    expect(page.downloads).toEqual([`${IMAGE_URL}=s0-d-I`]);
  });

  it("throws POSTCONDITION_FAILED when composer ignores insertText", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <input-area-v2>
          <rich-textarea><div class="ql-editor" contenteditable="true"></div></rich-textarea>
          <button data-test-id="bard-mode-menu-button">Fast</button>
          <gem-icon-button class="send-button"><button type="button">Send</button></gem-icon-button>
        </input-area-v2>
      </body></html>`,
      { url: "https://gemini.google.com/app", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
    win.WIZ_global_data = { oPEP7c: "user@example.com" };
    // Simulate a broken/controlled editor rejecting both execCommand("insertText") and fallback DOM input.
    (win.document as unknown as { execCommand: () => boolean }).execCommand = () => false;
    const editorEl = dom.window.document.querySelector(".ql-editor") as HTMLElement;
    editorEl.addEventListener("input", () => {
      editorEl.textContent = "";
    });

    setGeminiWebTab({
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return "/app";
        return win.eval(expression);
      }
    });

    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "A red panda" });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    dom.window.close();

    expect(error).toBeInstanceOf(WebProviderContractError);
    expect(error).toMatchObject({
      provider: "gemini-web",
      code: "POSTCONDITION_FAILED",
      drift: false
    });
  });

  it("supports the updated Gemini Web composer (data-test-id=prompt-input + send-button)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div role="textbox" contenteditable="true" data-test-id="prompt-input" aria-label="Ask Gemini"></div>
        <button data-test-id="bard-mode-menu-button">Neon</button>
        <button data-test-id="send-button" aria-label="Send message">arrow_upward</button>
      </body></html>`,
      { url: "https://gemini.google.com/app", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
    win.WIZ_global_data = { oPEP7c: "user@example.com" };
    let clickedSend = false;
    let pathname = "/app";
    const sendBtn = dom.window.document.querySelector('[data-test-id="send-button"]') as HTMLButtonElement;
    sendBtn.addEventListener("click", () => {
      clickedSend = true;
      pathname = `/app/${CHAT_ID.slice(2)}`;
      dom.reconfigure({ url: `https://gemini.google.com${pathname}` });
    });
    (win.document as unknown as { execCommand: (cmd: string, _: boolean, val: string) => boolean }).execCommand = (
      cmd,
      _,
      val
    ) => {
      if (cmd === "insertText") {
        const el = dom.window.document.querySelector('[data-test-id="prompt-input"]')!;
        el.textContent = val;
        return true;
      }
      return false;
    };

    setGeminiWebTab({
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "read") return turnRead("New composer works!", { images: [IMAGE_URL] });
        if (op === "safety") return { captchaVisible: false, cloudflareVisible: false, blockingDialog: null, errorBanner: null };
        return win.eval(expression);
      }
    });

    const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "Corgi negotiating cheese treaty" });
    await vi.advanceTimersByTimeAsync(10_000);
    const bytes = await pending;
    dom.window.close();

    expect(clickedSend).toBe(true);
    expect(bytes).toEqual(JPEG);
  });

  it("classifies HTTP 403 verification HTML in readChat as CHALLENGE_DETECTED instead of NOT_SIGNED_IN (F13)", async () => {
    let pathname = "/app";
    let runningPolls = 0;
    setGeminiWebTab({
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          return {
            __ntHttpStatus: 403,
            __ntBodySample:
              "<!doctype html><html><body>Our systems have detected unusual traffic from your computer network. Please complete captcha.</body></html>"
          };
        }
        return true;
      }
    });

    const pending = new GeminiWebProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const err = await pending;
    expect(err).toBeInstanceOf(WebProviderContractError);
    expect(err).toMatchObject({
      provider: "gemini-web",
      code: "CHALLENGE_DETECTED",
      phase: "readChat",
      drift: false,
      diagnostics: { httpStatus: 403 }
    });
  });

  it("classifies HTTP 503 in readChat as TRANSIENT_HTTP_ERROR (drift: false) and retries during polling (F13)", async () => {
    let pathname = "/app";
    let runningPolls = 0;
    let reads = 0;
    setGeminiWebTab({
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          reads += 1;
          if (reads <= 2) {
            return { __ntHttpStatus: 503, __ntBodySample: "Service Temporarily Unavailable" };
          }
          return turnRead("Recovered after 503", { chatId: CHAT_ID, turnId: "r_503_ok" });
        }
        return true;
      }
    });

    const recovered = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await recovered).toEqual({ role: "assistant", content: "Recovered after 503" });
    expect(reads).toBe(3);

    // Persistent 503 surfaces TRANSIENT_HTTP_ERROR with drift=false.
    pathname = "/app";
    runningPolls = 0;
    setGeminiWebTab({
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          return { __ntHttpStatus: 503, __ntBodySample: "Service Temporarily Unavailable" };
        }
        return true;
      }
    });

    const failed = new GeminiWebProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(25_000);
    const err = await failed;
    expect(err).toBeInstanceOf(WebProviderContractError);
    expect(err).toMatchObject({
      provider: "gemini-web",
      code: "TRANSIENT_HTTP_ERROR",
      phase: "readChat",
      drift: false,
      diagnostics: { httpStatus: 503 }
    });
  });

  it("fails closed on malformed safety snapshots and stops before clicking Send when a verification overlay appears (F12)", async () => {
    // 1) Malformed safety snapshot -> DOM_CONTRACT_DRIFT, click never reached
    const ops: string[] = [];
    setGeminiWebTab({
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        ops.push(op);
        if (op === "ready" || op === "session") return true;
        if (op === "safety") return {};
        return true;
      }
    });

    const malformedPending = new GeminiWebProvider()
      .textToImage({ model: IMAGE_MODEL, prompt: "test" })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const malformedErr = await malformedPending;
    expect(malformedErr).toBeInstanceOf(WebProviderContractError);
    expect(malformedErr).toMatchObject({
      provider: "gemini-web",
      code: "DOM_CONTRACT_DRIFT",
      drift: true
    });
    expect(ops).not.toContain("click");

    // 2) Real JSDOM: verification overlay appears AFTER composer ready/typing and BEFORE click -> Send never clicked
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div role="textbox" contenteditable="true" data-test-id="prompt-input" aria-label="Ask Gemini"></div>
        <button data-test-id="bard-mode-menu-button">Fast</button>
        <button data-test-id="send-button" aria-label="Send message">Send</button>
      </body></html>`,
      { url: "https://gemini.google.com/app", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
    const doc = win.document;
    win.WIZ_global_data = { oPEP7c: "user@example.com" };
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    (doc as unknown as { execCommand: (cmd: string, _: boolean, val: string) => boolean }).execCommand = (
      cmd,
      _,
      val
    ) => {
      if (cmd === "insertText") {
        const el = doc.querySelector('[data-test-id="prompt-input"]')!;
        el.textContent = val;
        return true;
      }
      return false;
    };
    let sendClicks = 0;
    const sendBtn = doc.querySelector('[data-test-id="send-button"]') as HTMLButtonElement;
    sendBtn.addEventListener("click", () => {
      sendClicks += 1;
    });

    setGeminiWebTab({
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return "/app";
        if (op === "click") {
          // Inject visible reCAPTCHA verification overlay right before click executes.
          const iframe = doc.createElement("iframe");
          iframe.setAttribute("src", "https://www.google.com/recaptcha/api2/bframe?k=test");
          iframe.getBoundingClientRect = () =>
            ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
          doc.body.appendChild(iframe);
        }
        return win.eval(expression);
      }
    });

    const overlayPending = new GeminiWebProvider()
      .textToImage({ model: IMAGE_MODEL, prompt: "should not send" })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const overlayErr = await overlayPending;
    dom.window.close();

    expect(overlayErr).toBeInstanceOf(WebProviderContractError);
    expect(overlayErr).toMatchObject({
      provider: "gemini-web",
      code: "CHALLENGE_DETECTED",
      phase: "submit",
      drift: false
    });
    expect(sendClicks).toBe(0);
  });

  it("unstages already-staged images when staging a later image fails (F15)", async () => {
    const win: { __ntStage?: Record<string, string> } = {};
    const ops: string[] = [];
    let stageInitCalls = 0;

    setGeminiWebTab({
      async navigate() {},
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        ops.push(op);
        if (op === "location") return "/app";
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "stage") {
          if (expression.includes("window.__ntStage ??=")) {
            stageInitCalls += 1;
            if (stageInitCalls === 2) {
              expect(Object.keys(win.__ntStage ?? {})).toHaveLength(1);
              throw new Error("staging second image failed");
            }
          }
          new Function("window", `return (${expression});`)(win);
          return true;
        }
        if (op === "unstage") {
          new Function("window", `return (${expression});`)(win);
          return true;
        }
        return true;
      }
    });

    const pending = new GeminiWebProvider()
      .imageToImage([PNG, PNG], { model: IMAGE_MODEL, prompt: "edit two images" })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await pending;

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("staging second image failed");
    expect(ops).toContain("unstage");
    expect(Object.keys(win.__ntStage ?? {})).toEqual([]);
  });

  it("classifies retryable wrb.fr gRPC application errors as TRANSIENT_HTTP_ERROR and applies bounded polling retries (F19)", async () => {
    const grpcErrorFrame = (grpcCode: number): string =>
      `)]}'\n\n120\n[["wrb.fr","hNvQHb",null,null,null,[${grpcCode}],"generic"]]\n`;

    for (const grpcCode of [4, 10, 13, 14]) {
      let thrown: unknown;
      try {
        parseChatTurn(grpcErrorFrame(grpcCode));
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(WebProviderContractError);
      expect(thrown).toMatchObject({
        provider: "gemini-web",
        code: "TRANSIENT_HTTP_ERROR",
        phase: "parseChatTurn",
        drift: false
      });
    }

    // 1) Transient gRPC UNAVAILABLE (14) and DEADLINE_EXCEEDED (4) delivered over HTTP 200 recover during polling.
    let pathname = "/app";
    let runningPolls = 0;
    let reads = 0;
    setGeminiWebTab({
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          reads += 1;
          if (reads === 1) return grpcErrorFrame(14);
          if (reads === 2) return grpcErrorFrame(4);
          return turnRead("Recovered from transient gRPC", { chatId: CHAT_ID, turnId: "r_grpc_ok" });
        }
        return true;
      }
    });

    const recovered = new GeminiWebProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await recovered).toEqual({ role: "assistant", content: "Recovered from transient gRPC" });
    expect(reads).toBe(3);

    // 2) Persistent HTTP 200 wrb.fr gRPC UNAVAILABLE exhausts bounded retries and fails with TRANSIENT_HTTP_ERROR (drift: false).
    pathname = "/app";
    runningPolls = 0;
    let persistentReads = 0;
    setGeminiWebTab({
      async navigate() { pathname = "/app"; },
      async download() { return JPEG; },
      async evaluate(expression) {
        const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
        if (op === "location") return pathname;
        if (op === "modes") return MODES;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "sent") {
          runningPolls = 1;
          pathname = `/app/${CHAT_ID.slice(2)}`;
          return true;
        }
        if (op === "running") return runningPolls-- > 0;
        if (op === "read") {
          persistentReads += 1;
          return grpcErrorFrame(14);
        }
        return true;
      }
    });

    const failed = new GeminiWebProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(25_000);
    const err = await failed;
    expect(err).toBeInstanceOf(WebProviderContractError);
    expect(err).toMatchObject({
      provider: "gemini-web",
      code: "TRANSIENT_HTTP_ERROR",
      phase: "parseChatTurn",
      drift: false
    });
    expect(persistentReads).toBeGreaterThan(1);
  });

  it("places an explicit collapsed selection before execCommand and falls back to Quill paragraphs + InputEvent when unfocused (L4)", async () => {
    // 1) Cold unfocused editor: execCommand("insertText") succeeds only when a collapsed Range inside .ql-editor was set first.
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <input-area-v2>
            <rich-textarea><div class="ql-editor ql-blank" contenteditable="true"><p><br></p></div></rich-textarea>
            <button data-test-id="bard-mode-menu-button">Fast</button>
            <gem-icon-button class="send-button"><button type="button">Send</button></gem-icon-button>
          </input-area-v2>
        </body></html>`,
        { url: "https://gemini.google.com/app", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
      const doc = win.document;
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
      const editor = doc.querySelector(".ql-editor") as HTMLElement;
      const sendBtn = doc.querySelector("gem-icon-button.send-button button") as HTMLButtonElement;
      let pathname = "/app";
      let execCommandSawSelection = false;
      let submittedText = "";

      (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
        cmd,
        _ui,
        val
      ) => {
        if (cmd === "insertText" && typeof val === "string") {
          const sel = win.getSelection();
          if (sel && sel.rangeCount > 0 && editor.contains(sel.getRangeAt(0).startContainer) && sel.getRangeAt(0).collapsed) {
            execCommandSawSelection = true;
            editor.textContent = val;
            return true;
          }
        }
        return false;
      };
      sendBtn.addEventListener("click", () => {
        submittedText = (editor.textContent ?? "").trim();
        pathname = `/app/${CHAT_ID.slice(2)}`;
        dom.reconfigure({ url: `https://gemini.google.com${pathname}` });
      });

      setGeminiWebTab({
        async navigate() {},
        async download() { return JPEG; },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return pathname;
          if (op === "read") return turnRead("Selection worked!", { images: [IMAGE_URL] });
          return win.eval(expression);
        }
      });

      const pending = new GeminiWebProvider().textToImage({ model: IMAGE_MODEL, prompt: "Cold tab selection test" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual(JPEG);
      expect(execCommandSawSelection).toBe(true);
      expect(submittedText).toContain("Cold tab selection test");
      dom.window.close();
    }

    // 2) When execCommand("insertText") is still ignored on a cold/hidden tab, Quill fallback populates <p> lines,
    // removes ql-blank, and dispatches an InputEvent("input", { inputType: "insertText" }).
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <input-area-v2>
            <rich-textarea><div class="ql-editor ql-blank" contenteditable="true"><p><br></p></div></rich-textarea>
            <button data-test-id="bard-mode-menu-button">Fast</button>
            <gem-icon-button class="send-button"><button type="button" disabled>Send</button></gem-icon-button>
          </input-area-v2>
        </body></html>`,
        { url: "https://gemini.google.com/app", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
      const doc = win.document;
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
      const editor = doc.querySelector(".ql-editor") as HTMLElement;
      const sendBtn = doc.querySelector("gem-icon-button.send-button button") as HTMLButtonElement;
      let pathname = "/app";
      let receivedInputEvents = 0;
      let submittedParagraphs: string[] = [];

      (doc as unknown as { execCommand: () => boolean }).execCommand = () => false;
      editor.addEventListener("input", () => {
        receivedInputEvents += 1;
        if ((editor.textContent ?? "").trim().length > 0) {
          sendBtn.disabled = false;
        }
      });
      sendBtn.addEventListener("click", () => {
        submittedParagraphs = [...editor.querySelectorAll("p")].map((p) => p.textContent ?? "");
        pathname = `/app/${CHAT_ID.slice(2)}`;
        dom.reconfigure({ url: `https://gemini.google.com${pathname}` });
      });

      setGeminiWebTab({
        async navigate() {},
        async download() { return JPEG; },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return pathname;
          if (op === "read") return turnRead("Quill fallback worked!", { images: [IMAGE_URL] });
          return win.eval(expression);
        }
      });

      const pending = new GeminiWebProvider().textToImage({
        model: IMAGE_MODEL,
        prompt: "Line one\nLine two"
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual(JPEG);
      expect(receivedInputEvents).toBe(1);
      expect(editor.classList.contains("ql-blank")).toBe(false);
      expect(submittedParagraphs.some((p) => p.includes("Line one"))).toBe(true);
      expect(submittedParagraphs.some((p) => p.includes("Line two"))).toBe(true);
      dom.window.close();
    }

    // 3) Live Lexical composer ([data-test-id="prompt-input"]): execCommand("insertText") returns true
    // and commits text asynchronously on a later tick, while a raw InputEvent("input") would trigger
    // Lexical's reconciler and wipe the editor. Verify Node-side polling waits without wiping or
    // double-inserting, and no page script uses setTimeout (L4b).
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <div role="textbox" contenteditable="true" data-test-id="prompt-input" aria-label="Ask Gemini"></div>
          <button data-test-id="bard-mode-menu-button">Fast</button>
          <button data-test-id="send-button" aria-label="Send message">Send</button>
        </body></html>`,
        { url: "https://gemini.google.com/app", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & { WIZ_global_data?: { oPEP7c?: string } };
      const doc = win.document;
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
      const editor = doc.querySelector('[data-test-id="prompt-input"]') as HTMLElement;
      const sendBtn = doc.querySelector('[data-test-id="send-button"]') as HTMLButtonElement;
      let pathname = "/app";
      let submittedText = "";
      let rawInputEvents = 0;
      const seenExpressions: string[] = [];

      // Simulate Lexical wiping DOM if a synthetic "input" event fires before async commit.
      editor.addEventListener("input", () => {
        rawInputEvents += 1;
        editor.textContent = "";
      });
      (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
        cmd,
        _ui,
        val
      ) => {
        if (cmd === "insertText" && typeof val === "string") {
          // Simulate live Lexical: strips bare newlines and commits asynchronously after 100ms
          // (past microtasks, caught by Node-side poll).
          globalThis.setTimeout(() => {
            editor.textContent = val.replace(/\r?\n/g, "");
          }, 100);
          return true;
        }
        return false;
      };
      sendBtn.addEventListener("click", () => {
        submittedText = (editor.textContent ?? "").trim();
        pathname = `/app/${CHAT_ID.slice(2)}`;
        dom.reconfigure({ url: `https://gemini.google.com${pathname}` });
      });

      setGeminiWebTab({
        async navigate() {},
        async download() { return JPEG; },
        async evaluate(expression) {
          seenExpressions.push(expression);
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return pathname;
          if (op === "read") return turnRead("Lexical async flush worked!", { images: [IMAGE_URL] });
          return win.eval(expression);
        }
      });

      const pending = new GeminiWebProvider().textToImage({
        model: IMAGE_MODEL,
        prompt: "Lexical cold tab prompt",
        aspectRatio: "1:1"
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual(JPEG);
      expect(rawInputEvents).toBe(0);
      expect(submittedText).toBe("Generate one image. Do not ask questions. Lexical cold tab prompt Aspect ratio: 1:1.");
      expect(seenExpressions.filter((e) => e.includes("setTimeout"))).toEqual([]);
      expect(seenExpressions.some((e) => e.includes("/*nt:send-fallback*/"))).toBe(false);
      dom.window.close();
    }

    // 4) Lexical fallback when execCommand("insertText") is ignored: uses beforeinput / paste
    // without mutating textContent + InputEvent("input") (L4b).
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <div role="textbox" contenteditable="true" data-test-id="prompt-input" aria-label="Ask Gemini"></div>
          <button data-test-id="bard-mode-menu-button">Fast</button>
          <button data-test-id="send-button" aria-label="Send message">Send</button>
        </body></html>`,
        { url: "https://gemini.google.com/app", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & {
        WIZ_global_data?: { oPEP7c?: string };
        DataTransfer?: unknown;
        ClipboardEvent?: unknown;
      };
      const doc = win.document;
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
      class FakeTextDataTransfer {
        private readonly data = new Map<string, string>();
        setData(type: string, value: string): void {
          this.data.set(type, value);
        }
        getData(type: string): string {
          return this.data.get(type) ?? "";
        }
      }
      class FakePasteEvent extends win.Event {
        readonly clipboardData: FakeTextDataTransfer | undefined;
        constructor(type: string, init?: { clipboardData?: FakeTextDataTransfer; bubbles?: boolean; cancelable?: boolean }) {
          super(type, init);
          this.clipboardData = init?.clipboardData;
        }
      }
      win.DataTransfer = FakeTextDataTransfer;
      win.ClipboardEvent = FakePasteEvent;

      const editor = doc.querySelector('[data-test-id="prompt-input"]') as HTMLElement;
      const sendBtn = doc.querySelector('[data-test-id="send-button"]') as HTMLButtonElement;
      let pathname = "/app";
      let submittedText = "";
      let rawInputEvents = 0;

      editor.addEventListener("input", () => {
        rawInputEvents += 1;
      });
      editor.addEventListener("paste", (ev) => {
        const dt = (ev as unknown as { clipboardData?: FakeTextDataTransfer }).clipboardData;
        const pasted = dt?.getData("text/plain") ?? "";
        if (pasted) {
          ev.preventDefault();
          editor.textContent = pasted;
        }
      });
      (doc as unknown as { execCommand: () => boolean }).execCommand = () => false;
      sendBtn.addEventListener("click", () => {
        submittedText = (editor.textContent ?? "").trim();
        pathname = `/app/${CHAT_ID.slice(2)}`;
        dom.reconfigure({ url: `https://gemini.google.com${pathname}` });
      });

      setGeminiWebTab({
        async navigate() {},
        async download() { return JPEG; },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return pathname;
          if (op === "read") return turnRead("Lexical paste fallback worked!", { images: [IMAGE_URL] });
          return win.eval(expression);
        }
      });

      const pending = new GeminiWebProvider().textToImage({
        model: IMAGE_MODEL,
        prompt: "Lexical paste fallback prompt"
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual(JPEG);
      expect(rawInputEvents).toBe(0);
      expect(submittedText).toBe("Generate one image. Do not ask questions. Lexical paste fallback prompt");
      dom.window.close();
    }

    // 5) Delayed Lexical commit (>1 s) arriving after fallback paste duplicates composer text:
    // pre-click prompt verification rejects with POSTCONDITION_FAILED and never clicks Send (F61).
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <div role="textbox" contenteditable="true" data-test-id="prompt-input" aria-label="Ask Gemini"></div>
          <button data-test-id="bard-mode-menu-button">Fast</button>
          <button data-test-id="send-button" aria-label="Send message">Send</button>
        </body></html>`,
        { url: "https://gemini.google.com/app", runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & {
        WIZ_global_data?: { oPEP7c?: string };
        DataTransfer?: unknown;
        ClipboardEvent?: unknown;
      };
      const doc = win.document;
      win.WIZ_global_data = { oPEP7c: "user@example.com" };
      class FakeTextDataTransfer {
        private readonly data = new Map<string, string>();
        setData(type: string, value: string): void {
          this.data.set(type, value);
        }
        getData(type: string): string {
          return this.data.get(type) ?? "";
        }
      }
      class FakePasteEvent extends win.Event {
        readonly clipboardData: FakeTextDataTransfer | undefined;
        constructor(type: string, init?: { clipboardData?: FakeTextDataTransfer; bubbles?: boolean; cancelable?: boolean }) {
          super(type, init);
          this.clipboardData = init?.clipboardData;
        }
      }
      win.DataTransfer = FakeTextDataTransfer;
      win.ClipboardEvent = FakePasteEvent;

      const editor = doc.querySelector('[data-test-id="prompt-input"]') as HTMLElement;
      const sendBtn = doc.querySelector('[data-test-id="send-button"]') as HTMLButtonElement;
      let sendClicks = 0;

      (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
        cmd,
        _ui,
        val
      ) => {
        if (cmd === "insertText" && typeof val === "string") {
          // Late Lexical commit fires after the 1000ms settle poll + fallback paste, duplicating text.
          globalThis.setTimeout(() => {
            editor.textContent = `${editor.textContent ?? ""}${val}`;
          }, 1_800);
          return true;
        }
        return false;
      };
      editor.addEventListener("paste", (ev) => {
        const dt = (ev as unknown as { clipboardData?: FakeTextDataTransfer }).clipboardData;
        const pasted = dt?.getData("text/plain") ?? "";
        if (pasted) {
          ev.preventDefault();
          editor.textContent = `${editor.textContent ?? ""}${pasted}`;
        }
      });
      sendBtn.addEventListener("click", () => {
        sendClicks += 1;
      });

      setGeminiWebTab({
        async navigate() {},
        async download() { return JPEG; },
        async evaluate(expression) {
          const op = /\/\*nt:([\w-]+)\*\//.exec(expression)?.[1] ?? "stage";
          if (op === "location") return "/app";
          return win.eval(expression);
        }
      });

      const pending = new GeminiWebProvider()
        .textToImage({ model: IMAGE_MODEL, prompt: "No duplicate submit" })
        .catch((err) => err);
      await vi.advanceTimersByTimeAsync(10_000);
      const err = await pending;
      dom.window.close();

      expect(err).toBeInstanceOf(WebProviderContractError);
      expect(err).toMatchObject({
        provider: "gemini-web",
        code: "POSTCONDITION_FAILED",
        phase: "submit",
        drift: false
      });
      expect(sendClicks).toBe(0);
    }
  });
});

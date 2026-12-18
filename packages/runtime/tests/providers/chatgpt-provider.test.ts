import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  ChatGPTProvider,
  composeDelta,
  composePrompt,
  setChatGPTMaxConcurrency,
  setChatGPTTab,
  setChatGPTTabFactory,
  submit as submitChatgptComposer
} from "../../src/providers/chatgpt-provider.js";
import type { ExtensionTab } from "../../src/providers/extension-tab.js";
import type { ProviderStreamItem } from "../../src/providers/types.js";
import {
  CLEAN_PAGE_SAFETY_SNAPSHOT,
  WebProviderContractError
} from "../../src/providers/web-provider-contract.js";

const CONVERSATION_ID = "6acbd47e-e42c-83eb-a5d0-1400ee225d3d";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

interface PathNode { id: string; role: string; contentType: string; status: string | null; endTurn: boolean | null; text: string; images: string[] }

const node = (role: string, text: string, extra: Partial<PathNode> = {}): PathNode => ({
  id: Math.random().toString(36).slice(2), role, contentType: "text", status: "finished_successfully", endTurn: null, text, images: [], ...extra
});

interface FakePage {
  navigations: string[];
  sent: string[];
  attached: number;
  staged: string[];
  scripts: string[];
}

/**
 * A chatgpt.com tab: the composer is ready, a send moves the URL to the
 * conversation, and each conversation poll returns the next scripted state.
 */
function fakeTab(states: PathNode[][], options: { signedIn?: boolean; models?: Array<{ slug: string; title: string }>; goneThreads?: string[]; lostAttaches?: number; ignoredSend?: boolean } = {}): FakePage {
  const page: FakePage = { navigations: [], sent: [], attached: 0, staged: [], scripts: [] };
  let pathname = "/";
  let polls = 0;
  let picks = 0;
  let previews = 0;
  const tab: ExtensionTab = {
    async download() { throw new Error("ChatGPT downloads in the page"); },
    async navigate(url) {
      page.navigations.push(url);
      pathname = new URL(url).pathname;
      // A deleted thread redirects to a new chat.
      if (options.goneThreads?.some((id) => pathname.includes(id))) pathname = "/";
    },
    async evaluate(expression) {
      const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1] ?? "stage";
      page.scripts.push(op);
      if (options.signedIn === false && op !== "location") {
        if (op === "ready") return false;
        throw new Error("NT_NOT_SIGNED_IN");
      }
      switch (op) {
        case "accepted":
          if (options.ignoredSend) {
            const document = { querySelector: () => ({ innerText: "still unsent" }) };
            const location = { pathname: `/c/${CONVERSATION_ID}` };
            return new Function("document", "location", `return ${expression}`)(document, location);
          }
          return true;
        case "ready": return true;
        case "safety": return CLEAN_PAGE_SAFETY_SNAPSHOT;
        case "sendready": return true;
        case "click": return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        case "send":
          page.sent.push(JSON.parse(/insertText", false, ("(?:[^"\\]|\\.)*")\)/.exec(expression)![1]));
          if (!pathname.startsWith("/c/")) pathname = `/c/${CONVERSATION_ID}`;
          return true;
        case "attach": {
          // The page drops files set before it is ready.
          const count = JSON.parse(/const files = (\[.*?\]);/s.exec(expression)![1]).length;
          if (++picks > (options.lostAttaches ?? 0)) {
            page.attached += count;
            previews = count;
          }
          return true;
        }
        case "attached": return previews > 0;
        case "unstage": return true;
        case "location": return pathname;
        case "conversation": {
          const path = states[Math.min(polls++, states.length - 1)];
          return { currentNode: path.at(-1)?.id ?? null, path };
        }
        case "download": return Buffer.from(PNG).toString("base64");
        case "models": return options.models ?? [];
        default:
          page.staged.push(expression);
          return true;
      }
    }
  };
  setChatGPTTab(tab);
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
  setChatGPTTab(null);
  setChatGPTTabFactory(null);
  setChatGPTMaxConcurrency(null);
  vi.useRealTimers();
});

describe("ChatGPTProvider", () => {
  it("lists models without touching the tab", async () => {
    const untouched = () => { throw new Error("listing must not reach the tab"); };
    setChatGPTTab({ evaluate: untouched, navigate: untouched, download: untouched });
    const provider = new ChatGPTProvider();
    expect((await provider.getAvailableLanguageModels()).map((m) => m.id)).toEqual(["auto"]);
    expect(await provider.getAvailableImageModels()).toMatchObject([{ id: "chatgpt-image", supportedTasks: ["text_to_image", "image_to_image"] }]);
    expect(provider.getCapabilities()).toEqual(expect.arrayContaining(["generate_message", "text_to_image", "image_to_image"]));
  });

  it("sends a chat turn in a new thread and returns the reply", async () => {
    const page = fakeTab([
      [node("user", "Say pong"), node("assistant", "", { contentType: "reasoning_recap", endTurn: false })],
      [node("user", "Say pong"), node("assistant", "", { contentType: "reasoning_recap", endTurn: false }), node("assistant", "pong", { endTurn: true })]
    ], { models: [{ slug: "gpt-6", title: "GPT-6" }] });
    const provider = new ChatGPTProvider();
    const pending = collect(provider.generateMessages({ model: "gpt-6", messages: [{ role: "user", content: "Say pong" }] }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual([{ type: "chunk", content: "pong", content_type: "text", done: true }]);
    expect(page.navigations).toEqual(["https://chatgpt.com/?model=gpt-6"]);
    expect(page.sent).toEqual(["Say pong"]);
    // The model picker read during the turn now backs the listing.
    expect((await provider.getAvailableLanguageModels()).map((m) => m.id)).toEqual(["auto", "gpt-6"]);
  });

  it("lists the tools in the prompt and returns the reply's tool calls", async () => {
    const reply = 'Checking.\n```xml\n<tool_call>[{"name": "get_weather", "arguments": {"city": "Paris"}}]</tool_call>\n```';
    const page = fakeTab([[node("user", "x"), node("assistant", reply, { endTurn: true })]]);
    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "Weather in Paris?" }],
      tools: [{ name: "get_weather", description: "Weather for a city", inputSchema: { type: "object" } }]
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const message = await pending;
    expect(page.sent[0]).toContain('"name":"get_weather"');
    expect(page.sent[0]).toContain("Weather in Paris?");
    expect(message.content).toBe("Checking.");
    expect(message.toolCalls).toMatchObject([{ name: "get_weather", args: { city: "Paris" } }]);
  });

  it("sends the default model without a model parameter", async () => {
    const page = fakeTab([[node("user", "hi"), node("assistant", "hello", { endTurn: true })]]);
    const pending = new ChatGPTProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toEqual({ role: "assistant", content: "hello" });
    expect(page.navigations).toEqual(["https://chatgpt.com/"]);
  });

  it("records the thread as the provider session", async () => {
    fakeTab([[node("user", "hi"), node("assistant", "hello", { endTurn: true })]]);
    const pending = collect(new ChatGPTProvider().generateMessages({ model: "auto", threadId: "t1", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] }));
    await vi.advanceTimersByTimeAsync(5_000);
    const items = await pending;
    expect(items[0]).toMatchObject({ type: "session", session: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 2 } });
    expect(items[1]).toMatchObject({ type: "chunk", content: "hello", done: true });
  });

  it("continues the thread and sends only the new messages", async () => {
    const old = [node("user", "hi"), node("assistant", "hello", { endTurn: true })];
    const page = fakeTab([
      old, // read before the send
      old, // the old reply has end_turn too, but it is not the new reply
      [...old, node("user", "and you?"), node("assistant", "fine", { endTurn: true })]
    ]);
    const provider = new ChatGPTProvider();
    const messages = [
      { role: "system" as const, content: "Be brief." },
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "hello" },
      { role: "user" as const, content: "and you?" }
    ];
    const first = collect(provider.generateMessages({ model: "auto", threadId: "t1", messages: messages.slice(0, 2) }));
    await vi.advanceTimersByTimeAsync(5_000);
    const [sessionItem] = await first;
    page.navigations.length = 0;
    page.sent.length = 0;
    const session = (sessionItem as { session: { token: string; checkpoint: number } }).session;

    const second = collect(provider.generateMessages({ model: "auto", threadId: "t1", messages, providerSession: session as never }));
    await vi.advanceTimersByTimeAsync(10_000);
    const items = await second;
    expect(page.navigations).toEqual([`https://chatgpt.com/c/${CONVERSATION_ID}`]);
    expect(page.sent).toEqual(["and you?"]);
    expect(items.at(-1)).toMatchObject({ content: "fine", done: true });
    expect(items[0]).toMatchObject({ type: "session", session: { token: CONVERSATION_ID, checkpoint: 4 } });
  });

  it("continues a thread from its in-process cache when no session is passed", async () => {
    const old = [node("user", "hi"), node("assistant", "hello", { endTurn: true })];
    const page = fakeTab([old, old, [...old, node("user", "again"), node("assistant", "again to you", { endTurn: true })]]);
    const provider = new ChatGPTProvider();
    const first = provider.generateMessage({ model: "auto", threadId: "t2", messages: [{ role: "user", content: "hi" }] });
    await vi.advanceTimersByTimeAsync(5_000);
    await first;
    page.navigations.length = 0;
    const second = provider.generateMessage({ model: "auto", threadId: "t2", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "again" }] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await second).content).toBe("again to you");
    expect(page.navigations).toEqual([`https://chatgpt.com/c/${CONVERSATION_ID}`]);
  });

  it("starts a new thread with the whole conversation when the old one is gone", async () => {
    const gone = "11111111-2222-3333-4444-555555555555";
    const page = fakeTab([[node("user", "x"), node("assistant", "fresh", { endTurn: true })]], { goneThreads: [gone] });
    const messages = [{ role: "user" as const, content: "hi" }, { role: "assistant" as const, content: "hello" }, { role: "user" as const, content: "and you?" }];
    const pending = new ChatGPTProvider().generateMessage({ model: "auto", messages, providerSession: { providerId: "chatgpt", model: "auto", token: gone, checkpoint: 2 } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).content).toBe("fresh");
    expect(page.navigations).toEqual([`https://chatgpt.com/c/${gone}`, "https://chatgpt.com/"]);
    expect(page.sent).toEqual([composePrompt(messages)]);
  });

  it("starts a new thread when the system prompt changed", async () => {
    const page = fakeTab([[node("user", "x"), node("assistant", "ok", { endTurn: true })]]);
    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "system", content: "New rules." }, { role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "next" }],
      providerSession: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 2, systemHash: "stale" }
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(page.navigations).toEqual(["https://chatgpt.com/"]);
  });

  it("loads full history after a system change rejects a delta session", async () => {
    const page = fakeTab([[node("user", "x"), node("assistant", "ok", { endTurn: true })]]);
    const history = [{ role: "user" as const, content: "Remember 42" }, { role: "assistant" as const, content: "42" }, { role: "user" as const, content: "Which number?" }];
    const load = vi.fn().mockResolvedValue(history);
    const pending = new ChatGPTProvider().generateMessage({ model: "auto", messages: [{ role: "system", content: "New rules" }, { role: "user", content: "Which number?" }], providerSession: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 1, systemHash: "stale" }, loadFullHistory: load });
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(load).toHaveBeenCalledOnce();
    expect(page.sent).toEqual([composePrompt(history)]);
  });

  it("does no browser work for a cancelled queued request", async () => {
    const page = fakeTab([[node("assistant", "ok", { endTurn: true })]]);
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(new ChatGPTProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }], signal: controller.signal })).rejects.toThrow("cancelled");
    expect(page.navigations).toEqual([]);
    expect(page.sent).toEqual([]);
  });

  it("does not treat an unchanged conversation URL as send acceptance", async () => {
    const page = fakeTab([[node("assistant", "old", { endTurn: true })], [node("assistant", "new", { endTurn: true })]], { ignoredSend: true });
    const pending = new ChatGPTProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }, { role: "user", content: "next" }], providerSession: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 1 } });
    const rejected = expect(pending).rejects.toThrow("did not accept");
    await vi.advanceTimersByTimeAsync(100_000);
    await rejected;
    expect(page.scripts.filter((op) => op === "click").length).toBeGreaterThan(1);
  });

  it("attaches the last user message's images", async () => {
    const page = fakeTab([[node("user", "what is this"), node("assistant", "an apple", { endTurn: true })]]);
    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image: { data: PNG, mimeType: "image/png" } }] }]
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await pending).content).toBe("an apple");
    expect(page.attached).toBe(1);
    expect(page.staged.join("")).toContain(Buffer.from(PNG).toString("base64"));
  });

  it("sets the files again when the page drops the first ones", async () => {
    const page = fakeTab([[node("user", "what is this"), node("assistant", "an apple", { endTurn: true })]], { lostAttaches: 1 });
    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: [{ type: "text", text: "what is this" }, { type: "image_url", image: { data: PNG, mimeType: "image/png" } }] }]
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).content).toBe("an apple");
    expect(page.scripts.filter((op) => op === "attach")).toHaveLength(2);
    expect(page.attached).toBe(1);
  });

  it("generates an image in a regular chat and downloads it in the tab", async () => {
    const pointer = "sediment://file_00000000c4d881f49d1158f180ed57d9";
    const page = fakeTab([
      [node("user", "x"), node("assistant", "", { contentType: "thoughts", status: "in_progress", endTurn: false })],
      [node("user", "x"), node("tool", "", { contentType: "multimodal_text", images: [pointer] }), node("assistant", "", { endTurn: true })]
    ]);
    const pending = new ChatGPTProvider().textToImage({ model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" }, prompt: "a red apple", aspectRatio: "3:2" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Array.from(await pending)).toEqual(Array.from(PNG));
    expect(page.navigations).toEqual(["https://chatgpt.com/"]);
    expect(page.sent[0]).toContain("a red apple");
    expect(page.sent[0]).toContain("Aspect ratio: 3:2.");
    expect(page.scripts).toContain("download");
  });

  it("reports a turn that ends without an image", async () => {
    fakeTab([[node("user", "x"), node("assistant", "I can't create that image.", { endTurn: true })]]);
    const pending = new ChatGPTProvider().textToImage({ model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" }, prompt: "x" });
    const settled = expect(pending).rejects.toThrow(/without an image: I can't create that image\..*chatgpt\.com\/c\//);
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
  });

  it("explains a signed-out tab", async () => {
    fakeTab([], { signedIn: false });
    const pending = new ChatGPTProvider().generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] });
    const settled = expect(pending).rejects.toThrow("ChatGPT is not signed in");
    await vi.advanceTimersByTimeAsync(30_000);
    await settled;
  });

  it("runs concurrent calls one after the other on the one tab", async () => {
    const page = fakeTab([[node("user", "x"), node("assistant", "done", { endTurn: true })]]);
    const provider = new ChatGPTProvider();
    const first = provider.generateMessage({ model: "auto", messages: [{ role: "user", content: "one" }] });
    const second = provider.generateMessage({ model: "auto", messages: [{ role: "user", content: "two" }] });
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([first, second]);
    const order = page.scripts.filter((op) => op === "send" || op === "conversation");
    // The second send only starts after the first turn's poll finished.
    expect(order.indexOf("send", 1)).toBeGreaterThan(order.indexOf("conversation"));
    expect(page.sent).toEqual(["one", "two"]);
  });

  it("submits 4 concurrent ChatGPT image generations back-to-back across isolated tabs and downloads exact images in parallel", async () => {
    let activeSubmits = 0;
    let peakSubmits = 0;
    let activeWaits = 0;
    let peakWaits = 0;
    let tabsCreated = 0;
    let closedTabs = 0;

    const taggedPng = (label: string): Uint8Array =>
      new Uint8Array(Buffer.concat([PNG, Buffer.from(`:${label}`)]));

    setChatGPTTabFactory((slotIndex) => {
      tabsCreated += 1;
      let pathname = "/";
      let inSubmit = false;
      let waiting = false;
      let pollsLeft = 0;
      let previews = 0;
      let activePrompt = "";
      let activeConvId = "";
      let convSeq = 1;

      const extractPrompt = (text: string): string => text.split("\n\n").at(1) ?? text;

      return {
        async release() {},
        async close() {
          if (waiting) {
            waiting = false;
            activeWaits -= 1;
          }
          closedTabs += 1;
        },
        async download() {
          throw new Error("ChatGPT downloads in the page");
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
        async evaluate(expression) {
          const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1] ?? "stage";
          switch (op) {
            case "ready":
            case "sendready":
            case "accepted":
            case "unstage":
            case "stage":
              return true;
            case "safety":
              return CLEAN_PAGE_SAFETY_SNAPSHOT;
            case "click":
              return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
            case "attach": {
              const count = JSON.parse(/const files = (\[.*?\]);/s.exec(expression)![1]).length;
              previews = count;
              return true;
            }
            case "attached":
              return previews > 0;
            case "send":
              activePrompt = extractPrompt(
                JSON.parse(/insertText", false, ("(?:[^"\\]|\\.)*")\)/.exec(expression)![1])
              );
              activeConvId = `${String(slotIndex + 1).padStart(8, "0")}-e42c-83eb-a5d0-${String(convSeq++).padStart(12, "0")}`;
              pathname = `/c/${activeConvId}`;
              pollsLeft = 3;
              return true;
            case "location":
              if (inSubmit) {
                inSubmit = false;
                activeSubmits -= 1;
              }
              if (!waiting) {
                waiting = true;
                activeWaits += 1;
                peakWaits = Math.max(peakWaits, activeWaits);
              }
              return pathname;
            case "conversation": {
              if (pollsLeft > 0) {
                pollsLeft -= 1;
                return {
                  currentNode: "thinking",
                  path: [node("user", activePrompt), node("assistant", "", { contentType: "thoughts", endTurn: false })]
                };
              }
              if (waiting) {
                waiting = false;
                activeWaits -= 1;
              }
              if (activePrompt.includes("no-image")) {
                return {
                  currentNode: "done-text",
                  path: [node("user", activePrompt), node("assistant", "Policy refused", { endTurn: true })]
                };
              }
              return {
                currentNode: `done-${activeConvId}`,
                path: [
                  node("user", activePrompt),
                  node("tool", "", {
                    contentType: "multimodal_text",
                    images: [`sediment://file_${encodeURIComponent(activePrompt)}`]
                  }),
                  node("assistant", "", { endTurn: true })
                ]
              };
            }
            case "download": {
              const match = /download\/" \+ ("[^"]+")/.exec(expression);
              const fileId = match ? (JSON.parse(match[1]!) as string) : "file_unknown";
              const decoded = decodeURIComponent(fileId.replace(/^file_/, ""));
              return Buffer.from(taggedPng(`CHATGPT:${decoded}`)).toString("base64");
            }
            case "models":
              return [];
            default:
              return true;
          }
        }
      };
    });

    const provider = new ChatGPTProvider();
    const imgModel = { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" as const };
    const abortCtrl = new AbortController();

    const p1 = provider.textToImage({ model: imgModel, prompt: "gpt-shot-1" });
    const p2 = provider.imageToImage([PNG], { model: imgModel, prompt: "gpt-shot-2" });
    const p3 = provider.textToImage({ model: imgModel, prompt: "no-image-shot" });
    const p4 = provider.textToImage({ model: imgModel, prompt: "abort-shot", signal: abortCtrl.signal });
    const p5 = provider.textToImage({ model: imgModel, prompt: "gpt-shot-5" });

    setTimeout(() => abortCtrl.abort(new Error("cancelled gpt")), 2_500);

    const settled = Promise.allSettled([p1, p2, p3, p4, p5]);
    await vi.runAllTimersAsync();
    const outcomes = await settled;

    expect(outcomes[0]).toEqual({ status: "fulfilled", value: taggedPng("CHATGPT:gpt-shot-1") });
    expect(outcomes[1]).toEqual({ status: "fulfilled", value: taggedPng("CHATGPT:gpt-shot-2") });
    expect(outcomes[2].status).toBe("rejected");
    expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/Policy refused/);
    expect(outcomes[3].status).toBe("rejected");
    expect((outcomes[3] as PromiseRejectedResult).reason.message).toMatch(/cancelled gpt/);
    expect(outcomes[4]).toEqual({ status: "fulfilled", value: taggedPng("CHATGPT:gpt-shot-5") });
    // 4 initial slots + 1 fresh replacement after the aborted slot was closed.
    expect(tabsCreated).toBe(5);
    expect(peakSubmits).toBe(1);
    expect(peakWaits).toBe(4);
    expect(closedTabs).toBe(1);
  });
});

describe("composeDelta", () => {
  it("names the tool of each result", () => {
    expect(composeDelta([
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "get_weather", args: { city: "Paris" } }] },
      { role: "tool", toolCallId: "c1", content: "sunny" }
    ])).toBe("Tool result (get_weather): sunny");
  });


  it("sends a lone new user message as it is and skips ChatGPT's own reply", () => {
    expect(composeDelta([{ role: "assistant", content: "hello" }, { role: "user", content: "and you?" }])).toBe("and you?");
  });
});

describe("composePrompt", () => {
  it("writes earlier tool calls back as tool_call blocks and lists the tools", () => {
    const prompt = composePrompt(
      [
        { role: "user", content: "Weather in Paris?" },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "get_weather", args: { city: "Paris" } }] },
        { role: "tool", toolCallId: "c1", content: "sunny" }
      ],
      [{ name: "get_weather", inputSchema: { type: "object" } }]
    );
    expect(prompt).toContain("<tools>");
    expect(prompt).toContain('Assistant: <tool_call>[{"name":"get_weather","arguments":{"city":"Paris"}}]</tool_call>');
    expect(prompt).toContain("Tool result (get_weather): sunny");
    expect(prompt).toContain("Continue from the last Tool result.");
  });


  it("sends a lone user message as it is", () => {
    expect(composePrompt([{ role: "user", content: "hello" }])).toBe("hello");
  });

  it("turns a system prompt and earlier turns into a transcript", () => {
    const prompt = composePrompt([
      { role: "system", content: "Be brief." },
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello." },
      { role: "user", content: "Name a color." }
    ]);
    expect(prompt).toBe("Instructions:\nBe brief.\n\nConversation so far:\nUser: Hi\n\nAssistant: Hello.\n\nUser: Name a color.\n\nReply to the last User message.");
  });
});

describe("ChatGPT composer draft clearing and submit serialization (A20)", () => {
  function makeJsdomChatgptTab(options: {
    initialDraft?: string;
    rehydrateStaleDraftOnce?: string;
    onEvent?: (name: string) => void;
    acceptDelayMs?: number;
  }) {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form>
          <div class="ProseMirror" contenteditable="true"><p>${options.initialDraft ?? ""}</p></div>
          <button type="submit">Send</button>
        </form>
      </body></html>`,
      { url: "https://chatgpt.com/", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });

    const composer = doc.querySelector('form .ProseMirror[contenteditable="true"]') as HTMLElement;
    const submitBtn = doc.querySelector('form button[type="submit"]') as HTMLButtonElement;
    const submittedTexts: string[] = [];
    let rehydrated = false;

    (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
      cmd: string,
      _ui?: boolean,
      val?: string
    ) => {
      const sel = win.getSelection();
      if (cmd === "delete") {
        if (sel && sel.rangeCount > 0) {
          sel.getRangeAt(0).deleteContents();
        }
        return true;
      }
      if (cmd === "insertText" && typeof val === "string") {
        const textNode = doc.createTextNode(val);
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
        } else {
          composer.insertBefore(textNode, composer.firstChild);
        }
        return true;
      }
      return false;
    };

    submitBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      options.onEvent?.("click");
      submittedTexts.push((composer.textContent ?? "").trim());
      const clear = () => {
        composer.textContent = "";
      };
      if (options.acceptDelayMs && options.acceptDelayMs > 0) {
        globalThis.setTimeout(clear, options.acceptDelayMs);
      } else {
        clear();
      }
    });

    const tab: ExtensionTab = {
      download: async () => PNG,
      navigate: async () => undefined,
      evaluate: async (expression: string) => {
        if (expression.includes("/*nt:send*/")) {
          options.onEvent?.("send");
        }
        // Simulate ChatGPT's async localStorage hydration re-inserting a stale draft right before click.
        if (
          expression.includes("/*nt:click*/") &&
          options.rehydrateStaleDraftOnce &&
          !rehydrated
        ) {
          rehydrated = true;
          composer.textContent = `${options.rehydrateStaleDraftOnce} ${composer.textContent ?? ""}`;
        }
        return win.eval(expression);
      }
    };

    return {
      tab,
      submittedTexts,
      cleanup: () => dom.window.close()
    };
  }

  it("clears pre-existing and asynchronously rehydrated localStorage drafts before clicking submit", async () => {
    const jsdomTab = makeJsdomChatgptTab({
      initialDraft: "STALE COMPASS DRAFT",
      rehydrateStaleDraftOnce: "ASYNC RESTORED DRAFT"
    });
    const prompt = "Generate an image.\n\nA golden dog on a wooden pier at sunset.";
    const ctx = {
      slot: {
        id: 1,
        tab: jsdomTab.tab,
        invalidate: () => undefined,
        yieldSubmitLock: async <T>(fn: () => Promise<T>) => fn()
      }
    };

    const pending = submitChatgptComposer(ctx, prompt, 0);
    await vi.runAllTimersAsync();
    await pending;

    expect(jsdomTab.submittedTexts).toEqual([prompt]);
    jsdomTab.cleanup();
  });

  it("serializes concurrent submit() calls via withChatgptSubmitLock without wedging on abort", async () => {
    const events: string[] = [];
    const tabA = makeJsdomChatgptTab({
      initialDraft: "old-a",
      acceptDelayMs: 400,
      onEvent: (ev) => events.push(`A:${ev}`)
    });
    const tabM = makeJsdomChatgptTab({
      onEvent: (ev) => events.push(`M:${ev}`)
    });
    const tabB = makeJsdomChatgptTab({
      initialDraft: "old-b",
      acceptDelayMs: 100,
      onEvent: (ev) => events.push(`B:${ev}`)
    });

    const makeCtx = (id: number, tab: ExtensionTab, signal?: AbortSignal) => ({
      slot: {
        id,
        tab,
        invalidate: () => undefined,
        yieldSubmitLock: async <T>(fn: () => Promise<T>) => fn()
      },
      signal
    });

    const abortM = new AbortController();
    const pA = submitChatgptComposer(makeCtx(1, tabA.tab), "ALPHA 11", 0);
    const pM = submitChatgptComposer(makeCtx(2, tabM.tab, abortM.signal), "CANCELLED", 0);
    const pB = submitChatgptComposer(makeCtx(3, tabB.tab), "BETA 22", 0);

    abortM.abort(new Error("aborted middle submit"));
    const mRejected = expect(pM).rejects.toThrow("aborted middle submit");

    await vi.runAllTimersAsync();
    await Promise.all([pA, mRejected, pB]);

    expect(events).toEqual(["A:send", "A:click", "B:send", "B:click"]);
    expect(tabA.submittedTexts).toEqual(["ALPHA 11"]);
    expect(tabB.submittedTexts).toEqual(["BETA 22"]);
    tabA.cleanup();
    tabM.cleanup();
    tabB.cleanup();
  });
});

describe("ChatGPTProvider contract validation and drift detection", () => {
  function runPageScript(
    expression: string,
    fetchImpl: (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string>; arrayBuffer?: () => Promise<ArrayBuffer> }>
  ): Promise<unknown> {
    return new Function("fetch", `return (${expression});`)(fetchImpl) as Promise<unknown>;
  }

  it("detects Cloudflare / CAPTCHA challenges via page safety probe without marking drift", async () => {
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "ready") return false;
        if (op === "safety") {
          return {
            captchaVisible: false,
            cloudflareVisible: true,
            blockingDialog: null,
            errorBanner: null
          };
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("CHALLENGE_DETECTED");
    expect((error as WebProviderContractError).drift).toBe(false);
  });

  it("detects Cloudflare challenge HTML on /api/auth/session instead of throwing SyntaxError", async () => {
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "ready") return false;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "session") {
          return runPageScript(expression, async () => ({
            ok: false,
            status: 403,
            text: async () => "<!doctype html><html><title>Just a moment...</title><body>cf-browser-verification</body></html>"
          }));
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("CHALLENGE_DETECTED");
    expect((error as WebProviderContractError).drift).toBe(false);
  });

  it("classifies non-JSON conversation responses as API_CONTRACT_DRIFT with drift=true", async () => {
    let pathname = "/";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "location") return pathname;
        if (op === "conversation") {
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            return { ok: true, status: 200, text: async () => "<html><body>Upstream schema changed</body></html>" };
          });
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("API_CONTRACT_DRIFT");
    expect((error as WebProviderContractError).drift).toBe(true);
  });

  it("classifies malformed conversation mapping as API_CONTRACT_DRIFT with drift=true", async () => {
    let pathname = "/";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "location") return pathname;
        if (op === "conversation") {
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            return { ok: true, status: 200, text: async () => JSON.stringify({ current_node: "n1", items: [] }) };
          });
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("API_CONTRACT_DRIFT");
    expect((error as WebProviderContractError).drift).toBe(true);
  });

  it("guards against null author/content, cycles in parent links, and extracts assistant image pointers", async () => {
    let pathname = "/";
    const pointer = "sediment://file_assistant_img_001";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "location") return pathname;
        if (op === "conversation") {
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  current_node: "n3",
                  mapping: {
                    // Deliberate cycle between n0 and n1 plus missing author/content on n0
                    n0: { id: "n0", parent: "n1", message: { author: null, content: null } },
                    n1: {
                      id: "n1",
                      parent: "n0",
                      message: { author: { role: "user" }, content: { content_type: "text", parts: ["draw"] } }
                    },
                    n2: {
                      id: "n2",
                      parent: "n1",
                      message: {
                        author: { role: "assistant" },
                        content: {
                          content_type: "multimodal_text",
                          parts: [{ content_type: "image_asset_pointer", asset_pointer: pointer }]
                        },
                        end_turn: false
                      }
                    },
                    n3: {
                      id: "n3",
                      parent: "n2",
                      message: {
                        author: { role: "assistant" },
                        content: { content_type: "text", parts: ["Done"] },
                        end_turn: true
                      }
                    }
                  }
                })
            };
          });
        }
        if (op === "download") return Buffer.from(PNG).toString("base64");
        if (op === "models") return [];
        return true;
      }
    });

    const pending = new ChatGPTProvider().textToImage({
      model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" },
      prompt: "draw"
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Array.from(await pending)).toEqual(Array.from(PNG));
  });

  it("detects error and rate-limit banners as QUOTA_OR_RATE_LIMITED", async () => {
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "ready") return true;
        if (op === "safety") {
          return {
            captchaVisible: false,
            cloudflareVisible: false,
            blockingDialog: null,
            errorBanner: "You've reached your usage cap. Please try again later."
          };
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("QUOTA_OR_RATE_LIMITED");
    expect((error as WebProviderContractError).drift).toBe(false);
  });

  it("always cleans up window.__ntStage keys in finally when attach fails", async () => {
    const win: { __ntStage?: Record<string, string> } = {};
    const ops: string[] = [];
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1] ?? "stage";
        ops.push(op);
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "stage") {
          new Function("window", `return (${expression});`)(win);
          return true;
        }
        if (op === "attach") {
          expect(Object.keys(win.__ntStage ?? {})).toHaveLength(1);
          throw new Error("The ChatGPT composer has no file input");
        }
        if (op === "unstage") {
          new Function("window", `return (${expression});`)(win);
          return true;
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "describe this" },
            { type: "image_url", image: { data: PNG, mimeType: "image/png" } }
          ]
        }
      ]
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("no file input");
    expect(ops).toContain("unstage");
    expect(Object.keys(win.__ntStage ?? {})).toEqual([]);
  });

  it("does not swallow WebProviderContractError inside ThreadUnavailableError when continuing a thread", async () => {
    const navigations: string[] = [];
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        navigations.push(url);
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "location") return `/c/${CONVERSATION_ID}`;
        if (op === "conversation") {
          return runPageScript(expression, async () => ({
            ok: false,
            status: 403,
            text: async () => "<!doctype html><html><title>Just a moment...</title><body>cf-browser-verification</body></html>"
          }));
        }
        return true;
      }
    });

    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: "continue" }
      ],
      providerSession: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 2 }
    });
    const caught = pending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await caught;
    expect(error).toBeInstanceOf(WebProviderContractError);
    expect((error as WebProviderContractError).code).toBe("CHALLENGE_DETECTED");
    // Must not silently fall back to starting a fresh thread.
    expect(navigations).toEqual([`https://chatgpt.com/c/${CONVERSATION_ID}`]);
  });

  it("rejects empty and HTML downloaded image payloads via postcondition validation", async () => {
    const pointer = "sediment://file_00000000c4d881f49d1158f180ed57d9";
    const makeImageTab = (downloadBase64: string) => {
      let pathname = "/";
      setChatGPTTab({
        async download() {
          throw new Error("unused");
        },
        async navigate(url) {
          pathname = new URL(url).pathname;
        },
        async evaluate(expression) {
          const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
          if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
          if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
          if (op === "send") {
            pathname = `/c/${CONVERSATION_ID}`;
            return true;
          }
          if (op === "location") return pathname;
          if (op === "conversation") {
            return {
              currentNode: "done",
              path: [
                node("user", "x"),
                node("tool", "", { contentType: "multimodal_text", images: [pointer] }),
                node("assistant", "", { endTurn: true })
              ]
            };
          }
          if (op === "download") return downloadBase64;
          if (op === "models") return [];
          return true;
        }
      });
    };

    // Case 1: Empty payload
    makeImageTab("");
    const emptyPending = new ChatGPTProvider().textToImage({
      model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" },
      prompt: "empty"
    });
    const emptyCaught = emptyPending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const emptyErr = await emptyCaught;
    expect(emptyErr).toBeInstanceOf(WebProviderContractError);
    expect((emptyErr as WebProviderContractError).code).toBe("POSTCONDITION_FAILED");
    expect((emptyErr as WebProviderContractError).drift).toBe(false);

    // Case 2: HTML error page masquerading as image bytes
    makeImageTab(Buffer.from("<!doctype html><html><body>502 Bad Gateway</body></html>").toString("base64"));
    const htmlPending = new ChatGPTProvider().textToImage({
      model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" },
      prompt: "html"
    });
    const htmlCaught = htmlPending.catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const htmlErr = await htmlCaught;
    expect(htmlErr).toBeInstanceOf(WebProviderContractError);
    expect((htmlErr as WebProviderContractError).code).toBe("POSTCONDITION_FAILED");
    expect((htmlErr as WebProviderContractError).drift).toBe(false);
  });

  it("recovers from HTTP 404 conversation read by falling back to ThreadUnavailableError and starting a fresh thread (F13)", async () => {
    const goneId = "22222222-3333-4444-5555-666666666666";
    const freshId = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";
    const navigations: string[] = [];
    const sent: string[] = [];
    let pathname = "/";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        navigations.push(url);
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "location") return pathname;
        if (op === "send") {
          sent.push(JSON.parse(/insertText", false, ("(?:[^"\\]|\\.)*")\)/.exec(expression)![1]));
          pathname = `/c/${freshId}`;
          return true;
        }
        if (op === "conversation") {
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            if (url.includes(goneId)) {
              return { ok: false, status: 404, text: async () => JSON.stringify({ detail: "Not found" }) };
            }
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  current_node: "n2",
                  mapping: {
                    n1: {
                      id: "n1",
                      parent: null,
                      message: { author: { role: "user" }, content: { content_type: "text", parts: ["full"] } }
                    },
                    n2: {
                      id: "n2",
                      parent: "n1",
                      message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["recovered"] }, end_turn: true }
                    }
                  }
                })
            };
          });
        }
        if (op === "models") return [];
        return true;
      }
    });

    const fullHistory = [
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "hello" },
      { role: "user" as const, content: "follow up" }
    ];
    const loadFullHistory = vi.fn().mockResolvedValue(fullHistory);
    const pending = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: fullHistory,
      providerSession: { providerId: "chatgpt", model: "auto", token: goneId, checkpoint: 2 },
      loadFullHistory
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).content).toBe("recovered");
    expect(loadFullHistory).toHaveBeenCalledOnce();
    expect(navigations).toEqual([`https://chatgpt.com/c/${goneId}`, "https://chatgpt.com/"]);
    expect(sent).toEqual([composePrompt(fullHistory)]);
  });

  it("treats HTTP 503 conversation errors as non-drift TRANSIENT_HTTP_ERROR and recovers during polling (F13)", async () => {
    let pathname = "/";
    let convCalls = 0;
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "location") return pathname;
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "conversation") {
          convCalls += 1;
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            if (convCalls <= 2) {
              return { ok: false, status: 503, text: async () => "Service Unavailable" };
            }
            return {
              ok: true,
              status: 200,
              text: async () =>
                JSON.stringify({
                  current_node: "n2",
                  mapping: {
                    n1: {
                      id: "n1",
                      parent: null,
                      message: { author: { role: "user" }, content: { content_type: "text", parts: ["hi"] } }
                    },
                    n2: {
                      id: "n2",
                      parent: "n1",
                      message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["ok after 503"] }, end_turn: true }
                    }
                  }
                })
            };
          });
        }
        if (op === "models") return [];
        return true;
      }
    });

    const recovered = new ChatGPTProvider().generateMessage({
      model: "auto",
      messages: [{ role: "user", content: "hi" }]
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await recovered).content).toBe("ok after 503");
    expect(convCalls).toBe(3);

    // Persistent 503 surfaces TRANSIENT_HTTP_ERROR with drift=false (never API_CONTRACT_DRIFT).
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "location") return `/c/${CONVERSATION_ID}`;
        if (op === "conversation") {
          return runPageScript(expression, async (url) => {
            if (url === "/api/auth/session") {
              return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: "tok" }) };
            }
            return { ok: false, status: 503, text: async () => "Service Unavailable" };
          });
        }
        return true;
      }
    });

    const persistent = new ChatGPTProvider()
      .generateMessage({
        model: "auto",
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
          { role: "user", content: "next" }
        ],
        providerSession: { providerId: "chatgpt", model: "auto", token: CONVERSATION_ID, checkpoint: 2 }
      })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(15_000);
    const err = await persistent;
    expect(err).toBeInstanceOf(WebProviderContractError);
    expect(err).toMatchObject({
      provider: "chatgpt",
      code: "TRANSIENT_HTTP_ERROR",
      drift: false,
      diagnostics: { httpStatus: 503 }
    });
  });

  it("redacts auth tokens and signed download query strings before crossing the extension boundary (F7)", async () => {
    const authSentinel = "SENTINEL_CHATGPT_ACCESS_TOKEN_XYZ";
    const bearerSentinel = "SENTINEL_CHATGPT_BEARER_999";
    const signedSigSentinel = "SENTINEL_SIGNED_DOWNLOAD_SIG_888";
    const rawPageErrors: string[] = [];

    // 1) Malformed /api/auth/session response containing an accessToken & Bearer value
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "ready") return false;
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "session") {
          try {
            return await runPageScript(expression, async () => ({
              ok: false,
              status: 500,
              text: async () =>
                `{"accessToken":"${authSentinel}","debug":"Bearer ${bearerSentinel}"`
            }));
          } catch (err) {
            rawPageErrors.push(err instanceof Error ? err.message : String(err));
            throw err;
          }
        }
        return true;
      }
    });

    const authPending = new ChatGPTProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(30_000);
    const authErr = await authPending;
    expect(authErr).toBeInstanceOf(WebProviderContractError);
    expect(rawPageErrors.join("\n")).not.toContain(authSentinel);
    expect(rawPageErrors.join("\n")).not.toContain(bearerSentinel);
    expect(JSON.stringify({ message: authErr.message, diagnostics: authErr.diagnostics })).not.toContain(authSentinel);
    expect(JSON.stringify({ message: authErr.message, diagnostics: authErr.diagnostics })).not.toContain(bearerSentinel);

    // 2) Download error marker must strip signed query strings and redact tokens
    rawPageErrors.length = 0;
    const pointer = "sediment://file_signed_dl_test";
    let pathname = "/";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "location") return pathname;
        if (op === "conversation") {
          return {
            currentNode: "done",
            path: [
              node("user", "draw"),
              node("tool", "", { contentType: "multimodal_text", images: [pointer] }),
              node("assistant", "", { endTurn: true })
            ]
          };
        }
        if (op === "download") {
          try {
            return await runPageScript(expression, async (url) => {
              if (url === "/api/auth/session") {
                return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: authSentinel }) };
              }
              if (url.startsWith("/backend-api/files/download/")) {
                return {
                  ok: true,
                  status: 200,
                  text: async () =>
                    JSON.stringify({
                      download_url: `https://files.oaiusercontent.com/file-123?sig=${signedSigSentinel}&se=2026`
                    })
                };
              }
              return {
                ok: false,
                status: 503,
                text: async () =>
                  `failed with Authorization: Bearer ${bearerSentinel} at https://files.oaiusercontent.com/file-123?sig=${signedSigSentinel}`
              };
            });
          } catch (err) {
            rawPageErrors.push(err instanceof Error ? err.message : String(err));
            throw err;
          }
        }
        if (op === "models") return [];
        return true;
      }
    });

    const dlPending = new ChatGPTProvider()
      .textToImage({
        model: { id: "chatgpt-image", name: "ChatGPT Images", provider: "chatgpt" },
        prompt: "draw"
      })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const dlErr = await dlPending;
    expect(dlErr).toBeInstanceOf(WebProviderContractError);
    expect(dlErr).toMatchObject({ code: "TRANSIENT_HTTP_ERROR", drift: false });
    expect(dlErr.diagnostics.url).toBe("https://files.oaiusercontent.com/file-123");
    expect(rawPageErrors.join("\n")).not.toContain(signedSigSentinel);
    expect(rawPageErrors.join("\n")).not.toContain(bearerSentinel);
    const serialized = JSON.stringify({ message: dlErr.message, diagnostics: dlErr.diagnostics });
    expect(serialized).not.toContain(signedSigSentinel);
    expect(serialized).not.toContain(bearerSentinel);
    expect(serialized).not.toContain(authSentinel);

    // 3) Actual page-side sanitizer in conversation/download errors scrubs complete & truncated Auth/SessionKey/store_auth/upload_auth/csrf_token
    const pageAuthSentinel = "SENTINEL_PAGE_AUTH_COMPLETE_1";
    const pageSessKeySentinel = "SENTINEL_PAGE_SESSIONKEY_TRUNC_2";
    const pageStoreAuthSentinel = "SENTINEL_PAGE_STORE_AUTH_3";
    const pageCsrfSentinel = "SENTINEL_PAGE_CSRF_4";
    rawPageErrors.length = 0;
    pathname = "/";
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate(url) {
        pathname = new URL(url).pathname;
      },
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1];
        if (op === "safety") return CLEAN_PAGE_SAFETY_SNAPSHOT;
        if (op === "click") return { status: "clicked", safety: CLEAN_PAGE_SAFETY_SNAPSHOT };
        if (op === "send") {
          pathname = `/c/${CONVERSATION_ID}`;
          return true;
        }
        if (op === "location") return pathname;
        if (op === "conversation") {
          try {
            return await runPageScript(expression, async (url) => {
              if (url === "/api/auth/session") {
                return { ok: true, status: 200, text: async () => JSON.stringify({ accessToken: authSentinel }) };
              }
              return {
                ok: false,
                status: 400,
                text: async () =>
                  `{"Auth":"${pageAuthSentinel}","store_auth":"${pageStoreAuthSentinel}","csrf_token":"${pageCsrfSentinel}","SessionKey":"esc\\"quote\\\\${pageSessKeySentinel}\\`
              };
            });
          } catch (err) {
            rawPageErrors.push(err instanceof Error ? err.message : String(err));
            throw err;
          }
        }
        return true;
      }
    });

    const convPending = new ChatGPTProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(10_000);
    const convErr = await convPending;
    expect(convErr).toBeInstanceOf(WebProviderContractError);
    expect(rawPageErrors.length).toBeGreaterThan(0);
    const convSerialized = JSON.stringify({
      raw: rawPageErrors,
      message: convErr.message,
      diagnostics: convErr.diagnostics
    });
    for (const sentinel of [
      pageAuthSentinel,
      pageSessKeySentinel,
      pageStoreAuthSentinel,
      pageCsrfSentinel,
      authSentinel
    ]) {
      expect(convSerialized).not.toContain(sentinel);
    }
  });

  it("fails closed on malformed safety snapshots and stops before clicking Send when a verification overlay appears (F12)", async () => {
    // 1) Malformed safety snapshot -> DOM_CONTRACT_DRIFT, send never reached
    const ops: string[] = [];
    setChatGPTTab({
      async download() {
        throw new Error("unused");
      },
      async navigate() {},
      async evaluate(expression) {
        const op = /\/\*nt:(\w+)\*\//.exec(expression)?.[1] ?? "stage";
        ops.push(op);
        if (op === "ready") return true;
        if (op === "safety") return null;
        return true;
      }
    });

    const malformedPending = new ChatGPTProvider()
      .generateMessage({ model: "auto", messages: [{ role: "user", content: "hi" }] })
      .catch((err) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    const malformedErr = await malformedPending;
    expect(malformedErr).toBeInstanceOf(WebProviderContractError);
    expect(malformedErr).toMatchObject({ provider: "chatgpt", code: "DOM_CONTRACT_DRIFT", drift: true });
    expect(ops).not.toContain("click");

    // 2) Real JSDOM: verification overlay appears AFTER composer ready/typing and BEFORE click -> Send never clicked
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <form>
          <div class="ProseMirror" contenteditable="true"><p></p></div>
          <button type="submit">Send</button>
        </form>
      </body></html>`,
      { url: "https://chatgpt.com/", runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    const composer = doc.querySelector('form .ProseMirror[contenteditable="true"]') as HTMLElement;
    const submitBtn = doc.querySelector('form button[type="submit"]') as HTMLButtonElement;
    (doc as unknown as { execCommand: (cmd: string, ui?: boolean, val?: string) => boolean }).execCommand = (
      cmd,
      _ui,
      val
    ) => {
      if (cmd === "delete") {
        composer.textContent = "";
        return true;
      }
      if (cmd === "insertText" && typeof val === "string") {
        composer.textContent = val;
        return true;
      }
      return false;
    };
    let sendClicks = 0;
    submitBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      sendClicks += 1;
    });

    const jsdomTab: ExtensionTab = {
      download: async () => PNG,
      navigate: async () => undefined,
      evaluate: async (expression) => {
        if (expression.includes("/*nt:click*/")) {
          // Inject visible Cloudflare Turnstile iframe right before click executes.
          const iframe = doc.createElement("iframe");
          iframe.setAttribute("src", "https://challenges.cloudflare.com/turnstile/v0/api");
          iframe.getBoundingClientRect = () =>
            ({ width: 320, height: 80, top: 0, left: 0, right: 320, bottom: 80, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
          doc.body.appendChild(iframe);
        }
        return win.eval(expression);
      }
    };

    const ctx = {
      slot: {
        id: 1,
        tab: jsdomTab,
        invalidate: () => undefined,
        yieldSubmitLock: async <T>(fn: () => Promise<T>) => fn()
      }
    };
    const submitErr = await submitChatgptComposer(ctx, "hello world", 0).catch((err) => err);
    dom.window.close();

    expect(submitErr).toBeInstanceOf(WebProviderContractError);
    expect(submitErr).toMatchObject({ provider: "chatgpt", code: "CHALLENGE_DETECTED", drift: false });
    expect(sendClicks).toBe(0);
  });
});

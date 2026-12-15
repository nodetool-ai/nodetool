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
            case "click":
            case "accepted":
            case "unstage":
            case "stage":
              return true;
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
              return Buffer.from(`CHATGPT:${decoded}`).toString("base64");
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

    expect(outcomes[0]).toEqual({ status: "fulfilled", value: new Uint8Array(Buffer.from("CHATGPT:gpt-shot-1")) });
    expect(outcomes[1]).toEqual({ status: "fulfilled", value: new Uint8Array(Buffer.from("CHATGPT:gpt-shot-2")) });
    expect(outcomes[2].status).toBe("rejected");
    expect((outcomes[2] as PromiseRejectedResult).reason.message).toMatch(/Policy refused/);
    expect(outcomes[3].status).toBe("rejected");
    expect((outcomes[3] as PromiseRejectedResult).reason.message).toMatch(/cancelled gpt/);
    expect(outcomes[4]).toEqual({ status: "fulfilled", value: new Uint8Array(Buffer.from("CHATGPT:gpt-shot-5")) });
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

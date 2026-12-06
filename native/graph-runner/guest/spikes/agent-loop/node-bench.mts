// Node reference for the perf part of turn.mjs: same histories, same calls.
//   npx tsx node-bench.mts
import { processChat } from "../../../../../packages/chat/src/message-processor.ts";
import { BaseProvider, countTokens } from "@nodetool-ai/runtime";
import { estimatePromptTokens } from "../../../../../packages/runtime/src/providers/base-provider.ts";
class P extends BaseProvider {
  constructor() { super("fake" as never); }
  async generateMessage(): Promise<never> { throw new Error("x"); }
  async *generateMessages() { yield { type: "chunk", content: "ok", done: true } as never; }
}
const ctx = { set() {}, get() {} } as never;
const t0 = performance.now(); countTokens("warm up"); const warm = performance.now() - t0;
for (const [n, chars] of [[10, 400], [100, 800], [1000, 400]]) {
  const h = Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "lorem ipsum dolor sit amet ".repeat(chars / 27) })) as never[];
  let a = performance.now(); await processChat({ userInput: "next", messages: [...h], model: "m", provider: new P(), context: ctx }); const loop = performance.now() - a;
  a = performance.now(); const s = JSON.stringify(h); const js = performance.now() - a;
  a = performance.now(); JSON.parse(s); const jp = performance.now() - a;
  a = performance.now(); const est = estimatePromptTokens(h); const estMs = performance.now() - a;
  a = performance.now(); const tok = countTokens(s); const tokMs = performance.now() - a;
  console.log(JSON.stringify({ n, chars: s.length, loop: +loop.toFixed(1), js: +js.toFixed(1), jp: +jp.toFixed(1), est, estMs: +estMs.toFixed(1), tok, tokMs: +tokMs.toFixed(1), warm: +warm.toFixed(0) }));
}

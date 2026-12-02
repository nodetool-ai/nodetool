import "./polyfills/index.mjs";
import { AnthropicProvider } from "../../../packages/runtime/dist/providers/anthropic-provider.js";
import { runCase } from "./run-case.mjs";

const args = JSON.parse(globalThis.__exp.argsJson);
const provider = new AnthropicProvider({ ANTHROPIC_API_KEY: args.apiKey });
const result = await runCase(provider, args, () => globalThis.__exp.nowMs());
globalThis.__exp.report(JSON.stringify(result));

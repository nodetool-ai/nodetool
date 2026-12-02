import "./polyfills/index.mjs";
import { GeminiProvider } from "../../../packages/runtime/dist/providers/gemini-provider.js";
import { runCase } from "./run-case.mjs";

const args = JSON.parse(globalThis.__exp.argsJson);
const provider = new GeminiProvider({ GEMINI_API_KEY: args.apiKey });
const result = await runCase(provider, args, () => globalThis.__exp.nowMs());
globalThis.__exp.report(JSON.stringify(result));

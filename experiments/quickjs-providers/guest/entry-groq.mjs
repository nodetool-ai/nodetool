import "./polyfills/index.mjs";
import { GroqProvider } from "../../../packages/runtime/dist/providers/groq-provider.js";
import { runCase } from "./run-case.mjs";

const args = JSON.parse(globalThis.__exp.argsJson);
const provider = new GroqProvider({ GROQ_API_KEY: args.apiKey });
const result = await runCase(provider, args, () => globalThis.__exp.nowMs());
globalThis.__exp.report(JSON.stringify(result));

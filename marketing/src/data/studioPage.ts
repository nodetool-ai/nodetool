import type { MarketingFact } from "@/components/MarketingFacts";

/** Copy for /studio, shared by the page and its Markdown mirror (scripts/generate-llms-txt.mjs). */

export const OWNERSHIP_FACTS: MarketingFact[] = [
  {
    term: "Project files",
    description:
      "Studio stores the workspace, workflows, and media on your machine. You choose where those files live and when to move them.",
  },
  {
    term: "Supported local models",
    description:
      "Use supported language and image models through Ollama, MLX, llama.cpp, vLLM, or LM Studio. Which models you can run locally depends on your computer’s hardware.",
  },
  {
    term: "Online AI providers",
    description:
      "Connect your own provider accounts when a hosted model fits the job. Those requests need a network connection and are handled under the provider's terms.",
  },
  {
    term: "Offline work",
    description:
      "Studio can work without a network when the project uses local files and supported local models. Remote providers, downloads, and online services still need a connection.",
  },
  {
    term: "What it does not do yet",
    description:
      "Open-weight video models need more GPU memory than most laptops have, so video usually runs at an online provider.",
  },
];

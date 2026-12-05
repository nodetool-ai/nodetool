/**
 * `nodetool models recommended` — enhanced filtering over the curated list.
 *
 * By default reads `RECOMMENDED_MODELS` locally (no server needed). Pass
 * `--check-servers` to defer to the tRPC endpoint, which also probes local
 * server reachability (ollama, llama_cpp).
 */

import type { Command } from "commander";
import { createApiClient } from "../api-client.js";
import {
  RECOMMENDED_MODELS,
  type RecommendedUnifiedModel
} from "@nodetool-ai/runtime";

import { asJson, printTable } from "@nodetool-ai/cli-common/commands/output";
import { parseNumericOption } from "@nodetool-ai/cli-common/numeric-options";

// ---------------------------------------------------------------------------
// Category filters
// ---------------------------------------------------------------------------

type RecommendedRow = Omit<RecommendedUnifiedModel, "provider"> & { provider?: string | null };
type Modality = RecommendedUnifiedModel["modality"];
type Task = NonNullable<RecommendedUnifiedModel["task"]>;

interface CategoryFilter {
  modality?: Modality;
  task?: Task;
}

const CATEGORY_FILTERS = {
  all: {},
  image: { modality: "image" },
  "image-text-to-image": { modality: "image", task: "text_to_image" },
  "image-image-to-image": { modality: "image", task: "image_to_image" },
  language: { modality: "language" },
  "language-text-generation": {
    modality: "language",
    task: "text_generation"
  },
  "language-embedding": { modality: "language", task: "embedding" },
  asr: { modality: "asr" },
  tts: { modality: "tts" },
  "video-text-to-video": { modality: "video", task: "text_to_video" },
  "video-image-to-video": { modality: "video", task: "image_to_video" }
} satisfies Record<string, CategoryFilter>;

const VALID_CATEGORIES = Object.keys(CATEGORY_FILTERS);
const VALID_SYSTEMS = ["darwin", "linux", "windows"] as const;
type SupportedSystem = (typeof VALID_SYSTEMS)[number];
type CategoryName = keyof typeof CATEGORY_FILTERS;

function isCategory(value: string): value is CategoryName {
  return Object.hasOwn(CATEGORY_FILTERS, value);
}

function isSupportedSystem(value: string): value is SupportedSystem {
  return VALID_SYSTEMS.some((system) => system === value);
}

function filterByCategory(
  rows: RecommendedRow[],
  category: string
): RecommendedRow[] {
  if (!isCategory(category)) return rows;
  const filter: CategoryFilter = CATEGORY_FILTERS[category];
  return rows.filter((m) => {
    if (filter.modality && m.modality !== filter.modality) return false;
    if (filter.task && m.task !== filter.task) return false;
    return true;
  });
}

function filterBySystem(
  rows: RecommendedRow[],
  system: SupportedSystem
): RecommendedRow[] {
  return rows.filter(
    (m) => !m.supported_systems || m.supported_systems.includes(system)
  );
}

// ---------------------------------------------------------------------------
// Row rendering
// ---------------------------------------------------------------------------

type ModelRowInput = {
  id?: unknown;
  name?: unknown;
  provider?: unknown;
  type?: unknown;
  repo_id?: unknown;
};

function modelRow(m: ModelRowInput) {
  return {
    id: m.id,
    name: m.name,
    provider: m.provider ?? "",
    type: m.type ?? "",
    repo_id: m.repo_id ?? ""
  };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** parseInt read "5abc" as 5 and "1.5" as 1: a limit must be a whole number. */
function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  try {
    return parseNumericOption(raw, "--limit", { integer: true, min: 1 });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

export function registerRecommendedCommand(models: Command): void {
  models
    .command("recommended")
    .description("List recommended models")
    .option(
      "--api-url <url>",
      "API base URL (only used with --check-servers)",
      process.env["NODETOOL_API_URL"] ?? "http://localhost:7777"
    )
    .option(
      "--category <category>",
      `Filter by category: ${VALID_CATEGORIES.join(", ")}`,
      "all"
    )
    .option(
      "--system <system>",
      `Filter to a platform: ${VALID_SYSTEMS.join(", ")}`
    )
    .option("--limit <n>", "Cap the number of results")
    .option(
      "--check-servers",
      "Check availability on local servers via the API (requires --api-url)"
    )
    .option("--json", "Output as JSON")
    .action(
      async (opts: {
        apiUrl: string;
        category: string;
        system?: string;
        limit?: string;
        checkServers?: boolean;
        json?: boolean;
      }) => {
        if (!isCategory(opts.category)) {
          console.error(
            `Invalid --category '${opts.category}'. Valid values: ${VALID_CATEGORIES.join(", ")}`
          );
          process.exit(1);
        }

        if (opts.system !== undefined && !isSupportedSystem(opts.system)) {
          console.error(
            `Invalid --system '${opts.system}'. Valid values: ${VALID_SYSTEMS.join(", ")}`
          );
          process.exit(1);
        }

        const limit = parseLimit(opts.limit);

        try {
          let rows: RecommendedRow[];
          if (opts.checkServers) {
            const client = createApiClient(opts.apiUrl);
            const remote = await client.models.recommended.query({
              check_servers: true
            });
            rows = remote;
          } else {
            rows = [...RECOMMENDED_MODELS];
          }

          rows = filterByCategory(rows, opts.category);
          if (opts.system && isSupportedSystem(opts.system)) {
            rows = filterBySystem(rows, opts.system);
          }
          if (limit) rows = rows.slice(0, limit);

          if (opts.json) {
            asJson(rows);
            return;
          }
          printTable(rows.map(modelRow));
        } catch (e) {
          console.error(String(e instanceof Error ? e.message : e));
          process.exit(1);
        }
      }
    );
}

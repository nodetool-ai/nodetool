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
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";

// ---------------------------------------------------------------------------
// Category filters
// ---------------------------------------------------------------------------

type RecommendedRow = Omit<RecommendedUnifiedModel, "provider" | "modality"> & {
  provider?: string | null;
  modality?: Modality;
};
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

/**
 * The tRPC `models.recommended` route returns `UnifiedModel` records, which
 * strip `modality`, `task`, and `supported_systems`. Backfill missing metadata
 * from `RECOMMENDED_MODELS` so `--category` and `--system` still filter
 * `--check-servers` results.
 */
function enrichRecommendedRows(rows: RecommendedRow[]): RecommendedRow[] {
  const byKey = new Map<string, RecommendedUnifiedModel[]>();
  for (const entry of RECOMMENDED_MODELS) {
    const key = `${entry.provider ?? ""}\0${entry.id}`;
    const bucket = byKey.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      byKey.set(key, [entry]);
    }
  }
  return rows.map((row): RecommendedRow => {
    const key = `${row.provider ?? ""}\0${row.id}`;
    const local = byKey.get(key)?.shift();
    if (!local) {
      return row;
    }
    const enriched: RecommendedRow = { ...row };
    if (enriched.modality === undefined) {
      enriched.modality = local.modality;
    }
    if (enriched.task === undefined && local.task !== undefined) {
      enriched.task = local.task;
    }
    if (
      enriched.supported_systems === undefined &&
      local.supported_systems !== undefined
    ) {
      enriched.supported_systems = local.supported_systems;
    }
    return enriched;
  });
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
  return parseNumericOption(raw, "--limit", { integer: true, min: 1 });
}

export type RecommendedCommandFailHandler = (
  cause: unknown,
  json?: boolean
) => Promise<never>;

async function defaultFailCommand(
  cause: unknown,
  json?: boolean
): Promise<never> {
  process.exit(printCommandError(cause, json));
}

export function registerRecommendedCommand(
  models: Command,
  onError: RecommendedCommandFailHandler = defaultFailCommand
): void {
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
        try {
          if (!isCategory(opts.category)) {
            throw new Error(
              `Invalid --category '${opts.category}'. Valid values: ${VALID_CATEGORIES.join(", ")}`
            );
          }

          if (opts.system !== undefined && !isSupportedSystem(opts.system)) {
            throw new Error(
              `Invalid --system '${opts.system}'. Valid values: ${VALID_SYSTEMS.join(", ")}`
            );
          }

          const limit = parseLimit(opts.limit);

          let rows: RecommendedRow[];
          if (opts.checkServers) {
            const client = createApiClient(opts.apiUrl);
            const remote = await client.models.recommended.query({
              check_servers: true
            });
            rows = enrichRecommendedRows(remote);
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
          await onError(e, opts.json);
        }
      }
    );
}

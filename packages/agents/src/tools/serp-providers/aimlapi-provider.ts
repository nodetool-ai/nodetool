/**
 * AI/ML API Toolbox search provider.
 *
 * Runs the Toolbox `context-dev/web-search` tool through
 * `POST https://tools.aimlapi.com/v1/tools/run` with the same key as the
 * AI/ML API chat provider, and normalises its results into the common
 * SearchResult shape.
 *
 * API docs: https://docs.aimlapi.com
 */

import type { SerpProvider, SearchResult, SearchOptions } from "./index.js";

export const AIMLAPI_TOOLS_RUN_URL = "https://tools.aimlapi.com/v1/tools/run";

/** The Toolbox tool that answers a web search with ranked pages. */
export const AIMLAPI_WEB_SEARCH_TOOL = "context-dev/web-search";

/**
 * Spending cap sent with every run. The tool is priced by its result (one
 * credit per 10 results), so the Toolbox refuses a run without a cap; this
 * covers the 100-result maximum with room to spare.
 */
export const AIMLAPI_SEARCH_MAX_COST_USD = 0.05;

interface ToolboxRunResponse {
  status?: string;
  is_error?: boolean;
  output?: {
    results?: Array<{
      url?: string;
      title?: string;
      description?: string;
    }>;
  };
  error?: { message?: string } | string;
}

function errorMessage(body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (error !== null && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return null;
}

export class AimlapiSearchProvider implements SerpProvider {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(apiKey: string, fetchFn: typeof fetch = fetch) {
    this.apiKey = apiKey;
    this.fetchFn = fetchFn;
  }

  async searchRaw(query: string, options?: SearchOptions): Promise<unknown> {
    const numResults = Math.min(Math.max(options?.numResults ?? 10, 1), 100);
    const input: Record<string, unknown> = { query, numResults };
    if (options?.location && /^[a-z]{2}$/i.test(options.location)) {
      input.country = options.location.toLowerCase();
    }

    let res: Response;
    try {
      res = await this.fetchFn(AIMLAPI_TOOLS_RUN_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify({
          tool: AIMLAPI_WEB_SEARCH_TOOL,
          input,
          max_cost_usd: AIMLAPI_SEARCH_MAX_COST_USD
        }),
        // The key belongs to tools.aimlapi.com only: never follow a redirect.
        redirect: "error"
      });
    } catch (e: unknown) {
      throw new Error(
        `AI/ML API search request failed: ${(e as Error).message}`
      );
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const detail = errorMessage(body);
      throw new Error(
        `AI/ML API search request failed (${res.status})` +
          (detail ? `: ${detail}` : "")
      );
    }
    const run = body as ToolboxRunResponse | null;
    if (!run || run.is_error === true || run.status === "failed") {
      throw new Error(
        `AI/ML API search failed: ${errorMessage(run) ?? "no result"}`
      );
    }
    return run;
  }

  async search(
    query: string,
    options?: SearchOptions
  ): Promise<SearchResult[]> {
    const run = (await this.searchRaw(query, options)) as ToolboxRunResponse;
    const rows = run.output?.results ?? [];
    return rows.map((r, i) => ({
      title: String(r.title ?? ""),
      url: String(r.url ?? ""),
      snippet: String(r.description ?? ""),
      position: i + 1
    }));
  }
}

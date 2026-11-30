/**
 * The DataForSEO backends behind the routed `web_search` capability — its
 * web, news, and image search types.
 *
 * These are not tools. `capabilities/web.ts` picks the first configured backend
 * and calls the functions below; the model never sees a `dataforseo_*` name,
 * because choosing a search provider is the host's job, not the model's.
 */

import type { ProcessingContext } from "@nodetool-ai/runtime";
import { readCredentialEnv } from "@nodetool-ai/runtime";
// Registers the DataForSEO keys as user credentials, which the gate reads.
import "./serp-providers/index.js";
import { isObjectLike, isString } from "../utils/type-guards.js";

const API_BASE = "https://api.dataforseo.com";
const DEFAULT_LOCATION_CODE = 2840; // United States
const DEFAULT_LANGUAGE_CODE = "en";

async function getDataForSEOCredentials(
  context: ProcessingContext
): Promise<{ login: string; password: string }> {
  const login =
    (await context.getSecret("DATA_FOR_SEO_LOGIN")) ??
    readCredentialEnv("DATA_FOR_SEO_LOGIN");
  const password =
    (await context.getSecret("DATA_FOR_SEO_PASSWORD")) ??
    readCredentialEnv("DATA_FOR_SEO_PASSWORD");

  if (!login || !password) {
    throw new Error(
      "DataForSEO credentials (DATA_FOR_SEO_LOGIN, DATA_FOR_SEO_PASSWORD) not found."
    );
  }
  return { login, password };
}

/**
 * Whether the DataForSEO backend is usable: both credentials are present in
 * the secret store or the environment. Configuration is decided here, before
 * any call — never by sniffing an error message afterwards.
 */
export async function dataForSeoConfigured(
  context: ProcessingContext
): Promise<boolean> {
  try {
    await getDataForSEOCredentials(context);
    return true;
  } catch {
    return false;
  }
}

function makeAuthHeader(login: string, password: string): string {
  const encoded = Buffer.from(`${login}:${password}`).toString("base64");
  return `Basic ${encoded}`;
}

/** Strip base64-encoded images from result objects to keep payloads small. */
function removeBase64Images(data: unknown): unknown {
  if (Array.isArray(data)) {
    return data.map(removeBase64Images);
  }
  if (isObjectLike(data)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
      if (isString(v) && v.startsWith("data:image/")) continue;
      out[k] = removeBase64Images(v);
    }
    return out;
  }
  return data;
}

interface DataForSEOResponse {
  status_code?: number;
  status_message?: string;
  tasks?: Array<{
    result?: Array<{
      items?: Array<Record<string, unknown>>;
    }>;
  }>;
}

async function dataForSEORequest(
  endpoint: string,
  payload: Record<string, unknown>[],
  auth: string
): Promise<DataForSEOResponse | { error: string; details?: unknown }> {
  const url = `${API_BASE}${endpoint}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      let details: unknown;
      try {
        details = await res.json();
      } catch {
        details = await res.text();
      }
      return {
        error: `HTTP error occurred: ${res.status} - ${res.statusText}`,
        details
      };
    }
    return (await res.json()) as DataForSEOResponse;
  } catch (e: unknown) {
    return {
      error: `DataForSEO request failed: ${e instanceof Error ? e.message : String(e)}`
    };
  }
}

function extractItems(
  result: DataForSEOResponse | { error: string }
): Array<Record<string, unknown>> | { error: string; details?: unknown } {
  if ("error" in result) return result;

  if (result.status_code !== 20000 || result.status_message !== "Ok.") {
    return {
      error: `DataForSEO API Error: ${result.status_code} - ${result.status_message}`,
      details: result
    };
  }

  const taskResult = result.tasks?.[0]?.result;
  if (taskResult && Array.isArray(taskResult) && taskResult.length > 0) {
    return taskResult[0].items ?? [];
  }
  return [];
}

/** What every DataForSEO backend answers with. */
interface DataForSEOResult {
  success?: boolean;
  results?: unknown;
  error?: string;
  details?: unknown;
}

/** Google organic results for a keyword. */
export async function dataForSeoSearch(
  context: ProcessingContext,
  params: { keyword?: unknown; num_results?: unknown }
): Promise<DataForSEOResult> {
  const keyword = params.keyword as string | undefined;
  if (!keyword) return { error: "keyword is required" };
  const numResults = (params.num_results as number) ?? 10;

  let creds: { login: string; password: string };
  try {
    creds = await getDataForSEOCredentials(context);
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const auth = makeAuthHeader(creds.login, creds.password);

  const payload = [
    {
      keyword,
      location_code: DEFAULT_LOCATION_CODE,
      language_code: DEFAULT_LANGUAGE_CODE,
      device: "desktop",
      os: "windows",
      depth: numResults
    }
  ];

  const result = await dataForSEORequest(
    "/v3/serp/google/organic/live/advanced",
    payload,
    auth
  );
  const items = extractItems(result);
  if (!Array.isArray(items)) return items;

  const organicResults = items
    .filter((item) => item.type === "organic")
    .map((item) => ({
      title: item.title ?? null,
      url: item.url ?? null,
      snippet: item.description ?? null,
      position: item.rank_absolute ?? null,
      type: "organic"
    }));

  return { success: true, results: removeBase64Images(organicResults) };
}

/** Google News articles for a keyword. */
export async function dataForSeoNews(
  context: ProcessingContext,
  params: { keyword?: unknown; num_results?: unknown }
): Promise<DataForSEOResult> {
  const keyword = params.keyword as string | undefined;
  if (!keyword) return { error: "keyword is required" };
  const numResults = (params.num_results as number) ?? 10;

  let creds: { login: string; password: string };
  try {
    creds = await getDataForSEOCredentials(context);
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const auth = makeAuthHeader(creds.login, creds.password);

  const payload = [
    {
      keyword,
      location_code: DEFAULT_LOCATION_CODE,
      language_code: DEFAULT_LANGUAGE_CODE,
      sort_by: "relevance",
      depth: numResults
    }
  ];

  const result = await dataForSEORequest(
    "/v3/serp/google/news/live/advanced",
    payload,
    auth
  );
  const items = extractItems(result);
  if (!Array.isArray(items)) return items;

  const newsResults = items
    .filter((item) => item.type === "news_search" || item.type === "top_stories")
    .map((item) => {
      const timestamp = item.timestamp as string | undefined;
      const publishedAt = timestamp ? timestamp.split(" ")[0] : null;
      return {
        title: item.title ?? null,
        url: item.url ?? null,
        source: item.source ?? null,
        published_at: publishedAt,
        snippet: item.description ?? null,
        type: "news"
      };
    });

  return { success: true, results: removeBase64Images(newsResults) };
}

/** Google Images results for a keyword, or a reverse search for an image URL. */
export async function dataForSeoImages(
  context: ProcessingContext,
  params: { keyword?: unknown; image_url?: unknown; num_results?: unknown }
): Promise<DataForSEOResult> {
  const keyword = params.keyword as string | undefined;
  const imageUrl = params.image_url as string | undefined;
  const numResults = (params.num_results as number) ?? 20;

  if (!keyword && !imageUrl) {
    return {
      error: "One of 'keyword' or 'image_url' is required for image search."
    };
  }

  let creds: { login: string; password: string };
  try {
    creds = await getDataForSEOCredentials(context);
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  const auth = makeAuthHeader(creds.login, creds.password);

  const payloadDict: Record<string, unknown> = {
    location_code: DEFAULT_LOCATION_CODE,
    language_code: DEFAULT_LANGUAGE_CODE,
    depth: numResults
  };
  if (keyword) payloadDict.keyword = keyword;
  if (imageUrl) payloadDict.image_url = imageUrl;

  const result = await dataForSEORequest(
    "/v3/serp/google/images/live/advanced",
    [payloadDict],
    auth
  );
  const items = extractItems(result);
  if (!Array.isArray(items)) return items;

  const imageResults: Array<Record<string, unknown>> = [];
  for (const item of items) {
    if (item.type === "images_search") {
      imageResults.push({
        title: item.title ?? null,
        image_url: item.image_url ?? null,
        source_url: item.source_url ?? null,
        alt_text: item.alt ?? null,
        type: "image"
      });
    } else if (item.type === "carousel" && Array.isArray(item.items)) {
      for (const ci of item.items as Array<Record<string, unknown>>) {
        if (ci.type === "carousel_element" && ci.image_url) {
          imageResults.push({
            title: ci.title ?? null,
            image_url: ci.image_url ?? null,
            source_url: ci.url ?? null,
            alt_text: ci.title ?? null,
            type: "image_carousel_element"
          });
        }
      }
    }
  }

  return { success: true, results: removeBase64Images(imageResults) };
}

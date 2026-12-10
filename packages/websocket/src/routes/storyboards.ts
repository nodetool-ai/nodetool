/**
 * Storyboard zip download — `GET /api/storyboards/:id/export-zip`.
 *
 * The web app reads and writes boards over `/trpc/storyboards.*`; this is the
 * one non-tRPC door, because the response is a binary archive rather than
 * JSON. It packs the board as Markdown plus its stills and clips
 * (`lib/storyboard-export.ts`).
 */

import type { FastifyPluginAsync } from "fastify";
import { Storyboard } from "@nodetool-ai/models";
import type { Shot } from "@nodetool-ai/protocol";
import { bridge, streamedResponse } from "../lib/bridge.js";
import { getUserId, type HttpApiOptions } from "../http-api.js";
import { readPackageAssets } from "@nodetool-ai/app-export";
import { resolveExportSource } from "../lib/asset-export.js";
import {
  writeStoryboardZip,
  type StoryboardExportInput
} from "../lib/storyboard-export.js";
import { streamZip, type ExportSource } from "@nodetool-ai/project-services/zip-stream";
import { readMissingPackageMedia } from "@nodetool-ai/config";

interface RouteOptions {
  apiOptions: HttpApiOptions;
}

/**
 * Bytes or a local file for one shot's media ref.
 *
 * `resolveExportSource` covers the stored forms (`asset://`,
 * `/api/storage/`, and a remote URL through `safeFetch`). A shot generated in
 * the browser can also carry its still inline as a `data:` URI, which needs no
 * fetch at all — decode it here rather than teaching the shared resolver about
 * a form only this surface sees.
 */
export async function resolveShotMedia(
  ref: string,
  userId: string,
  packageAssetsRoots: readonly string[]
): Promise<ExportSource | null> {
  // An installed example board keeps its shipped stills as `package://`
  // files, read from the same roots the package asset route serves.
  if (ref.startsWith("package://")) {
    const local = readPackageAssets([ref], packageAssetsRoots)[0]?.bytes;
    if (local) return local;
    const [media] = await readMissingPackageMedia([ref], new Set(), packageAssetsRoots);
    return media?.bytes ?? null;
  }
  if (ref.startsWith("data:")) {
    const comma = ref.indexOf(",");
    if (comma < 0) return null;
    const meta = ref.slice(0, comma);
    const payload = ref.slice(comma + 1);
    try {
      return meta.endsWith(";base64")
        ? new Uint8Array(Buffer.from(payload, "base64"))
        : new Uint8Array(Buffer.from(decodeURIComponent(payload), "utf8"));
    } catch {
      // A malformed data URI is unresolvable media, reported as missing.
      return null;
    }
  }
  return resolveExportSource(ref, userId);
}

/**
 * The board as a streamed zip, or a 404 when the user has no such board. The
 * test UI server answers the same route with this, so journeys and studies
 * download what the real server sends.
 */
export async function storyboardZipResponse(
  id: string,
  userId: string,
  packageAssetsRoots: readonly string[] = []
): Promise<Response> {
  const board = await Storyboard.findById(id);
  // Boards are per-user, like sketches and timelines: another owner's
  // board is an absence, not a refusal.
  if (!board || board.user_id !== userId) {
    return new Response(JSON.stringify({ detail: "Storyboard not found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  }
  const doc = board.toDocument();
  const screenplay = doc.screenplay;
  // The store keeps the shots in both places; a board written by an older
  // path can carry them only on the screenplay.
  const shots = (
    doc.shots.length > 0 ? doc.shots : (screenplay?.shots ?? [])
  ) as Shot[];
  const input: StoryboardExportInput = {
    name: board.name,
    shots,
    title: screenplay?.title || board.name,
    brief: doc.brief,
    style: doc.style,
    aspectRatio: doc.aspectRatio
  };
  if (screenplay?.logline) input.logline = screenplay.logline;
  if (screenplay?.narration) input.narration = screenplay.narration;
  if (screenplay?.music_prompt) input.musicPrompt = screenplay.music_prompt;

  // The archive streams as it is written; a clip read from a local file
  // never sits in memory whole.
  const body = streamZip(async (writer) => {
    await writeStoryboardZip(
      {
        board: input,
        fetchAssetSource: (ref) =>
          resolveShotMedia(ref, userId, packageAssetsRoots)
      },
      writer
    );
  });
  const safe =
    (board.name || screenplay?.title || "storyboard").replace(
      /[^A-Za-z0-9._-]+/g,
      "_"
    ) || "storyboard";
  return streamedResponse(body, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${safe}.zip"`,
      "cache-control": "no-store"
    }
  });
}

const storyboardsRoutes: FastifyPluginAsync<RouteOptions> = async (
  app,
  opts
) => {
  const { apiOptions } = opts;

  app.get("/api/storyboards/:id/export-zip", async (req, reply) => {
    const { id } = req.params as { id: string };
    await bridge(req, reply, async (request) => {
      const userId = getUserId(request, apiOptions.userIdHeader ?? "x-user-id");
      return storyboardZipResponse(
        id,
        userId,
        apiOptions.packageAssetsRoots ?? []
      );
    });
    // A streamed body is still being sent when bridge returns.
    return reply;
  });
};

export default storyboardsRoutes;

/**
 * The unauthenticated reads behind a storyboard's review link.
 *
 *   GET /api/shared-storyboards/:token                        → PublicSharedStoryboard
 *   GET /api/shared-storyboards/:token/shots/:shotId/still    → image bytes
 *   GET /api/shared-storyboards/:token/shots/:shotId/clip     → video bytes
 *
 * The prefix sits outside `/api/storyboards` for the same reason the workflow
 * link sits outside `/api/workflows`: it is the allowlist entry
 * (`isPublicSharedStoryboardRequest`), and a public route under the owner's
 * library would be one `startsWith` away from exempting the rest. The token in
 * the path is the credential. Media is named by shot and slot, never by asset
 * id, so the token reaches the board's current pictures and nothing else of
 * the owner's.
 */

import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { TRPCError } from "@trpc/server";
import { publicSharedStoryboard } from "@nodetool-ai/protocol/api-schemas/document-sharing.js";
import { isLocalFileSource } from "@nodetool-ai/project-services/zip-stream";
import { sniffMedia } from "@nodetool-ai/runtime";
import { z } from "zod";

import {
  getPublicSharedStoryboard,
  loadPublicShareStoryboard,
  publicShotMediaRef,
  type PublicShotSlot
} from "../lib/public-storyboard-share.js";
import { parseRangeHeader } from "../storage-api.js";
import { resolveShotMedia } from "./storyboards.js";
import { signedShotMedia } from "../lib/shot-media-redirect.js";

interface RouteOptions {
  packageAssetsRoots?: readonly string[];
}

const { $schema: _dialect, ...publicSharedStoryboardJsonSchema } =
  z.toJSONSchema(publicSharedStoryboard, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any"
  });

const notFoundSchema = {
  type: "object",
  additionalProperties: false,
  required: ["detail"],
  properties: { detail: { type: "string" } }
} as const;

const sharedStoryboardSchema = {
  params: {
    type: "object",
    additionalProperties: false,
    required: ["token"],
    properties: { token: { type: "string", minLength: 1 } }
  },
  response: { 200: publicSharedStoryboardJsonSchema, 404: notFoundSchema }
} as const;

const sharedShotMediaSchema = {
  params: {
    type: "object",
    additionalProperties: false,
    required: ["token", "shotId", "slot"],
    properties: {
      token: { type: "string", minLength: 1 },
      shotId: { type: "string", minLength: 1 },
      slot: { type: "string", enum: ["still", "clip"] }
    }
  }
} as const;

/** Enough of a file to recognise every container the sniffer knows. */
const SNIFF_BYTES = 4096;

/**
 * The types a slot may answer with. The bytes are the owner's, served on the
 * app's origin to anyone, so a still is a raster image and a clip is a video.
 * SVG and anything unrecognised are refused: they can carry script.
 */
const SLOT_TYPES: Record<PublicShotSlot, RegExp> = {
  still: /^image\/(png|jpeg|webp|gif|avif)$/,
  clip: /^video\//
};

function sendUnavailable(reply: FastifyReply): void {
  reply
    .header("cache-control", "no-store")
    .code(404)
    .send({ detail: "This storyboard is not available" });
}

async function readHead(path: string): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const buffer = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await file.read(buffer, 0, SNIFF_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

const publicSharedStoryboardRoutes: FastifyPluginAsync<RouteOptions> = async (
  app,
  opts
) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof TRPCError && error.code === "NOT_FOUND") {
      sendUnavailable(reply);
      return;
    }
    reply.send(error);
  });

  app.get<{ Params: { token: string } }>(
    "/api/shared-storyboards/:token",
    { schema: sharedStoryboardSchema },
    async (req, reply) => {
      const board = await getPublicSharedStoryboard(req.params.token);
      reply.header("cache-control", "no-store").send(board);
    }
  );

  app.get<{ Params: { token: string; shotId: string; slot: PublicShotSlot } }>(
    "/api/shared-storyboards/:token/shots/:shotId/:slot",
    { schema: sharedShotMediaSchema },
    async (req, reply) => {
      const { token, shotId, slot } = req.params;
      const board = await loadPublicShareStoryboard(token);
      const ref = publicShotMediaRef(board, shotId, slot);
      // On an object store the viewer's browser reads the clip from the
      // store, through a short-lived signed URL, and range requests never
      // reach this process. The first bytes still decide the type, so the
      // slot check below applies as it does to a served clip.
      const signed = ref
        ? await signedShotMedia(ref, board.user_id, SNIFF_BYTES)
        : null;
      if (signed) {
        const mime = sniffMedia(signed.head)?.mime;
        if (!mime || !SLOT_TYPES[slot].test(mime)) {
          sendUnavailable(reply);
          return reply;
        }
        reply
          .header("x-content-type-options", "nosniff")
          // Shorter than the URL's life, so a revoked link stops soon after.
          .header("cache-control", "private, max-age=60")
          .redirect(signed.url, 302);
        return reply;
      }
      // The owner's id reads the bytes: the board is theirs, and the ref was
      // taken from it above, not from the request.
      const source = ref
        ? await resolveShotMedia(
            ref,
            board.user_id,
            opts.packageAssetsRoots ?? []
          )
        : null;
      if (!source) {
        sendUnavailable(reply);
        return reply;
      }
      const local = isLocalFileSource(source) ? source : null;
      const head = local
        ? await readHead(local.path)
        : (source as Uint8Array).subarray(0, SNIFF_BYTES);
      const mime = sniffMedia(head)?.mime;
      if (!mime || !SLOT_TYPES[slot].test(mime)) {
        sendUnavailable(reply);
        return reply;
      }
      const size = local ? local.size : (source as Uint8Array).byteLength;
      reply
        .header("content-type", mime)
        .header("x-content-type-options", "nosniff")
        .header("accept-ranges", "bytes")
        // Short, so a revoked link stops showing pictures soon after.
        .header("cache-control", "private, max-age=60");

      const rangeHeader = req.headers.range;
      const range = rangeHeader ? parseRangeHeader(rangeHeader, size) : null;
      if (range === "unsatisfiable") {
        reply.header("content-range", `bytes */${size}`).code(416).send();
        return reply;
      }
      const start = range ? range.start : 0;
      const end = range ? range.end : size - 1;
      if (range) {
        reply
          .code(206)
          .header("content-range", `bytes ${start}-${end}/${size}`);
      }
      reply.header("content-length", String(end - start + 1));
      reply.send(
        local
          ? createReadStream(local.path, { start, end })
          : Buffer.from((source as Uint8Array).subarray(start, end + 1))
      );
      return reply;
    }
  );
};

export default publicSharedStoryboardRoutes;

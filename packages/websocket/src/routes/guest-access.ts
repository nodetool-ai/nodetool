/**
 * Guest sign-in, for people who hold a guest link and no account.
 *
 *   GET    /api/guest/links/:link  → GuestLinkOutput, the document it opens
 *   POST   /api/guest/session      → GuestSessionOutput, join with a name
 *   DELETE /api/guest/session      → 204, forget the media cookie
 *
 * All three are auth-exempt (`isPublicGuestRequest`): the signed link is the
 * credential. They work the same in Local, SSO and Supabase mode, because the
 * session is this server's own and no identity provider takes part.
 */

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { GuestSessionTokenProvider } from "@nodetool-ai/auth";
import {
  guestSessionInput,
  type GuestLinkOutput
} from "@nodetool-ai/protocol/api-schemas/document-sharing.js";

import { guestMediaCookie } from "../lib/guest-access.js";
import {
  GUEST_SESSION_TTL_SECONDS,
  GuestAccessError,
  describeGuestLink,
  joinAsGuest
} from "../lib/guest-session-service.js";

export interface GuestAccessRouteOptions {
  provider: GuestSessionTokenProvider;
}

/** Joining writes a row, so it is held well below the server-wide limit. */
const JOIN_RATE_LIMIT = { max: 20, timeWindow: 60_000 };

const isHttps = (req: FastifyRequest): boolean => req.protocol === "https";

/** The server hands over raw bytes; a plain Fastify instance a parsed object. */
function jsonBody(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body;
  try {
    return JSON.parse(body.toString("utf-8"));
  } catch {
    return undefined;
  }
}

const guestAccessRoutes: FastifyPluginAsync<GuestAccessRouteOptions> = async (
  app,
  { provider }
) => {
  app.setErrorHandler((error, _req, reply: FastifyReply) => {
    reply.header("cache-control", "no-store");
    if (error instanceof GuestAccessError) {
      return reply.code(error.status).send({ error: error.code });
    }
    return reply.send(error);
  });

  app.get<{ Params: { link: string } }>(
    "/api/guest/links/:link",
    async (req, reply) => {
      const output: GuestLinkOutput = {
        document: await describeGuestLink(req.params.link)
      };
      return reply.header("cache-control", "no-store").send(output);
    }
  );

  app.post(
    "/api/guest/session",
    { config: { rateLimit: JOIN_RATE_LIMIT } },
    async (req, reply) => {
      const input = guestSessionInput.safeParse(jsonBody(req.body));
      if (!input.success) throw new GuestAccessError("invalid_request");
      const session = await joinAsGuest(
        input.data,
        provider.extractTokenFromHeaders(req.headers as Record<string, string>),
        provider
      );
      return reply
        .header("cache-control", "no-store")
        .header(
          "set-cookie",
          guestMediaCookie(session.token, GUEST_SESSION_TTL_SECONDS, isHttps(req))
        )
        .send(session);
    }
  );

  app.delete("/api/guest/session", async (req, reply) =>
    reply
      .header("cache-control", "no-store")
      .header("set-cookie", guestMediaCookie("", 0, isHttps(req)))
      .code(204)
      .send()
  );
};

export default guestAccessRoutes;

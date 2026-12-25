/**
 * Guest sign-in on the real server in Local mode, with the loopback trust
 * bypass ON. That is the setting in which a guest could become the owner: a
 * guest who comes through a tunnel or a proxy arrives from loopback.
 *
 * Boots `startServer` and walks every route the live Fastify instance
 * registered, collected from `onRoute` (the method of
 * `app-session-route-walk.test.ts`). A `preParsing` probe records the
 * identity the auth chain resolved, so no walked handler runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance, RouteOptions } from "fastify";
import WebSocket from "ws";
import { mintGuestSessionToken } from "@nodetool-ai/auth";
import { getUserAccount, updateUserAccount } from "@nodetool-ai/models";

import { guestSessionSigningKey } from "../src/lib/guest-links.js";
import { resetUserDirectoryCache } from "../src/lib/user-directory.js";
import {
  packWebSocketMessage,
  unpackWebSocketMessage
} from "../src/messagepack.js";

const PROBE_HEADER = "x-guest-route-walk";
const PROBE_STATUS = 299;

const walk = vi.hoisted(() => ({
  routes: [] as Array<{ method: string; url: string }>,
  seen: new Map<string, { userId: string | null; authKind: string | null }>()
}));

vi.mock("fastify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fastify")>();
  const create = actual.default as unknown as (
    ...args: unknown[]
  ) => FastifyInstance;
  const wrapped = (...args: unknown[]): FastifyInstance => {
    const instance = create(...args);
    instance.addHook("onRoute", (route: RouteOptions) => {
      for (const method of [route.method].flat()) {
        walk.routes.push({ method: String(method), url: route.url });
      }
    });
    instance.addHook("preParsing", async (request, reply) => {
      const probe = request.headers[PROBE_HEADER];
      if (typeof probe !== "string") return;
      walk.seen.set(probe, {
        userId: request.userId ?? null,
        authKind: request.authKind ?? null
      });
      reply.code(PROBE_STATUS).send({ probe });
      return reply;
    });
    return instance;
  };
  return { ...actual, default: Object.assign(wrapped, actual.default) };
});

const ENV = {
  NODETOOL_ENV: "production",
  PORT: "0",
  HOST: "127.0.0.1",
  NODETOOL_TRUST_LOCALHOST: "true",
  NODETOOL_RATE_LIMIT_DISABLED: "1",
  NODETOOL_DAEMON: "0"
} as const;
const savedEnv = new Map(
  [...Object.keys(ENV), "DB_PATH"].map((key) => [key, process.env[key]])
);

let app: FastifyInstance;
let port: number;
let board: { id: string };
let guestLink: string;
let guest: { token: string; user: { id: string; name: string } };

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Call one tRPC procedure. No credential means the trusted local owner. */
async function rpc(
  type: "query" | "mutation",
  path: string,
  input: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any; message?: string }> {
  const response =
    type === "query"
      ? await app.inject({
          method: "GET",
          url: `/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input ?? {}))}`,
          headers
        })
      : await app.inject({
          method: "POST",
          url: `/trpc/${path}`,
          headers: { "content-type": "application/json", ...headers },
          payload: JSON.stringify(input ?? {})
        });
  const body = response.json();
  return {
    status: response.statusCode,
    data: body.result?.data,
    message: body.error?.message
  };
}

const join_ = (body: unknown, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/api/guest/session",
    headers: { "content-type": "application/json", ...headers },
    payload: JSON.stringify(body)
  });

let probeCounter = 0;
async function probe(
  method: string,
  path: string,
  headers: Record<string, string> = {}
) {
  const id = `probe-${++probeCounter}`;
  const response = await app.inject({
    method: method as "GET",
    url: path,
    headers: { ...headers, [PROBE_HEADER]: id }
  });
  return { reached: walk.seen.get(id) ?? null, status: response.statusCode };
}

const concretePath = (url: string): string =>
  url
    .replace(/:[A-Za-z0-9_]+\([^)]*\)/g, "1")
    .replace(/:[A-Za-z0-9_]+/g, "walk-param")
    .replace(/\*/g, "walk-rest");

beforeAll(async () => {
  Object.assign(process.env, ENV);
  process.env["DB_PATH"] = join(
    mkdtempSync(join(tmpdir(), "nodetool-guest-walk-")),
    "nodetool.sqlite3"
  );
  const { startServer } = await import("../src/server.js");
  app = await startServer({
    packSource: {
      register: () => undefined,
      setEnabled: () => undefined,
      unavailableReason: () => undefined,
      registerProviders: () => undefined
    }
  });
  port = (app.server.address() as AddressInfo).port;

  const created = await rpc("mutation", "storyboards.create", {
    name: "Trailer",
    projectId: "default"
  });
  expect(created.status).toBe(200);
  board = created.data;
  const link = await rpc("mutation", "documentSharing.createGuestLink", {
    type: "storyboard",
    id: board.id,
    role: "editor"
  });
  expect(link.status).toBe(200);
  guestLink = link.data.guest_token;
  const joined = await join_({ link: guestLink, name: "Ana" });
  expect(joined.statusCode).toBe(200);
  guest = joined.json();
}, 240_000);

afterAll(async () => {
  await app?.close();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("a guest session on a trusted local server", () => {
  it("reaches only the guest surfaces, and never as the owner", async () => {
    const routes = [
      ...new Map(
        walk.routes.map((r) => [`${r.method} ${r.url}`, r])
      ).values()
    ].filter((r) => r.method !== "OPTIONS");
    expect(routes.length).toBeGreaterThan(50);

    const opened = new Set<string>();
    const asSomeoneElse: string[] = [];
    let refused = 0;
    for (const route of routes) {
      const { reached, status } = await probe(
        route.method,
        concretePath(route.url),
        bearer(guest.token)
      );
      if (!reached) {
        expect({ route, status }).toEqual({ route, status: 403 });
        refused += 1;
      } else if (reached.userId === guest.user.id) {
        expect(reached.authKind).toBe("guest");
        opened.add(`${route.method} ${route.url}`);
      } else if (reached.userId !== null) {
        asSomeoneElse.push(`${route.method} ${route.url} as ${reached.userId}`);
      }
    }
    expect(asSomeoneElse).toEqual([]);
    expect(refused).toBeGreaterThan(50);
    expect(
      [...opened].filter((route) => !/ \/trpc\//.test(route)).sort()
    ).toEqual(["GET /api/storage/*", "GET /ws", "HEAD /api/storage/*"]);
  });

  it("is refused as itself when the token is bad, not treated as the owner", async () => {
    const key = await guestSessionSigningKey();
    const expired = mintGuestSessionToken(key, guest.user.id, -60).token;
    const forged = mintGuestSessionToken("other", guest.user.id, 60).token;
    for (const token of [expired, forged, "ntg_rubbish"]) {
      const { reached, status } = await probe(
        "GET",
        "/trpc/storyboards.get",
        bearer(token)
      );
      expect({ reached, status }).toEqual({ reached: null, status: 401 });
    }
    // The control: the same request without a token is the local owner.
    expect((await probe("GET", "/trpc/storyboards.get")).reached).toEqual({
      userId: "1",
      authKind: "local"
    });
  });

  it("opens and saves the shared document, and nothing else", async () => {
    const as = bearer(guest.token);
    const read = await rpc("query", "storyboards.get", { id: board.id }, as);
    expect(read.data.name).toBe("Trailer");
    const saved = await rpc(
      "mutation",
      "storyboards.update",
      { id: board.id, name: "Recut" },
      as
    );
    expect(saved.data.name).toBe("Recut");

    const other = await rpc("mutation", "storyboards.create", {
      name: "Private",
      projectId: "default"
    });
    expect(
      (await rpc("query", "storyboards.get", { id: other.data.id }, as)).status
    ).toBe(404);

    for (const [type, path] of [
      ["query", "settings.list"],
      ["query", "storyboards.list"],
      ["mutation", "storyboards.create"],
      ["mutation", "storyboards.delete"],
      ["mutation", "documentSharing.accept"],
      ["mutation", "documentSharing.createGuestLink"],
      ["query", "threads.list"]
    ] as const) {
      const { status, message } = await rpc(type, path, { id: board.id }, as);
      expect({ path, status, message }).toEqual({
        path,
        status: 403,
        message: "A guest cannot do this."
      });
    }
  });

  it("cannot smuggle a refused procedure into a batch", async () => {
    const input = encodeURIComponent(
      JSON.stringify({ 0: { id: board.id }, 1: {} })
    );
    const response = await app.inject({
      method: "GET",
      url: `/trpc/storyboards.get,settings.list?batch=1&input=${input}`,
      headers: bearer(guest.token)
    });
    const [allowed, denied] = response.json();
    expect(allowed.result.data.id).toBe(board.id);
    expect(denied.error.message).toBe("A guest cannot do this.");
  });

  it("gets change notices over the socket and runs no command", async () => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws?api_key=${encodeURIComponent(guest.token)}`
    );
    const frames: Array<Record<string, any>> = [];
    socket.on("message", (raw) => {
      frames.push(unpackWebSocketMessage(Buffer.from(raw as ArrayBuffer)));
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    try {
      for (const command of ["run_job", "chat_message", "get_assets", "get_status"]) {
        socket.send(packWebSocketMessage({ command, data: {} }));
      }
      await vi.waitFor(() => {
        const errors = frames.filter((f) => f.error);
        expect(errors).toHaveLength(4);
      });
      for (const frame of frames.filter((f) => f.error)) {
        expect([
          "This command is not available to a guest",
          "invalid_command"
        ]).toContain(frame.error);
      }
      expect(
        frames.some((f) => f.error === "This command is not available to a guest")
      ).toBe(true);
      expect(frames.some((f) => f.type === "sdk_execution_target")).toBe(false);

      await rpc("mutation", "storyboards.update", {
        id: board.id,
        name: "Owner cut"
      });
      await vi.waitFor(() => {
        expect(
          frames.some(
            (f) =>
              f.type === "resource_change" && f.resource?.id === board.id
          )
        ).toBe(true);
      }, 5_000);
    } finally {
      socket.close();
    }
  });

  it("keeps one identity when the guest opens the link again", async () => {
    const again = await join_({ link: guestLink }, bearer(guest.token));
    expect(again.statusCode).toBe(200);
    expect(again.json().user).toEqual(guest.user);
    expect(again.headers["set-cookie"]).toContain("HttpOnly");
  });

  it("loses access when the owner removes the guest", async () => {
    const leaver = (await join_({ link: guestLink, name: "Ben" })).json();
    const as = bearer(leaver.token);
    expect(
      (await rpc("query", "storyboards.get", { id: board.id }, as)).status
    ).toBe(200);
    await rpc("mutation", "documentSharing.removeCollaborator", {
      type: "storyboard",
      id: board.id,
      user_id: leaver.user.id
    });
    expect(
      (await rpc("query", "storyboards.get", { id: board.id }, as)).status
    ).toBe(404);
    const back = await join_({ link: guestLink }, as);
    expect(back.statusCode).toBe(403);
    expect(back.json()).toEqual({ error: "guest_access_removed" });
  });

  it("is shut out when an admin disables the guest", async () => {
    const disabled = (await join_({ link: guestLink, name: "Cem" })).json();
    expect(await getUserAccount(disabled.user.id)).toMatchObject({
      authSource: "guest",
      displayName: "Cem",
      role: "member"
    });
    await updateUserAccount(disabled.user.id, { status: "disabled" });
    resetUserDirectoryCache();
    const { reached, status } = await probe(
      "GET",
      "/trpc/storyboards.get",
      bearer(disabled.token)
    );
    expect({ reached, status }).toEqual({ reached: null, status: 403 });
    expect((await join_({ link: guestLink }, bearer(disabled.token))).statusCode).toBe(403);
  });
});

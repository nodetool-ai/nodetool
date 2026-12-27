/**
 * Guest sign-in on a server that enforces sign-in, run once per identity
 * provider. `server.ts` reads its mode at import, so each mode needs its own
 * test file: `guest-sign-in-sso.test.ts` and `guest-sign-in-supabase.test.ts`.
 *
 * The guest goes through the real HTTP surface. The owner acts through an
 * in-process tRPC caller, because no identity provider is reachable here.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { Asset } from "@nodetool-ai/models";

import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const OWNER = "owner-of-the-board";
const SHOWN = "a".repeat(32);
const HIDDEN = "b".repeat(32);

export function describeGuestSignIn(
  mode: string,
  modeEnv: Record<string, string>
): void {
  const env: Record<string, string> = {
    PORT: "0",
    HOST: "127.0.0.1",
    NODETOOL_RATE_LIMIT_DISABLED: "1",
    NODETOOL_DAEMON: "0",
    ...modeEnv
  };
  const savedEnv = new Map(
    [...Object.keys(env), "DB_PATH", "ASSET_FOLDER"].map((key) => [
      key,
      process.env[key]
    ])
  );
  let app: FastifyInstance;
  let link: string;
  let boardId: string;

  const join_ = (body: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/api/guest/session",
      headers: { "content-type": "application/json", ...headers },
      payload: JSON.stringify(body)
    });
  const getBoard = (headers: Record<string, string> = {}) =>
    app.inject({
      method: "GET",
      url: `/trpc/storyboards.get?input=${encodeURIComponent(JSON.stringify({ id: boardId }))}`,
      headers
    });

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), `nodetool-guest-${mode}-`));
    Object.assign(process.env, env, {
      DB_PATH: join(dir, "nodetool.sqlite3"),
      ASSET_FOLDER: join(dir, "assets")
    });
    const { startServer } = await import("../src/server.js");
    app = await startServer({
      packSource: {
        register: () => undefined,
        setEnabled: () => undefined,
        unavailableReason: () => undefined,
        registerProviders: () => undefined
      }
    });

    mkdirSync(join(dir, "assets", OWNER), { recursive: true });
    for (const id of [SHOWN, HIDDEN]) {
      await new Asset({
        id,
        user_id: OWNER,
        project_id: "default",
        parent_id: OWNER,
        name: `${id}.png`,
        content_type: "image/png"
      }).save();
      writeFileSync(join(dir, "assets", OWNER, `${id}.png`), `bytes-${id}`);
    }
    const { appRouter } = await import("../src/trpc/router.js");
    const owner = createCallerFactory(appRouter)({
      userId: OWNER,
      authKind: "session",
      registry: {} as never,
      apiOptions: { metadataRoots: [], registry: {} as never } as never,
      pythonBridge: {} as never,
      getPythonBridgeReady: () => false
    } as Context);
    const board = await owner.storyboards.create({
      name: "Trailer",
      projectId: "default"
    });
    boardId = board.id;
    await owner.storyboards.update({
      id: boardId,
      document: {
        screenplay: null,
        shots: [],
        brief: "",
        style: "",
        entityIds: [SHOWN],
        aspectRatio: "16:9",
        setupStage: "done",
        genre: "",
        directorModel: null,
        imageModel: null,
        videoModel: null
      }
    });
    link = (
      await owner.documentSharing.createGuestLink({
        type: "storyboard",
        id: boardId,
        role: "viewer"
      })
    ).guest_token;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe(`guest sign-in in ${mode} mode`, () => {
    it("runs on a server that enforces sign-in", async () => {
      const config = await app.inject({ method: "GET", url: "/api/config" });
      expect(config.json().authMode).toBe(mode);
      expect((await getBoard()).statusCode).toBe(401);
    });

    it("joins with a name and reads the document as a viewer", async () => {
      const preview = await app.inject({
        method: "GET",
        url: `/api/guest/links/${link}`
      });
      expect(preview.json()).toEqual({
        document: {
          type: "storyboard",
          id: boardId,
          name: "Trailer",
          role: "viewer"
        }
      });
      const session = (await join_({ link, name: "Ana" })).json();
      expect(session.user.name).toBe("Ana");
      const as = { authorization: `Bearer ${session.token}` };
      const read = await getBoard(as);
      expect(read.statusCode).toBe(200);
      expect(read.json().result.data.name).toBe("Trailer");
      const save = await app.inject({
        method: "POST",
        url: "/trpc/storyboards.update",
        headers: { "content-type": "application/json", ...as },
        payload: JSON.stringify({ id: boardId, name: "Mine" })
      });
      expect(save.statusCode).toBe(404);
    });

    it("loads the document's media with the cookie, and only that", async () => {
      const joined = await join_({ link, name: "Ben" });
      const cookie = String(joined.headers["set-cookie"]).split(";")[0];
      const read = (path: string, headers: Record<string, string>) =>
        app.inject({ method: "GET", url: path, headers });

      const shown = `/api/storage/${OWNER}/${SHOWN}.png`;
      expect((await read(shown, {})).statusCode).toBe(401);
      const bytes = await read(shown, { cookie });
      expect(bytes.statusCode).toBe(200);
      expect(bytes.body).toBe(`bytes-${SHOWN}`);
      expect(
        (await read(`/api/storage/${OWNER}/${HIDDEN}.png`, { cookie })).statusCode
      ).not.toBe(200);
      // The cookie is no session: it opens no other route.
      expect((await getBoard({ cookie })).statusCode).toBe(401);
    });
  });
}

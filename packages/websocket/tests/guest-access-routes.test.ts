/**
 * The rules of a guest link: what admits a guest, under what name, and when
 * it stops. Real DB and models behind a plain Fastify instance.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { GuestSessionTokenProvider } from "@nodetool-ai/auth";
import {
  DocumentCollaborator,
  ModelObserver,
  initTestDb,
  recordSignIn,
  setPermissionOverrides
} from "@nodetool-ai/models";

import guestAccessRoutes from "../src/routes/guest-access.js";
import {
  guestLinkOrigin,
  guestLinkToken,
  guestSessionSigningKey
} from "../src/lib/guest-links.js";
import {
  MAX_PEOPLE_PER_GUEST_LINK,
  cleanGuestName
} from "../src/lib/guest-session-service.js";
import { isPublicGuestRequest } from "../src/lib/public-routes.js";
import { forgetPermissions } from "../src/lib/permissions.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const OWNER = "owner-1";
const createCaller = createCallerFactory(appRouter);
const caller = (userId: string) =>
  createCaller({
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);
const owner = () => caller(OWNER);

let app: FastifyInstance;

const makeBoard = () =>
  owner().storyboards.create({ name: "Trailer", projectId: "default" });
const guestLink = (id: string, role: "viewer" | "editor" = "viewer") =>
  owner().documentSharing.createGuestLink({ type: "storyboard", id, role });
const joinWith = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/guest/session", payload });

beforeEach(async () => {
  initTestDb();
  app = Fastify({ logger: false });
  await app.register(guestAccessRoutes, {
    provider: new GuestSessionTokenProvider(guestSessionSigningKey)
  });
  await app.ready();
});

afterEach(async () => {
  ModelObserver.clear();
  await app.close();
});

describe("guest links", () => {
  it("admits no guest through a link the server did not sign for guests", async () => {
    const board = await makeBoard();
    const ordinary = await owner().documentSharing.createLink({
      type: "storyboard",
      id: board.id,
      role: "viewer"
    });
    const review = await owner().documentSharing.createLink({
      type: "storyboard",
      id: board.id,
      role: "public"
    });
    const { guest_token } = await guestLink(board.id);
    for (const link of [
      ordinary.token,
      `${ordinary.token}~`,
      `${ordinary.token}~${"A".repeat(43)}`,
      `${guest_token}A`,
      // Signed, but a review link grants nothing to anyone.
      await guestLinkToken(review.token),
      await guestLinkToken("no-such-share")
    ]) {
      const response = await joinWith({ link, name: "Ana" });
      expect({ link, status: response.statusCode }).toEqual({ link, status: 404 });
      expect(response.json()).toEqual({ error: "guest_link_unavailable" });
    }
    expect(
      await DocumentCollaborator.listForDocument("storyboard", board.id)
    ).toEqual([]);
  });

  it("has no guest link for an app, whose code runs as the owner", async () => {
    await expect(
      owner().documentSharing.createGuestLink({
        type: "application" as never,
        id: "x",
        role: "viewer"
      })
    ).rejects.toThrow();
  });

  it("gives the same link again, and stops when the owner revokes it", async () => {
    const board = await makeBoard();
    const first = await guestLink(board.id);
    expect((await guestLink(board.id)).guest_token).toBe(first.guest_token);
    expect(first.guest_token).not.toContain(".");
    await owner().documentSharing.revokeLink({
      type: "storyboard",
      id: board.id,
      share_id: first.share.id
    });
    expect((await joinWith({ link: first.guest_token, name: "Ana" })).statusCode).toBe(404);
    expect(
      (await app.inject({ url: `/api/guest/links/${first.guest_token}` })).statusCode
    ).toBe(404);
  });

  it("is refused to an owner who may not share publicly", async () => {
    const board = await makeBoard();
    await setPermissionOverrides(OWNER, { share_public: false }, null);
    forgetPermissions();
    await expect(guestLink(board.id)).rejects.toThrow();
    await setPermissionOverrides(OWNER, {}, null);
    forgetPermissions();
  });

  it("refuses a stranger who makes a guest link for someone else's board", async () => {
    const board = await makeBoard();
    await expect(
      caller("stranger").documentSharing.createGuestLink({
        type: "storyboard",
        id: board.id,
        role: "editor"
      })
    ).rejects.toThrow("Document not found");
  });
});

describe("guestLinkOrigin", () => {
  it("is the public address, and null when none is usable", () => {
    const origin = (url?: string) => guestLinkOrigin({ NODETOOL_PUBLIC_URL: url });
    expect(origin("https://studio.example.com/")).toBe("https://studio.example.com");
    expect(origin("http://192.168.1.20:7777")).toBe("http://192.168.1.20:7777");
    for (const unusable of [undefined, "", "studio.example.com", "javascript:alert(1)"]) {
      expect(origin(unusable)).toBeNull();
    }
  });
});

describe("joining as a guest", () => {
  it("needs a name, and marks the person as a guest for the owner", async () => {
    const board = await makeBoard();
    const { guest_token: link } = await guestLink(board.id);
    for (const name of [undefined, "", "  \n ", "\u202e"]) {
      const response = await joinWith({ link, name });
      expect(response.json()).toEqual({ error: "guest_name_required" });
    }
    const { user } = (await joinWith({ link, name: "Ana" })).json();
    expect(user.id).toMatch(/^[0-9a-f]{32}$/);
    const { people } = await owner().documentSharing.get({
      type: "storyboard",
      id: board.id
    });
    expect(people).toMatchObject([
      { user_id: user.id, display_name: "Ana", is_guest: true }
    ]);
  });

  it("cleans the name others read", () => {
    expect(cleanGuestName("  Ana \n\t Maria ")).toBe("Ana Maria");
    expect(cleanGuestName("\u202eadmin\u0000")).toBe("admin");
    expect([...cleanGuestName("😀".repeat(100))]).toHaveLength(60);
  });

  it("stops new people at the limit, and lets a member back in", async () => {
    const board = await makeBoard();
    const { guest_token: link, share } = await guestLink(board.id);
    const member = (await joinWith({ link, name: "First" })).json();
    for (let i = 1; i < MAX_PEOPLE_PER_GUEST_LINK; i += 1) {
      await DocumentCollaborator.create({
        document_type: "storyboard",
        document_id: board.id,
        user_id: `filler-${i}`,
        role: "viewer",
        invited_by: OWNER,
        share_id: share.id
      });
    }
    const late = await joinWith({ link, name: "Late" });
    expect(late.statusCode).toBe(429);
    expect(late.json()).toEqual({ error: "guest_limit_reached" });
    const back = await app.inject({
      method: "POST",
      url: "/api/guest/session",
      headers: { authorization: `Bearer ${member.token}` },
      payload: { link }
    });
    expect(back.json().user.id).toBe(member.user.id);
  });

  it("holds the limit for joins at the same time and for guests of another link", async () => {
    const board = await makeBoard();
    const { guest_token: link, share } = await guestLink(board.id);
    for (let i = 2; i < MAX_PEOPLE_PER_GUEST_LINK; i += 1) {
      await DocumentCollaborator.create({
        document_type: "storyboard",
        document_id: board.id,
        user_id: `filler-${i}`,
        role: "viewer",
        invited_by: OWNER,
        share_id: share.id
      });
    }
    // Two places are left. PostgreSQL and the daemon answer later than the
    // in-memory database here, so the grant waits as it does there.
    const redeem = DocumentCollaborator.redeem.bind(DocumentCollaborator);
    const slowRedeem = vi
      .spyOn(DocumentCollaborator, "redeem")
      .mockImplementation(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return redeem(...args);
      });
    const joins = await Promise.all(
      ["A", "B", "C", "D", "E"].map((name) => joinWith({ link, name }))
    );
    expect(joins.map((r) => r.statusCode).sort()).toEqual([
      200, 200, 429, 429, 429
    ]);
    slowRedeem.mockRestore();

    const other = await guestLink((await makeBoard()).id);
    const elsewhere = (
      await joinWith({ link: other.guest_token, name: "Ana" })
    ).json();
    const second = await app.inject({
      method: "POST",
      url: "/api/guest/session",
      headers: { authorization: `Bearer ${elsewhere.token}` },
      payload: { link }
    });
    expect(second.statusCode).toBe(429);
    const grants = await DocumentCollaborator.listForDocument(
      "storyboard",
      board.id
    );
    expect(grants).toHaveLength(MAX_PEOPLE_PER_GUEST_LINK);
  });

  it("is not found by a search for people to invite", async () => {
    const board = await makeBoard();
    const { guest_token: link } = await guestLink(board.id);
    await joinWith({ link, name: "Ana Guest" });
    await recordSignIn({
      userId: "ana-member",
      displayName: "Ana Member",
      authSource: "oidc"
    });
    const { people } = await owner().people.search({ query: "ana" });
    expect(people.map((p) => p.user_id)).toEqual(["ana-member"]);
  });
});

describe("isPublicGuestRequest", () => {
  it("exempts the three guest shapes and nothing beside them", () => {
    for (const [method, path] of [
      ["GET", "/api/guest/links/abc~def"],
      ["POST", "/api/guest/session"],
      ["DELETE", "/api/guest/session"]
    ]) {
      expect(isPublicGuestRequest(path, method)).toBe(true);
    }
    for (const [method, path] of [
      ["GET", "/api/guest/session"],
      ["GET", "/api/guest/links/"],
      ["GET", "/api/guest/links/a/b"],
      ["POST", "/api/guest/links/abc"],
      ["POST", "/api/guest/session/x"],
      ["GET", "/api/guest"]
    ]) {
      expect(isPublicGuestRequest(path, method)).toBe(false);
    }
  });
});

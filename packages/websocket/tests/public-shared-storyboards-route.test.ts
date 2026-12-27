/**
 * The review link of a storyboard. Its routes are reachable without an
 * account, so they must answer only for an active `public` token, say nothing
 * about the owner, and serve only the current pictures of the board's shots.
 *
 * Real DB and real models for the link and the board. The byte resolver is
 * stubbed: what it is asked for is the claim under test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { ModelObserver, Storyboard, initTestDb } from "@nodetool-ai/models";

vi.mock("../src/routes/storyboards.js", () => ({
  resolveShotMedia: vi.fn()
}));

vi.mock("../src/lib/shot-media-redirect.js", () => ({
  signedShotMedia: vi.fn(async () => null)
}));

import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import publicSharedStoryboardRoutes from "../src/routes/public-shared-storyboards.js";
import { resolveShotMedia } from "../src/routes/storyboards.js";
import { signedShotMedia } from "../src/lib/shot-media-redirect.js";

const resolver = resolveShotMedia as unknown as ReturnType<typeof vi.fn>;
const signed = signedShotMedia as unknown as ReturnType<typeof vi.fn>;

const createCaller = createCallerFactory(appRouter);
const caller = (userId: string) =>
  createCaller({
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);

const OWNER = "owner-1";
const owner = () => caller(OWNER);

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48,
  0x44, 0x52, 1, 2, 3, 4
]);
const MP4 = new Uint8Array([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32, 9, 9, 9, 9
]);
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
);

const shot = (id: string, index: number, extra: Record<string, unknown>) => ({
  type: "shot",
  id,
  index,
  action: `Action ${id}`,
  status: "draft",
  ...extra
});

/** A board with two scenes, stored out of order, and a link of `role` on it. */
async function sharedBoard(role: "viewer" | "editor" | "public") {
  const board = await owner().storyboards.create({
    name: "Trailer",
    projectId: "default"
  });
  const row = (await Storyboard.findById(board.id))!;
  const doc = row.toDocument();
  doc.aspectRatio = "9:16";
  doc.brief = "secret brief";
  doc.shots = [
    shot("s3", 2, { scene_id: "sc2" }),
    shot("s1", 0, {
      scene_id: "sc1",
      duration_seconds: 4,
      keyframe: { asset_id: "aaaa1111" },
      keyframe_versions: [{ asset_id: "old-take" }, { asset_id: "aaaa1111" }],
      notes: "private note"
    }),
    shot("s2", 1, {
      scene_id: "sc1",
      keyframe: { uri: "asset://bbbb2222.png" },
      clip: { asset_id: "cccc3333", duration: 5 }
    })
  ] as never;
  row.document = JSON.stringify(doc);
  await row.save();
  const link = await owner().documentSharing.createLink({
    type: "storyboard",
    id: board.id,
    role
  });
  return { board, link };
}

describe("storyboard review link", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    initTestDb();
    resolver.mockReset();
    signed.mockReset();
    signed.mockResolvedValue(null);
    app = Fastify({ logger: false });
    await app.register(publicSharedStoryboardRoutes);
    await app.ready();
  });

  afterEach(async () => {
    ModelObserver.clear();
    await app.close();
  });

  it("returns the shots in board order and nothing about the owner", async () => {
    const { link } = await sharedBoard("public");

    const res = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}`
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({
      name: "Trailer",
      aspect_ratio: "9:16",
      shots: [
        {
          id: "s1",
          scene: 1,
          shot: 1,
          action: "Action s1",
          duration_seconds: 4,
          has_still: true,
          has_clip: false
        },
        {
          id: "s2",
          scene: 1,
          shot: 2,
          action: "Action s2",
          duration_seconds: null,
          has_still: true,
          has_clip: true
        },
        {
          id: "s3",
          scene: 2,
          shot: 1,
          action: "Action s3",
          duration_seconds: null,
          has_still: false,
          has_clip: false
        }
      ]
    });
    for (const hidden of [OWNER, "aaaa1111", "secret brief", "private note"]) {
      expect(res.body).not.toContain(hidden);
    }
  });

  it.each(["viewer", "editor"] as const)(
    "answers 404 for a %s link, on the board and on its media",
    async (role) => {
      const { link } = await sharedBoard(role);
      for (const path of ["", "/shots/s1/still"]) {
        const res = await app.inject({
          method: "GET",
          url: `/api/shared-storyboards/${link.token}${path}`
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual({
          detail: "This storyboard is not available"
        });
      }
      expect(resolver).not.toHaveBeenCalled();
    }
  );

  it("answers 404 once the link is revoked and for an unknown token", async () => {
    const { board, link } = await sharedBoard("public");
    await owner().documentSharing.revokeLink({
      type: "storyboard",
      id: board.id,
      share_id: link.id
    });
    for (const token of [link.token, "no-such-token"]) {
      for (const path of ["", "/shots/s1/still"]) {
        const res = await app.inject({
          method: "GET",
          url: `/api/shared-storyboards/${token}${path}`
        });
        expect(res.statusCode).toBe(404);
      }
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it("serves a shot's current still, read as the owner", async () => {
    const { link } = await sharedBoard("public");
    resolver.mockResolvedValue(PNG);

    const res = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}/shots/s1/still`
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.rawPayload.equals(Buffer.from(PNG))).toBe(true);
    expect(resolver).toHaveBeenCalledWith("asset://aaaa1111", OWNER, []);
  });

  it("serves a clip with byte ranges", async () => {
    const { link } = await sharedBoard("public");
    resolver.mockResolvedValue(MP4);
    const url = `/api/shared-storyboards/${link.token}/shots/s2/clip`;

    const whole = await app.inject({ method: "GET", url });
    expect(whole.statusCode).toBe(200);
    expect(whole.headers["content-type"]).toBe("video/mp4");
    expect(resolver).toHaveBeenCalledWith("asset://cccc3333", OWNER, []);

    const part = await app.inject({
      method: "GET",
      url,
      headers: { range: "bytes=4-7" }
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 4-7/${MP4.byteLength}`);
    expect(part.rawPayload.toString("latin1")).toBe("ftyp");

    const beyond = await app.inject({
      method: "GET",
      url,
      headers: { range: "bytes=999-" }
    });
    expect(beyond.statusCode).toBe(416);
  });

  it("sends the viewer to a signed storage URL and never loads the clip", async () => {
    const { link } = await sharedBoard("public");
    signed.mockResolvedValue({
      url: "https://store.test/o/clip.mp4?sig=1",
      head: MP4
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}/shots/s2/clip`,
      headers: { range: "bytes=4-7" }
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://store.test/o/clip.mp4?sig=1");
    expect(res.headers["cache-control"]).toBe("private, max-age=60");
    expect(signed).toHaveBeenCalledWith("asset://cccc3333", OWNER, expect.any(Number));
    expect(resolver).not.toHaveBeenCalled();
  });

  it("refuses a signed target whose bytes are not the slot's type", async () => {
    const { link } = await sharedBoard("public");
    signed.mockResolvedValue({ url: "https://store.test/o/x", head: PNG });
    const res = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}/shots/s2/clip`
    });
    expect(res.statusCode).not.toBe(302);
    expect(res.headers.location).toBeUndefined();
  });

  it("reaches no shot, slot or take the board does not show", async () => {
    const { link } = await sharedBoard("public");
    resolver.mockResolvedValue(PNG);
    for (const path of [
      "/shots/s1/clip",
      "/shots/s3/still",
      "/shots/old-take/still",
      "/shots/aaaa1111/still",
      "/shots/s1/keyframe_versions"
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/shared-storyboards/${link.token}${path}`
      });
      expect([400, 404]).toContain(res.statusCode);
    }
    expect(resolver).not.toHaveBeenCalled();
  });

  it("serves no stored file that a shot names by its short id", async () => {
    // An owner lookup resolves a 12-character prefix, and the rule on what
    // an editor may add sees full ids only. So a ref by short id is never
    // read as the owner here, in any of the forms a shot can store it.
    const SHORT = "0123456789ab";
    const FULL = "0123456789abcdef0123456789abcdef";
    const { board, link } = await sharedBoard("public");
    const row = (await Storyboard.findById(board.id))!;
    const doc = row.toDocument();
    doc.shots = [
      shot("u1", 0, { keyframe: { uri: `asset://${SHORT}.png` } }),
      shot("u2", 1, { keyframe: { asset_id: SHORT } }),
      shot("u3", 2, { keyframe: { uri: `/api/storage/${OWNER}/${SHORT}.png` } }),
      shot("u4", 3, { keyframe: { uri: `/api/storage/${SHORT}_thumb.jpg?v=1` } }),
      shot("u5", 4, { clip: { uri: `asset://${SHORT}.mp4`, duration: 5 } }),
      shot("f1", 5, { keyframe: { uri: `asset://${FULL}.png` } })
    ] as never;
    row.document = JSON.stringify(doc);
    await row.save();
    resolver.mockResolvedValue(PNG);

    const listing = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}`
    });
    const shots = (
      listing.json() as {
        shots: Array<{ id: string; has_still: boolean; has_clip: boolean }>;
      }
    ).shots;
    expect(
      shots.map(({ id, has_still, has_clip }) => [id, has_still, has_clip])
    ).toEqual([
      ["u1", false, false],
      ["u2", false, false],
      ["u3", false, false],
      ["u4", false, false],
      ["u5", false, false],
      ["f1", true, false]
    ]);

    for (const path of [
      "/shots/u1/still",
      "/shots/u2/still",
      "/shots/u3/still",
      "/shots/u4/still",
      "/shots/u5/clip"
    ]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/shared-storyboards/${link.token}${path}`
      });
      expect(res.statusCode).toBe(404);
    }
    expect(resolver).not.toHaveBeenCalled();

    const full = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}/shots/f1/still`
    });
    expect(full.statusCode).toBe(200);
    expect(resolver).toHaveBeenCalledWith(`asset://${FULL}.png`, OWNER, []);
  });

  it("refuses bytes that are not the slot's kind", async () => {
    const { link } = await sharedBoard("public");
    const cases: [string, Uint8Array][] = [
      ["/shots/s1/still", SVG],
      ["/shots/s1/still", MP4],
      ["/shots/s2/clip", PNG],
      ["/shots/s1/still", new TextEncoder().encode("<html></html>")]
    ];
    for (const [path, bytes] of cases) {
      resolver.mockResolvedValue(bytes);
      const res = await app.inject({
        method: "GET",
        url: `/api/shared-storyboards/${link.token}${path}`
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it("answers 404 when the bytes cannot be resolved", async () => {
    const { link } = await sharedBoard("public");
    resolver.mockResolvedValue(null);
    const res = await app.inject({
      method: "GET",
      url: `/api/shared-storyboards/${link.token}/shots/s1/still`
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("documentSharing review links", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  it("never turns a review link into a grant", async () => {
    const { board, link } = await sharedBoard("public");
    const guest = caller("guest-1");

    await expect(
      guest.documentSharing.accept({ token: link.token })
    ).rejects.toThrow("Share link is invalid or revoked");
    await expect(guest.storyboards.get({ id: board.id })).rejects.toThrow(
      "Storyboard not found"
    );
    const sharing = await owner().documentSharing.get({
      type: "storyboard",
      id: board.id
    });
    expect(sharing.collaborators).toEqual([]);
    expect(sharing.shares).toEqual([
      expect.objectContaining({ token: link.token, role: "public" })
    ]);
  });

  it("mints a review link only for a storyboard", async () => {
    const script = await owner().scripts.create({
      name: "Voiceover",
      projectId: "default"
    });
    await expect(
      owner().documentSharing.createLink({
        type: "script",
        id: script.id,
        role: "public"
      })
    ).rejects.toThrow("This kind of document has no review link");
  });
});

/**
 * `storyboards.fitClipEdit` and `storyboards.composeClip`: the media work of a
 * range edit. Both read only the caller's board and videos, and store the
 * result as a video in the board's project.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  Asset,
  ModelObserver,
  Storyboard,
  initTestDb
} from "@nodetool-ai/models";
import { FileStorageAdapter, type StorageAdapter } from "@nodetool-ai/storage";
import { clipEditSegments } from "@nodetool-ai/protocol";

const mocks = vi.hoisted(() => ({ adapter: null as StorageAdapter | null }));

vi.mock("@nodetool-ai/asset-services/storage", async (orig) => {
  const actual =
    await orig<typeof import("@nodetool-ai/asset-services/storage")>();
  return { ...actual, getAssetAdapter: () => mocks.adapter };
});

import { setWorkspaceCloudStorage } from "@nodetool-ai/execution/service";
import { saveProjectAsset } from "@nodetool-ai/asset-services/project-asset";
import { lookupExternalAssetPath } from "@nodetool-ai/asset-services/external-asset-lookup";
import { generateMedia } from "@nodetool-ai/runtime/media/testing";
import { appRouter } from "../src/trpc/router.js";
import { ApiErrorCode } from "../src/error-codes.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const createCaller = createCallerFactory(appRouter);
const USER = "1";
const OTHER_USER = "2";

function caller(userId = USER) {
  return createCaller({
    userId,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);
}

let folders: ProjectFolderFixture;
let tmpDir: string;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER, OTHER_USER]);
  tmpDir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "clip-edit-router-"))
  );
  vi.stubEnv("NODETOOL_ENV", "development");
  vi.stubEnv("NODETOOL_STORAGE_BACKEND", "file");
  vi.stubEnv("NODETOOL_WORKSPACE_STORAGE", "local");
  mocks.adapter = new FileStorageAdapter(path.join(tmpDir, "storage"), {
    externalPathLookup: lookupExternalAssetPath
  });
  setWorkspaceCloudStorage(null);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  ModelObserver.clear();
  mocks.adapter = null;
  await folders.cleanup();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function video(
  projectId: string,
  name: string,
  color: string,
  seconds: number
): Promise<Asset> {
  const outPath = path.join(tmpDir, `${name}.mp4`);
  await generateMedia({
    outPath,
    video: { source: `color=c=${color}:size=64x48:rate=24:duration=${seconds}` }
  });
  return saveProjectAsset({
    projectId,
    userId: USER,
    name,
    contentType: "video/mp4",
    bytes: new Uint8Array(await fs.readFile(outPath))
  });
}

async function setup() {
  const { project } = await projectWithFolder(USER, "Film");
  const board = await Storyboard.create<Storyboard>({
    user_id: USER,
    project_id: project.id,
    name: "Board"
  });
  const base = await video(project.id, "base", "blue", 2);
  const answer = await video(project.id, "answer", "red", 2);
  return { project, board, base, answer };
}

describe("storyboards range edit media", () => {
  it("fits an answer to its range and composes it into the clip", async () => {
    const { project, board, base, answer } = await setup();

    const fitted = await caller().storyboards.fitClipEdit({
      storyboardId: board.id,
      assetId: answer.id,
      sliceSeconds: 2,
      offsetSeconds: 0.5,
      durationSeconds: 1
    });
    expect(fitted.durationSeconds).toBeCloseTo(1, 1);

    const composed = await caller().storyboards.composeClip({
      storyboardId: board.id,
      baseAssetId: base.id,
      segments: clipEditSegments(base.id, 2, [
        {
          id: "e1",
          base_asset_id: base.id,
          start_seconds: 0.5,
          end_seconds: 1.5,
          frame_seconds: 0.5,
          comment: "",
          marks: [],
          status: "kept",
          result_asset_id: fitted.assetId,
          created_by: "user"
        }
      ]),
      results: [{ asset_id: fitted.assetId, range_seconds: 1 }]
    });

    expect(composed.durationSeconds).toBeCloseTo(2, 1);
    const stored = await Asset.find(USER, composed.assetId);
    expect(stored).toMatchObject({
      project_id: project.id,
      content_type: "video/mp4"
    });
    expect(composed.assetId).not.toBe(base.id);
  });

  it("refuses another user's board and videos", async () => {
    const { board, base, answer } = await setup();
    const input = {
      storyboardId: board.id,
      assetId: answer.id,
      sliceSeconds: 2,
      offsetSeconds: 0,
      durationSeconds: 1
    };
    await expect(
      caller(OTHER_USER).storyboards.fitClipEdit(input)
    ).rejects.toThrow(/Storyboard not found/);

    const { project: theirs } = await projectWithFolder(OTHER_USER, "Theirs");
    const theirBoard = await Storyboard.create<Storyboard>({
      user_id: OTHER_USER,
      project_id: theirs.id,
      name: "Theirs"
    });
    await expect(
      caller(OTHER_USER).storyboards.composeClip({
        storyboardId: theirBoard.id,
        baseAssetId: base.id,
        segments: [
          {
            asset_id: base.id,
            in_seconds: 0,
            duration_seconds: 2,
            edit_id: null
          }
        ],
        results: []
      })
    ).rejects.toThrow(/Video asset not found/);
  });

  it("refuses a segment that is neither the base nor a result", async () => {
    const { board, base, answer } = await setup();
    await expect(
      caller().storyboards.composeClip({
        storyboardId: board.id,
        baseAssetId: base.id,
        segments: [
          {
            asset_id: answer.id,
            in_seconds: 0,
            duration_seconds: 2,
            edit_id: null
          }
        ],
        results: []
      })
    ).rejects.toThrow(/neither the base clip nor a result/);
  });

  it("maps clip-edit validation and budget errors to BAD_REQUEST / INVALID_INPUT instead of INTERNAL_SERVER_ERROR (O-BE-14)", async () => {
    const { board, base, answer } = await setup();

    // Length mismatch on composeClip
    const lengthErr = await caller()
      .storyboards.composeClip({
        storyboardId: board.id,
        baseAssetId: base.id,
        segments: [
          {
            asset_id: base.id,
            in_seconds: 0,
            duration_seconds: 5,
            edit_id: null
          }
        ],
        results: []
      })
      .catch((error: unknown) => error);
    expect(lengthErr).toBeInstanceOf(TRPCError);
    expect((lengthErr as TRPCError).code).toBe("BAD_REQUEST");
    expect(
      ((lengthErr as TRPCError).cause as { apiCode?: string } | undefined)
        ?.apiCode
    ).toBe(ApiErrorCode.INVALID_INPUT);

    // Out-of-bounds base window on composeClip (total 2 s matches base length,
    // but window [1, 3] extends past 2 s media).
    const boundsErr = await caller()
      .storyboards.composeClip({
        storyboardId: board.id,
        baseAssetId: base.id,
        segments: [
          {
            asset_id: base.id,
            in_seconds: 1,
            duration_seconds: 2,
            edit_id: null
          }
        ],
        results: []
      })
      .catch((error: unknown) => error);
    expect(boundsErr).toBeInstanceOf(TRPCError);
    expect((boundsErr as TRPCError).code).toBe("BAD_REQUEST");
    expect(
      ((boundsErr as TRPCError).cause as { apiCode?: string } | undefined)
        ?.apiCode
    ).toBe(ApiErrorCode.INVALID_INPUT);

    // Retime factor exceeded on fitClipEdit (2 s clip stretched to 40 s = 20x > 10x limit).
    const budgetErr = await caller()
      .storyboards.fitClipEdit({
        storyboardId: board.id,
        assetId: answer.id,
        sliceSeconds: 40,
        offsetSeconds: 0,
        durationSeconds: 10
      })
      .catch((error: unknown) => error);
    expect(budgetErr).toBeInstanceOf(TRPCError);
    expect((budgetErr as TRPCError).code).toBe("BAD_REQUEST");
    expect(
      ((budgetErr as TRPCError).cause as { apiCode?: string } | undefined)
        ?.apiCode
    ).toBe(ApiErrorCode.INVALID_INPUT);

    // Missing asset maps to NOT_FOUND.
    const missingErr = await caller()
      .storyboards.fitClipEdit({
        storyboardId: board.id,
        assetId: "missing-asset-id",
        sliceSeconds: 2,
        offsetSeconds: 0,
        durationSeconds: 1
      })
      .catch((error: unknown) => error);
    expect(missingErr).toBeInstanceOf(TRPCError);
    expect((missingErr as TRPCError).code).toBe("NOT_FOUND");
    expect(
      ((missingErr as TRPCError).cause as { apiCode?: string } | undefined)
        ?.apiCode
    ).toBe(ApiErrorCode.NOT_FOUND);
  });
});

/**
 * Moving a document takes along the assets of its old project that only it
 * uses. An asset another document or asset of the old project still uses
 * stays there.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { Asset, Storyboard, Workflow, initTestDb } from "@nodetool-ai/models";
import { moveDocumentWithAssets } from "../src/move-document-with-assets.js";

const USER = "owner";
const FROM = "project-from";
const TO = "project-to";

const createAsset = (
  id: string,
  metadata: Record<string, unknown> | null = null,
  userId = USER
): Promise<Asset> =>
  Asset.create<Asset>({
    id,
    user_id: userId,
    project_id: FROM,
    parent_id: userId,
    name: `${id}.png`,
    content_type: "image/png",
    metadata
  });

const createBoard = (
  id: string,
  assetIds: readonly string[],
  userId = USER
): Promise<Storyboard> =>
  Storyboard.create<Storyboard>({
    id,
    user_id: userId,
    project_id: FROM,
    name: id,
    document: JSON.stringify({
      shots: assetIds.map((assetId) => ({
        keyframe: { uri: `asset://${assetId}.png`, asset_id: assetId }
      }))
    })
  });

const projectOf = async (id: string): Promise<string | null | undefined> =>
  (await Asset.find(USER, id))?.project_id;

describe("moveDocumentWithAssets", () => {
  beforeEach(() => {
    initTestDb();
  });

  it("moves the assets only the document uses", async () => {
    await createAsset("asset-a");
    await createAsset("asset-b");
    await createBoard("board", ["asset-a", "asset-b"]);

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result.moved).toBe(true);
    expect([...result.movedAssetIds].sort()).toEqual(["asset-a", "asset-b"]);
    expect((await Storyboard.findById("board"))?.project_id).toBe(TO);
    expect(await projectOf("asset-a")).toBe(TO);
    expect(await projectOf("asset-b")).toBe(TO);
  });

  it("leaves an asset another document of the old project uses", async () => {
    await createAsset("shared");
    await createAsset("own");
    await createBoard("board", ["shared", "own"]);
    await createBoard("other", ["shared"]);

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result.movedAssetIds).toEqual(["own"]);
    expect(await projectOf("shared")).toBe(FROM);
    expect(await projectOf("own")).toBe(TO);
  });

  it("leaves an asset referenced by a workflow of the old project", async () => {
    await createAsset("in-graph");
    await createAsset("in-app");
    await createAsset("in-thumb");
    await createAsset("own");
    await createBoard("board", ["in-graph", "in-app", "in-thumb", "own"]);
    await Workflow.create<Workflow>({
      id: "wf-1",
      user_id: USER,
      project_id: FROM,
      name: "Workflow",
      graph: {
        nodes: [
          {
            id: "n1",
            type: "image",
            data: { image: { uri: "asset://in-graph.png", asset_id: "in-graph" } }
          }
        ],
        edges: []
      },
      app_doc: { cover: { asset_id: "in-app" } },
      thumbnail_url: "asset://in-thumb.png"
    });

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result.movedAssetIds).toEqual(["own"]);
    expect(await projectOf("in-graph")).toBe(FROM);
    expect(await projectOf("in-app")).toBe(FROM);
    expect(await projectOf("in-thumb")).toBe(FROM);
    expect(await projectOf("own")).toBe(TO);
  });

  it("leaves an asset whose metadata another asset of the old project names", async () => {
    await createAsset("reference");
    await createAsset("entity", { reference_asset_ids: ["reference"] });
    await createBoard("board", ["reference"]);

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result.movedAssetIds).toEqual([]);
    expect(await projectOf("reference")).toBe(FROM);
  });

  it("leaves assets of a third project alone", async () => {
    await createAsset("elsewhere");
    const asset = await Asset.find(USER, "elsewhere");
    if (!asset) throw new Error("fixture asset missing");
    asset.project_id = "project-third";
    await asset.save();
    await createBoard("board", ["elsewhere"]);

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result.movedAssetIds).toEqual([]);
    expect(await projectOf("elsewhere")).toBe("project-third");
  });

  it("moves nothing for a document the caller does not own", async () => {
    await createAsset("theirs", null, "someone-else");
    await createBoard("board", ["theirs"], "someone-else");

    const result = await moveDocumentWithAssets(USER, "storyboard", "board", TO);

    expect(result).toEqual({ moved: false, movedAssetIds: [] });
    expect((await Asset.find("someone-else", "theirs"))?.project_id).toBe(FROM);
  });
});

import { webExportServices } from "../exportServices";

const mockCreateAsset = jest.fn();
const mockUpdate = jest.fn();
jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: {
    getState: () => ({ createAsset: mockCreateAsset, update: mockUpdate })
  }
}));
jest.mock("../../../lib/analytics", () => ({ noteCutExported: jest.fn() }));

beforeEach(() => {
  mockCreateAsset.mockReset();
  mockUpdate.mockReset();
});

it("uploads to the captured project and finishes linking a committed asset", async () => {
  const controller = new AbortController();
  const file = new File(["video"], "cut.mp4");
  mockCreateAsset.mockImplementation(async () => {
    controller.abort();
    return { id: "created" };
  });
  await webExportServices.saveExport(file, "folder", "source", {
    projectId: "original",
    signal: controller.signal
  });
  expect(mockCreateAsset).toHaveBeenCalledWith(
    file,
    undefined,
    "folder",
    undefined,
    "file",
    "original"
  );
  expect(mockUpdate).toHaveBeenCalledWith({
    id: "created",
    timeline_id: "source"
  });
});

it("skips asset creation if canceled before upload starts", async () => {
  await expect(
    webExportServices.saveExport(new File([], "cut.mp4"), null, null, {
      projectId: "original",
      signal: AbortSignal.abort()
    })
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(mockCreateAsset).not.toHaveBeenCalled();
});

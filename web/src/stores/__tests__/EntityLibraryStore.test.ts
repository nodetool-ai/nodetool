import { useEntityLibraryStore } from "../EntityLibraryStore";

const state = () => useEntityLibraryStore.getState();

beforeEach(() =>
  useEntityLibraryStore.setState({ createRequested: false, createAssetId: null })
);

describe("EntityLibraryStore", () => {
  it("requests the create flow without a reference asset", () => {
    state().requestCreate();
    expect(state().createRequested).toBe(true);
    expect(state().createAssetId).toBeNull();
  });

  it("carries the reference asset the flow starts with", () => {
    state().requestCreate("asset-1");
    expect(state().createRequested).toBe(true);
    expect(state().createAssetId).toBe("asset-1");
  });

  it("drops an earlier asset when a later request names none", () => {
    state().requestCreate("asset-1");
    state().requestCreate();
    expect(state().createAssetId).toBeNull();
  });

  it("clears the whole request once the page consumes it", () => {
    state().requestCreate("asset-1");
    state().clearCreateRequest();
    expect(state().createRequested).toBe(false);
    expect(state().createAssetId).toBeNull();
  });
});

import { useGoogleDocImportStore } from "../GoogleDocImportStore";

beforeEach(() => useGoogleDocImportStore.setState({ projectId: null }));

describe("GoogleDocImportStore", () => {
  it("is closed until a project opens it", () => {
    expect(useGoogleDocImportStore.getState().projectId).toBeNull();
  });

  it("targets the project it was opened for and clears on close", () => {
    useGoogleDocImportStore.getState().open("p1");
    expect(useGoogleDocImportStore.getState().projectId).toBe("p1");
    useGoogleDocImportStore.getState().close();
    expect(useGoogleDocImportStore.getState().projectId).toBeNull();
  });
});

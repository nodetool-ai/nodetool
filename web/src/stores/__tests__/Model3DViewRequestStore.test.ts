import { useModel3DViewRequestStore } from "../Model3DViewRequestStore";

beforeEach(() => useModel3DViewRequestStore.setState({ requests: {} }));

describe("Model3DViewRequestStore", () => {
  it("records a pose keyed by asset id", () => {
    useModel3DViewRequestStore
      .getState()
      .request("asset-1", { position: [1, 2, 3], target: [0, 0, 0] });
    const { requests } = useModel3DViewRequestStore.getState();
    expect(requests["asset-1"]).toMatchObject({
      position: [1, 2, 3],
      target: [0, 0, 0]
    });
    expect(requests["asset-2"]).toBeUndefined();
  });

  it("changes the nonce when the same pose is requested again", () => {
    const pose = { position: [1, 2, 3], target: [0, 0, 0] } as const;
    const { request } = useModel3DViewRequestStore.getState();
    request("asset-1", { position: [...pose.position], target: [...pose.target] });
    const first = useModel3DViewRequestStore.getState().requests["asset-1"].nonce;
    request("asset-1", { position: [...pose.position], target: [...pose.target] });
    const second = useModel3DViewRequestStore.getState().requests["asset-1"].nonce;
    expect(second).not.toBe(first);
  });

  it("copies the pose so later mutation of the input does not leak in", () => {
    const position: [number, number, number] = [1, 2, 3];
    useModel3DViewRequestStore
      .getState()
      .request("asset-1", { position, target: [0, 0, 0] });
    position[0] = 99;
    expect(
      useModel3DViewRequestStore.getState().requests["asset-1"].position
    ).toEqual([1, 2, 3]);
  });

  it("keeps requests for other assets", () => {
    const { request } = useModel3DViewRequestStore.getState();
    request("a", { position: [1, 1, 1], target: [0, 0, 0] });
    request("b", { position: [2, 2, 2], target: [0, 0, 0] });
    expect(Object.keys(useModel3DViewRequestStore.getState().requests)).toEqual([
      "a",
      "b"
    ]);
  });
});

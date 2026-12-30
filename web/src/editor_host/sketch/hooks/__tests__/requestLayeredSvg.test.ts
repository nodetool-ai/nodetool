import { rpcRequest } from "../../../../lib/websocket/rpcRequest";
import { resolveMediaUri } from "../../../../utils/resolveMediaUri";
import {
  fitSvgToTarget,
  nearestAspectRatio,
  requestLayeredSvg
} from "../useGenerateSvg";

jest.mock("../../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: jest.fn()
}));
jest.mock("../../../../utils/resolveMediaUri", () => ({
  resolveMediaUri: jest.fn()
}));

const mockRpc = rpcRequest as jest.MockedFunction<typeof rpcRequest>;
const mockResolve = resolveMediaUri as jest.MockedFunction<typeof resolveMediaUri>;

const layered =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="768"><g id="sky"><rect width="1024" height="400" fill="#9cf"/></g><g id="hill"><path d="M0 768L512 300L1024 768Z" fill="#383"/></g></svg>';

describe("nearestAspectRatio", () => {
  it("picks the closest ratio the layering models take", () => {
    expect(nearestAspectRatio(1024, 1024)).toBe("1:1");
    expect(nearestAspectRatio(1920, 1080)).toBe("16:9");
    expect(nearestAspectRatio(1000, 1300)).toBe("3:4");
  });
});

describe("fitSvgToTarget", () => {
  it("sizes the root to the canvas and keeps the drawing's coordinates", () => {
    const fitted = new DOMParser().parseFromString(
      fitSvgToTarget(layered, { width: 800, height: 600 }),
      "image/svg+xml"
    ).documentElement;
    expect(fitted.getAttribute("width")).toBe("800");
    expect(fitted.getAttribute("height")).toBe("600");
    expect(fitted.getAttribute("viewBox")).toBe("0 0 1024 768");
  });

  it("returns markup it cannot size unchanged", () => {
    const bare = '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>';
    expect(fitSvgToTarget(bare, { width: 10, height: 10 })).toBe(bare);
  });
});

describe("requestLayeredSvg", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("generates through generate_media and reads the saved SVG back", async () => {
    mockRpc.mockResolvedValue({ asset_ids: ["a".repeat(32)] });
    mockResolve.mockResolvedValue("/api/storage/a.svg" as Awaited<ReturnType<typeof resolveMediaUri>>);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => `<?xml version="1.0"?>${layered}`
    }) as unknown as typeof fetch;

    const svg = await requestLayeredSvg(
      " a hill under a sky ",
      { provider: "gemini", id: "gemini-nano-banana-3" },
      { width: 1600, height: 900 }
    );

    expect(mockRpc).toHaveBeenCalledWith(
      "generate_media",
      {
        mode: "svg_layering",
        provider: "gemini",
        model: "gemini-nano-banana-3",
        prompt: "a hill under a sky",
        aspect_ratio: "16:9",
        variations: 1
      },
      undefined,
      undefined
    );
    expect(mockResolve).toHaveBeenCalledWith(`asset://${"a".repeat(32)}`);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('width="1600"');
  });

  it("fails when the generation saved no asset", async () => {
    mockRpc.mockResolvedValue({ asset_ids: [] });
    await expect(
      requestLayeredSvg("x", { provider: "fal_ai", id: "google/nano-banana-3/svg-layering" }, { width: 1, height: 1 })
    ).rejects.toThrow("did not return an SVG");
  });
});

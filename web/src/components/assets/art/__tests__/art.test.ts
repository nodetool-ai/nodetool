import { assetArtKind } from "../assetArtKind";
import { modelExtent } from "../modelPicture";
import { proseLines, spreadJson, tokenize } from "../textPreview";
import { waveformBars } from "../waveform";

jest.mock("../../../../trpc/client", () => ({ trpcClient: {} }));

describe("assetArtKind", () => {
  it.each([
    ["model/gltf-binary", "a.glb", "model"],
    ["", "Duck.glb", "model"],
    ["application/octet-stream", "cut.mp4", "video"],
    ["application/octet-stream", "song.mp3", "audio"],
    ["application/octet-stream", "bundle.zip", "file"],
    ["document", "paper.pdf", "pdf"],
    ["video", "clip", "video"],
    ["font/ttf", "ui.ttf", "font"],
    ["image/svg+xml", "logo.svg", "svg"],
    ["text/plain", "text_3", "text"],
    ["application/vnd.nodetool.canvas+json", "b.canvas.json", "canvas"],
    ["application/json", "data", "text"],
    ["application/octet-stream", "sheet.xlsx", "file"]
  ])("%s %s is %s", (content_type, name, kind) => {
    expect(assetArtKind({ content_type, name })).toBe(kind);
  });
});

describe("text preview", () => {
  it("wraps prose and drops the Markdown marks", () => {
    expect(
      proseLines("# Voice **and** tone\n\n---\n- one\nA line that is longer than the page")
    ).toEqual([
      { text: "Voice and tone", heading: true },
      { text: "• one", heading: false },
      { text: "A line that is longer", heading: false },
      { text: "than the page", heading: false }
    ]);
  });

  it("breaks one-line JSON but not inside a string", () => {
    expect(spreadJson('{"a":"x,\\"{y","b":[1')).toBe(
      '{\n "a":"x,\\"{y",\n "b":[\n  1'
    );
  });

  it("colours keys, strings and numbers without losing text", () => {
    const line = ' "a": ["b", 12]';
    const tokens = tokenize(line);
    expect(tokens.map(({ text }) => text).join("")).toBe(line);
    expect(
      tokens.filter(({ kind }) => kind !== "plain").map(({ kind }) => kind)
    ).toEqual(["key", "string", "number"]);
  });
});

/** RGBA pixels, transparent except where `at` gives a grey level. */
const pixels = (
  width: number,
  height: number,
  at: (x: number, y: number) => number | null
): Uint8ClampedArray => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const level = at(x, y);
      if (level !== null) {
        data.set([level, level, level, 255], (y * width + x) * 4);
      }
    }
  }
  return data;
};

describe("modelExtent", () => {
  it("finds the model and its brightness", () => {
    const frame = pixels(10, 10, (x, y) =>
      x >= 2 && x <= 5 && y >= 3 && y <= 4 ? 51 : null
    );
    const extent = modelExtent(frame, 10, 10);
    expect(extent).toMatchObject({ x: 2, y: 3, width: 4, height: 2 });
    expect(extent?.brightness).toBeCloseTo(0.2);
  });

  it("is null for an empty frame", () => {
    expect(modelExtent(pixels(4, 4, () => null), 4, 4)).toBeNull();
  });
});

describe("waveformBars", () => {
  it("scales the loudest bar to 1", () => {
    const wave = pixels(4, 8, (x, y) => (y < (x < 2 ? 2 : 4) ? 255 : 0));
    expect(waveformBars(wave, 4, 8, 2)).toEqual([0.5, 1]);
  });

  it("keeps silence flat", () => {
    expect(waveformBars(pixels(4, 8, () => 0), 4, 8, 2)).toEqual([0, 0]);
  });
});

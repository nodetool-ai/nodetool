import { afterEach, describe, expect, it, vi } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { Chart } from "chart.js";
import { getNodeMetadata } from "@nodetool-ai/node-sdk";
import { ChartRendererLibNode } from "@nodetool-ai/data-nodes";

const data = {
  type: "dataframe" as const,
  uri: "",
  asset_id: null,
  data: null,
  metadata: null,
  columns: null,
  rows: [
    { x: "a", y: 1 },
    { x: "b", y: 4 }
  ]
};

async function renderWith(props: Record<string, unknown>): Promise<string> {
  const node = new ChartRendererLibNode();
  node.assign({ data, ...props });
  const { output } = await node.process();
  return String((output as { data?: unknown }).data ?? "");
}

async function readRgbaPixels(
  base64Png: string,
  width: number,
  height: number
): Promise<Uint8ClampedArray> {
  const img = await loadImage(Buffer.from(base64Png, "base64"));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChartRenderer declares only options it renders", () => {
  it("has no despine prop", () => {
    const names = getNodeMetadata(ChartRendererLibNode).properties.map(
      (p) => p.name
    );
    expect(names).not.toContain("despine");
  });

  it("trim_margins changes the rendered pixels", async () => {
    const tight = await renderWith({ trim_margins: true });
    const padded = await renderWith({ trim_margins: false });
    expect(tight.length).toBeGreaterThan(100);
    expect(padded).not.toBe(tight);
  }, 30000);
});

describe("ChartRenderer protocol ChartSeries, background, nulls, and cleanup", () => {
  it("honors protocol ChartSeries type, x_column, y_column, and label", async () => {
    let captured:
      | {
          type: string;
          labels: unknown[];
          datasets: Array<{ label: string | undefined; data: unknown[] }>;
        }
      | undefined;

    const origDraw = Chart.prototype.draw;
    vi.spyOn(Chart.prototype, "draw").mockImplementation(function (
      this: Chart
    ) {
      captured = {
        type: String((this.config as { type?: unknown }).type),
        labels: [...(this.data.labels ?? [])],
        datasets: this.data.datasets.map((d) => ({
          label: d.label,
          data: [...(d.data as unknown[])]
        }))
      };
      return origDraw.call(this);
    });

    await renderWith({
      data: {
        rows: [
          { id: 1, month: "Jan", cost: 40, revenue: 100 },
          { id: 2, month: "Feb", cost: 60, revenue: 180 }
        ]
      },
      chart_config: {
        type: "chart_config",
        title: "Financials",
        data: {
          type: "chart_data",
          series: [
            {
              type: "line",
              x_column: "month",
              y_column: "revenue",
              label: "Monthly Revenue"
            },
            {
              type: "line",
              x_column: "month",
              y_column: "cost",
              label: "Monthly Cost"
            }
          ]
        }
      }
    });

    expect(captured).toEqual({
      type: "line",
      labels: ["Jan", "Feb"],
      datasets: [
        { label: "Monthly Revenue", data: [100, 180] },
        { label: "Monthly Cost", data: [40, 60] }
      ]
    });
  }, 30000);

  it("preserves background_color after Chart.js clears the canvas", async () => {
    const width = 200;
    const height = 100;
    const png = await renderWith({
      width,
      height,
      background_color: "#ff0000"
    });
    const pixels = await readRgbaPixels(png, width, height);

    // Top-left corner pixel should be solid red, not transparent [0, 0, 0, 0]
    expect([pixels[0], pixels[1], pixels[2], pixels[3]]).toEqual([
      255, 0, 0, 255
    ]);

    // Chart artwork must still be drawn on top of the background
    let hasNonRedPixel = false;
    for (let i = 0; i < pixels.length; i += 4) {
      if (
        pixels[i] !== 255 ||
        pixels[i + 1] !== 0 ||
        pixels[i + 2] !== 0 ||
        pixels[i + 3] !== 255
      ) {
        hasNonRedPixel = true;
        break;
      }
    }
    expect(hasNonRedPixel).toBe(true);
  }, 30000);

  it("keeps null Y cells as null and does not leak prototype properties on sparse rows", async () => {
    let captured:
      | {
          labels: unknown[];
          datasets: Array<{ data: unknown[] }>;
          yMin: number | undefined;
        }
      | undefined;

    const origDraw = Chart.prototype.draw;
    vi.spyOn(Chart.prototype, "draw").mockImplementation(function (
      this: Chart
    ) {
      captured = {
        labels: [...(this.data.labels ?? [])],
        datasets: this.data.datasets.map((d) => ({
          data: [...(d.data as unknown[])]
        })),
        yMin: this.scales.y?.min
      };
      return origDraw.call(this);
    });

    await renderWith({
      data: {
        rows: [
          { toString: "Jan", valueOf: 10 },
          { toString: "Feb", valueOf: null },
          {},
          { toString: "Apr", valueOf: 30 }
        ]
      },
      chart_config: {
        type: "chart_config",
        data: {
          type: "chart_data",
          series: [
            {
              type: "line",
              x_column: "toString",
              y_column: "valueOf",
              label: "Metric"
            }
          ]
        }
      }
    });

    expect(captured).toEqual({
      labels: ["Jan", "Feb", "", "Apr"],
      datasets: [{ data: [10, null, null, 30] }],
      yMin: 10
    });
  }, 30000);

  it("restores globalThis.Path2D and destroys Chart.instances when draw throws", async () => {
    const previousPath2D = globalThis.Path2D;
    const sentinelPath2D = function SentinelPath2D() {} as unknown as typeof Path2D;
    (globalThis as { Path2D?: unknown }).Path2D = sentinelPath2D;

    vi.spyOn(Chart.prototype, "draw").mockImplementation(() => {
      throw new Error("draw failed");
    });

    try {
      await expect(renderWith({})).rejects.toThrow("draw failed");
      expect(globalThis.Path2D).toBe(sentinelPath2D);
      expect(Object.keys(Chart.instances)).toHaveLength(0);
    } finally {
      if (previousPath2D === undefined) {
        delete (globalThis as { Path2D?: unknown }).Path2D;
      } else {
        globalThis.Path2D = previousPath2D;
      }
    }
  }, 30000);

  it("restores globalThis.Path2D and destroys Chart.instances when Chart construction fails partway", async () => {
    const previousPath2D = globalThis.Path2D;
    delete (globalThis as { Path2D?: unknown }).Path2D;

    vi.spyOn(
      Chart.prototype as unknown as { update: () => void },
      "update"
    ).mockImplementation(() => {
      throw new Error("update failed in constructor");
    });

    try {
      await expect(renderWith({})).rejects.toThrow(
        "update failed in constructor"
      );
      expect(globalThis.Path2D).toBeUndefined();
      expect(Object.keys(Chart.instances)).toHaveLength(0);
    } finally {
      if (previousPath2D !== undefined) {
        globalThis.Path2D = previousPath2D;
      }
    }
  }, 30000);
});

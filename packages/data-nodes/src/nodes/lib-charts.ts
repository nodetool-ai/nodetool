import {
  BaseNode,
  isBoolean,
  isFiniteNumber,
  isNonEmptyString,
  isString,
  prop
} from "@nodetool-ai/node-sdk";
import type { ChartConfig, ChartData, ChartSeries } from "@nodetool-ai/protocol";
import { loadCanvas } from "@nodetool-ai/runtime";
import { asRows, type CellValue, type DataframeInput } from "./data.js";

/** Output handles ChartRendererLibNode.process() emits. */
type ChartRendererLibNodeOutputs = {
  output: { type: string; data: string };
};

type ChartType = "bar" | "line" | "scatter";

/** Plot kinds a chart config can name, mapped to what chart.js draws. */
const PLOT_TYPE_CHARTS = {
  bar: "bar",
  scatter: "scatter",
  scatterplot: "scatter",
  line: "line",
  lineplot: "line",
  barplot: "bar",
  histplot: "bar",
  histogram: "bar",
  boxplot: "bar",
  box: "bar",
  pointplot: "line",
  countplot: "bar"
} as const satisfies Record<string, ChartType>;

function isPlotType(plot: string): plot is keyof typeof PLOT_TYPE_CHARTS {
  return Object.hasOwn(PLOT_TYPE_CHARTS, plot);
}

function seriesText(
  series: ChartSeries,
  primary: keyof ChartSeries,
  fallback?: keyof ChartSeries
): string | undefined {
  const first = series[primary];
  if (isNonEmptyString(first)) {
    return first;
  }
  if (fallback !== undefined) {
    const second = series[fallback];
    if (isNonEmptyString(second)) {
      return second;
    }
  }
  return undefined;
}

function toNumericCell(value: CellValue | undefined): number | null {
  if (isFiniteNumber(value)) {
    return value;
  }
  if (isBoolean(value)) {
    return Number(value);
  }
  if (isString(value) && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export class ChartRendererLibNode extends BaseNode {
  static readonly nodeType = "lib.charts.ChartRenderer";
  static readonly retrySafe = true;
  static readonly title = "Chart Renderer";
  static readonly description =
    "Node responsible for rendering chart configurations into image format using seaborn.\n    chart, seaborn, plot, visualization, data";
  static readonly inlineFields = ["chart_config"];
  static readonly inputFields = ["data"];
  static readonly metadataOutputTypes = {
    output: "image"
  };

  @prop({
    type: "chart_config",
    default: {
      type: "chart_config",
      title: "",
      x_label: "",
      y_label: "",
      legend: true,
      data: {
        type: "chart_data",
        series: [],
        row: null,
        col: null,
        col_wrap: null
      },
      height: null,
      aspect: null,
      x_lim: null,
      y_lim: null,
      x_scale: null,
      y_scale: null,
      legend_position: "auto",
      palette: null,
      hue_order: null,
      hue_norm: null,
      sizes: null,
      size_order: null,
      size_norm: null,
      marginal_kws: null,
      joint_kws: null,
      diag_kind: null,
      corner: false,
      center: null,
      vmin: null,
      vmax: null,
      cmap: null,
      annot: false,
      fmt: ".2g",
      square: false
    },
    title: "Chart Config",
    description: "The chart configuration to render."
  })
  declare chart_config: ChartConfig;

  @prop({
    type: "int",
    default: 640,
    title: "Width",
    description: "The width of the chart in pixels.",
    min: 0,
    max: 10000
  })
  declare width: number;

  @prop({
    type: "int",
    default: 480,
    title: "Height",
    description: "The height of the chart in pixels.",
    min: 0,
    max: 10000
  })
  declare height: number;

  @prop({
    type: "dataframe",
    default: {
      type: "dataframe",
      uri: "",
      asset_id: null,
      data: null,
      metadata: null,
      columns: null
    },
    title: "Data",
    description: "The data to visualize as a pandas DataFrame."
  })
  declare data: DataframeInput;

  @prop({
    type: "str",
    default: "#ffffff",
    title: "Background Color",
    description: "Background color of the chart (CSS color string)."
  })
  declare background_color: string;

  @prop({
    type: "bool",
    default: true,
    title: "Trim Margins",
    description: "Whether to use tight layout for margins."
  })
  declare trim_margins: boolean;

  async process(): Promise<ChartRendererLibNodeOutputs> {
    const config = this.chart_config;
    const width = this.width;
    const height = this.height;

    // Accept both dataframe shapes: row-records ({ rows }), as produced by the
    // data nodes, and the canonical column matrix ({ columns, data }). asRows
    // normalizes either into row records, which we turn into the column matrix
    // chart.js consumes below.
    const records = asRows(this.data);
    if (!records.length) {
      throw new Error("Data is required for rendering the chart.");
    }
    const keys = new Set<string>();
    for (let i = 0; i < records.length; i++) {
      const row = records[i];
      if (row) {
        for (const key of Object.keys(row)) {
          keys.add(key);
        }
      }
    }
    const colNames = [...keys];
    const rows = records.map((r) =>
      colNames.map((name) => (Object.hasOwn(r, name) ? (r[name] ?? null) : null))
    );

    const configData: ChartData = config?.data ?? {
      type: "chart_data",
      series: []
    };
    const series: ChartSeries[] = configData.series ?? [];

    const firstSeries: ChartSeries = series[0] ?? {};
    const plotType = (
      seriesText(firstSeries, "plot_type", "type") ?? "barplot"
    ).toLowerCase();
    const chartType: ChartType = isPlotType(plotType)
      ? PLOT_TYPE_CHARTS[plotType]
      : "bar";

    // Extract x and y column indices
    const xCol = seriesText(firstSeries, "x_column", "x") ?? colNames[0] ?? "";
    const yCol = seriesText(firstSeries, "y_column", "y") ?? colNames[1] ?? "";
    const xIdx = colNames.indexOf(xCol);
    const yIdx = colNames.indexOf(yCol);

    const labels =
      xIdx >= 0
        ? rows.map((r) => (r[xIdx] === null ? "" : String(r[xIdx])))
        : rows.map((_, i) => String(i));
    const values = yIdx >= 0 ? rows.map((r) => toNumericCell(r[yIdx])) : [];

    const datasets =
      series.length > 0
        ? series.map((s) => {
            const sYCol = seriesText(s, "y_column", "y") ?? yCol;
            const sYIdx = colNames.indexOf(sYCol);
            const data =
              sYIdx >= 0 ? rows.map((r) => toNumericCell(r[sYIdx])) : values;
            const label = seriesText(s, "label") ?? sYCol;
            return {
              label,
              data,
              backgroundColor: seriesText(s, "color")
            };
          })
        : [{ label: yCol, data: values }];

    const chartConfig = {
      type: chartType,
      data: { labels, datasets },
      options: {
        responsive: false,
        // "Tight layout" in the seaborn config this node ports: no padding
        // around the plot area.
        layout: { padding: this.trim_margins ? 0 : 8 },
        plugins: {
          title: config?.title
            ? { display: true, text: String(config.title) }
            : undefined
        },
        scales: {
          x: config?.x_label
            ? { title: { display: true, text: String(config.x_label) } }
            : undefined,
          y: config?.y_label
            ? { title: { display: true, text: String(config.y_label) } }
            : undefined
        }
      }
    };

    const { createCanvas, Path2D: napiPath2D } = await loadCanvas();
    let ChartJS: typeof import("chart.js");
    try {
      ChartJS = await import("chart.js");
    } catch (e) {
      throw new Error(
        "Chart rendering requires 'chart.js'. " +
          "Install it with: npm install chart.js. " +
          `(${e instanceof Error ? e.message : String(e)})`
      );
    }

    const { Chart, registerables } = ChartJS;
    const backgroundColor = this.background_color;
    const cvs = createCanvas(width, height);
    const ctx = cvs.getContext("2d");
    // SAFETY: Chart.js only draws through the 2D methods a skia canvas
    // implements. The DOM `CanvasRenderingContext2D` it names also declares
    // members skia cannot have (`drawFocusIfNeeded`, an `HTMLCanvasElement`
    // `canvas`) and Chart.js never calls.
    const chartCtx: CanvasRenderingContext2D = ctx as typeof ctx &
      CanvasRenderingContext2D;

    // chart.js reads globalThis.Path2D for path caching. Some peer libraries
    // (e.g. @llamaindex/liteparse, used by ConvertToMarkdown for PDF text
    // extraction) install a no-op Path2D stub so pdf.js can import in Node;
    // chart.js then constructs that empty stub and crashes with
    // "ctx.moveTo is not a function". Restore @napi-rs/canvas's real Path2D
    // for the duration of rendering.
    const previousPath2D = globalThis.Path2D;
    // SAFETY: `lib.dom` types `Path2D` as a global class, so its declared type
    // admits neither skia's constructor here nor the `delete` below. The
    // `finally` restores exactly what `previousPath2D` captured.
    (globalThis as { Path2D?: unknown }).Path2D = napiPath2D;

    let chart: InstanceType<typeof Chart> | undefined;
    let buffer: Buffer;
    try {
      Chart.register(...registerables);
      chart = new Chart(chartCtx, {
        ...chartConfig,
        options: {
          ...chartConfig.options,
          responsive: false,
          animation: false
        },
        plugins: backgroundColor
          ? [
              {
                id: "chartRendererBackground",
                beforeDraw(chartInstance) {
                  const { ctx: chartCanvasCtx } = chartInstance;
                  chartCanvasCtx.save();
                  chartCanvasCtx.globalCompositeOperation = "destination-over";
                  chartCanvasCtx.fillStyle = backgroundColor;
                  chartCanvasCtx.fillRect(
                    0,
                    0,
                    chartInstance.width,
                    chartInstance.height
                  );
                  chartCanvasCtx.restore();
                }
              }
            ]
          : []
      });
      chart.draw();

      buffer = cvs.toBuffer("image/png");
    } finally {
      try {
        (chart ?? Chart.getChart(chartCtx))?.destroy();
      } finally {
        if (previousPath2D === undefined) {
          // SAFETY: nothing declared `Path2D` before this render, so removing the
          // one installed above restores the environment the node inherited.
          delete (globalThis as { Path2D?: unknown }).Path2D;
        } else {
          globalThis.Path2D = previousPath2D;
        }
      }
    }

    const data = Buffer.from(buffer).toString("base64");

    return { output: { type: "image", data } };
  }
}

// Node-only: chart rendering requires the native @napi-rs/canvas addon, which
// V8-isolate runtimes (workers/edge) cannot load. Untagged → registry default
// ["node"].
export const LIB_SEABORN_NODES = [ChartRendererLibNode];

// Re-export media ref types from protocol for use in generated code
export type {
  ImageRef,
  AudioRef,
  VideoRef,
  TextRef,
  DataframeRef,
  FolderRef,
  StoryboardRef,
  Entity,
  GameSlotSpec,
  SlotFill,
  ChartConfig,
  ChartData,
  ChartSeries
} from "@nodetool-ai/protocol";

/**
 * The model a model-typed node property selects: the `ref` a `find_model`
 * result carries. `T` is the capability (`"image_model"`, `"language_model"`,
 * …), so a ref picked for one capability does not type-check in another.
 */
export interface ModelRef<T extends string = string> {
  type: T;
  provider: string;
  id: string;
  name?: string;
  [key: string]: unknown;
}

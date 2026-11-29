/**
 * Value types the generated node declarations name.
 *
 * `@nodetool-ai/dsl` takes these from `@nodetool-ai/protocol`, which a guest
 * program cannot import, so the pack declares the shapes it needs here. Media
 * refs keep their `type` discriminator, which is what tells an image from an
 * audio clip or from a handle; every other field is open.
 */

interface MediaRef<T extends string> {
  type: T;
  uri?: string;
  asset_id?: string | null;
  temp_id?: string | null;
  data?: unknown;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export type ImageRef = MediaRef<"image">;
export type AudioRef = MediaRef<"audio">;
export type VideoRef = MediaRef<"video">;
export type TextRef = MediaRef<"text">;
export type DataframeRef = MediaRef<"dataframe">;
export type FolderRef = MediaRef<"folder">;

export interface StoryboardRef {
  [key: string]: unknown;
}

export interface Entity {
  [key: string]: unknown;
}

export interface GameSlotSpec {
  [key: string]: unknown;
}

export interface SlotFill {
  [key: string]: unknown;
}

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

// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";
import type { DataframeRef, FolderRef } from "../../types.js";

// For Each Row — nodetool.data.ForEachRow
export type ForEachRowInputs = {
  /** The input dataframe. */
  dataframe?: DataframeRef;
};

export interface ForEachRowOutputs {
  row: Record<string, any>;
  index: any;
}

/**
 * Iterate over rows of a dataframe.
 * iterator, loop, dataframe, sequence, rows
 *
 * Use cases:
 * - Process each row of a dataframe individually
 * - Trigger actions for every record in a dataset
 */
export function forEachRow(inputs: ForEachRowInputs): Promise<ForEachRowOutputs> {
  return callNode<ForEachRowOutputs>("nodetool.data.ForEachRow", inputs);
}

forEachRow.stream = function (inputs: ForEachRowInputs): AsyncIterable<Partial<ForEachRowOutputs>> {
  return streamNode<Partial<ForEachRowOutputs>>("nodetool.data.ForEachRow", inputs);
};

// Load CSV Assets — nodetool.data.LoadCSVAssets
export type LoadCSVAssetsInputs = {
  /** The asset folder to load the dataframes from. */
  folder?: FolderRef;
};

export interface LoadCSVAssetsOutputs {
  dataframe: DataframeRef;
  name: string;
  dataframes: any[];
  names: any[];
}

/**
 * Load dataframes from an asset folder.
 * load, dataframe, file, import
 *
 * Use cases:
 * - Load multiple dataframes from a folder
 * - Process multiple datasets in sequence
 * - Batch import of data files
 */
export function loadCSVAssets(inputs: LoadCSVAssetsInputs): Promise<LoadCSVAssetsOutputs> {
  return callNode<LoadCSVAssetsOutputs>("nodetool.data.LoadCSVAssets", inputs);
}

loadCSVAssets.stream = function (inputs: LoadCSVAssetsInputs): AsyncIterable<Partial<LoadCSVAssetsOutputs>> {
  return streamNode<Partial<LoadCSVAssetsOutputs>>("nodetool.data.LoadCSVAssets", inputs);
};

// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { DataframeRef, FolderRef } from "../types.js";
export type ForEachRowInputs = {
    /** The input dataframe. */
    dataframe?: Connectable<DataframeRef>;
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
export declare function forEachRow(inputs: ForEachRowInputs, options?: NodeOptions): NodeWithOutputs<ForEachRowOutputs>;
export type LoadCSVAssetsInputs = {
    /** The asset folder to load the dataframes from. */
    folder?: Connectable<FolderRef>;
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
export declare function loadCSVAssets(inputs: LoadCSVAssetsInputs, options?: NodeOptions): NodeWithOutputs<LoadCSVAssetsOutputs>;

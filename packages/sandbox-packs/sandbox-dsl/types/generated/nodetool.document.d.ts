// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
export type LoadDocumentFileInputs = {
    /** Path to the document to read */
    path?: Connectable<string>;
};
export interface LoadDocumentFileOutputs {
    output: any;
}
/**
 * Read an editable document from the project or disk.
 * files, document, markdown, read, input, load, file
 */
export declare function loadDocumentFile(inputs: LoadDocumentFileInputs, options?: NodeOptions): NodeWithOutputs<LoadDocumentFileOutputs, "output">;
export type SaveDocumentInputs = {
    /** The document to save */
    document: Connectable<unknown>;
    /** Markdown text to save. Used instead of the document input when it is not empty. */
    text?: Connectable<string>;
    /** A project document to write into. Leave empty to write a new file to folder plus filename. */
    target?: Connectable<unknown>;
    /** Replace the target document's content, or append to it. */
    mode?: Connectable<"replace" | "append">;
    /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
    save_to_workspace?: Connectable<boolean>;
    /** Folder where the file will be saved */
    folder?: Connectable<string>;
    /** Name of the file to save. Supports strftime format codes. */
    filename?: Connectable<string>;
    /** Overwrite the file if it already exists, otherwise file will be renamed */
    overwrite?: Connectable<boolean>;
};
export interface SaveDocumentOutputs {
    output: any;
    path: string;
}
/**
 * Write a document into the project folder, a project document or a folder on disk.
 * files, document, write, output, save, file, markdown
 *
 * With a target document, the content replaces or is appended to that document, and each run keeps the content before it as a version. Without a target the node writes folder plus filename.
 *
 * The filename can include time and date variables:
 * %Y - Year, %m - Month, %d - Day
 * %H - Hour, %M - Minute, %S - Second
 */
export declare function saveDocument(inputs: SaveDocumentInputs, options?: NodeOptions): NodeWithOutputs<SaveDocumentOutputs>;
export type ListDocumentsInputs = {
    /** Directory to scan. A relative path, such as notes or ., is a folder in the project. */
    folder?: Connectable<string>;
    /** File pattern to match (e.g. *.txt) */
    pattern?: Connectable<string>;
    /** Search subdirectories */
    recursive?: Connectable<boolean>;
};
export interface ListDocumentsOutputs {
    document: any;
    documents: any[];
}
/**
 * List documents in a directory. A folder relative to the project lists the project's documents.
 * files, list, directory
 */
export declare function listDocuments(inputs: ListDocumentsInputs, options?: NodeOptions): NodeWithOutputs<ListDocumentsOutputs>;

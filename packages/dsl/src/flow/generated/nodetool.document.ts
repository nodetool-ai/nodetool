// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Load Document File — nodetool.document.LoadDocumentFile
export type LoadDocumentFileInputs = {
  /** Path to the document to read */
  path?: string;
};

export interface LoadDocumentFileOutputs {
  output: any;
}

/**
 * Read an editable document from the project or disk.
 * files, document, markdown, read, input, load, file
 */
export function loadDocumentFile(inputs: LoadDocumentFileInputs): Promise<LoadDocumentFileOutputs> {
  return callNode<LoadDocumentFileOutputs>("nodetool.document.LoadDocumentFile", inputs);
}

// Save Document — nodetool.document.SaveDocument
export type SaveDocumentInputs = {
  /** The document to save */
  document: unknown;
  /** Markdown text to save. Used instead of the document input when it is not empty. */
  text?: string;
  /** A project document to write into. Leave empty to write a new file to folder plus filename. */
  target?: unknown;
  /** Replace the target document's content, or append to it. */
  mode?: "replace" | "append";
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Folder where the file will be saved */
  folder?: string;
  /** Name of the file to save. Supports strftime format codes. */
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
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
export function saveDocument(inputs: SaveDocumentInputs): Promise<SaveDocumentOutputs> {
  return callNode<SaveDocumentOutputs>("nodetool.document.SaveDocument", inputs);
}

// List Documents — nodetool.document.ListDocuments
export type ListDocumentsInputs = {
  /** Directory to scan. A relative path, such as notes or ., is a folder in the project. */
  folder?: string;
  /** File pattern to match (e.g. *.txt) */
  pattern?: string;
  /** Search subdirectories */
  recursive?: boolean;
};

export interface ListDocumentsOutputs {
  document: any;
  documents: any[];
}

/**
 * List documents in a directory. A folder relative to the project lists the project's documents.
 * files, list, directory
 */
export function listDocuments(inputs: ListDocumentsInputs): Promise<ListDocumentsOutputs> {
  return callNode<ListDocumentsOutputs>("nodetool.document.ListDocuments", inputs);
}

listDocuments.stream = function (inputs: ListDocumentsInputs): AsyncIterable<Partial<ListDocumentsOutputs>> {
  return streamNode<Partial<ListDocumentsOutputs>>("nodetool.document.ListDocuments", inputs);
};

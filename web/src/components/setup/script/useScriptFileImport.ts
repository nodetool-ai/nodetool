/**
 * Step 1's two import paths (PRD § 9.1).
 *
 * `Paste or upload text` takes TXT, PDF, DOCX and FDX. PDF and DOCX go to
 * `POST /api/documents/extract-text` — pdfium and mammoth are Node-only and
 * the browser never bundles them — while FDX, TXT and the subtitle formats are
 * read in the browser, since XML and plain text need no server. Every one of
 * them becomes a source through `importedFromFile`, so a file picked here and a
 * file the project composer carries in are read by the same rule.
 *
 * Whatever the path, the words land on the document as `setup.source`, and the
 * writer step then splits and attributes them rather than rewriting them
 * (§ 9.2, criterion 4). They are not the brief: the brief says what to write,
 * the source is what must survive writing, and an import replaces only the
 * source (F3). A refused file writes nothing.
 */

import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { refusalText } from "../refusalText";

import { restFetch } from "../../../lib/rest-fetch";
import { useScriptStore } from "../../../editor_host/script/ScriptStore";
import { promptForMissingRuntimePackage } from "../../../stores/RuntimePackagePromptStore";
import {
  importedFromFile,
  importedFromText,
  scriptSourcePatch,
  type ImportedScript
} from "../../../lib/script/importedScript";

/** What the text picker offers. TXT and FDX never reach the route. */
export const SCRIPT_TEXT_ACCEPT = ".txt,.pdf,.docx,.fdx,application/pdf,text/plain";

/** What the subtitle picker offers. */
export const SCRIPT_SUBTITLE_ACCEPT = ".srt,.vtt,text/vtt";

/** Mirrors `EXTRACT_TEXT_MAX_BYTES` on the route, so an oversize file is
 *  refused before it is uploaded. */
export const SCRIPT_MAX_BYTES = 25 * 1024 * 1024;

const endsWith = (file: File, ...extensions: string[]): boolean =>
  extensions.some((extension) => file.name.toLowerCase().endsWith(extension));

/**
 * The route's `{ code, detail }` body, or a status-only fallback. A body that
 * names a missing parser package also opens the install dialog.
 */
async function extractionError(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      typeof (body as { detail?: unknown }).detail === "string"
    ) {
      promptForMissingRuntimePackage(
        (body as { runtime_package?: unknown }).runtime_package
      );
      return (body as { detail: string }).detail;
    }
  } catch {
    // A body that is not JSON says nothing more than the status does.
  }
  return fallback;
}

export interface ScriptFileImportResult {
  importing: boolean;
  error: string | null;
  clearError: () => void;
  /** Reads a TXT, PDF, DOCX or FDX onto the script. Never throws. */
  importText: (file: File) => Promise<void>;
  /** Reads an SRT or VTT onto the script. Never throws. */
  importSubtitles: (file: File) => Promise<void>;
  /** Records pasted text as an import, so the writer keeps it verbatim. */
  pasteText: (text: string) => void;
}

export function useScriptFileImport(scriptId: string): ScriptFileImportResult {
  const { t } = useTranslation();
  const unsupported = t("flowShell.imports.unsupportedScript");
  const unreadable = `${t("flowShell.imports.unreadable")} ${unsupported}`;
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each import or paste takes the next number. A file read that finishes
  // after a newer one started, or after a paste, is dropped rather than
  // overwriting the newer words.
  const sequence = useRef(0);

  const apply = useCallback(
    (imported: ImportedScript) => {
      // A source with no lines reads back as no source at all, so writing it
      // would silently drop the one already on the script.
      if (imported.lines.length === 0) {
        setError(t("flowShell.imports.noLines"));
        return;
      }
      useScriptStore.getState().setSetup(scriptId, scriptSourcePatch(imported));
    },
    [scriptId, t]
  );

  const tooLarge = useCallback((file: File): boolean => {
    if (file.size <= SCRIPT_MAX_BYTES) {
      return false;
    }
    setError(
      t("flowShell.imports.tooLarge", {
        limit: Math.floor(SCRIPT_MAX_BYTES / (1024 * 1024))
      })
    );
    return true;
  }, [t]);

  const importText = useCallback(
    async (file: File): Promise<void> => {
      const run = ++sequence.current;
      const current = (): boolean => run === sequence.current;
      setError(null);
      if (tooLarge(file)) return;
      setImporting(true);
      try {
        if (endsWith(file, ".fdx", ".txt")) {
          const content = await file.text();
          if (current()) {
            apply(importedFromFile(file.name, content));
          }
          return;
        }
        const form = new FormData();
        form.append("file", file);
        const response = await restFetch("/api/documents/extract-text", {
          method: "POST",
          body: form
        });
        if (!response.ok) {
          const reason = await extractionError(response, unreadable);
          if (current()) {
            setError(reason);
          }
          return;
        }
        const body: unknown = await response.json();
        if (!current()) {
          return;
        }
        const text =
          typeof body === "object" &&
          body !== null &&
          typeof (body as { text?: unknown }).text === "string"
            ? (body as { text: string }).text
            : "";
        if (text.trim() === "") {
          setError(unreadable);
          return;
        }
        apply(importedFromText(text));
      } catch (cause) {
        if (current()) {
          setError(cause instanceof Error ? cause.message : unsupported);
        }
      } finally {
        if (current()) {
          setImporting(false);
        }
      }
    },
    [apply, tooLarge]
  );

  const importSubtitles = useCallback(
    async (file: File): Promise<void> => {
      const run = ++sequence.current;
      const current = (): boolean => run === sequence.current;
      setError(null);
      if (tooLarge(file)) return;
      setImporting(true);
      try {
        const content = await file.text();
        if (current()) {
          apply(importedFromFile(file.name, content));
        }
      } catch (cause) {
        if (current()) {
          setError(
            cause instanceof Error
              ? refusalText(cause.message, t)
              : t("flowShell.imports.subtitleUnreadable")
          );
        }
      } finally {
        if (current()) {
          setImporting(false);
        }
      }
    },
    [apply, tooLarge]
  );

  const pasteText = useCallback(
    (text: string) => {
      setError(null);
      if (text.trim() === "") return;
      // The pasted words are the newest: a file still being read is dropped.
      sequence.current += 1;
      setImporting(false);
      apply(importedFromText(text));
    },
    [apply]
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    importing,
    error,
    clearError,
    importText,
    importSubtitles,
    pasteText
  };
}

export default useScriptFileImport;

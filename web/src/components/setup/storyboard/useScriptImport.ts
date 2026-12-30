/**
 * Step 1's `Upload your file` path (PRD § 7.1, § 7.6, D16).
 *
 * PDF and DOCX go to `POST /api/documents/extract-text` — pdfium and mammoth
 * are Node-only and the browser never bundles them. FDX is XML, so it is
 * parsed here by `parseFdx` and its scenes and dialogue are written onto the
 * board: step 2 then directs camera work only and `verifyImportedText`
 * restores anything the answer changed (D10).
 *
 * The import record on the document says which of the two happened and whether
 * the words are the creator's. It carries no copy of them: the screenplay and
 * the brief this writes are the imported text, so an edit to either is what
 * the next run preserves.
 *
 * A refused file writes nothing. The notices are the route's own words, so a
 * scanned PDF reads the same wherever it is refused.
 */

import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Screenplay } from "@nodetool-ai/protocol";

import { restFetch } from "../../../lib/rest-fetch";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { promptForMissingRuntimePackage } from "../../../stores/RuntimePackagePromptStore";
import { setImportSource } from "../../../lib/storyboard/importSource";
import { parseFdx } from "@nodetool-ai/storyboard-editor/parsers";

/** What the file picker offers. FDX never reaches the route. */
export const SCRIPT_ACCEPT = ".pdf,.docx,.fdx,application/pdf";

/** The § 7.6 wording for a file no importer reads. */
/**
 * Mirrors `EXTRACT_TEXT_MAX_BYTES` on the route. Checked here so an oversize
 * file is refused before it is uploaded, as § 7.6 requires.
 */
export const SCRIPT_MAX_BYTES = 25 * 1024 * 1024;

const isFdx = (file: File): boolean =>
  file.name.toLowerCase().endsWith(".fdx");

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

/** The board's setup stage, read when a file is picked and when it lands. */
const stageOf = (boardId: string): string | undefined =>
  useStoryboardStore.getState().getBoard(boardId)?.setupStage;

export interface ScriptImportResult {
  importing: boolean;
  error: string | null;
  clearError: () => void;
  /** Reads one picked file onto the board. Never throws. */
  importFile: (file: File) => Promise<void>;
}

export function useScriptImport(boardId: string): ScriptImportResult {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const importFile = useCallback(
    async (file: File): Promise<void> => {
      setError(null);
      const unsupported = t("flowShell.imports.unsupportedScreenplay");
      const unreadable = `${t("flowShell.imports.unreadable")} ${unsupported}`;
      if (file.size > SCRIPT_MAX_BYTES) {
        setError(
          t("flowShell.imports.tooLarge", {
            limit: Math.floor(SCRIPT_MAX_BYTES / (1024 * 1024))
          })
        );
        return;
      }
      const store = useStoryboardStore.getState();
      // Reading a PDF or DOCX takes a round trip. A creator who moved on in
      // the meantime has written the brief they meant to keep, so a file that
      // lands on another step writes nothing.
      const pickedAt = stageOf(boardId);
      const movedOn = (): boolean => stageOf(boardId) !== pickedAt;
      setImporting(true);
      try {
        if (isFdx(file)) {
          const parsed = parseFdx(await file.text());
          if (movedOn()) {
            return;
          }
          const screenplay: Screenplay = {
            type: "screenplay",
            id: `fdx-${boardId}`,
            title: "",
            shots: parsed.shots,
            scenes: parsed.scenes
          };
          store.setSetup(boardId, { brief: parsed.text });
          store.setScreenplay(boardId, screenplay);
          // The words and the scene order are the creator's from here on: the
          // run uses `parsed` verbatim, so step 1 shows the file it came from
          // and holds the text until the creator says otherwise (F3).
          setImportSource(boardId, {
            kind: "fdx",
            fileName: file.name,
            importedAt: new Date().toISOString(),
            preserveWords: true
          });
          return;
        }

        const form = new FormData();
        form.append("file", file);
        const response = await restFetch("/api/documents/extract-text", {
          method: "POST",
          body: form
        });
        if (!response.ok) {
          setError(await extractionError(response, unreadable));
          return;
        }
        const body: unknown = await response.json();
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
        if (movedOn()) {
          return;
        }
        store.setSetup(boardId, { brief: text });
        // Plain text has no structure to keep, so the post-check only flags
        // the source lines the Director's shots left out (PRD § 7.2).
        setImportSource(boardId, {
          kind: "text",
          fileName: file.name,
          importedAt: new Date().toISOString(),
          preserveWords: false
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : unsupported);
      } finally {
        setImporting(false);
      }
    },
    [boardId, t]
  );

  const clearError = useCallback(() => setError(null), []);

  return { importing, error, clearError, importFile };
}

export default useScriptImport;

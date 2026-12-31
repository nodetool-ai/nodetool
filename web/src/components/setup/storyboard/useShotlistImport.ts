/**
 * Step 1's `Import your shotlist` path (PRD § 7.1, § 7.7.8).
 *
 * A shotlist is already a plan, so the import skips the Director entirely: the
 * rows become scenes and shots and the board opens directly (`stage: "done"`).
 * Whatever the file could not give — an unreadable duration, a vocabulary
 * value that is not one of the options, a row with no description — is shown
 * as a report rather than failing the file.
 *
 * A file whose every value was accepted has nothing to resolve, so it opens
 * the board at once. A file that discarded something shows the report first,
 * because those rows are the creator's to review before the board opens.
 */

import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { refusalText } from "../refusalText";
import type { Screenplay } from "@nodetool-ai/protocol";

import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { clearImport } from "../../../lib/storyboard/importSource";
import { storyboardCreativeContextOf } from "../../../editor_host/storyboard/directionFingerprint";
import { productionReviewFingerprint } from "../video/productionAuthoring";
import {
  parseShotlistCsv,
  type ShotlistReportEntry
} from "@nodetool-ai/storyboard-editor/parsers";

/** What the file picker offers. */
export const SHOTLIST_ACCEPT = ".csv,text/csv";

/** The template `Download template` serves, from the web public folder. */
export const SHOTLIST_TEMPLATE_URL = "/storyboard-shotlist-template.csv";

/**
 * Finish setup straight onto the board. The imported rows are already the
 * plan the creator wrote, so the production fingerprint is recorded and setup
 * completes with `stage: "done"`.
 */
const finishShotlistImport = (boardId: string): void => {
  const store = useStoryboardStore.getState();
  const board = store.getBoard(boardId);
  store.setSetup(boardId, {
    production_review_fingerprint: productionReviewFingerprint({
      brief: board?.brief ?? "",
      genre: board?.genre ?? "",
      creativeContext:
        board?.creativeContext ?? storyboardCreativeContextOf(board?.screenplay),
      shots: board?.shots
    }),
    stage: "done"
  });
};

export interface ShotlistImportResult {
  importing: boolean;
  error: string | null;
  /** Set on a successful import, including when nothing was discarded. */
  report: ShotlistReportEntry[] | null;
  shotCount: number;
  clearError: () => void;
  /** Closes the report and opens the storyboard board. */
  dismissReport: () => void;
  importFile: (file: File) => Promise<void>;
}

export function useShotlistImport(boardId: string): ShotlistImportResult {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ShotlistReportEntry[] | null>(null);
  const [shotCount, setShotCount] = useState(0);

  const importFile = useCallback(
    async (file: File): Promise<void> => {
      setError(null);
      setReport(null);
      setImporting(true);
      try {
        const parsed = parseShotlistCsv(await file.text());
        if (!parsed.ok) {
          setError(refusalText(parsed.error, t));
          return;
        }
        if (parsed.result.shots.length === 0) {
          setError(t("flowShell.imports.csvEmpty"));
          return;
        }
        const screenplay: Screenplay = {
          type: "screenplay",
          id: `csv-${boardId}`,
          title: "",
          shots: parsed.result.shots,
          scenes: parsed.result.scenes
        };
        const store = useStoryboardStore.getState();
        store.setScreenplay(boardId, screenplay);
        // The rows are the plan, so there is nothing for the Director to
        // structure and no post-check to run on this board.
        clearImport(boardId);
        setShotCount(parsed.result.shots.length);
        if (parsed.result.report.length === 0) {
          finishShotlistImport(boardId);
          return;
        }
        setReport(parsed.result.report);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : t("flowShell.imports.csvUnreadable")
        );
      } finally {
        setImporting(false);
      }
    },
    [boardId, t]
  );

  return {
    importing,
    error,
    report,
    shotCount,
    clearError: useCallback(() => setError(null), []),
    dismissReport: useCallback(() => {
      setReport(null);
      finishShotlistImport(boardId);
    }, [boardId]),
    importFile
  };
}

export default useShotlistImport;

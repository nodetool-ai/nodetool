/**
 * `nodetool timeline validate`, `debug`, `render` and `versions` — the
 * timeline harness commands.
 *
 * `validate` checks a timeline document statically: tracks a clip points at,
 * fields a round trip through the schema would strip, timings that cannot
 * render. `debug` additionally replays a scripted `--interact` edit session
 * against the headless `ui_timeline_*` bridge and writes a bundle. Both take a
 * timeline JSON file or a `timeline_sequences` row id. `render`
 * (timeline-render.ts) renders the picture through the GPU compositor.
 * `versions` (timeline-versions.ts) reads and restores a sequence's snapshot
 * history.
 *
 * Heavy dependencies (the database, the validator core, the bridge) are
 * imported lazily inside each action, so command registration stays light and
 * unit-testable.
 */
import type { Command } from "commander";
import type { TimelineDebugReport } from "@nodetool-ai/execution/timeline-debug";
import type { TimelineSequenceRecord } from "../timeline-debug/target.js";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import { printDebugSummary } from "@nodetool-ai/cli-common/commands/debug-summary-output";
import { renderTimelineValidation } from "./timeline-validation-output.js";
import { registerTimelineRenderCommand } from "./timeline-render.js";
import { registerTimelinePreflightCommand } from "./timeline-preflight.js";
import { registerTimelinePreviewCommand } from "./timeline-preview.js";
import { registerTimelineReferenceCommand } from "./timeline-reference.js";
import { registerTimelineScoreCommand } from "./timeline-score.js";
import { registerTimelineVersionsCommands } from "./timeline-versions.js";
import { closeLocalDbSafely } from "./local-db-cleanup.js";

export { renderTimelineValidation };

interface TimelineValidateCliOptions {
  json?: boolean;
  warningsAsErrors?: boolean;
}

interface TimelineDebugCliOptions {
  interact?: string;
  out?: string;
  json?: boolean;
}

/** Read a sequence row through the local database. */
async function sequenceLoader(): Promise<
  (id: string) => Promise<TimelineSequenceRecord | null>
> {
  const { TimelineSequence } = await import("@nodetool-ai/models");
  const { setupLocalDb } = await import("@nodetool-ai/cli-local/local-db");
  let ready = false;
  return async (id: string) => {
    if (!ready) {
      await setupLocalDb({ unlockSecrets: false });
      ready = true;
    }
    const row = await TimelineSequence.findById(id);
    return row
      ? {
          id: row.id,
          name: row.name,
          fps: row.fps,
          width: row.width,
          height: row.height,
          document: row.document
        }
      : null;
  };
}

export function registerTimelineCommands(program: Command): void {
  const timeline = program
    .command("timeline")
    .description("Work with timeline sequences");

  timeline
    .command("validate <timeline_id_or_file>")
    .description(
      "Validate a timeline document without rendering it: clips on missing tracks, fields a schema round trip would strip, unrenderable timings. Takes a timeline JSON file or a timeline_sequences row id"
    )
    .option("--json", "Print the full TimelineValidation as JSON")
    .option(
      "--warnings-as-errors",
      "Exit non-zero when there are warnings (not just errors)"
    )
    .action(async (ref: string, opts: TimelineValidateCliOptions) => {
      let exitCode: number;
      try {
        const { runTimelineValidate } =
          await import("../timeline-debug/index.js");
        const { target, validation } = await runTimelineValidate(ref, {
          loadSequence: await sequenceLoader()
        });

        if (opts.json) {
          console.log(JSON.stringify({ target, validation }, null, 2));
        } else {
          console.log(renderTimelineValidation(validation).join("\n"));
        }

        const failed =
          !validation.ok ||
          (opts.warningsAsErrors === true && validation.warnings.length > 0);
        exitCode = failed ? 1 : 0;
      } catch (e) {
        exitCode = printCommandError(e, opts.json);
      } finally {
        await closeLocalDbSafely();
      }
      process.exit(exitCode);
    });

  timeline
    .command("debug <timeline_id_or_file>")
    .description(
      "Replay a scripted edit session against a timeline headlessly and collect a debug bundle (the document, the report, every step's result)"
    )
    .option(
      "--interact <json>",
      'Scripted steps: [{"tool":"add_track","input":{"type":"audio"}}] — the ui_timeline_ prefix is optional'
    )
    .option(
      "--out <dir>",
      "Bundle output directory (default: nodetool-debug/timeline-<id>-<timestamp>)"
    )
    .option("--json", "Print the full TimelineDebugReport as JSON to stdout")
    .action(async (ref: string, opts: TimelineDebugCliOptions) => {
      let exitCode: number;
      try {
        const { parseInteractionScript, runTimelineDebug } =
          await import("../timeline-debug/index.js");
        const interact = opts.interact
          ? parseInteractionScript(opts.interact)
          : undefined;

        const debugOptions: Parameters<typeof runTimelineDebug>[1] = {};
        if (interact) {
          debugOptions.interact = interact;
        }
        if (opts.out) {
          debugOptions.outDir = opts.out;
        }
        const { report, bundleDir } = await runTimelineDebug(
          ref,
          debugOptions,
          {
            loadSequence: await sequenceLoader(),
            onLog: (line) => console.error(line)
          }
        );

        if (opts.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          printDebugSummary(report, bundleDir, {
            label: "timeline",
            meta: `${report.meta.trackCount} track(s), ${report.meta.clipCount} clip(s), ${report.meta.durationMs}ms @ ${report.meta.fps}fps`,
            file: "timeline.json"
          });
        }
        exitCode = report.verdict.ok ? 0 : 1;
      } catch (e) {
        exitCode = printCommandError(e, opts.json);
      } finally {
        await closeLocalDbSafely();
      }
      process.exit(exitCode);
    });

  registerTimelineRenderCommand(timeline, sequenceLoader);
  registerTimelinePreflightCommand(timeline);
  registerTimelinePreviewCommand(timeline, sequenceLoader);
  registerTimelineReferenceCommand(timeline);
  registerTimelineScoreCommand(timeline, sequenceLoader);
  registerTimelineVersionsCommands(timeline);
}

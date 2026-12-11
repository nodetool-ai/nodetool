/**
 * The `scripts` capability module.
 *
 * Five capabilities that used to be five `Tool` subclasses in
 * `../tools/script-voice-tools.ts`: reading a script, voicing its lines through
 * the TTS provider, assembling the voiced takes into a timeline sequence, and
 * writing the lines in the first place.
 *
 * Wire names, descriptions and schemas are unchanged, and `voice_script_lines`
 * still delegates to `GenerateSpeechTool` — the one code path that knows how to
 * ask a provider for encoded audio and fall back to the streaming route.
 *
 * The voice rule (`effectiveVoice`), the staleness rule (`needsVoicing`) and
 * the script → timeline mapping (`buildScriptTimeline`) come from
 * `@nodetool-ai/timeline`, the same module the editor and the nodes use, so a
 * headlessly voiced script matches one voiced in the UI. Every heavy dependency
 * is imported inside the implementation that needs it.
 *
 * Design: docs/tool-class-retirement-design.md § "Migration".
 */

import type { JsonSchema, ProcessingContext } from "@nodetool-ai/runtime";
import type {
  ScriptDocumentSchema as ScriptDocument,
  ScriptSetup,
  ScriptLine,
  ScriptSection,
  Speaker as ScriptSpeaker,
  Take as ScriptTake,
  VoiceBinding as ScriptVoiceBinding
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type {
  Screenplay,
  ScriptLinkDocument,
  Shot,
  ShotScaffold
} from "@nodetool-ai/protocol";
import type { CaptionWord } from "@nodetool-ai/timeline";
import {
  normalizeCameraDirection,
  paceSpeed,
  providerAppliesPace
} from "@nodetool-ai/protocol";
import {
  isFunction,
  isNonBlankString,
  isNonEmptyString,
  isNumber,
  isObjectLike,
  isRecord,
  isString
} from "../utils/type-guards.js";
import { UNGATED, createCapabilityRun } from "./invoke.js";
import { stampScriptStoryboardId } from "./script-link.js";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import {
  listScriptsSpec,
  createScriptSpec,
  getScriptSpec,
  voiceScriptLinesSpec,
  assembleScriptTimelineSpec,
  editScriptSpec,
  writeScriptSpec,
  deriveStoryboardFromScriptSpec,
  DEFAULT_ASR_PROVIDER,
  DEFAULT_ASR_MODEL,
  deleteScriptSpec
} from "./scripts.specs.js";
import { clampConcurrency, mapWithConcurrency } from "./concurrency.js";

import { resolveProjectId } from "./project-scope.js";
import { editWithRename, parseRename } from "./rename.js";
import { requireCapabilityMethod } from "./store-port.js";
/** Lines one call may voice, so a whole-script call cannot run away. */
const MAX_LINES_PER_CALL = 60;
/** Tokens the writer may spend on one script. */
const MAX_WRITER_TOKENS = 8192;
/** The length a script is written to when no step wrote one. */
const DEFAULT_SCRIPT_SECONDS = 60;
/** The guided-setup stages, in order. Mirrors `scriptSetupStage`. */
const SETUP_STAGES: ReadonlyArray<ScriptSetup["stage"]> = [
  "idea",
  "format",
  "review",
  "voices",
  "done"
];
/** The reading paces a script can be written and estimated at. */
const SETUP_PACES: readonly string[] = ["slow", "normal", "fast"];
/** Attempts to land a document write: the first try plus one re-read-and-reapply (ADR 0001). */
const CAS_ATTEMPTS = 2;

type ToolError = { error: string };

const isError = (value: unknown): value is ToolError =>
  !!value &&
  typeof value === "object" &&
  typeof (value as ToolError).error === "string";

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

interface StoredScriptRow {
  id: string;
  user_id?: string;
  project_id: string;
  name: string;
  timeline_id: string | null;
  storyboard_id: string | null;
  updated_at: string;
}

interface ScriptHandle {
  row: StoredScriptRow;
  doc: ScriptDocument;
}

const emptyScriptDocument = (): ScriptDocument => ({
  cast: [],
  sections: []
});

function toScriptHandle(raw: unknown): ScriptHandle {
  const rec = (isRecord(raw) ? raw : {}) as Record<string, unknown>;
  const rawDoc = rec["document"];
  const doc = (
    typeof rawDoc === "string"
      ? JSON.parse(rawDoc)
      : isRecord(rawDoc)
        ? rawDoc
        : emptyScriptDocument()
  ) as ScriptDocument;
  const projectId =
    typeof rec["project_id"] === "string"
      ? rec["project_id"]
      : typeof rec["projectId"] === "string"
        ? rec["projectId"]
        : "default";
  const timelineId =
    typeof rec["timeline_id"] === "string"
      ? rec["timeline_id"]
      : typeof rec["timelineId"] === "string"
        ? rec["timelineId"]
        : null;
  const storyboardId =
    typeof rec["storyboard_id"] === "string"
      ? rec["storyboard_id"]
      : typeof rec["storyboardId"] === "string"
        ? rec["storyboardId"]
        : null;
  const updatedAt =
    typeof rec["updated_at"] === "string"
      ? rec["updated_at"]
      : typeof rec["updatedAt"] === "string"
        ? rec["updatedAt"]
        : "";
  return {
    row: {
      id: String(rec["id"] ?? ""),
      ...(typeof rec["user_id"] === "string"
        ? { user_id: rec["user_id"] }
        : {}),
      project_id: projectId,
      name: String(rec["name"] ?? ""),
      timeline_id: timelineId,
      storyboard_id: storyboardId,
      updated_at: updatedAt
    },
    doc
  };
}

async function loadScript(
  run: CapabilityRun,
  scriptId: unknown
): Promise<ScriptHandle | ToolError> {
  if (!isNonEmptyString(scriptId)) {
    return { error: "script_id is required (use list_scripts to find one)." };
  }
  const userId = run.context.userId;
  if (!userId) return { error: "No user is bound to this session." };
  const getScriptFn = await requireCapabilityMethod(run, "getScript");
  const raw = await getScriptFn({ userId, id: scriptId });
  if (!raw) {
    return { error: `Script ${scriptId} was not found.` };
  }
  return toScriptHandle(raw);
}

/** Resolve a line reference: line id, 0-based reading-order index, or its text. */
function findLine(lines: ScriptLine[], target: string): ScriptLine | undefined {
  const byId = lines.find((l) => l.id === target);
  if (byId) return byId;
  const index = Number(target);
  if (Number.isInteger(index) && index >= 0 && index < lines.length) {
    return lines[index];
  }
  const text = target.trim().toLowerCase();
  return lines.find((l) => l.text.trim().toLowerCase() === text);
}

/**
 * Append a take to one line and persist the script.
 *
 * Lines are voiced concurrently against a single row, so the write is a CAS on
 * `updated_at`: on conflict the row is re-read and the take appended to the
 * fresher document, never to the stale copy the synthesis started from.
 */
async function appendTake(
  run: CapabilityRun,
  scriptId: string,
  lineId: string,
  take: ScriptTake
): Promise<ScriptLine | ToolError> {
  const userId = run.context.userId;
  if (!userId) return { error: "No user is bound to this session." };
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const current = await loadScript(run, scriptId);
    if (isError(current)) return current;
    const { row, doc } = current;
    let updated: ScriptLine | undefined;
    const sections = doc.sections.map((section) => ({
      ...section,
      lines: section.lines.map((line) => {
        if (line.id !== lineId) return line;
        updated = {
          ...line,
          takes: [...line.takes, take],
          currentTakeId: take.id
        };
        return updated;
      })
    }));
    if (!updated)
      return { error: `Line ${lineId} is no longer in the script.` };
    const nextDoc = { ...doc, sections };
    if (run.store !== undefined) {
      const updateScriptFn = await requireCapabilityMethod(run, "updateScript");
      const saved = await updateScriptFn({
        userId,
        id: scriptId,
        document: nextDoc,
        baseUpdatedAt: row.updated_at
      });
      if (saved) return updated;
    } else {
      const { Script } = await import("@nodetool-ai/models");
      const saved = await Script.updateFieldsIfUnchanged(
        scriptId,
        row.updated_at,
        { document: JSON.stringify(nextDoc) },
        // The take op rides on the write so an open editor merges this into its
        // draft per line instead of treating the whole script as replaced.
        {
          ops: [
            {
              tool: "append_take",
              input: { line_id: lineId, take_id: take.id }
            }
          ]
        }
      );
      if (saved) return updated;
    }
  }
  return {
    error: `Script ${scriptId} is being modified concurrently; the take was synthesized but could not be saved. Retry the call.`
  };
}

/**
 * Duration of the synthesized audio.
 *
 * The container's own duration is the accurate answer and is what the
 * editor's browser probe and the VoiceScript node both measure. For audio the
 * probe cannot read, the last word timing is a close second, and the
 * placeholder is the floor — a take is still playable and still assemblable
 * without an exact length.
 */
async function measureDurationMs(
  bytes: Uint8Array,
  words: CaptionWord[]
): Promise<number> {
  const { PLACEHOLDER_LINE_MS } = await import("@nodetool-ai/timeline");
  try {
    const { probeMedia } = await import("@nodetool-ai/runtime/media");
    const { durationSec } = await probeMedia(bytes);
    if (durationSec !== null && durationSec > 0) {
      return Math.round(durationSec * 1000);
    }
  } catch {
    // Audio the probe cannot read: fall through to the estimates.
  }
  const lastWordEnd = words.length > 0 ? words[words.length - 1].endMs : 0;
  return lastWordEnd > 0 ? lastWordEnd : PLACEHOLDER_LINE_MS;
}

/** Word timings for a take. Best-effort: a failed pass leaves the take playable. */
async function transcribeWords(
  context: ProcessingContext,
  audio: Uint8Array,
  provider: string,
  model: string
): Promise<CaptionWord[]> {
  try {
    const asr = await context.getProvider(provider);
    const result = await asr.automaticSpeechRecognition({
      audio,
      model,
      word_timestamps: true
    });
    return (result.chunks ?? [])
      .map((chunk) => ({
        word: chunk.text.trim(),
        startMs: Math.round(chunk.timestamp[0] * 1000),
        endMs: Math.round(chunk.timestamp[1] * 1000)
      }))
      .filter((w) => w.word.length > 0);
  } catch {
    return [];
  }
}

/** Per-line outcome, one row per selected line. */
interface LineOutcome {
  line_id: string;
  index: number;
  text: string;
  ok: boolean;
  take_id?: string;
  asset_id?: string;
  duration_ms?: number;
  word_count?: number;
  error?: string;
}

/** The pace speed a voicing of this script sends now, null for the default. */
const scriptSpeed = (doc: ScriptDocument): number | null =>
  paceSpeed(doc.setup?.pace) ?? null;

/** The voicing state of a line, as the editor's gutter shows it. */
function lineStatus(
  line: ScriptLine,
  voice: ScriptVoiceBinding | null,
  speed: number | null,
  helpers: {
    currentTake: (line: ScriptLine) => ScriptTake | undefined;
    needsVoicing: (
      line: ScriptLine,
      voice: ScriptVoiceBinding,
      speed?: number | null
    ) => boolean;
  }
): "draft" | "stale" | "voiced" | "no_voice" {
  if (!voice) return "no_voice";
  if (!helpers.currentTake(line)) return "draft";
  return helpers.needsVoicing(line, voice, speed) ? "stale" : "voiced";
}

// ---------------------------------------------------------------------------
// Script ↔ storyboard link
// ---------------------------------------------------------------------------

/** What a script's link to a storyboard looks like from the script's side. */
interface StoryboardLinkSummary {
  linked: boolean;
  storyboard_id: string | null;
  /** Lines the linked board covers with no shot. */
  orphan_line_ids: string[];
  /** Shots whose projected text no longer matches the lines they cover. */
  drifted_shot_ids: string[];
  /** The shot covering each line, for the lines a shot covers. */
  shot_id_by_line_id: Record<string, string>;
  issues: string[];
}

const EMPTY_LINK: StoryboardLinkSummary = {
  linked: false,
  storyboard_id: null,
  orphan_line_ids: [],
  drifted_shot_ids: [],
  shot_id_by_line_id: {},
  issues: []
};

/**
 * The board this script points at, and what its link looks like now.
 *
 * The board owns the link (design §1.1) and `scripts.storyboard_id` is the
 * back-pointer (design §1.2), so this is one read by id. A pointer at a board
 * that is gone, or at one that no longer names this script, is reported as an
 * issue rather than silently dropped — the script still works, only the link
 * affordances do not.
 */
async function storyboardLinkFor(
  run: CapabilityRun,
  userId: string | undefined,
  storyboardId: string | null,
  scriptId: string,
  doc: ScriptDocument
): Promise<StoryboardLinkSummary> {
  if (!userId || !storyboardId) return EMPTY_LINK;
  const { orphanedLineIds, shotDialogueDrifted, validateScriptLink } =
    await import("@nodetool-ai/protocol");

  const stale = (message: string): StoryboardLinkSummary => ({
    ...EMPTY_LINK,
    storyboard_id: storyboardId,
    issues: [message]
  });

  const getStoryboardFn = await requireCapabilityMethod(run, "getStoryboard");
  const boardRaw = await getStoryboardFn({ userId, id: storyboardId });
  if (!boardRaw) {
    return stale(
      `Storyboard ${storyboardId} is no longer available, so the script's back-pointer is stale.`
    );
  }
  const boardRec = (isRecord(boardRaw) ? boardRaw : {}) as Record<
    string,
    unknown
  >;
  const rawBoardDoc = boardRec["document"];
  const boardDoc = (
    typeof rawBoardDoc === "string"
      ? JSON.parse(rawBoardDoc)
      : isRecord(rawBoardDoc)
        ? rawBoardDoc
        : {}
  ) as { screenplay?: Screenplay; shots?: Shot[] };
  if (boardDoc.screenplay?.script_id !== scriptId) {
    return stale(
      `Storyboard ${storyboardId} does not link this script back, so the back-pointer is stale.`
    );
  }

  const screenplay: Screenplay = {
    ...boardDoc.screenplay,
    shots: Array.isArray(boardDoc.shots) ? boardDoc.shots : []
  };
  const scriptDoc: ScriptLinkDocument = { sections: doc.sections };
  const linesById = new Map(
    doc.sections.flatMap((section) =>
      section.lines.map((line) => [line.id, line] as const)
    )
  );
  const shotIdByLineId: Record<string, string> = {};
  for (const shot of screenplay.shots) {
    for (const lineId of shot.script_line_ids ?? []) {
      shotIdByLineId[lineId] = shot.id;
    }
  }
  const validation = validateScriptLink(screenplay, scriptDoc);
  return {
    linked: true,
    storyboard_id: String(boardRec["id"] ?? storyboardId),
    orphan_line_ids: orphanedLineIds(screenplay, scriptDoc),
    drifted_shot_ids: screenplay.shots
      .filter((shot) => shotDialogueDrifted(shot, linesById))
      .map((shot) => shot.id),
    shot_id_by_line_id: shotIdByLineId,
    issues: [...validation.errors, ...validation.warnings].map(
      (issue) => issue.message
    )
  };
}

const listScripts: CapabilityExport = {
  spec: listScriptsSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const { currentTake, effectiveVoice, needsVoicing, scriptLines } =
      await import("@nodetool-ai/timeline");
    const limit = Math.max(1, Math.min(Number(params["limit"]) || 20, 100));
    const listScriptsFn = await requireCapabilityMethod(run, "listScripts");
    const rows = (await listScriptsFn({ userId, limit })).map(toScriptHandle);
    return {
      scripts: rows.map(({ row, doc }) => {
        const lines = scriptLines(doc.sections);
        return {
          id: row.id,
          name: row.name,
          cast: doc.cast.length,
          lines: lines.length,
          voiced: lines.filter(
            (line) =>
              lineStatus(line, effectiveVoice(line, doc.cast), scriptSpeed(doc), {
                currentTake,
                needsVoicing
              }) === "voiced"
          ).length,
          timeline_id: row.timeline_id ?? undefined,
          updated_at: row.updated_at
        };
      })
    };
  }
};

const createScript: CapabilityExport = {
  spec: createScriptSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const name = params["name"];
    if (!isNonBlankString(name)) {
      return { error: "name is required and must be a non-empty string." };
    }

    const requestedId = isNonBlankString(params["id"])
      ? params["id"].trim()
      : undefined;
    const createScriptFn = await requireCapabilityMethod(run, "createScript");
    try {
      const created = toScriptHandle(
        await createScriptFn({
          userId,
          ...(requestedId !== undefined && { id: requestedId }),
          projectId: resolveProjectId(run, params),
          name: name.trim(),
          document: emptyScriptDocument()
        })
      );
      return {
        ok: true,
        script_id: created.row.id,
        name: created.row.name,
        project_id: created.row.project_id,
        updated_at: created.row.updated_at
      };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }
};

const getScript: CapabilityExport = {
  spec: getScriptSpec,
  impl: async (run, params) => {
    const handle = await loadScript(run, params["script_id"]);
    if (isError(handle)) return handle;
    const { row, doc } = handle;
    const { currentTake, effectiveVoice, needsVoicing, scriptLines } =
      await import("@nodetool-ai/timeline");
    const link = await storyboardLinkFor(
      run,
      run.context.userId,
      row.storyboard_id ?? null,
      row.id,
      doc
    );
    const orphans = new Set(link.orphan_line_ids);
    return {
      id: row.id,
      name: row.name,
      timeline_id: row.timeline_id ?? undefined,
      storyboard_id: link.storyboard_id,
      storyboard_link: link,
      cast: doc.cast.map((speaker) => ({
        id: speaker.id,
        name: speaker.name,
        voice: speaker.voice ?? null,
        entityId: (speaker as { entityId?: string | null }).entityId ?? null
      })),
      lines: scriptLines(doc.sections).map((line, index) => {
        const voice = effectiveVoice(line, doc.cast);
        return {
          id: line.id,
          index,
          speaker_id: line.speakerId ?? null,
          text: line.text,
          direction: line.direction,
          pause_after_ms: line.pauseAfterMs,
          voice,
          status: lineStatus(line, voice, scriptSpeed(doc), {
            currentTake,
            needsVoicing
          }),
          take_count: line.takes.length,
          shot_id: link.shot_id_by_line_id[line.id] ?? null,
          orphaned: link.linked && orphans.has(line.id)
        };
      })
    };
  }
};

// ---------------------------------------------------------------------------
// voice_script_lines
// ---------------------------------------------------------------------------

/** The call-level voice override, or null when the lines' own voices apply. */
function voiceOverrideFrom(
  rawParams: Record<string, unknown>
): ScriptVoiceBinding | null | ToolError {
  const params = flattenVoiceArg(rawParams);
  const provider = params["provider"];
  const model = params["model"];
  const voice = params["voice"];
  const any = [provider, model, voice].some((v) => isNonEmptyString(v));
  if (!any) return null;
  if (
    !isNonEmptyString(provider) ||
    !isNonEmptyString(model) ||
    !isNonEmptyString(voice)
  ) {
    // A provider and a model with no voice is the shape a caller sends when
    // it means "use this TTS endpoint for the whole script" — there is no
    // such thing here, because the endpoint does not pick a voice. Naming the
    // op that does say it saves the round trip the refusal used to cost.
    return {
      error:
        "A voice override needs all three of provider, model, and voice — " +
        "`voice` is the voice's own name (e.g. \"Aoede\"), which find_model " +
        "with capability=text_to_speech lists per model. To give the whole " +
        'script one model, set each speaker\'s voice once with edit_script ' +
        '{"op": "set_speaker_voice", "target": "<speaker>", "provider", ' +
        '"model", "voice"} and call this with no override at all.'
    };
  }
  return { provider, model, voice };
}

interface SelectedLine {
  line: ScriptLine;
  index: number;
}

/**
 * The lines a voicing call acts on: the explicit `targets` when given, else
 * every line that needs voicing — the default that makes a whole script one
 * call. An override applies to every named line, since the caller chose the
 * voice; without one, staleness is measured against the line's own voice.
 */
function selectLines(
  lines: ScriptLine[],
  targets: unknown,
  override: ScriptVoiceBinding | null,
  doc: ScriptDocument,
  helpers: {
    effectiveVoice: (
      line: ScriptLine,
      cast: ScriptDocument["cast"]
    ) => ScriptVoiceBinding | null;
    needsVoicing: (
      line: ScriptLine,
      voice: ScriptVoiceBinding,
      speed?: number | null
    ) => boolean;
  }
): SelectedLine[] | ToolError {
  if (targets === undefined || targets === null) {
    return lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => {
        const voice = override ?? helpers.effectiveVoice(line, doc.cast);
        return (
          line.text.trim().length > 0 &&
          !!voice &&
          helpers.needsVoicing(line, voice, scriptSpeed(doc))
        );
      });
  }
  const list = Array.isArray(targets) ? targets : [targets];
  const selected: SelectedLine[] = [];
  for (const raw of list) {
    const target = String(raw);
    const line = findLine(lines, target);
    if (!line) {
      return {
        error: `No line matches "${target}". Call get_script to list line ids and indexes.`
      };
    }
    if (selected.some((s) => s.line.id === line.id)) continue;
    selected.push({ line, index: lines.indexOf(line) });
  }
  return selected;
}

const voiceScriptLines: CapabilityExport = {
  spec: voiceScriptLinesSpec,
  impl: async (run, params) => {
    const context = run.context;
    const handle = await loadScript(run, params["script_id"]);
    if (isError(handle)) return handle;
    const { row, doc } = handle;

    const override = voiceOverrideFrom(params);
    if (isError(override)) return override;

    const { effectiveVoice, needsVoicing, scriptLines } =
      await import("@nodetool-ai/timeline");
    const lines = scriptLines(doc.sections);
    const selected = selectLines(lines, params["targets"], override, doc, {
      effectiveVoice,
      needsVoicing
    });
    if (isError(selected)) return selected;
    if (selected.length === 0) {
      // "Every line with a voice is already up to date" was true of a script
      // whose lines have no voice at all — vacuously, since there were none to
      // be out of date. Read as written it says the work is done, and a chat
      // that had just written eight unvoiced lines took it that way. The reason
      // nothing was selected is the useful half, so it is the half reported.
      const withText = lines.filter((line) => line.text.trim().length > 0);
      const voiceless = withText.filter(
        (line) => !(override ?? effectiveVoice(line, doc.cast))
      );
      if (withText.length === 0) {
        return {
          voiced: 0,
          results: [],
          note: "This script has no line with text in it yet. Write lines with edit_script, then voice them."
        };
      }
      if (voiceless.length > 0) {
        return {
          voiced: 0,
          results: [],
          skipped_without_voice: voiceless.length,
          note:
            `${voiceless.length} of ${withText.length} lines have no voice, so nothing could be voiced` +
            (voiceless.length < withText.length
              ? "; the rest are already up to date. "
              : ". ") +
            'Give each speaker a voice with edit_script {"op": "set_speaker_voice", "target": "<speaker>", provider, model, voice} — find_model with capability=text_to_speech resolves one — or pass provider, model and voice to this call to override them all.'
        };
      }
      return {
        voiced: 0,
        results: [],
        note: `All ${withText.length} lines are voiced and up to date. Name lines explicitly with \`targets\` to re-voice them.`
      };
    }
    if (selected.length > MAX_LINES_PER_CALL) {
      return {
        error: `${selected.length} lines selected, over the ${MAX_LINES_PER_CALL}-line per-call limit. Pass targets in batches.`
      };
    }

    // Synthesis stays with `generate_speech`: it is the one place that knows
    // how to ask a provider for encoded audio, fall back to streaming PCM, and
    // persist the result as an asset.
    const { generateSpeech } = await import("./media.js");
    const speechRun = createCapabilityRun({ context, gate: UNGATED });

    const speed = isNumber(params["speed"])
      ? params["speed"]
      : paceSpeed(doc.setup?.pace);
    const transcribe = params["transcribe"] !== false;
    const asrProvider = isString(params["asr_provider"])
      ? params["asr_provider"]
      : DEFAULT_ASR_PROVIDER;
    const asrModel = isString(params["asr_model"])
      ? params["asr_model"]
      : DEFAULT_ASR_MODEL;

    const results = await mapWithConcurrency(
      selected,
      clampConcurrency(params["concurrency"]),
      async ({ line, index }): Promise<LineOutcome> => {
        const base: LineOutcome = {
          line_id: line.id,
          index,
          text: line.text,
          ok: false
        };
        const text = line.text.trim();
        if (!text) return { ...base, error: "Line has no text to voice." };
        const voice = override ?? effectiveVoice(line, doc.cast);
        if (!voice) {
          return {
            ...base,
            error:
              "Line has no voice — give its speaker a voice, set a per-line override, or pass provider/model/voice to this call."
          };
        }

        try {
          const speechParams: Record<string, unknown> = {
            provider: voice.provider,
            model: voice.model,
            text,
            voice: voice.voice
          };
          if (speed !== undefined) {
            speechParams["speed"] = speed;
          }
          // The line's delivery note, for models that take a direction, as
          // the editor sends it.
          const direction = line.direction?.trim() ?? "";
          if (direction) {
            speechParams["instructions"] = direction;
          }
          const synthesized = (await generateSpeech.impl(speechRun, speechParams)) as {
            asset_id?: string;
            asset_uri?: string;
            error?: string;
          };
          if (synthesized.error) return { ...base, error: synthesized.error };
          if (!synthesized.asset_id) {
            return {
              ...base,
              error:
                "The take was synthesized but could not be saved as an asset, so it cannot be attached to the line. This host has no asset storage wired."
            };
          }

          const { bytes } = await context.resolveAssetBytes(
            synthesized.asset_uri ?? synthesized.asset_id
          );
          const audio = bytes ?? new Uint8Array();
          const words = transcribe
            ? await transcribeWords(context, audio, asrProvider, asrModel)
            : [];
          const durationMs = await measureDurationMs(audio, words);

          const { randomUUID } = await import("node:crypto");
          const take: ScriptTake = {
            id: `take_${randomUUID()}`,
            assetId: synthesized.asset_id,
            durationMs,
            words,
            textSnapshot: line.text,
            voiceSnapshot: voice,
            // What else shaped the audio, so editing either marks it stale.
            directionSnapshot: direction,
            ...(providerAppliesPace(voice.provider) && {
              speedSnapshot: speed ?? null
            }),
            createdAt: new Date().toISOString()
          };
          const saved = await appendTake(run, row.id, line.id, take);
          if (isError(saved)) return { ...base, error: saved.error };

          return {
            ...base,
            ok: true,
            take_id: take.id,
            asset_id: take.assetId,
            duration_ms: durationMs,
            word_count: words.length
          };
        } catch (e) {
          return {
            ...base,
            error: `text_to_speech failed: ${errorMessage(e)}`
          };
        }
      }
    );

    return {
      script_id: row.id,
      voiced: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results
    };
  }
};

const assembleScriptTimeline: CapabilityExport = {
  spec: assembleScriptTimelineSpec,
  impl: async (run, params) => {
    const context = run.context;
    const handle = await loadScript(run, params["script_id"]);
    if (isError(handle)) return handle;
    const { row, doc } = handle;

    const userId = context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const { buildScriptTimeline, foreignTimelineParts } =
      await import("@nodetool-ai/timeline");

    const assembled = buildScriptTimeline({
      scriptId: row.id,
      cast: doc.cast,
      sections: doc.sections
    });
    if (assembled.clips.length === 0) {
      return {
        error:
          "No line has a voiced take, so there is nothing to assemble. Run voice_script_lines first.",
        skipped_line_ids: assembled.skippedLineIds
      };
    }

    const fps = Math.max(1, Math.min(Number(params["fps"]) || 30, 120));
    const name = isNonEmptyString(params["name"])
      ? params["name"]
      : row.name;

    if (run.store !== undefined) {
      const getTimelineFn = await requireCapabilityMethod(
        run,
        "getTimelineSequence"
      );
      const updateScriptFn = await requireCapabilityMethod(run, "updateScript");
      const existingRaw = row.timeline_id
        ? await getTimelineFn({ userId, id: row.timeline_id })
        : null;

      if (!existingRaw) {
        const createTimelineFn = await requireCapabilityMethod(
          run,
          "createTimelineSequence"
        );
        const createdRaw = await createTimelineFn({
          userId,
          sequence: {
            projectId: row.project_id,
            name,
            fps,
            durationMs: assembled.durationMs,
            tracks: assembled.tracks,
            clips: assembled.clips,
            markers: []
          }
        });
        const createdRec = (isRecord(createdRaw) ? createdRaw : {}) as Record<
          string,
          unknown
        >;
        const createdId = String(createdRec["id"] ?? "");
        if (row.timeline_id !== createdId) {
          await updateScriptFn({
            userId,
            id: row.id,
            timelineId: createdId,
            baseUpdatedAt: row.updated_at
          });
        }
        return {
          ok: true,
          timeline_id: createdId,
          name: String(createdRec["name"] ?? name),
          fps,
          duration_ms: assembled.durationMs,
          clip_count: assembled.clips.length,
          track_count: assembled.tracks.length,
          skipped_line_ids: assembled.skippedLineIds
        };
      }

      const updateTimelineFn = await requireCapabilityMethod(
        run,
        "updateTimelineSequence"
      );
      const existingRec = existingRaw as unknown as Record<string, unknown>;
      const existingId = String(existingRec["id"] ?? row.timeline_id ?? "");
      for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        const currentRaw =
          attempt === 0
            ? existingRaw
            : await getTimelineFn({ userId, id: existingId });
        if (!currentRaw) {
          return {
            error: `Timeline ${existingId} was deleted while assembling; create a new timeline by calling this again.`
          };
        }
        const currentRec = currentRaw as unknown as Record<string, unknown>;
        const previousRaw = isRecord(currentRec["document"])
          ? currentRec["document"]
          : currentRec;
        const previousDoc = previousRaw as unknown as Parameters<
          typeof foreignTimelineParts
        >[0] & { markers?: unknown[] };
        const foreign = foreignTimelineParts(
          previousDoc,
          (clip) => clip.scriptId === row.id
        );
        const tracks = [...assembled.tracks, ...foreign.tracks];
        const clips = [...assembled.clips, ...foreign.clips];
        const durationMs = clips.reduce(
          (end, c) => Math.max(end, c.startMs + c.durationMs),
          0
        );
        const saved = await updateTimelineFn({
          userId,
          id: existingId,
          sequence: {
            ...currentRec,
            id: existingId,
            name,
            fps,
            durationMs,
            tracks,
            clips,
            markers: Array.isArray(previousDoc.markers)
              ? previousDoc.markers
              : []
          },
          baseUpdatedAt:
            typeof currentRec["updated_at"] === "string"
              ? currentRec["updated_at"]
              : typeof currentRec["updatedAt"] === "string"
                ? currentRec["updatedAt"]
                : undefined
        });
        if (!saved) continue;

        if (row.timeline_id !== existingId) {
          await updateScriptFn({
            userId,
            id: row.id,
            timelineId: existingId,
            baseUpdatedAt: row.updated_at
          });
        }
        return {
          ok: true,
          timeline_id: existingId,
          name,
          fps,
          duration_ms: durationMs,
          clip_count: clips.length,
          track_count: tracks.length,
          skipped_line_ids: assembled.skippedLineIds
        };
      }
      return {
        error: `Timeline ${existingId} is being modified concurrently; the assembly finished but could not be saved. Retry the call.`
      };
    }

    const { Script, TimelineSequence } = await import("@nodetool-ai/models");

    const existing = row.timeline_id
      ? await TimelineSequence.findById(row.timeline_id)
      : null;
    const reuse =
      existing && existing.user_id === context.userId ? existing : null;

    if (!reuse) {
      const sequence = new TimelineSequence({
        user_id: context.userId,
        project_id: row.project_id,
        name
      });
      sequence.name = name;
      sequence.fps = fps;
      sequence.duration_ms = assembled.durationMs;
      sequence.fromDocument({
        tracks: assembled.tracks,
        clips: assembled.clips,
        markers: []
      });
      await sequence.save();

      if (row.timeline_id !== sequence.id) {
        await Script.updateFieldsIfUnchanged(
          row.id,
          row.updated_at,
          { timeline_id: sequence.id },
          { ops: [{ tool: "set_link", input: { timeline_id: sequence.id } }] }
        );
      }

      return {
        ok: true,
        timeline_id: sequence.id,
        name: sequence.name,
        fps,
        duration_ms: assembled.durationMs,
        clip_count: assembled.clips.length,
        track_count: assembled.tracks.length,
        skipped_line_ids: assembled.skippedLineIds
      };
    }

    // Re-assembling over an existing sequence is a CAS write carrying its
    // ops (S2.1): the foreign parts are re-read per attempt, and an open
    // editor merges the change instead of seeing the sequence as replaced.
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current =
        attempt === 0 ? reuse : await TimelineSequence.findById(reuse.id);
      if (
        !current ||
        current.user_id !== context.userId
      ) {
        return {
          error: `Timeline ${reuse.id} was deleted while assembling; create a new timeline by calling this again.`
        };
      }
      // Re-assembling replaces this script's voiceover track and clips, and
      // leaves everything another surface put in the sequence alone.
      const foreign = foreignTimelineParts(
        current.toDocument(),
        (clip) => clip.scriptId === row.id
      );
      const tracks = [...assembled.tracks, ...foreign.tracks];
      const clips = [...assembled.clips, ...foreign.clips];
      const durationMs = clips.reduce(
        (end, c) => Math.max(end, c.startMs + c.durationMs),
        0
      );
      const previous = current.toDocument();
      const nextDocument = {
        ...previous,
        tracks,
        clips,
        markers: previous.markers ?? []
      };
      const saved = await TimelineSequence.updateFieldsIfUnchanged(
        current.id,
        current.updated_at,
        {
          name,
          fps,
          duration_ms: durationMs,
          document: JSON.stringify(nextDocument)
        },
        {
          ops: [
            {
              tool: "assemble_script_timeline",
              input: { script_id: row.id }
            }
          ]
        }
      );
      if (!saved) continue;

      if (row.timeline_id !== current.id) {
        await Script.updateFieldsIfUnchanged(
          row.id,
          row.updated_at,
          { timeline_id: current.id },
          { ops: [{ tool: "set_link", input: { timeline_id: current.id } }] }
        );
      }

      return {
        ok: true,
        timeline_id: current.id,
        name,
        fps,
        duration_ms: durationMs,
        clip_count: clips.length,
        track_count: tracks.length,
        skipped_line_ids: assembled.skippedLineIds
      };
    }

    return {
      error: `Timeline ${reuse.id} is being modified concurrently; the assembly finished but could not be saved. Retry the call.`
    };
  }
};

// ---------------------------------------------------------------------------
// edit_script
// ---------------------------------------------------------------------------
//
// The voicing capabilities above turn written lines into audio; this one writes
// the lines. Adding a speaker, adding or rewriting a line, assigning a voice —
// all of it was browser-only, since the `ui_script_*` tools round-trip into the
// open editor's store. An agent could voice a script it could not author.

/** Operations one call may apply, so a runaway script cannot rewrite a script. */
const MAX_SCRIPT_OPS = 80;

const SCRIPT_OPS = [
  "set_setup",
  "add_speaker",
  "set_speaker",
  "set_speaker_voice",
  "remove_speaker",
  "add_section",
  "add_line",
  "set_line_text",
  "set_line_speaker",
  "remove_line"
] as const;

type ScriptOpName = (typeof SCRIPT_OPS)[number];

const isScriptOpName = (value: string): value is ScriptOpName =>
  (SCRIPT_OPS as readonly string[]).includes(value);

interface ParsedScriptOp {
  op: ScriptOpName;
  args: Record<string, unknown>;
}

/**
 * Every argument each op reads. An op used to take whatever object it was
 * handed and read the keys it knew, so a key it did not know was dropped in
 * silence: `add_line {text, speaker_id}` — the field name `get_script`
 * *reports* a line's speaker under — added the line with no speaker at all and
 * reported `ok`. A chat wrote eight lines that way, read them back unattributed,
 * and spent the rest of the session rebuilding the script twice trying to
 * work out which call had not taken. A key no op reads is now refused, by name.
 */
const OP_KEYS: Record<ScriptOpName, readonly string[]> = {
  set_setup: ["stage", "brief", "format", "length_seconds", "pace", "language"],
  add_speaker: [
    "name",
    "color",
    "provider",
    "model",
    "voice",
    "settings",
    "entityId",
    "entity_id"
  ],
  set_speaker: ["target", "name", "color", "entityId", "entity_id"],
  set_speaker_voice: ["target", "provider", "model", "voice", "settings"],
  remove_speaker: ["target"],
  add_section: ["title"],
  add_line: [
    "text",
    "speaker",
    "section",
    "direction",
    "pause_after_ms",
    "index"
  ],
  set_line_text: ["target", "text"],
  set_line_speaker: ["target", "speaker"],
  remove_line: ["target"]
};

/**
 * Spellings that mean one of an op's own keys. These are the names the rest of
 * the surface already uses for the same thing: `get_script` answers with `id`,
 * `speaker_id` and `line_id`, and reading a script then editing it by the
 * field names it just reported is consistency, not a mistake. Translating them
 * costs nothing; a spelling that would collide with a key already present is
 * refused rather than guessed at.
 */
const OP_ALIASES: Record<ScriptOpName, Readonly<Record<string, string>>> = {
  set_setup: { seconds: "length_seconds", length: "length_seconds" },
  add_speaker: {
    speaker: "name",
    speaker_name: "name",
    voice_id: "voice",
    voiceId: "voice"
  },
  set_speaker: { id: "target", speaker: "target", speaker_id: "target" },
  set_speaker_voice: {
    id: "target",
    speaker: "target",
    speaker_id: "target",
    voice_id: "voice",
    voiceId: "voice"
  },
  remove_speaker: { id: "target", speaker: "target", speaker_id: "target" },
  add_section: { name: "title" },
  add_line: { speaker_id: "speaker", section_id: "section" },
  set_line_text: { id: "target", line: "target", line_id: "target" },
  set_line_speaker: {
    id: "target",
    line: "target",
    line_id: "target",
    speaker_id: "speaker"
  },
  remove_line: { id: "target", line: "target", line_id: "target" }
};

/**
 * One op's arguments, with the known aliases translated, or the reason it
 * cannot be applied as written.
 */
function normalizeOpArgs(
  op: ScriptOpName,
  index: number,
  raw: Record<string, unknown>
): Record<string, unknown> | ToolError {
  const known = OP_KEYS[op];
  const aliases = OP_ALIASES[op];
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (known.includes(key)) {
      args[key] = value;
      continue;
    }
    const alias = aliases[key];
    if (alias === undefined) {
      return {
        error: `ops[${index}] (${op}) has no argument "${key}"; it takes ${known.join(", ")}.`
      };
    }
    if (raw[alias] !== undefined) {
      return {
        error: `ops[${index}] (${op}) passes both "${key}" and "${alias}", which mean the same argument. Pass one.`
      };
    }
    args[alias] = value;
  }
  return args;
}

function parseScriptOps(raw: unknown): ParsedScriptOp[] | ToolError {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      // The ops are listed here as well as in the spec: a caller that reached
      // this message was already guessing, and one that has to guess again
      // spends a turn calling edit_script with a made-up op just to read the
      // list off the rejection.
      error:
        'ops must be a non-empty array, e.g. [{"op": "add_line", "text": "Hello."}]. ' +
        `The ops are: ${SCRIPT_OPS.join(", ")}.`
    };
  }
  if (raw.length > MAX_SCRIPT_OPS) {
    return {
      error: `ops holds ${raw.length} entries; at most ${MAX_SCRIPT_OPS} per call.`
    };
  }
  const parsed: ParsedScriptOp[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) {
      return { error: `ops[${index}] must be an object.` };
    }
    const { op, ...rest } = entry;
    if (!isString(op) || !isScriptOpName(op.trim())) {
      return {
        error: `ops[${index}] names "${String(op)}"; expected one of ${SCRIPT_OPS.join(", ")}.`
      };
    }
    const name = op.trim() as ScriptOpName;
    const args = normalizeOpArgs(name, index, rest);
    if (isError(args)) return args;
    parsed.push({ op: name, args });
  }
  return parsed;
}

/** Resolve a speaker reference: id or name (case-insensitive). */
function findSpeakerIndex(doc: ScriptDocument, target: unknown): number {
  const raw = isString(target) ? target.trim() : "";
  const byId = doc.cast.findIndex((speaker) => speaker.id === raw);
  if (byId >= 0) return byId;
  const name = raw.toLowerCase();
  return doc.cast.findIndex(
    (speaker) => speaker.name.trim().toLowerCase() === name
  );
}

/**
 * Why a speaker op found no speaker. A speaker op whose `target` is a line id
 * is the same confusion twice over — the cast and the lines both answer to
 * `target`, and `set_speaker` reads as "set this line's speaker" — so the one
 * mistake worth naming is named.
 */
function noSpeaker(doc: ScriptDocument, target: unknown): Error {
  const raw = isString(target) ? target.trim() : String(target);
  const cast = doc.cast.map((speaker) => `${speaker.id} (${speaker.name})`);
  const looksLikeLine = /^line[_-]?\d+$/i.test(raw);
  return new Error(
    `No speaker matches "${raw}".` +
      (looksLikeLine
        ? ' That is a line id — to give a line a speaker use {"op": "set_line_speaker", "target": "<line>", "speaker": "<speaker>"}.'
        : "") +
      (cast.length > 0
        ? ` The cast is: ${cast.join(", ")}.`
        : " This script has no cast yet; add one with add_speaker.")
  );
}

/** The section an op addresses: by id, else the last one, else a fresh one. */
function resolveSection(doc: ScriptDocument, target: unknown) {
  if (isNonBlankString(target)) {
    const found = doc.sections.find((section) => section.id === target.trim());
    if (!found) throw new Error(`No section matches "${target}".`);
    return found;
  }
  if (doc.sections.length === 0) {
    const section = { id: `section_1`, lines: [] };
    doc.sections.push(section);
    return section;
  }
  return doc.sections[doc.sections.length - 1];
}

function mintId(prefix: string, used: Set<string>): string {
  let n = used.size + 1;
  while (used.has(`${prefix}_${n}`)) n += 1;
  return `${prefix}_${n}`;
}

/**
 * How the voice's own name is spelled inside a nested voice object, depending
 * on which surface printed it. All five mean the same field.
 */
const VOICE_NAME_KEYS = ["voice", "voice_id", "voiceId", "id", "name"] as const;

/**
 * Flatten a voice sent as an object under `voice`.
 *
 * The binding is three sibling keys, but `get_script` *reports* a speaker's
 * voice as one object, so `{op: "set_speaker_voice", target, voice: {provider,
 * model, voice_id}}` is what a caller writes after reading the cast back — and
 * it used to land as a `voice` that was not a string, fail the triple check,
 * and be refused with a message listing the three keys it had just supplied.
 */
function flattenVoiceArg(
  args: Record<string, unknown>
): Record<string, unknown> {
  const nested = args["voice"];
  if (!isRecord(nested)) {
    // `voice_id` beside provider and model names the same voice as `voice`.
    if (isString(nested)) return args;
    const alias = [args["voice_id"], args["voiceId"]].find((v) => isString(v));
    return alias === undefined ? args : { ...args, voice: alias };
  }
  const { voice: _nested, ...rest } = args;
  const flat: Record<string, unknown> = { ...rest };
  for (const key of ["provider", "model", "settings"]) {
    if (flat[key] === undefined && nested[key] !== undefined) {
      flat[key] = nested[key];
    }
  }
  const name = VOICE_NAME_KEYS.map((key) => nested[key]).find((v) =>
    isString(v)
  );
  if (name !== undefined) flat["voice"] = name;
  return flat;
}

/** A provider/model/voice triple, all three or none — never a half-guess. */
function parseVoiceBinding(
  raw: Record<string, unknown>
): ScriptVoiceBinding | null {
  const args = flattenVoiceArg(raw);
  const provider = args["provider"];
  const model = args["model"];
  const voice = args["voice"];
  const given = [provider, model, voice].filter((v) => isString(v));
  if (given.length === 0) return null;
  if (given.length !== 3) {
    const missing = (
      [
        ["provider", provider],
        ["model", model],
        ["voice", voice]
      ] as const
    )
      .filter(([, value]) => !isString(value))
      .map(([key]) => key);
    throw new Error(
      `A voice needs provider, model and voice together; this one has no ${missing.join(" and no ")}. ` +
        "`voice` is the voice's own name (e.g. \"Aoede\"), not a second model " +
        "id. find_model({capability: \"text_to_speech\"}) lists each model's voices, " +
        "and get_script reports the ones this script's cast uses."
    );
  }
  const binding: ScriptVoiceBinding = {
    provider: String(provider),
    model: String(model),
    voice: String(voice)
  };
  if (isObjectLike(args["settings"])) {
    binding.settings = args["settings"];
  }
  return binding;
}

interface ScriptOpRecord {
  op: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/**
 * The key an op's own vocabulary names its unit by. The editor's merge adapter
 * reads `line_id` before `target` before `id`, so stamping every key on every
 * op would file a speaker op under `section.lines`. One key per op, plus the
 * canonical `id` every consumer can read.
 */
const UNIT_KEY_BY_OP: Record<string, "target" | "line_id"> = {
  set_speaker: "target",
  set_speaker_voice: "target",
  remove_speaker: "target",
  set_line_text: "line_id",
  set_line_speaker: "line_id",
  remove_line: "line_id"
};

/** Apply one script operation. Returns its summary, or throws with the reason. */
function applyScriptOp(
  doc: ScriptDocument,
  { op, args }: ParsedScriptOp,
  scriptLines: (sections: ScriptDocument["sections"]) => ScriptLine[]
) {
  // entity linkage — accept `entityId` or `entity_id`, string to link, null/"" to clear
  const entityIdArg = (a: Record<string, unknown>): string | null | undefined => {
    const raw = a["entityId"] ?? a["entity_id"];
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (isString(raw)) {
      const v = raw.trim();
      return v.length > 0 ? v : null;
    }
    throw new Error("entityId must be a string (asset id from list_entities) or null to clear.");
  };

  switch (op) {
    case "set_setup": {
      const setup: ScriptSetup = doc.setup ?? { stage: "idea", brief: "" };
      if (args["stage"] !== undefined) {
        const stage = String(args["stage"]);
        if (!SETUP_STAGES.includes(stage as ScriptSetup["stage"])) {
          throw new Error(
            `stage must be one of ${SETUP_STAGES.join(", ")}; got "${stage}".`
          );
        }
        setup.stage = stage as ScriptSetup["stage"];
      }
      if (args["brief"] !== undefined) setup.brief = String(args["brief"]);
      if (args["format"] !== undefined) setup.format = String(args["format"]);
      if (args["length_seconds"] !== undefined) {
        const seconds = Number(args["length_seconds"]);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          throw new Error("length_seconds must be a positive number of seconds.");
        }
        setup.length_seconds = Math.round(seconds);
      }
      if (args["pace"] !== undefined) {
        const pace = String(args["pace"]);
        if (!SETUP_PACES.includes(pace)) {
          throw new Error(
            `pace must be one of ${SETUP_PACES.join(", ")}; got "${pace}".`
          );
        }
        setup.pace = pace as ScriptSetup["pace"];
      }
      if (args["language"] !== undefined) {
        setup.language = String(args["language"]);
      }
      doc.setup = setup;
      return { ...setup };
    }

    case "add_speaker": {
      const name = args["name"];
      if (!isNonBlankString(name)) {
        throw new Error("add_speaker needs a non-empty `name`.");
      }
      const speaker: ScriptSpeaker = {
        id: mintId("speaker", new Set(doc.cast.map((s) => s.id))),
        name: name.trim(),
        voice: parseVoiceBinding(args)
      };
      if (isString(args["color"])) speaker.color = args["color"];
      const eid = entityIdArg(args);
      if (eid !== undefined) speaker.entityId = eid;
      doc.cast.push(speaker);
      return {
        id: speaker.id,
        name: speaker.name,
        has_voice: !!speaker.voice,
        entityId: speaker.entityId ?? null
      };
    }

    case "set_speaker": {
      const index = findSpeakerIndex(doc, args["target"]);
      if (index < 0) throw noSpeaker(doc, args["target"]);
      const speaker = { ...doc.cast[index] };
      if (args["name"] !== undefined) speaker.name = String(args["name"]);
      if (args["color"] !== undefined) speaker.color = String(args["color"]);
      const eid = entityIdArg(args);
      if (eid !== undefined) speaker.entityId = eid;
      doc.cast[index] = speaker;
      return { id: speaker.id, name: speaker.name, entityId: speaker.entityId ?? null };
    }

    case "set_speaker_voice": {
      const index = findSpeakerIndex(doc, args["target"]);
      if (index < 0) throw noSpeaker(doc, args["target"]);
      const voice = parseVoiceBinding(args);
      if (!voice) {
        throw new Error(
          "set_speaker_voice needs provider, model and voice (use find_model to pick one)."
        );
      }
      // Every take voiced with the old binding is now stale — `needsVoicing`
      // reads that off the take's own `voiceSnapshot`, so nothing to write.
      doc.cast[index] = { ...doc.cast[index], voice };
      return { id: doc.cast[index].id, voice };
    }

    case "remove_speaker": {
      const index = findSpeakerIndex(doc, args["target"]);
      if (index < 0) throw noSpeaker(doc, args["target"]);
      const [removed] = doc.cast.splice(index, 1);
      for (const section of doc.sections) {
        section.lines = section.lines.map((line) =>
          line.speakerId === removed.id ? { ...line, speakerId: null } : line
        );
      }
      return { removed: removed.id };
    }

    case "add_section": {
      const section: ScriptSection = {
        id: mintId("section", new Set(doc.sections.map((s) => s.id))),
        lines: []
      };
      if (isString(args["title"])) section.title = args["title"];
      doc.sections.push(section);
      return { id: section.id, title: section.title };
    }

    case "add_line": {
      const text = args["text"];
      if (!isNonBlankString(text)) {
        throw new Error("add_line needs a non-empty `text`.");
      }
      const section = resolveSection(doc, args["section"]);
      let speakerId: string | null = null;
      if (args["speaker"] !== undefined) {
        const index = findSpeakerIndex(doc, args["speaker"]);
        if (index < 0) throw noSpeaker(doc, args["speaker"]);
        speakerId = doc.cast[index].id;
      }
      const used = new Set(scriptLines(doc.sections).map((line) => line.id));
      const line: ScriptLine = {
        id: mintId("line", used),
        speakerId,
        text,
        takes: []
      };
      if (isString(args["direction"])) {
        line.direction = args["direction"];
      }
      if (isNumber(args["pause_after_ms"])) {
        line.pauseAfterMs = args["pause_after_ms"];
      }
      const at = isNumber(args["index"])
        ? Math.max(0, Math.min(Math.trunc(args["index"]), section.lines.length))
        : section.lines.length;
      section.lines.splice(at, 0, line);
      return { id: line.id, section_id: section.id, index: at };
    }

    case "set_line_text": {
      const target = String(args["target"] ?? "");
      const line = findLine(scriptLines(doc.sections), target);
      if (!line) throw new Error(`No line matches "${target}".`);
      const text = args["text"];
      if (!isNonBlankString(text)) {
        throw new Error("set_line_text needs a non-empty `text`.");
      }
      // The takes stay: each carries the text it was voiced from, so rewriting
      // the line makes them stale rather than gone, and `voice_script_lines`
      // re-records exactly those.
      line.text = text;
      return { id: line.id, text: line.text, status: "stale" };
    }

    case "set_line_speaker": {
      const target = String(args["target"] ?? "");
      const line = findLine(scriptLines(doc.sections), target);
      if (!line) throw new Error(`No line matches "${target}".`);
      const index = findSpeakerIndex(doc, args["speaker"]);
      if (index < 0) throw noSpeaker(doc, args["speaker"]);
      line.speakerId = doc.cast[index].id;
      return { id: line.id, speaker_id: line.speakerId };
    }

    case "remove_line": {
      const target = String(args["target"] ?? "");
      const line = findLine(scriptLines(doc.sections), target);
      if (!line) throw new Error(`No line matches "${target}".`);
      for (const section of doc.sections) {
        section.lines = section.lines.filter((l) => l.id !== line.id);
      }
      return { removed: line.id };
    }
  }
}

const editScript: CapabilityExport = {
  spec: editScriptSpec,
  impl: async (run, params) => {
    const name = parseRename(params["name"]);
    if (isError(name)) return name;
    return editWithRename({
      ops: params["ops"],
      name,
      idKey: "script_id",
      applyOps: () => applyScriptEdit(run, params),
      rename: async (next) => {
        const script = await loadScript(run, params["script_id"]);
        if (isError(script)) return script;
        const userId = run.context.userId;
        if (!userId) return { error: "No user is bound to this session." };
        const updateScriptFn = await requireCapabilityMethod(
          run,
          "updateScript"
        );
        const renamedRaw = await updateScriptFn({
          userId,
          id: script.row.id,
          name: next,
          baseUpdatedAt: script.row.updated_at
        });
        if (!renamedRaw) {
          return {
            error: `Script ${script.row.id} changed since it was read; nothing was saved. Re-read it and retry.`
          };
        }
        const renamed = toScriptHandle(renamedRaw);
        return {
          id: renamed.row.id,
          user_id: userId,
          name: renamed.row.name,
          updated_at: renamed.row.updated_at
        };
      }
    });
  }
};

/** The op script of one edit_script call, run and saved. */
async function applyScriptEdit(
  run: CapabilityRun,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const ops = parseScriptOps(params["ops"]);
  if (isError(ops)) return ops;

  const { scriptLines } = await import("@nodetool-ai/timeline");

  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const script = await loadScript(run, params["script_id"]);
    if (isError(script)) return script;
    const { row, doc } = script;

    // A failing op is recorded and the script continues: stopping at the
    // first error hides every problem behind it.
    const records: ScriptOpRecord[] = [];
    const resolvedOps: { tool: string; input: Record<string, unknown> }[] = [];
    for (const parsed of ops) {
      try {
        const result = applyScriptOp(doc, parsed, scriptLines) as
          | Record<string, unknown>
          | undefined;
        records.push({
          op: parsed.op,
          ok: true,
          result
        });
        const canonicalId =
          typeof result?.["id"] === "string"
            ? (result["id"] as string)
            : typeof result?.["removed"] === "string"
              ? (result["removed"] as string)
              : undefined;
        const key = UNIT_KEY_BY_OP[parsed.op];
        resolvedOps.push({
          tool: parsed.op,
          input:
            canonicalId && key
              ? { ...parsed.args, [key]: canonicalId, id: canonicalId }
              : parsed.args
        });
      } catch (e) {
        records.push({ op: parsed.op, ok: false, error: errorMessage(e) });
        resolvedOps.push({ tool: parsed.op, input: parsed.args });
      }
    }

    let savedUpdatedAt: string | null = null;
    if (run.store !== undefined) {
      const userId = run.context.userId;
      if (!userId) return { error: "No user is bound to this session." };
      const updateScriptFn = await requireCapabilityMethod(run, "updateScript");
      const saved = await updateScriptFn({
        userId,
        id: row.id,
        document: doc,
        baseUpdatedAt: row.updated_at
      });
      if (saved) savedUpdatedAt = toScriptHandle(saved).row.updated_at;
    } else {
      const { Script } = await import("@nodetool-ai/models");
      const saved = await Script.updateFieldsIfUnchanged(
        row.id,
        row.updated_at,
        {
          document: JSON.stringify(doc)
        },
        // The ops ride on the write so an open editor merges this change per
        // merge unit instead of treating the script as replaced.
        { ops: resolvedOps }
      );
      if (saved) savedUpdatedAt = saved.updated_at;
    }
    if (savedUpdatedAt === null) continue;

    const failed = records.filter((record) => !record.ok);
    return {
      script_id: row.id,
      updated_at: savedUpdatedAt,
      applied: records.length - failed.length,
      failed: failed.length,
      ops: records,
      cast: doc.cast.map((speaker) => ({
        id: speaker.id,
        name: speaker.name,
        has_voice: !!speaker.voice,
        entityId: (speaker as { entityId?: string | null }).entityId ?? null
      })),
      lines: scriptLines(doc.sections).map((line, index) => ({
        id: line.id,
        index,
        speaker_id: line.speakerId ?? null,
        text: line.text,
        takes: line.takes.length
      }))
    };
  }

  return {
    error: `Script ${String(params["script_id"])} is being modified concurrently; nothing was saved. Retry the call.`
  };
}

// ---------------------------------------------------------------------------
// derive_storyboard_from_script
// ---------------------------------------------------------------------------
//
// `deriveShotScaffold` pins linkage, order and the projected text
// deterministically; shot *content* — action, slug, camera, motion — is the
// director's job. The normalizer holds the line: a response that drops or
// reassigns `script_line_ids` is refused and retried, and the scaffold is the
// floor a failed director pass falls back to.

/** Attempts at a director response that keeps every scaffold's line links. */
const DIRECTOR_ATTEMPTS = 2;

interface DirectorModel {
  provider: string;
  model: string;
}

/**
 * The model the director pass runs on. Both fields absent means "no director" —
 * the scaffold ships as it is. One without the other is a mistake worth naming
 * rather than guessing at, the same posture the render tools take.
 */
function resolveDirectorModel(
  params: Record<string, unknown>
): DirectorModel | null | ToolError {
  const provider =
    isString(params["provider"]) ? params["provider"].trim() : "";
  const model =
    isString(params["model"]) ? params["model"].trim() : "";
  if (!provider && !model) return null;
  if (!provider || !model) {
    return {
      error:
        "The director pass needs provider and model together (use find_model with capability=text_generation). Omit both for the deterministic scaffold."
    };
  }
  return { provider, model };
}

const DIRECTOR_SHOTS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["shots"],
  properties: {
    style: { type: "string" },
    shots: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["script_line_ids", "action"],
        properties: {
          script_line_ids: { type: "array", items: { type: "string" } },
          action: { type: "string" },
          slug: { type: "string" },
          motion: { type: "string" },
          duration_seconds: { type: "number" },
          camera: {
            type: "object",
            additionalProperties: false,
            properties: {
              framing: { type: "string" },
              lens: { type: "string" },
              angle: { type: "string" },
              movement: { type: "string" },
              preset_ids: { type: "array", items: { type: "string" }, maxItems: 3 }
            }
          }
        }
      }
    }
  }
};

const DIRECTOR_SYSTEM_PROMPT = [
  "You are a film director turning a written script into a shot list.",
  "Each shot below already covers a fixed set of script lines. Keep every",
  "shot's `script_line_ids` exactly as given — same ids, same order, one entry",
  "per shot — and write what the camera sees: a concrete visual `action`, plus",
  "`slug`, `camera` and `motion` where they help. Call the shots tool once."
].join(" ");

const optionalText = (value: unknown): string | undefined => {
  const text = isString(value) ? value.trim() : "";
  return text.length > 0 ? text : undefined;
};

/**
 * Merge a director response onto the scaffold, or say why it cannot be trusted.
 * Shots are matched by the line ids they claim, so a response that drops a
 * shot, invents one, or moves a line between shots fails here rather than
 * producing a board whose links no longer describe the script.
 */
function normalizeDirectedShots(
  raw: unknown,
  scaffoldShots: Shot[]
): Shot[] | ToolError {
  const shots =
    isObjectLike(raw)
      ? (raw as { shots?: unknown }).shots
      : undefined;
  if (!Array.isArray(shots)) {
    return { error: "the response carried no `shots` array" };
  }
  if (shots.length !== scaffoldShots.length) {
    return {
      error: `the response has ${shots.length} shots; the script's scaffold has ${scaffoldShots.length}`
    };
  }

  const key = (ids: readonly string[]): string => ids.join("\u0000");
  const byKey = new Map(
    scaffoldShots.map((shot) => [key(shot.script_line_ids ?? []), shot])
  );
  const directed = new Map<string, Shot>();

  for (const [index, entry] of shots.entries()) {
    if (!isRecord(entry)) {
      return { error: `shots[${index}] is not an object` };
    }
    const args = entry as Record<string, unknown>;
    const lineIds = args["script_line_ids"];
    if (!Array.isArray(lineIds) || lineIds.some((id) => !isString(id))) {
      return { error: `shots[${index}] dropped its \`script_line_ids\`` };
    }
    const scaffold = byKey.get(key(lineIds as string[]));
    if (!scaffold) {
      return {
        error: `shots[${index}] reassigned its lines to [${(lineIds as string[]).join(", ")}], which no scaffold shot covers`
      };
    }
    if (directed.has(scaffold.id)) {
      return {
        error: `shots[${index}] repeats the lines already covered by shot ${scaffold.id}`
      };
    }
    const action = optionalText(args["action"]);
    if (!action) {
      return { error: `shots[${index}] has no \`action\`` };
    }

    const shot: Shot = { ...scaffold, action };
    const slug = optionalText(args["slug"]);
    if (slug) shot.slug = slug;
    const motion = optionalText(args["motion"]);
    if (motion) shot.motion = motion;
    const camera = normalizeCameraDirection(args["camera"]);
    if (camera) {
      shot.camera = camera;
    }
    const seconds = Number(args["duration_seconds"]);
    if (Number.isFinite(seconds) && seconds > 0) {
      shot.duration_seconds = seconds;
    }
    directed.set(scaffold.id, shot);
  }

  const missing = scaffoldShots.filter((shot) => !directed.has(shot.id));
  if (missing.length > 0) {
    return {
      error: `the response covers no shot for lines [${(missing[0].script_line_ids ?? []).join(", ")}]`
    };
  }
  return scaffoldShots.map((shot) => directed.get(shot.id) as Shot);
}

/** One director round-trip, returning whatever the provider answered with. */
async function callDirector(
  context: ProcessingContext,
  model: DirectorModel,
  userPrompt: string
): Promise<unknown> {
  const provider = await context.getProvider(model.provider);
  const call =
    isFunction(provider.generateMessageTraced)
      ? provider.generateMessageTraced.bind(provider)
      : provider.generateMessage.bind(provider);
  const result = await call({
    model: model.model,
    messages: [
      { role: "system", content: DIRECTOR_SYSTEM_PROMPT },
      { role: "user", content: userPrompt }
    ],
    tools: [
      {
        name: "shots",
        description:
          "Submit the directed shots, one per scaffold entry, with the line ids unchanged.",
        inputSchema: DIRECTOR_SHOTS_SCHEMA
      }
    ],
    toolChoice: "shots"
  });
  const call0 = result.toolCalls?.[0];
  return call0?.name === "shots" ? call0.args : null;
}

const deriveStoryboardFromScript: CapabilityExport = {
  spec: deriveStoryboardFromScriptSpec,
  impl: async (run, params) => {
    const context = run.context;
    const handle = await loadScript(run, params["script_id"]);
    if (isError(handle)) return handle;
    const { row, doc } = handle;

    const model = resolveDirectorModel(params);
    if (isError(model)) return model;

    const { deriveShotScaffold, joinLineTexts, validateScriptLink } =
      await import("@nodetool-ai/protocol");
    const scaffolds: ShotScaffold[] = deriveShotScaffold({
      id: row.id,
      cast: doc.cast,
      sections: doc.sections
    });
    if (scaffolds.length === 0) {
      return {
        error: `Script ${row.id} has no line with text, so there is nothing to storyboard. Write the lines with edit_script first.`
      };
    }

    const textByLineId = new Map(
      doc.sections.flatMap((section) =>
        section.lines.map((line) => [line.id, line.text] as const)
      )
    );
    const stamp = Date.now().toString(36);
    const scaffoldShots: Shot[] = scaffolds.map((scaffold, index) => {
      const shot: Shot = {
        type: "shot",
        id: `shot_${index + 1}_${stamp}`,
        index,
        // The floor a failed director pass falls back to: the words the shot
        // covers, standing in for the visual nobody has described yet.
        action: scaffold.dialogue ?? scaffold.narration ?? "",
        status: "planned",
        script_line_ids: scaffold.script_line_ids,
        script_text_snapshot: joinLineTexts(
          scaffold.script_line_ids.map((id) => textByLineId.get(id) ?? "")
        )
      };
      if (scaffold.dialogue) shot.dialogue = scaffold.dialogue;
      if (scaffold.narration) shot.narration = scaffold.narration;
      return shot;
    });

    let shots = scaffoldShots;
    let directorRounds = 0;
    let directorNote: string | undefined;
    if (model) {
      const brief = scaffolds
        .map(
          (scaffold, index) =>
            `${index + 1}. script_line_ids=${JSON.stringify(scaffold.script_line_ids)} ` +
            `words=${JSON.stringify(scaffold.dialogue ?? scaffold.narration ?? "")}`
        )
        .join("\n");
      let complaint = "";
      for (let attempt = 0; attempt < DIRECTOR_ATTEMPTS; attempt++) {
        directorRounds += 1;
        let normalized: Shot[] | ToolError;
        try {
          const raw = await callDirector(
            context,
            model,
            `Script: ${row.name}\n\nShots to direct, in order:\n${brief}` +
              (complaint ? `\n\nYour last answer was rejected: ${complaint}` : "")
          );
          normalized = normalizeDirectedShots(raw, scaffoldShots);
        } catch (e) {
          normalized = { error: errorMessage(e) };
        }
        if (!isError(normalized)) {
          shots = normalized;
          directorNote = undefined;
          break;
        }
        complaint = normalized.error;
        directorNote = `The director pass was refused after ${directorRounds} attempt(s) (${complaint}); the shots are the deterministic scaffold.`;
      }
    }

    const screenplay: Screenplay = {
      type: "screenplay",
      id: `sp_${stamp}`,
      title: row.name,
      shots,
      script_id: row.id
    };
    const validation = validateScriptLink(screenplay, { sections: doc.sections });
    if (validation.errors.length > 0) {
      return {
        error: `The derived board would not validate, so nothing was created: ${validation.errors
          .map((issue) => issue.message)
          .join(" ")}`
      };
    }

    // The board is created already carrying `script_id` and every shot's line
    // references, so the forward link needs no second write. The script's
    // back-pointer does, and it is stamped after — a board that exists without
    // the pointer is consistent and navigable from the board side, while a
    // pointer written first could name a board that was never created.
    // Bound as a namespace so the `Storyboard` row type imported at the top of
    // this file stays visible here.
    const createStoryboardFn = await requireCapabilityMethod(
      run,
      "createStoryboard"
    );
    const name =
      isString(params["name"]) && params["name"]
        ? (params["name"] as string)
        : row.name;
    const boardRaw = await createStoryboardFn({
      userId: context.userId,
      projectId: row.project_id,
      name,
      document: {
        screenplay,
        shots,
        brief: "",
        style: "",
        entityIds: [],
        aspectRatio: "16:9",
        directorModel: model
          ? { type: "language_model", provider: model.provider, id: model.model }
          : null,
        imageModel: null,
        videoModel: null
      }
    });
    const boardRec = (isRecord(boardRaw) ? boardRaw : {}) as Record<
      string,
      unknown
    >;
    const boardId = String(boardRec["id"] ?? "");
    const boardName = String(boardRec["name"] ?? name);

    const stamped = await stampScriptStoryboardId(
      row.id,
      boardId,
      context.userId,
      run.store
    );
    if (isError(stamped)) {
      return {
        error: `Storyboard ${boardId} was created and links script ${row.id}, but the script's back-pointer could not be written: ${stamped.error} The board is valid; the script reads as unlinked until this is retried.`,
        storyboard_id: boardId,
        script_id: row.id
      };
    }

    return {
      ok: true,
      storyboard_id: boardId,
      script_id: row.id,
      name: boardName,
      shot_count: shots.length,
      directed: shots !== scaffoldShots,
      director_rounds: directorRounds,
      note: directorNote,
      warnings: validation.warnings.map((issue) => issue.message),
      shots: shots.map((shot) => ({
        id: shot.id,
        index: shot.index,
        slug: shot.slug,
        action: shot.action,
        status: shot.status,
        script_line_ids: shot.script_line_ids ?? []
      }))
    };
  }
};


// ---------------------------------------------------------------------------
// write_script
// ---------------------------------------------------------------------------

/**
 * The writer, headless. The browser's `useWriteScript` runs the same protocol
 * functions; keeping the prompt, the schema and the parse in
 * `@nodetool-ai/protocol` is what makes a script written here and one written
 * in the flow the same artifact.
 *
 * Imported words never reach the writer's schema. They are split by
 * `splitImportedText` and attributed by a call whose schema has no text field,
 * and every line's words come from the split — so an agent handed a user's own
 * script cannot quietly improve it (PRD § 9.7 criterion 4).
 */
/**
 * Ids for one written script. `Date.now()` alone is not enough: two writes
 * inside the same millisecond mint the same prefix, so a rewrite's new line can
 * be handed the id of a line that rewrite dropped — and with it that line's
 * takes, which are paid-for audio of different words.
 */
let writeSequence = 0;
const nextIdPrefix = (): string =>
  `w${Date.now().toString(36)}${(writeSequence++).toString(36)}`;

const writeScript: CapabilityExport = {
  spec: writeScriptSpec,
  impl: async (run, params) => {
    const script = await loadScript(run, params["script_id"]);
    if (isError(script)) return script;
    const { row, doc } = script;

    const setup = doc.setup;
    const brief = setup?.brief.trim() ?? "";
    const imported = isNonBlankString(params["imported_text"])
      ? params["imported_text"]
      : "";
    if (brief === "" && imported === "") {
      return {
        error: `Script ${row.id} has no brief, so there is nothing to write. Set one with edit_script's set_setup op, or pass imported_text.`
      };
    }

    const provider = isNonBlankString(params["provider"])
      ? params["provider"]
      : "";
    const model = isNonBlankString(params["model"]) ? params["model"] : "";
    if (!provider || !model) {
      return {
        error:
          "write_script needs provider + model for the writer (use find_model with capability=generate_text)."
      };
    }

    const {
      ATTRIBUTION_SYSTEM_PROMPT,
      ATTRIBUTION_TOOL_DESCRIPTION,
      ATTRIBUTION_TOOL_NAME,
      SCRIPT_TOOL_DESCRIPTION,
      SCRIPT_TOOL_NAME,
      SCRIPT_WRITER_SYSTEM_PROMPT,
      applyAttribution,
      buildAttributionPrompt,
      buildAttributionSchema,
      buildScriptSchema,
      buildScriptWriterPrompt,
      fallbackScript,
      parseWrittenScript,
      scriptFormatById,
      splitImportedText
    } = await import("@nodetool-ai/protocol");
    const { generateStructured } = await import("@nodetool-ai/runtime");

    const format = setup?.format ?? "";
    const sectionTitle = scriptFormatById(format)?.sections[0] ?? "Script";
    const idPrefix = nextIdPrefix();
    const heldLineIds = doc.sections.flatMap((section) =>
      section.lines.map((line) => line.id)
    );
    const existingCast = doc.cast.map((speaker) => ({
      id: speaker.id,
      name: speaker.name
    }));
    const llm = await run.context.getProvider(provider);

    let written;
    if (imported !== "") {
      const texts = splitImportedText(imported);
      const answer = await generateStructured(llm, {
        model,
        maxTokens: MAX_WRITER_TOKENS,
        messages: [
          { role: "system", content: ATTRIBUTION_SYSTEM_PROMPT },
          {
            role: "user",
            content: buildAttributionPrompt(texts, { brief, format })
          }
        ],
        toolName: ATTRIBUTION_TOOL_NAME,
        toolDescription: ATTRIBUTION_TOOL_DESCRIPTION,
        schema: buildAttributionSchema(texts.length)
      });
      written = applyAttribution(texts, answer, {
        idPrefix,
        lineIds: heldLineIds,
        sectionTitle,
        existingCast
      });
    } else {
      const rewrite = params["rewrite"] === true;
      const input = {
        brief,
        format,
        lengthSeconds: setup?.length_seconds ?? DEFAULT_SCRIPT_SECONDS,
        pace: setup?.pace,
        language: setup?.language,
        existing: rewrite
          ? {
              cast: existingCast,
              sections: doc.sections.map((section) => ({
                id: section.id,
                title: section.title ?? "",
                lines: section.lines.map((line) => ({
                  id: line.id,
                  speakerId: line.speakerId ?? null,
                  text: line.text,
                  direction: line.direction
                }))
              }))
            }
          : undefined
      };
      const answer = await generateStructured(llm, {
        model,
        maxTokens: MAX_WRITER_TOKENS,
        messages: [
          { role: "system", content: SCRIPT_WRITER_SYSTEM_PROMPT },
          { role: "user", content: buildScriptWriterPrompt(input) }
        ],
        toolName: SCRIPT_TOOL_NAME,
        toolDescription: SCRIPT_TOOL_DESCRIPTION,
        schema: buildScriptSchema({ retainIds: heldLineIds })
      });
      const parseOptions = { idPrefix, retainIds: heldLineIds, existingCast };
      const parsed = parseWrittenScript(answer, parseOptions);
      // A provider without tool support — or the fake one — falls back to the
      // brief split into lines, the same rule the Director and the editor
      // apply. Only a provider failure throws.
      written =
        parsed.sections.length > 0
          ? parsed
          : fallbackScript(input, parseOptions);
    }

    const updateScriptFn = await requireCapabilityMethod(run, "updateScript");
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current = await loadScript(run, row.id);
      if (isError(current)) return current;
      const next = current.doc;
      // A line that comes back with an id the script already carries keeps its
      // takes: re-voicing a line the writer did not touch would spend money to
      // produce the same audio.
      const heldLines = new Map(
        next.sections
          .flatMap((section) => section.lines)
          .map((line) => [line.id, line] as const)
      );
      const heldSpeakers = new Map(
        next.cast.map((speaker) => [speaker.id, speaker] as const)
      );
      next.cast = written.cast.map((speaker) => {
        const kept = heldSpeakers.get(speaker.id);
        return kept ? { ...kept, name: speaker.name } : { ...speaker };
      });
      next.sections = written.sections.map((section) => ({
        id: section.id,
        title: section.title,
        lines: section.lines.map((line) => {
          const kept = heldLines.get(line.id);
          const merged: ScriptLine = {
            ...kept,
            id: line.id,
            speakerId: line.speakerId,
            text: line.text,
            takes: kept?.takes ?? []
          };
          if (line.direction !== undefined) merged.direction = line.direction;
          if (line.targetDurationMs !== undefined) {
            merged.targetDurationMs = line.targetDurationMs;
          }
          return merged;
        })
      }));
      if (next.setup) {
        next.setup.stage = next.setup.stage === "format" ? "review" : next.setup.stage;
      }

      const savedRaw = await updateScriptFn({
        userId,
        id: row.id,
        document: next,
        baseUpdatedAt: current.row.updated_at
      });
      if (!savedRaw) continue;
      const saved = toScriptHandle(savedRaw);
      return {
        script_id: row.id,
        updated_at: saved.row.updated_at,
        rewritten: params["rewrite"] === true,
        imported: imported !== "",
        cast: next.cast.map((speaker) => ({
          id: speaker.id,
          name: speaker.name
        })),
        lines: next.sections.flatMap((section) =>
          section.lines.map((line) => ({
            id: line.id,
            section_id: section.id,
            speaker_id: line.speakerId ?? null,
            text: line.text,
            direction: line.direction,
            take_count: line.takes.length
          }))
        )
      };
    }
    return {
      error: `Script ${row.id} was modified while it was being written. Read it again and retry.`
    };
  }
};

/** Every script capability, in the order the tool file declared them. */
/**
 * Delete a script the caller owns.
 *
 * The ownership check and the version cascade are `Script.deleteOwned`, the
 * same function the tRPC route calls — a delete is not a place for two copies
 * of one rule, and version rows outliving their document would be unreachable
 * garbage. Missing and not-yours are one answer.
 */
const deleteScript: CapabilityExport = {
  spec: deleteScriptSpec,
  impl: async (run, params) => {
    const userId = run.context.userId;
    if (!userId) return { error: "No user is bound to this session." };
    const id = String(params["script_id"]);
    const deleteScriptFn = await requireCapabilityMethod(run, "deleteScript");
    const deleted = await deleteScriptFn({ userId, id });
    return deleted
      ? { script_id: id, deleted: true }
      : { error: `Script ${id} was not found, or it is not yours.` };
  }
};
export const SCRIPT_CAPABILITIES: readonly CapabilityExport[] = [
  listScripts,
  createScript,
  getScript,
  voiceScriptLines,
  assembleScriptTimeline,
  editScript,
  writeScript,
  deriveStoryboardFromScript,
  deleteScript
];

export const module: CapabilityModule = {
  module: "scripts",
  exports: SCRIPT_CAPABILITIES
};

export {
  listScripts,
  createScript,
  getScript,
  voiceScriptLines,
  assembleScriptTimeline,
  editScript,
  writeScript,
  deriveStoryboardFromScript,
  deleteScript
};

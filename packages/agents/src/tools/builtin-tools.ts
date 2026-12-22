/**
 * Canonical list of built-in agent tool names.
 *
 * "Built-in" = servable from the capability registry with nothing but a
 * `ProcessingContext` — not tied to a specific NodeRegistry, sandbox,
 * workspace, or vector collection. These are the tools the WebSocket server
 * exposes by name; any name listed here can be selected from the chat / agent
 * frontends; any name listed here becomes a `Tool` with nothing but a
 * `ProcessingContext`.
 *
 * Capabilities that need something a run must carry (a node registry, a vector
 * collection, a provider map, an example catalog) are NOT listed here; the
 * subsystem that owns the dependency builds them — `getAllMcpTools`,
 * base-nodes, sandbox-tools. Reaching a provider at call time is not such a
 * dependency: `runProviderPrediction` is on the context, so the media tools
 * belong here even though `find_model` — which enumerates the injected
 * provider map — does not.
 *
 * In particular the recursive-decomposition primitive (`run_subtask`) and the
 * read-only fan-out search primitive (`run_search`) are intentionally excluded:
 * both need a provider, a model and the parent belt, and are constructed at
 * their call sites (the websocket runner and the cli).
 *
 * The list is names, not classes. Each name resolves to its spec in the
 * registry's eager spec table and becomes a `Tool` whose implementation loads
 * from the owning capability module at first invoke
 * (`capabilities/lazy-tool.ts`) — so a belt is still assembled synchronously,
 * and no implementation is in the entry graph until something calls one.
 */

import type { Tool } from "./base-tool.js";
import { gameSpecs } from "../capabilities/game.specs.js";
import { toolForCapabilityName } from "../capabilities/lazy-tool.js";
import { isYtDlpEnabled } from "../yt-dlp-gate.js";
import { isBrowserEnabled } from "../browser-gate.js";
import { isBlenderEnabled } from "../blender-gate.js";
import { isHostAccessEnabled } from "../host-access-gate.js";

export const BUILTIN_TOOL_NAMES: readonly string[] = [
  ...gameSpecs.map((spec) => spec.name),
  // Filesystem (workspace-relative)
  "read_file",
  "write_file",
  "list_directory",
  "edit_file",
  "glob",
  "grep",

  // Task tracking
  "todo_write",

  // Durable memory (user-scoped notes + asset references, every thread)
  "memory_save",
  "memory_get",
  "memory_list",
  "memory_search",
  "memory_update",
  "memory_delete",

  // Skills (the user's own instructions: discover, read, author)
  "list_skills",
  "load_skill",
  "create_skill",
  "update_skill",
  "delete_skill",

  // Chat history (past conversations and what was said in them)
  "list_threads",
  "get_thread",
  "get_message",

  // Library search (every asset and document, by content) and the asset
  // library (discover + reuse generated/uploaded media)
  "search",
  "search_read",
  "asset_search",
  "asset_list",

  // Entities (reusable ingredients — characters, locations, styles, props)
  "list_entities",
  "get_entity",
  "apply_entities",
  "create_entity",
  "update_entity",
  "delete_entity",

  // Timeline compositions (reusable groups: lower thirds, title cards, stings)
  "list_compositions",
  "get_composition",
  "save_composition",
  "delete_composition",

  // Script → voiced takes → timeline, without authoring a workflow
  "list_scripts",
  "create_script",
  "get_script",
  "voice_script_lines",
  "assemble_script_timeline",
  "edit_script",
  "derive_storyboard_from_script",

  // Storyboard → rendered media → timeline, without authoring a workflow
  "list_storyboards",
  "create_storyboard",
  "get_storyboard",
  "render_storyboard_stills",
  "render_storyboard_clips",
  "render_storyboard_scene_clips",
  "revise_storyboard_clip",
  "edit_storyboard_clip_range",
  "assemble_storyboard_timeline",
  "finish_storyboard",
  "preview_storyboard_design",
  "edit_storyboard",
  "extract_script_from_storyboard",
  "get_storyboard_one_take",
  "update_storyboard_one_take",

  // Sketch snapshot history (find a sketch, pin a state, roll one back)
  "list_sketches",
  "create_sketch",
  "get_sketch",
  "list_sketch_versions",
  "get_sketch_version",
  "create_sketch_version",
  "restore_sketch_version",
  "delete_sketch_version",
  "edit_sketch",
  "refine_image_brief",
  "validate_sketch",
  "render_sketch",
  "delete_sketch",

  // Timeline snapshot history (find a cut, pin a state, roll one back)
  "list_timelines",
  "list_example_timelines",
  "get_example_timeline",
  "get_example_timeline_source",
  "create_timeline",
  "get_timeline",
  "list_timeline_versions",
  "get_timeline_version",
  "create_timeline_version",
  "restore_timeline_version",
  "delete_timeline_version",
  "edit_timeline",
  "set_timeline_document",
  "validate_timeline",
  // Measure a piece of audio and write the curve onto a clip. It reads the
  // asset through the context and composites nothing, so it needs no node
  // registry — unlike `render_timeline`, which does.
  "bake_audio_animation",

  // Look at the cut without an editor, a browser or a GPU: the composited
  // frame at a timecode, and the pixel difference between two versions of a
  // sequence. Both composite in-process off `@nodetool-ai/timeline`, so a
  // ProcessingContext is the whole dependency. `render_timeline` is the one
  // that is not here — it runs a workflow and so needs the node registry, and
  // is assembled beside the other run tools in `getAllMcpTools`.
  "preview_timeline_frame",
  "compare_timeline_frames",

  // A timeline's authoring code — edit the script, not the JSON. `set`/
  // `edit`/`rebake` all bake the code and merge the result into the
  // document scene by scene, keeping a hand-edited scene as a conflict
  // unless `force` overwrites it.
  "get_timeline_code",
  "set_timeline_code",
  "edit_timeline_code",
  "rebake_timeline_code",
  "detach_timeline_code",

  // Code-node authoring harness (validate → run → test a Code body)
  "validate_code",
  "run_code",
  "test_code",

  // JS script documents (list → get → save → validate → run → test)
  "list_js_scripts",
  "get_js_script",
  "save_js_script",
  "edit_js_script",
  "validate_js_script",
  "run_js_script",
  "test_js_script",
  "list_js_script_versions",
  "get_js_script_version",
  "create_js_script_version",
  "restore_js_script_version",
  "delete_js_script_version",

  // Vision (lazy image loading: handles → pixels on demand)
  "list_images",
  "view_image",

  // Search
  "web_search",
  "image_search",

  // Creative critique (VLM judging + taste memory)
  "critique_image",
  "compare_images",
  "score_image_adherence",

  // Video understanding (a multimodal chat model reads a whole clip)
  "understand_video",

  // Signal-level media analysis. Where `understand_video` asks a model what a
  // clip is about, these measure what it is: duration and format, the loudness
  // and frequency content of audio, and the motion, colour and cuts of video.
  // Mediabunny decodes, so none of them needs ffmpeg on the host.
  "analyze_audio",
  "analyze_audio_spectrum",
  "detect_audio_events",
  "analyze_video",
  "detect_video_scenes",

  // Media generation. Each reaches a provider through
  // `ProcessingContext.runProviderPrediction` and reads nothing off the run, so
  // a context is the whole dependency — the same one `critique_image` above and
  // `render_storyboard_stills` already run on. They used to be added only
  // beside `find_model`/`list_models`, which do need the injected provider map,
  // so a host that injected none — a Code node, a JS script — got a belt that
  // could judge an image and score its adherence but had no way to make one.
  "generate_text",
  "generate_image",
  "edit_image",
  "generate_video",
  "animate_image",
  "generate_video_from_references",
  "generate_speech",
  "generate_music",
  "generate_batch",
  "transcribe_audio",
  "embed_text",

  // Generation history, provider status, billing reconciliation and cancellation
  "list_generations",
  "get_generation",
  "await_generation",
  "cancel_generation",
  "reconcile_generation",
  "list_provider_generations",
  "get_provider_generation",

  // Web
  "browser",
  "take_screenshot",
  "download_file",
  "http_request",

  // Live browser — one real Chrome page, driven action by action. Either a
  // headless one this process launches or, through the NodeTool Chrome
  // extension, the tab the user is already signed in to. The action loop is
  // `@nodetool-ai/browser`, which this package depends on directly, so every
  // host assembling this belt can serve them.
  //
  // Dropped under the cloud profile — see `availableBuiltinToolNames`.
  "browser_status",
  "browser_view",
  "browser_navigate",
  "browser_restart",
  "browser_click",
  "browser_input_text",
  "browser_move_mouse",
  "browser_press_key",
  "browser_select_option",
  "browser_scroll",
  "browser_console_exec",
  "browser_console_view",
  "browser_capture_media",
  "browser_upload_asset",

  // Workspace media editing and probing through `@nodetool-ai/runtime/media`.
  "media_edit",
  "media_probe",
  // The host binary. Dropped under the cloud profile — see
  // `availableBuiltinToolNames`.
  "yt_dlp",

  // Headless 3D render. Runs Blender through `runBlenderJob` and stores the
  // PNG through `context.createAsset`, so a context is the whole
  // dependency — the same one the media tools above run on.
  // Dropped under the cloud profile — see `availableBuiltinToolNames`.
  "render_model3d",

  // Documents
  "extract_pdf_text",
  "extract_pdf_tables",
  "convert_pdf_to_markdown",
  "convert_markdown_to_pdf",
  "convert_document",

  // Markdown documents (create, read, edit, version, import/export without an editor)
  "create_document",
  "read_document",
  "edit_document",
  "list_document_versions",
  "create_document_version",
  "rename_document_version",
  "delete_document_version",
  "restore_document_version",
  "import_document",
  "export_document"
];

/**
 * One fresh `Tool` per built-in name — the belt every host assembles, from a
 * chat turn to a Code node. The only thing subtracted from it is what the
 * deployment does not offer ({@link availableBuiltinToolNames}).
 */
export function getBuiltinTools(): Tool[] {
  return availableBuiltinToolNames().map((name) => toolForCapabilityName(name));
}

/** The `browser_*` names, which stand or fall together. */
const BROWSER_TOOL_NAMES: readonly string[] = BUILTIN_TOOL_NAMES.filter(
  (name) => name.startsWith("browser_")
);

/**
 * {@link BUILTIN_TOOL_NAMES} minus the ones this deployment does not offer.
 *
 * Every condition is the cloud profile: it drops `yt_dlp` (see
 * {@link isYtDlpEnabled}), the `browser_*` capabilities (see
 * {@link isBrowserEnabled}), `render_model3d` (see {@link isBlenderEnabled})
 * and, without an operator `BROWSER_URL`, `take_screenshot` (see
 * {@link isHostAccessEnabled}), so an agent, a Code node and a JS script all see
 * the same belt as the node catalog — one gate rather than a per-host filter.
 *
 * Dropping a name here is what a model sees; it is not the enforcement. A
 * guest that imports the owning capability module reaches the implementation
 * without a belt, so each gated implementation refuses on its own too.
 */
export function availableBuiltinToolNames(): readonly string[] {
  const dropped = new Set<string>();
  if (!isYtDlpEnabled()) dropped.add("yt_dlp");
  if (!isBrowserEnabled())
    for (const name of BROWSER_TOOL_NAMES) dropped.add(name);
  if (!isBlenderEnabled()) dropped.add("render_model3d");
  // Without an operator browser service, a screenshot launches Chrome on the
  // server (see isHostAccessEnabled).
  if (!isHostAccessEnabled() && !process.env.BROWSER_URL)
    dropped.add("take_screenshot");
  if (dropped.size === 0) return BUILTIN_TOOL_NAMES;
  return BUILTIN_TOOL_NAMES.filter((name) => !dropped.has(name));
}

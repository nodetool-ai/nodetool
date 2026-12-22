/**
 * Classification drift.
 *
 * The `Tool` classification map defaults anything unlisted to `external`. A
 * typed registry replaces that with a required `category` plus this walk: every
 * registered export must carry one, and the checked-in snapshot makes a
 * reclassification a one-line diff a reviewer sees.
 *
 * The snapshot makes additions and reclassifications explicit, while the
 * registry walk below verifies that every loaded export carries the required
 * identity and permission category.
 */

import { describe, expect, it } from "vitest";
import {
  DECLARED_CAPABILITY_MODULES,
  capabilityCategorySnapshot,
  capabilityModuleDrift,
  capabilityModuleIssues,
  listCapabilityModules,
  loadAllCapabilityModules,
  loadCapabilityModule
} from "../src/capabilities/registry.js";
import {
  PERMISSION_CATEGORIES,
  type CapabilityModule,
  type PermissionCategory
} from "../src/capabilities/types.js";

/**
 * The checked-in classification snapshot: every registered capability's wire
 * name → permission category. Add a line here in the same PR that adds the
 * capability; changing one is a reviewable diff, which is the whole point.
 */
const CAPABILITY_CATEGORY_SNAPSHOT: Record<string, PermissionCategory> = {
  abort_apify_run: "external",
  analyze_audio: "read",
  analyze_audio_spectrum: "read",
  analyze_video: "read",
  animate_image: "write",
  apply_entities: "read",
  assemble_script_timeline: "write",
  assemble_storyboard_timeline: "write",
  derive_shot_from_clip: "write",
  finish_storyboard: "write",
  layout_storyboard: "write",
  preview_storyboard_design: "read",
  asset_list: "read",
  asset_search: "read",
  bake_audio_animation: "write",
  browser: "external",
  browser_capture_media: "external",
  browser_click: "external",
  browser_console_exec: "execute",
  browser_console_view: "read",
  browser_input_text: "external",
  browser_move_mouse: "external",
  browser_navigate: "external",
  browser_press_key: "external",
  browser_restart: "execute",
  browser_scroll: "external",
  browser_select_option: "external",
  browser_status: "read",
  browser_upload_asset: "external",
  browser_view: "read",
  build_game: "write",
  autoplay_native_game: "execute",
  list_native_games: "read",
  list_example_games: "read",
  get_example_game: "read",
  install_example_game: "write",
  create_native_game: "write",
  build_native_game: "write",
  capture_native_game_frame: "execute",
  edit_native_game: "write",
  preview_native_game_authoring: "read",
  apply_native_game_authoring: "write",
  browse_native_game_assets: "read",
  generate_game_asset: "write",
  get_native_game: "read",
  publish_native_game: "write",
  install_native_game_asset: "write",
  playtest_native_game: "execute",
  build_workflow_from_plan: "write",
  cancel_job: "write",
  close_node_stream: "read",
  compare_images: "external",
  convert_document: "write",
  convert_markdown_to_pdf: "write",
  convert_pdf_to_markdown: "write",
  create_app: "write",
  create_collection: "write",
  create_entity: "write",
  create_js_script_version: "write",
  create_skill: "write",
  delete_entity: "write",
  delete_composition: "write",
  get_composition: "read",
  list_compositions: "read",
  plan_workflow: "write",
  save_composition: "write",
  create_model3d: "write",
  create_plan: "read",
  create_script: "write",
  create_sketch: "write",
  create_sketch_version: "write",
  create_storyboard: "write",
  create_timeline_version: "write",
  create_workflow: "write",
  create_workflow_version: "write",
  critique_image: "external",
  debug_app: "execute",
  debug_workflow: "execute",
  delete_app: "write",
  delete_collection: "write",
  delete_js_script: "write",
  delete_js_script_version: "write",
  delete_script: "write",
  delete_sketch: "write",
  delete_sketch_version: "write",
  delete_project: "write",
  delete_skill: "write",
  list_projects: "read",
  search_projects: "read",
  get_project: "read",
  summarize_projects: "read",
  create_project: "write",
  update_project: "write",
  move_to_project: "write",
  delete_storyboard: "write",
  delete_timeline: "write",
  delete_timeline_version: "write",
  add_workflow_link: "write",
  remove_workflow_link: "write",
  delete_workflow: "write",
  delete_workflow_version: "write",
  design_game: "write",
  derive_storyboard_from_script: "write",
  detect_audio_events: "read",
  detect_video_scenes: "read",
  direct_storyboard: "write",
  download_file: "write",
  edit_app: "write",
  edit_file: "write",
  edit_image: "write",
  edit_js_script: "write",
  edit_model3d: "write",
  edit_script: "write",
  edit_sketch: "write",
  edit_storyboard: "write",
  edit_timeline: "write",
  embed_text: "write",
  execute_plan: "external",
  expand_frame: "write",
  export_workflow_digraph: "read",
  extract_pdf_tables: "write",
  extract_pdf_text: "read",
  extract_script_from_storyboard: "write",
  find_model: "read",
  generate_batch: "write",
  generate_image: "write",
  generate_text: "external",
  generate_speech: "write",
  generate_music: "write",
  generate_video: "write",
  generate_video_from_references: "write",
  get_apify_actor: "read",
  get_apify_actor_schema: "read",
  get_apify_dataset_items: "read",
  get_apify_key_value_record: "read",
  get_apify_run: "read",
  get_app: "read",
  get_asset: "read",
  get_cost_summary: "read",
  search: "read",
  search_read: "read",
  list_deleted_documents: "read",
  list_fonts: "read",
  download_hf_model: "external",
  get_hf_download: "read",
  restore_deleted_document: "write",
  create_document: "write",
  read_document: "read",
  edit_document: "write",
  list_document_versions: "read",
  create_document_version: "write",
  rename_document_version: "write",
  delete_document_version: "write",
  restore_document_version: "write",
  list_workers: "read",
  get_worker_status: "read",
  stop_worker: "external",
  list_generations: "read",
  list_runs: "read",
  get_run: "read",
  get_run_trace: "read",
  get_run_logs: "read",
  await_run: "read",
  get_generation: "read",
  get_provider_generation: "external",
  await_generation: "read",
  cancel_generation: "write",
  reconcile_generation: "external",
  get_entity: "read",
  get_example_workflow: "read",
  search_examples: "read",
  get_example_timeline: "read",
  get_example_timeline_source: "read",
  get_job: "read",
  get_job_logs: "read",
  get_error_trace: "read",
  list_error_traces: "read",
  export_document: "write",
  export_error_report: "read",
  export_google_doc: "external",
  get_js_script: "read",
  get_js_script_version: "read",
  get_message: "read",
  get_model3d: "read",
  get_node_info: "read",
  get_sandbox_package_docs: "read",
  get_script: "read",
  get_serpapi_account: "read",
  get_serpapi_engine_schema: "read",
  get_serpapi_locations: "read",
  get_setting: "read",
  get_sketch: "read",
  get_sketch_version: "read",
  get_storyboard: "read",
  get_storyboard_one_take: "read",
  get_thread: "read",
  create_timeline: "write",
  get_timeline: "read",
  get_timeline_version: "read",
  get_workflow: "read",
  get_workflow_version: "read",
  glob: "read",
  gmail_get_message: "external",
  gmail_list_labels: "external",
  gmail_modify_labels: "external",
  gmail_search: "external",
  gmail_send_message: "external",
  google_calendar_create_event: "external",
  google_calendar_delete_event: "external",
  google_calendar_list_calendars: "external",
  google_calendar_list_events: "external",
  google_docs_append: "external",
  google_docs_create: "external",
  google_docs_read: "external",
  google_drive_create_file: "external",
  google_drive_get_file: "external",
  google_drive_read_file: "external",
  google_drive_search: "external",
  google_sheets_append: "external",
  google_sheets_create: "external",
  google_sheets_read: "external",
  google_sheets_update: "external",
  grep: "read",
  http_request: "external",
  image_search: "read",
  invoke_node: "execute",
  isolate_subject: "write",
  get_timeline_code: "read",
  set_timeline_code: "write",
  edit_timeline_code: "write",
  rebake_timeline_code: "write",
  detach_timeline_code: "write",
  lip_sync: "write",
  list_apps: "read",
  list_assets: "read",
  list_collections: "read",
  list_directory: "read",
  list_entities: "read",
  list_images: "read",
  list_jobs: "read",
  list_js_script_versions: "read",
  list_js_scripts: "read",
  list_model3ds: "read",
  set_game_setup: "write",
  set_workflow_setup: "write",
  update_game_design: "write",
  update_workflow_plan_step: "write",
  list_models: "read",
  list_nodes: "read",
  list_presets: "read",
  get_preset: "read",
  compile_presets: "read",
  list_provider_generations: "external",
  list_provider_models: "read",
  list_providers: "read",
  list_sandbox_packages: "read",
  list_scripts: "read",
  list_secrets: "read",
  list_serpapi_engines: "read",
  list_settings: "read",
  list_shared: "read",
  list_sketch_versions: "read",
  list_sketches: "read",
  list_skills: "read",
  list_storyboards: "read",
  list_threads: "read",
  list_timeline_versions: "read",
  list_timelines: "read",
  list_example_timelines: "read",
  list_workflow_versions: "read",
  list_workflows: "read",
  load_skill: "read",
  open_node_stream: "execute",
  query_collection: "read",
  read_asset: "read",
  read_file: "read",
  preview_timeline_frame: "read",
  compare_timeline_frames: "read",
  read_media_bytes: "read",
  read_shared: "read",
  recorded_voice_replacement: "write",
  refine_image_brief: "write",
  render_model3d: "write",
  render_sketch: "write",
  render_storyboard_clips: "write",
  render_storyboard_scene_clips: "write",
  render_timeline: "write",
  render_storyboard_stills: "write",
  request_secret: "write",
  resolve_workflow_escalation: "external",
  restore_js_script_version: "write",
  restore_sketch_version: "write",
  restore_timeline_version: "write",
  restore_workflow_version: "write",
  edit_storyboard_clip_range: "write",
  revise_storyboard_clip: "write",
  run_agent: "external",
  run_apify_actor: "external",
  run_code: "execute",
  run_js_script: "execute",
  run_search: "read",
  run_subtask: "read",
  run_workflow: "execute",
  save_asset: "write",
  save_js_script: "write",
  score_image_adherence: "external",
  search_apify_actors: "read",
  search_nodes: "read",
  segment_image: "write",
  serpapi_search: "read",
  set_setting: "write",
  set_timeline_document: "write",
  set_workflow_access: "external",
  share_result: "read",
  start_background_job: "execute",
  start_subtask: "read",
  take_node_stream: "read",
  take_screenshot: "read",
  test_code: "execute",
  test_js_script: "execute",
  media_edit: "write",
  media_probe: "write",
  memory_delete: "write",
  memory_get: "read",
  memory_list: "read",
  memory_save: "write",
  memory_search: "read",
  memory_update: "write",
  native_cpp_game_bench: "read",
  native_cpp_game_capture: "write",
  native_cpp_game_create: "write",
  native_cpp_game_edit: "write",
  native_cpp_game_editor: "write",
  native_cpp_game_export: "write",
  native_cpp_game_get: "read",
  native_cpp_game_install_asset: "write",
  native_cpp_game_schema: "read",
  native_cpp_game_simulate: "read",
  todo_write: "read",
  track_object: "write",
  transcribe_audio: "write",
  ui_add_node: "write",
  ui_apply_graph_patch: "write",
  ui_connect_nodes: "write",
  ui_delete_edge: "write",
  ui_delete_node: "write",
  ui_get_graph: "read",
  ui_move_node: "write",
  ui_set_node_title: "write",
  ui_update_node_data: "write",
  understand_video: "external",
  update_asset: "write",
  update_entity: "write",
  update_skill: "write",
  update_storyboard_one_take: "write",
  update_workflow: "write",
  upscale_video: "write",
  validate_code: "read",
  validate_js_script: "read",
  validate_model3d: "read",
  validate_sketch: "read",
  validate_timeline: "read",
  validate_workflow: "read",
  vector_batch_index: "write",
  vector_hybrid_search: "read",
  vector_index: "write",
  vector_markdown_split_and_index: "write",
  vector_recursive_split_and_index: "write",
  vector_text_search: "read",
  video_to_audio: "write",
  view_image: "read",
  voice_script_lines: "write",
  wait_subtasks: "read",
  web_search: "read",
  write_file: "write",
  write_script: "write",
  yt_dlp: "external",
  prepare_video_production: "write",
  submit_video_production: "write",
  import_document: "write",
  import_google_doc: "external",
  inspect_video_production_candidates: "read",
  accept_video_production_candidates: "write"
};

describe("capability registry walk", () => {
  it("every registered export carries an identity and a category", async () => {
    const names = listCapabilityModules();
    for (const name of names) {
      const mod = await loadCapabilityModule(name);
      expect(mod.module).toBe(name);
      for (const entry of mod.exports) {
        expect(entry.spec.name.trim()).not.toBe("");
        expect(entry.spec.description.trim()).not.toBe("");
        expect(PERMISSION_CATEGORIES).toContain(entry.spec.category);
        expect(typeof entry.impl).toBe("function");
      }
    }
    // The walk must have visited every declared module, not silently nothing.
    expect(names.length).toBe(DECLARED_CAPABILITY_MODULES.length);
  });

  it("has no drift between the declaration and the loader table", async () => {
    expect(await capabilityModuleDrift()).toEqual([]);
  });

  it("matches the checked-in name → category snapshot", async () => {
    expect(await capabilityCategorySnapshot()).toEqual(
      CAPABILITY_CATEGORY_SNAPSHOT
    );
  });

  it("caches each module load", async () => {
    const first = await loadAllCapabilityModules();
    const second = await loadAllCapabilityModules();
    expect(second).toHaveLength(first.length);
    for (let i = 0; i < first.length; i += 1) {
      expect(second[i]).toBe(first[i]);
    }
  });

  it("rejects an unregistered module by name", async () => {
    await expect(loadCapabilityModule("nope")).rejects.toThrow(
      /no capability module is registered for "nope"/
    );
  });
});

describe("capabilityModuleIssues", () => {
  const good = {
    spec: {
      name: "list_widgets",
      description: "List widgets.",
      inputSchema: { type: "object", properties: {} },
      category: "read" as const
    },
    impl: async () => ({ widgets: [] })
  };

  it("passes a well-formed module", () => {
    const mod: CapabilityModule = { module: "widgets", exports: [good] };
    expect(capabilityModuleIssues("widgets", mod)).toEqual([]);
  });

  it("catches a spec with no category — the failure it exists for", () => {
    const uncategorized = {
      spec: { ...good.spec, name: "burn_widgets", category: undefined },
      impl: good.impl
    } as unknown as CapabilityModule["exports"][number];
    const mod: CapabilityModule = {
      module: "widgets",
      exports: [uncategorized]
    };
    expect(capabilityModuleIssues("widgets", mod)).toEqual([
      "burn_widgets carries no permission category (got undefined)"
    ]);
  });

  it("catches a category outside the four classes", () => {
    const bogus = {
      spec: { ...good.spec, category: "readonly" },
      impl: good.impl
    } as unknown as CapabilityModule["exports"][number];
    const mod: CapabilityModule = { module: "widgets", exports: [bogus] };
    expect(capabilityModuleIssues("widgets", mod)).toEqual([
      'list_widgets carries no permission category (got "readonly")'
    ]);
  });

  it("catches a key that disagrees with the module's own name", () => {
    const mod: CapabilityModule = { module: "gadgets", exports: [good] };
    expect(capabilityModuleIssues("widgets", mod)).toContain(
      'widgets declares itself as "gadgets"'
    );
  });

  it("catches a duplicate export and a missing implementation", () => {
    const broken = {
      spec: good.spec,
      impl: undefined
    } as unknown as CapabilityModule["exports"][number];
    const mod: CapabilityModule = {
      module: "widgets",
      exports: [good, broken]
    };
    expect(capabilityModuleIssues("widgets", mod)).toEqual([
      "widgets exports list_widgets twice",
      "list_widgets carries no implementation"
    ]);
  });
});

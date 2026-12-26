# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `npm install @nodetool-ai/cli` installs the native `nodetool-daemon` on macOS and glibc Linux (arm64 and x64) and on Windows (x64) through the optional packages `@nodetool-ai/daemon-<platform>-<arch>`. Local commands then open the database through the daemon. Set `NODETOOL_DAEMON=0` to open it directly.

## [0.8.32] - 2026-12-18

### Added

- Arabic translations for the repository README and installation guides.

### Fixed

- Treated live and stale-bake 3D clips as renderable visuals so 3D-only timelines route to browser rendering or report an explicit incomplete-export diagnostic instead of failing before renderer selection.
- Selected `libvpx-vp9` and `libvpx` explicitly when decoding transparent WebM VP9/VP8 streams in FFmpeg frame readers so alpha planes are preserved during frame extraction and timeline compositing.

## [0.8.31] - 2026-12-18

### Added

- Google Flow Creative Agent batch generation (up to 24 frames per turn with per-frame reference binding, exact correlation, and scoped `batch_scope` coalescing across storyboards) and unified Agent video routing for `text_to_video`, `image_to_video` (start and end frames), and `reference_to_video`.
- Suno browser provider and `text_to_sound` capability.
- Muse Image 2 and Muse Video 2 models across Meta, fal, and OpenRouter.
- Atlara OpenAI-compatible provider.
- Arabic localization and right-to-left (RTL) web layout.
- Timeline parity updates including FCPXML export, master pan, and clip harmony on native, plus limiter and WAV settings on web.
- Storyboard multi-select, stop generation controls, and clip reference picker.
- Credit reservations, sketch archive metadata rewrite, and cloud window updates.
- Support for opening external Markdown files placed in the project folder in the document editor.

### Changed

- Hardened ChatGPT, Gemini Web, Dreamina, and Google Flow browser providers with shared contract validation, secret-safe diagnostics, magic-byte validation, Lexical cold-tab handling on Gemini Web, and hidden-tab focus emulation on macOS Chrome.
- Removed the Workbench layout setting and kept the bottom panel Edit-only.
- Improved WebSocket and run messaging performance.

### Fixed

- Fixed storyboard menu hover, motion conflict handling, Stop All cancellation races, and quick-search multi-select reset.
- Kept Home's fullscreen viewer within the active kind filter and simplified Home tile actions on touch screens.
- Reported the release version accurately in web analytics.

## [0.8.30] - 2026-12-16

### Added

- Unified `PromptBar` across Home, Create, Chat, and every editor assistant with one shared model chip, cost line, reference attachment tray, and mode switcher.
- Attachment-driven mode inference in `PromptBar` for Image and Video generations, keeping `Speech` / `Music` on Audio and `Change` / `Extend` when a video clip is attached.
- Explicit **Use** and **Edit** actions on takes, tools (user and example apps), and scenes, plus a **Workbench layout** setting that keeps tabs, the bottom panel, logs, and node chrome inside Edit on fresh installs while preserving the existing layout for upgraded installs.
- Google Gemini Lyria 4 music generation and editing support.
- Desktop **Show in folder** action in the project menu when the active project has a local folder.

### Changed

- Create results now land in the project Home media feed (merging All takes with Library assets) instead of spawning a new document tab for each generation.
- Finished takes in Home and Create show **Use**, **Edit**, **Download**, and **More** up front, moving **Retake** and **Send to timeline** under **More** while keeping **Retake** up front on failed takes.
- Replaced the icon-only mode switch in `WorkspaceDocumentBar` with labeled **Use** / **Edit** (on apps) and **View** / **Edit** (on other dual-mode documents).
- Gated `Files`, `Skills`, and developer `+ New` formats behind **Workbench layout** (with a **More formats** toggle in `+ New`), and added concise 1-word labels (`Docs`, `Refs`, `Chats`, `Library`, `More`, `Nodes`) under desktop left-rail icons.
- Grouped developer Settings sections (`Editor`, `Canvas & navigation`, `Execution`, `Rented GPUs`, `Observability`, `Data & storage`, `Other`) inside collapsible **Advanced** sections driven by **Workbench layout**, auto-expanding on search matches and deep-link anchors.

### Fixed

- Carried phone prompt bar and simple UI layout fixes into the shared `PromptBar` and mobile views.
- Updated Chrome extension pairing route, token, and troubleshooting documentation.

## [0.8.29] - 2026-12-15

### Changed

- Removed open-workflow filtering from the Library and `AssetGrid` so `This project` always lists project assets rather than only outputs from the currently open workflow.
- Cloud deployments hide local ComfyUI, `BROWSER_URL`, and observability addresses from user settings and resolve those operator values from the environment only.

### Fixed

- Paginated entity and asset listings across backend search, tRPC, web References and pickers, mobile `AssetsScreen`, CLI asset/search commands, and native daemon, timeline, media, and node-editor browsers so projects with more than 200 media rows still show all references and assets.
- Updated search pagination to use `(created_at, id)` keyset cursors, filter by asset `kind` before limiting, and refill pages when stale index entries are skipped.
- Reopened closed local MCP sessions after a failed reconnect instead of aborting later calls, bounded MCP handshake and shutdown timeouts, kept healthy sibling requests running when retiring transports, and preserved external MCP connections on JSON-RPC application errors.
- Reset fullscreen Library destination state on project scope changes, scoped Select All to visible filtered or search results, and retargeted timeline reveal to the Library store.

## [0.8.28] - 2026-12-15

### Added

- Simplified workspace navigation, Settings layout, onboarding flows, and dedicated Apps, Workflows, and References views, with an assistant chat panel on Reference tabs.
- Chrome extension `3.0.1` refactored to a minimal localhost WebSocket CDP relay with 1-click pairing, version mismatch notices, discarded-tab filtering, zero-window-focus tab activation, and automatic `"NodeTool"` Chrome tab grouping.
- `@` mention autocomplete for references and library assets in the Create composer, plus multi-reference image forwarding across image and video generation.
- Background regeneration for missing video thumbnails and audio waveforms, hover video playback on the start screen and library, and inline audio waveform playback progress.
- Simplified Timeline editor chrome with a fixed default shell, opt-in dockable custom layouts, and a unified Inspector/Assistant panel.
- Simplified Storyboard toolbar, edge-to-edge shot cards, click/double-click/Space interactions, and an autosaving Shot editor.

### Fixed

- Google Flow multi-reference image uploads, Flow home `Quick Flows` to `Projects` tab entry, background-tab upload and submission, and concurrent multi-tab project isolation.
- ChatGPT `localStorage` draft bleed across sequential and concurrent multi-tab generations.
- Gemini Web video aspect-ratio mount race and background image attachment reliability.
- Extension dead-tab health-check failover, immediate multi-session activation, stale closed-tab session recovery in `browser_status`, and optional `url_match` tab targeting in `browser_restart`.
- Missing desktop update translations across non-English locale catalogs, macOS `libicudata` bundling in the native timeline package, and Windows `npm.cmd` lookup for sidecar bundles.

## [0.8.27] - 2026-12-13

### Added

- The desktop tray shows the local daemon status, version, and process ID. You can restart the daemon or open the active vault’s daemon log.

### Fixed

- When the backend fails to start, the desktop app shows its error above the retry and log controls.
- The desktop app and native clients request a graceful handoff from older daemons to the bundled daemon 0.2.1.
- The desktop app now waits for the database to finish starting when the local backend confirms its identity but reports that it is still unavailable.
- Windows desktop and runtime installers preserve the system search path and clear inherited Python environment settings regardless of capitalization. The database lock helper uses the system copy of Windows PowerShell.
- The Windows node editor launcher and timeline test server preserve the inherited search path.
- On macOS, the daemon client can find the daemon bundled with an installed NodeTool app.

## [0.8.26] - 2026-12-13

NodeTool 0.8.26 ships the Windows daemon `LocalAppData` lookup fix together with the Windows desktop auto-update repairs, in-app update controls, and daemon client fixes (superseding the unpublished 0.8.25 tag).

### Added

- Persistent in-app update banner in the desktop editor with download progress, release notes link, dismiss control, categorized error guidance, and a **Restart to update** action.
- **Software update** controls in **Settings → General → Updates** and a **Check for Updates…** item in the desktop menu bar.
- BLACKSITE Reactor Cup multiplayer tournament mode in `@nodetool-ai/game-runtime`.
- Release workflow test verifying that only the desktop release workflow sets GitHub's Latest release flag.

### Fixed

- Windows `nodetool-daemon` resolves `FOLDERID_LocalAppData` with `KF_FLAG_DONT_VERIFY` and falls back to the `LOCALAPPDATA` environment variable so startup succeeds when `%USERPROFILE%\AppData\Local` does not yet exist.
- Windows desktop release signing writes the verified Authenticode publisher into `app-update.yml`, and non-desktop workflows no longer mark releases as Latest so desktop auto-updates stay pointed at desktop releases.
- Desktop update installs close open windows with unsaved-work prompts, flush cloud window drafts, stop bundled services and leftover Windows install processes before launching the installer, and recover if installation fails before quit.
- Switching update channels cancels any pending download from the previous channel, and manual update checks with automatic updates off no longer auto-install on quit.
- `@nodetool-ai/daemon-client` resolves `whoami.exe` and `powershell.exe` from Windows `System32` so Git Bash or other `PATH` shims cannot shadow them.
- Release builds install `libcurl` for the Linux and Windows account helper and Leptonica for Linux daemon dependencies, clear Electron lint errors, and terminate the macOS smoke-launch app process group after the startup check so macOS release jobs do not hang on quit.

## [0.8.25] - 2026-12-13

NodeTool 0.8.25 ships the Windows desktop auto-update repairs, in-app update controls, Windows `System32` daemon client fixes, and macOS release packaging fixes (superseding the unpublished 0.8.24 tag).

### Added

- Persistent in-app update banner in the desktop editor with download progress, release notes link, dismiss control, categorized error guidance, and a **Restart to update** action.
- **Software update** controls in **Settings → General → Updates** and a **Check for Updates…** item in the desktop menu bar.
- BLACKSITE Reactor Cup multiplayer tournament mode in `@nodetool-ai/game-runtime`.
- Release workflow test verifying that only the desktop release workflow sets GitHub's Latest release flag.

### Fixed

- Windows desktop release signing writes the verified Authenticode publisher into `app-update.yml`, and non-desktop workflows no longer mark releases as Latest so desktop auto-updates stay pointed at desktop releases.
- Desktop update installs close open windows with unsaved-work prompts, flush cloud window drafts, stop bundled services and leftover Windows install processes before launching the installer, and recover if installation fails before quit.
- Switching update channels cancels any pending download from the previous channel, and manual update checks with automatic updates off no longer auto-install on quit.
- `@nodetool-ai/daemon-client` resolves `whoami.exe` and `powershell.exe` from Windows `System32` so Git Bash or other `PATH` shims cannot shadow them.
- Release builds install `libcurl` for the Linux and Windows account helper and Leptonica for Linux daemon dependencies, clear Electron lint errors, and terminate the macOS smoke-launch app process group after the startup check so macOS release jobs do not hang on quit.

## [0.8.24] - 2026-12-13

NodeTool 0.8.24 repairs Windows desktop auto-updates, adds in-app update controls to the editor and Settings, and fixes Windows System32 path resolution in the daemon client.

### Added

- Persistent in-app update banner in the desktop editor with download progress, release notes link, dismiss control, categorized error guidance, and a **Restart to update** action.
- **Software update** controls in **Settings → General → Updates** and a **Check for Updates…** item in the desktop menu bar.
- BLACKSITE Reactor Cup multiplayer tournament mode in `@nodetool-ai/game-runtime`.

### Fixed

- Windows desktop release signing writes the verified Authenticode publisher into `app-update.yml`, and Instruments releases no longer mark themselves as the repository's Latest release so desktop auto-updates stay pointed at desktop releases.
- Desktop update installs now close open windows with unsaved-work prompts, flush cloud window drafts, stop bundled services and leftover Windows install processes before launching the installer, and recover cleanly if installation fails before quit.
- Switching update channels cancels any pending download from the previous channel, and manual update checks with automatic updates turned off no longer auto-install on quit.
- `@nodetool-ai/daemon-client` resolves `whoami.exe` and `powershell.exe` from Windows `System32` so Git Bash or other `PATH` shims cannot shadow them.
- Release builds install `libcurl` for the Linux and Windows account helper and Leptonica for the Linux daemon dependencies.

## [0.8.23] - 2026-12-13

NodeTool 0.8.23 splits native app releases onto their own tag workflow and fixes project asset file reads.

### Changed

- Native apps such as the native timeline now release from `native-v*` tags via `release-native.yml`, while `v*` tags build and ship the Electron desktop release.
- Documented browser provider concurrency environment variables.
- Removed unused UI primitives and dead constants.

### Fixed

- Project asset reads check the project file on disk before falling back to the object store key.
- Unblocked native daemon and native timeline release packaging jobs.

## [0.8.22] - 2026-12-12

You can open the same local database from NodeTool Studio, the CLI and native apps without lock conflicts, review Assistant edits before applying them on the native timeline, and generate with Nano Banana 3, ACE-Step 1.5 XL and Kling Omni-Ref.

### Added

- Local storage runs through `nodetool-daemon` by default with a generic descriptor store, so the desktop app, CLI and native apps share one database without `writer.lock` conflicts.
- Nano Banana 3 and its image tasks across providers, plus 175 new fal endpoints.
- Kling Omni-Ref reference-to-video, Kling Image 4.0, and the Giky provider for Seedance 2.5 first/last-frame video.
- ACE-Step 1.5 XL and variant DiTs in the local ACE-Step provider.
- Audio references in `generate_video_from_references`.
- Generic nodes for SVG layering, video-to-image, layer decomposition and perception maps.
- A review queue for Assistant edits on the native timeline, and transcript word cuts on measured quiet with fades at the joins.
- OpenRouter video resolution cap setting.
- Swipe navigation between assets on mobile.
- Concurrent multi-tab generation across Chrome-extension browser providers (Google Flow, Gemini Web, ChatGPT and Dreamina).

### Changed

- Local SQLite moved from `better-sqlite3` to built-in `node:sqlite`, and media and audio processing dropped `node-av` and `node-web-audio-api` in favor of the FFmpeg CLI and deduplicated Skia.
- Project, asset, list, metadata and storage reads do less per-request database and filesystem work, the asset panel loads in pages, and model pickers fetch only the listings they need.
- Storyboard clip generation uses reference images instead of storyboard stills, and Directed Campaign Kit runs as a four-step chat app.
- Desktop removed standalone chat and mini app windows, and the asset viewer's phone swipe uses iOS-gallery physics.

### Fixed

- Hardened `nodetool-daemon`, core, networking, media-store and document foundations for crash recovery, concurrency, memory safety and DSP stability across native apps.
- MCP tools route assets and media to the requested `project_id`, and `execute_code` sandbox workers start and cancel cleanly.
- Storyboards and App Builder: fixed Google Flow Nano Banana aspect ratios, reference image transfer for Gemini and Google Flow, daemon asset resolution, and strict-schema save rejections for shot model references and imported app roots.
- OpenRouter video generation sends supported durations and stops polling expired jobs.
- Meshy uses the latest 3D generation model.
- Web and mobile UI fixes: non-hex timeline clip label colors, phone asset gallery layout, mobile bottom sheet clipping, clipped toggles on the phone Create bar, and tab overflow.
- Native timeline and instrument fixes: automation on inserts, drum editor pad controls, and bundled runtime verification across platforms.

## [0.8.21] - 2026-12-06

NodeTool 0.8.21 adds Final Cut Pro and Resolve export, new speech and image providers, and MiniMax M4 in chat. Home, the left rail and the status bar are simpler.

### Added

- Final Cut Pro and DaVinci Resolve export from the timeline.
- A public review link for storyboards.
- A script and storyboard workspace in the timeline.
- Deepgram and AssemblyAI speech providers, a direct Black Forest Labs provider, and Morse as an OpenAI-compatible provider.
- Microsoft Foundry MAI models in the Azure OpenAI provider.
- MiniMax M4 in chat, with effort selection.
- Seed Audio, MiniMax and Mureka music models through Dreamina.
- Every TTS provider accepts a voice name or any voice id, and guided flows use any speech model.
- The example mini apps run as chat conversations. The chat agent directs Trailer Room, Film Studio and brand research.
- The agent's media approval card shows the price and the prompt.
- Cinematography and directing craft skills.
- The native timeline app exports to MP4, WebM, PNG sequence, WAV and MP3, and adds effect chains, automation lanes, a mixer and Inspector sections for color, audio, crop and transform.

### Changed

- Home has one path to a first result. The left rail is a pill navigation rail that lists destinations only.
- The status bar has one Activity control instead of six tabs.
- Settings, provider connect and the model picker are simpler, and onboarding uses one connect dialog.
- The editor document bars are simpler.
- A document's assets move with the document, and a project card opens its Assets tab.
- Phone layouts, touch targets, back navigation and menus follow mobile patterns.
- The desktop app sends nothing before consent, and analytics report real app versions.
- Filler-word cuts end on measured quiet, so no word is clipped.
- Native games run Luau scripts instead of QuickJS.
- Light theme drop shadows are softer.

### Fixed

- Agent node calls can no longer widen host access.
- Chat keeps always-ask approvals out of Auto, and saved tool rules apply.
- The CLI no longer exits silently at prompts or drops unknown nodes. Piped output, flag routing, asset reads, search exit codes, packed pack install and the README examples work.
- Storyboards: a deleted board stays deleted, batch renders run under a parallel cap, agent renders show as running, and the assembled cut syncs when a render lands.
- Sketch: five layer bugs in agent edits, fill, drop, regenerate and thumbnails.
- A script line keeps its timeline clip when its last take is deleted.
- Wan2GP restarts its managed server after a crash, and the image picker lists models from the user's own Wan2GP server.
- Notification popups show on routes without a workspace.
- `GET /health` bounds its database ping.
- VST instruments keep their editor state and compensate for render latency.
- 3D editor, blockout and guided-flow bugs from the audit passes.

## [0.8.20] - 2026-12-01

NodeTool 0.8.20 adds local TypeScript workflow projects, music editing, figure posing in 3D blockouts, and a headless `npx` MCP install.

### Added

- Local TypeScript workflow projects: `nodetool workflows init` scaffolds one, `nodetool dsl push` saves it to the library, and tested DSL recipes ship with it.
- Music cover, extend, inpaint and stem separation through the music providers.
- Humanoid bone posing and keyframed figure animations in 3D blockouts, and library 3D models in a 3D clip's set.
- Video recreate modes, starting with Dreamina.
- `nodetool timeline preview`, `nodetool game preview` and a generations gallery server.
- CLI commands to publish triggers and apps.
- Agents can list games, read project contents and spend, and set storyboard stills from SVG markup or a sketch.
- The home screen offers to connect local coding agents and sets each one up as a chat provider.
- Live shader descriptors and generated shader catalog nodes.
- MiniMax M3.1 Flash in the chat model picker.
- Blender and Chrome in the Package Manager.

### Changed

- `npx` MCP install works headless, without the desktop app.
- Guided-flow games are full adventures instead of a single room, and the game assistant can finish a game after the guided flow.
- Game play controls moved into the document bar.
- The CLI uses the Claude Code session's login when it runs inside Claude Code.
- Document access rules apply the same way across document kinds and cloud sync.
- Host settings and server credentials stay operator-scoped on shared servers.
- Retired ElevenLabs default voices are replaced with their official replacements.

### Fixed

- The document editor tracks undo, keeps lossy blocks as source, refreshes on outside writes, and keeps timeline and script embeds in rendered output.
- Timeline: local edits made while the next server timeline loads are saved, the project lock's read-only state survives an in-place switch, and a 3D camera gesture commits to the clip it began on.
- The timeline player seeks once when the target moves before a seek starts.
- Version restore is refused while the project lock is held.
- Localhost trust rejects malformed CIDR prefixes and Host values.
- The app-binary download fails when its archive stream errors.
- fal audio-to-audio and KIE jobs stop when the run is cancelled.

## [0.8.19] - 2026-11-28

NodeTool 0.8.19 adds 3D blockouts to the timeline, new web search backends for agents, and `.env` loading in the CLI.

### Added

- 3D blockouts on the timeline: build a grey set with posed figures and named cameras, film it with a free camera and camera move presets, review clay frames, and render a reference video for video generation (`set_model3d_style`, `apply_model3d_camera_move`, `render_model3d_reference`).
- Edit, render and generate from 3D blockout clips in the timeline.
- Codex, Claude Code and Antigravity web search backends for agents.
- The CLI loads `.env` files at startup, and `nodetool env` shows the resolved environment.
- The realtime compiler compiles plans that mix audio and render work.
- The script editor has tighter line rows and voices a line from the keyboard.

### Changed

- Entities are called References on every screen.
- Home shows fewer ways to start until the first result.
- Entity, template-run and picture-edit journeys take fewer steps (UX studies 23 and 24).
- The cloud profile withholds server provider keys from users.
- Local server reuse, credential creation and OAuth grant lifetime are stricter.
- Default analytics go to api.nodetool.ai.
- Codex uses the Codex CLI login and the account's model catalog.

### Fixed

- Library search keeps embedding other owners' assets when one owner's embedding call fails.
- 2D game sprites load through a CORS fetch, so WebGPU can upload them.
- `edit_js_script` rejects overlapping matches.
- The CLI resolves `sharp` in packs, loads it lazily in game nodes, and gives clearer server, provider and pack diagnostics, safer downloads, and edited timeline export.
- References stay listed after Personal claims loose rows.
- Release builds compile Linux native code for the x86-64 baseline, keep native timeline fonts out of `Contents/MacOS`, and let macOS signing exit cleanly after a passing assessment.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.18...v0.8.19

## [0.8.18] - 2026-11-26

NodeTool 0.8.18 adds multimodal image embeddings to library search, moves OpenAI web search to the Responses API, and hardens node and runtime execution.

### Added

- Multimodal image embeddings for library search via `NODETOOL_SEARCH_IMAGE_EMBEDDING_MODEL`, supporting local CLIP (`transformers_js:Xenova/clip-vit-base-patch32`), `jina-clip-v2`, `voyage-multimodal-3`, and `embed-v4.0` so images are searchable by visual content without captions.

### Changed

- OpenAI web search in the agent search provider and `openai.text.WebSearch` node now uses the Responses API `web_search` tool on `gpt-6.2-sol`, replacing the retired Chat Completions search preview path.

### Fixed

- CLI secrets are stored in the same database that workflow runs read.
- Hardened `video-nodes`, `integration-nodes`, `execution-core`, `node-sdk`, and `app-runtime` against FFmpeg filtergraph injection, MIDI path traversal, Telegram URL injection, Kie secret leaks, prototype-lookup mutations, scalar `NaN` coercion, hung supervisor decisions, and Chromium or Comfy abort leaks.
- Fixed `foldText` handling of dotted capital `I`.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.17...v0.8.18

## [0.8.17] - 2026-11-26

NodeTool 0.8.17 fixes workflow execution races, event ordering, and release dependency verification. This release has no GitHub release page, so this entry is compiled from the commits between v0.8.16 and v0.8.17.

### Fixed

- Serialized `node_update` messages after pending predictions without blocking new generations.
- Fixed cost ledger race conditions, durable attachment state, trace scoping, and debug session cleanup in workflow execution.
- Pinned `chart.js` to `4.6.1` so `npm audit signatures` passes in release builds.
- Included `app-debug-command` in the CLI harness filter for `cli-apps`.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.16...v0.8.17

## [0.8.16] - 2026-11-26

NodeTool 0.8.16 adds a formatted Markdown document editor, cross-project library search, workflow MCP tool calls, a cron Schedule Trigger, and mainland China provider regions.

### Added

- A formatted document editor for Markdown files with a Document Structure outline side panel, a raw Markdown view, and embedded media, storyboard shots, timelines, and voice scripts.
- Library search across projects in the command palette, Settings, and agent tools (`search` and `search_read`), with keyword and meaning-based search, similar-item lookup, optional image captions and audio/video transcripts, and indexing of project folder files.
- `Call MCP Tool` node (`lib.mcp.CallMcpTool`) to call external MCP servers from workflows, with server and tool pickers in the editor.
- A cron Schedule Trigger with timezone and daylight-saving rules.
- Restored `lib.mail` Gmail nodes over IMAP with a Google app password for local installs.
- The `google_flow` Chrome-extension media provider, plus declared media profiles (sizes, aspect ratios, resolutions, durations, and max input images) for custom OpenAI-compatible endpoints.
- Mainland China region settings for MiniMax, Kimi, Kling, and DashScope, plus an `HF_ENDPOINT` Hugging Face mirror and localized first-run defaults.
- Desktop cloud window support for opening cloud apps, sketches, storyboards, scripts, and JS scripts with local drafts and sync status.
- Workspace file sync in the Publish and Synchronize review sheets, including collecting linked files, receiving cloud workspace files, and confirming deletions.
- Project lock files (`.nodetool/open.lock`) so a second native app opens an already-open project read-only.
- Automatic installation of a pack's non-PyPI engines, plus LTX LoRAs and MLX video models in the model picker.
- Bot players, seed sweeps, test-mode assertions, and `--param` / `--scene` flags in `game simulate`.
- Trash, fonts, and approval-gated Hugging Face download capabilities for agents.

### Changed

- The native node editor enables GPU rendering by default, speeds up zooming and font sharpening, and matches the web command menu.
- The native timeline editor improves scrubbing, decoder seeks, and inspector updates, and scopes the Files panel to the open project with in-place timeline switching.
- Restored Codex app login for the `codex` provider.
- Replaced `start.sh` with `npm run start`, `npm run doctor`, and `npm run bootstrap`.
- Fixed product terms and translations in Japanese, Korean, and Simplified Chinese UI catalogs.

### Fixed

- Hardened security and tenant isolation across project services, runtime fetch and asset ownership checks, WebSocket credit gates and project ownership, short-ID lookups, protocol prototype-lookup guards, timeline compositions, and agent storage and SSRF checks.
- Stopped repeated macOS Keychain prompts in the native apps.
- Fixed Flatpak Node runtime extraction and native timeline macOS Gatekeeper packaging issues.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.15...v0.8.16

## [0.8.15] - 2026-11-20

NodeTool 0.8.15 adds a Files panel for project folders, opens media and workflow files in editable tabs, and introduces desktop installers for Windows, macOS, and Linux.

### Added

- A Files panel that shows the folder your project uses for media and documents.
- Direct opening of workflow and timeline files, and opening an existing folder as a project.
- Editable asset tabs for media files. Space plays or pauses audio.
- A canvas assistant that builds and runs a workflow in the open editor.
- **Always allow** rules in chat for tool permissions you want to reuse.
- Desktop installers for Windows, macOS, and Linux.

### Changed

- Workflow runs and agents write to the same project folder, so their output sits beside the source files.
- A desktop or local server upgrade shows the planned file move before you confirm. You can change the destination, defer the move, or pause and resume it.
- The node menu lists basic nodes first.

### Known issues

- The separate native Timeline downloads are pending macOS package verification.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.13...v0.8.15

## [0.8.14] - 2026-11-19

NodeTool 0.8.14 adds cloud documents and sharing to the desktop app, makes the Quick canvas the default node editor, and adds a fine-tuning harness for chat models. This release has no GitHub release page, so this entry is compiled from the commits between v0.8.13 and v0.8.14.

### Added

- Cloud documents open in a separate cloud window. The desktop app adds Cloud and Shared with me groups, a renderer cloud client, and a saver for cloud documents.
- Unsent workflow and timeline edits stay as drafts in the cloud window.
- A Publish and Synchronize review sheet, reachable from File > Publish to Cloud and Synchronize and from the timeline File menu. The native apps include the same sheet, a share dialog, and a transfer client.
- Scripts, storyboards, mini apps, and JS scripts save as JSON files in the project folder.
- A Files panel preview, media player, and drag-and-drop support.
- MiniMax H3 text-to-image generation.
- A fine-tuning harness with graded chat runs, SFT export, QLoRA training, and evaluation.

### Changed

- The Quick canvas is the default node editor canvas. The QtNodes renderer is removed.
- RunPod pod management uses the REST API v2.
- The chat prompt is shorter, and its prefix stays stable across turns to improve prompt caching.

### Fixed

- Document delete, restore, and purge run as single atomic operations.
- Deleting a document removes its row and file under one folder lock.
- The Sketch node previews its linked sketch.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.13...v0.8.14

## [0.8.13] - 2026-11-14

NodeTool 0.8.13 adds per-tab sessions in Create, more model providers, and support for NodeTool mini apps inside MCP hosts.

### Added

- Image, video, and audio sessions started from Home. Each **Create** tab keeps its own session and reopens earlier takes.
- **Open in Create** carries a prompt and its media from a chat reply into Create as references.
- Providers for Alibaba DashScope, BytePlus ModelArk, and Z.ai.
- A ComfyUI examples section.
- NodeTool mini apps open inside MCP hosts that support MCP Apps.

### Changed

- Sketch layers can be reordered by dragging them in Simple mode.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.12...v0.8.13

## [0.8.12] - 2026-11-05

NodeTool 0.8.12 adds an agent-driven Trailer Room and Film Studio, a Comfy run target setting, and RunPod templates for video models.

### Added

- The Trailer Room and Film Studio example apps run with an agent. Batch generation shows each take as it finishes.
- A workflow-step widget that shows progress in your own mini apps.
- RunPod templates for MiniMax H3, Wan 2.2, and LTX 2.3 in the Workers panel.

### Changed

- The Comfy run target can be Cloud, a server, or a worker.
- Mini apps stop with a message when a required model is not yet selected.
- The interface adds eleven languages, and first-run setup has fewer steps.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.11...v0.8.12

## [0.8.11] - 2026-11-04

NodeTool 0.8.11 renders storyboard shots on Comfy Cloud and makes Simple mode the default for Timeline and Sketch.

### Added

- Storyboard shot rendering through Comfy Cloud, including the Wan 2.2 and LTX 2.3 workflow models.
- Reference selection for scene clips, a look preset carried across shots, and playback beside the scene form.
- A Studios list on the start page.
- A full-screen gallery for the image feed in Chat.

### Changed

- Timeline and Sketch open in Simple mode. Switch to Expert mode for the full editor controls.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.10...v0.8.11

## [0.8.10] - 2026-11-01

NodeTool 0.8.10 adds cloud worker setup in the Workers panel and 1Password support for provider keys.

### Added

- Cloud worker setup in the Workers panel. Enter a RunPod or Vast key, choose a GPU, and select **Create and start**. NodeTool checks the key and attaches the worker when it responds.
- Worker status for provisioning and booting, with an explanation of the idle timeout.
- **Use 1Password** in the provider-key dialog on local installs. NodeTool saves a reference to the chosen field.

### Changed

- Node packs install into a dedicated npm project, where they resolve their own dependencies.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.9...v0.8.10

## [0.8.9] - 2026-11-01

NodeTool 0.8.9 splits the CLI into smaller core and optional command features, and adds Finnish and Russian.

### Added

- The interface is available in Finnish and Russian.
- Agents can rename timelines, sketches, storyboards, and scripts as part of a task.
- Workflow packs with alternatives to Higgsfield for common generation jobs, including comparison tables.

### Changed

- The base CLI and execution server install without authoring, chat, MCP, and other command features. Add those features separately when you need them.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.8...v0.8.9

## [0.8.8] - 2026-10-25

NodeTool 0.8.8 adds audio mixing and export to the timeline and expands sharing across projects.

### Added

- Play installed VST3 instruments on MIDI tracks in the desktop app, with an instrument and preset per track and a limiter in the mixer.
- Export timeline audio as WAV or MP3.
- Linked scripts keep their timeline in sync when you edit the script.
- Share storyboards, scripts, timelines, sketches, mini apps, and JS scripts.
- The project menu lists the project's documents.
- Desktop notifications when work finishes while the window is unfocused.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.7...v0.8.8

## [0.8.7] - 2026-10-23

NodeTool 0.8.7 connects storyboards to the timeline, adds a Transform with workflow action, and adds games and 3D scenes to Home.

### Added

- Drag a shot from the Storyboard panel onto a video track, or press Enter to place it at the playhead. The clip stays linked to its shot, and a video shot brings its audio along.
- **Transform with workflow** on a timeline clip, sketch, storyboard shot, 3D scene, or audio sample. Results return to the editor, for example as a sketch layer or another take.
- **Chat about node** opens the floating assistant from the node you are editing.
- Starting points for games and 3D scenes on Home, including Sunrush Kart in a browser tab.
- Export a game as an Expo project.
- German and Simplified Chinese interface languages.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.6...v0.8.7

## [0.8.6] - 2026-10-18

NodeTool 0.8.6 adds Ripple Edit, Rolling Edit, Rate Stretch, and Slip to the timeline, and a command to render sketches.

### Added

- Timeline toolbar tools: Ripple Edit, Rolling Edit, Rate Stretch, and Slip. Use **Q** and **W** to ripple-trim to the playhead, and **Page Up** and **Page Down** to jump between edits.
- Link, group, or disable clips in place.
- `nodetool sketch render` exports a sketch to PNG, exports an inpainting mask, or saves a layered PSD. The renderer follows the sketch editor's layer and compositing rules.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.5...v0.8.6

## [0.8.5] - 2026-10-18

NodeTool 0.8.5 adds keyframe animation in the Timeline inspector, text files and Markdown notes, and opt-in anonymous analytics.

### Added

- Keyframes for opacity, position, scale, and rotation in the Timeline inspector. Drag keyframes to retime a move, and choose easing from their context menu.
- Channel faders and live instrument controls in the Timeline audio mixer, following the timeline tempo.
- Text files alongside other documents, and toolbar buttons for headings, bold text, and lists in Markdown notes.
- **Use as entity** on an image in the Library starts an entity with that reference.
- Duplicate or delete a 3D part from the inspector.
- Anonymous product analytics, opt-in. Review recent events and change your choice in **Settings → Privacy**.

**Full changes:** https://github.com/nodetool-ai/nodetool/compare/v0.8.4...v0.8.5

## [0.8.4]

NodeTool 0.8.4 adds on-demand node packs, direct CLI authoring tools, new cloud and local providers, and more controls for native games. It also improves project navigation, media search, timeline playback, and standalone exports.

## Upgrading the CLI

```bash
npm install -g @nodetool-ai/cli@0.8.4
nodetool --version
```

The npm CLI installs core node packs by default. Add optional node packs and runtime libraries when you need them:

```bash
nodetool packs list
nodetool packs add audio imaging video --yes
nodetool packs doctor --installed
```

After upgrading an existing installation, use `nodetool packs add --restore` to restore its recorded packs and runtimes. Restart running NodeTool server and MCP processes after changing packs. Global pack installation preserves the CLI's existing dependencies.

## Authoring from the terminal

Discover tools, inspect their input schemas, and read shipped guides without building an MCP client:

```bash
nodetool tools list timeline
nodetool tools info create_timeline
nodetool skills read storyboard-core
nodetool node list
nodetool node info nodetool.text.Template
```

`tools call` exposes the same local authoring operations used by NodeTool agents. Help now points to starting documents for storyboards, timelines, motion graphics, workflows, mini apps, and games. Model-discovery tools are listed before provider setup. Installed node metadata is separate from the legacy Python package catalog.

The explicit `fake-app-greeting` model provides a zero-cost, fixed greeting-app fixture for testing the real app builder and button interactions. It requires the audio pack's Output node and is intended for deterministic testing, not arbitrary app generation. Explicit fake image and video routes are also available. Failed script runs, tool calls, and app checks retain structured failure reports and nonzero CLI exits.

## Native games

The native game editor gains an animation graph editor, a particle inspector with presets and live preview, and a profiler panel. Scripts can reload during play and use save/load commands. Scene music supports streaming, loops, and crossfades.

3D authoring adds material controls and prepared image textures, physical-material extensions, and one-tick force and torque commands. Rendering fixes cover animation continuity, particle parity, camera culling, shadows, lighting interpolation, model bounds, and scene selection.

Standalone web and Tauri exports have stronger media-integrity checks and cache validation. Collider generation, example publication, player-session cleanup, and browser benchmark assets are corrected. Headless playtests reject ambiguous assertions and provide clearer route and replay evidence.

## Providers and local models

Azure OpenAI / Microsoft Foundry and Amazon Bedrock are available as configured providers. Azure supports the deployed model's chat, image, speech, transcription, and embedding capabilities. Bedrock supports Converse chat and supported image-generation models.

Local image generation is available through stable-diffusion.cpp, including text-to-image and editing models. The model picker separates Cloud and Local providers, offers local-engine installation and model downloads, and shows progress on the selected model. Local model listings exit cleanly when their Python worker is no longer needed.

Claude Code and Antigravity CLI providers can use their installed, signed-in local CLIs. Gemini browser replies and web-mode selection are improved. Desktop chat voice transcription now defaults to local whisper.cpp. Provider availability still depends on the relevant engine, sign-in, model download, or credentials.

## Projects, assets, and editors

Export and import whole projects as `.nodetool-project` files. Asset and workflow browsing respect the selected project. The Examples view supports dragging examples onto the workflow canvas, and the start page shows recent chats.

The asset browser can search Openverse images and audio, filter licensing, preview audio, and import selected media into the current project and folder. Imported assets retain their license and attribution details, with a copy-attribution action in asset information.

Mobile-width workspace headers now give the project and current document separate labeled rows. Shared editor controls, search fields, drop zones, loading states, and media previews are more consistent. Usability fixes improve renaming, setup guidance, model selection, and navigation.

Timeline changes include audio while scrubbing a paused sequence, visual clip fades, playhead following, gesture zoom, and clickable markers. Asset-reference normalization and concurrent storyboard-render fixes reduce stale or mismatched media.

## Packaging and reliability

npm publishing packs each artifact once, measures catalog integrity pins from those bytes, and checks full and core-only installations before publication. Staging verification checks the original artifacts before final tags move, with the CLI promoted last. Cross-package versions are pinned exactly in published packages.

Packaged backend startup, updater assets, workflow integration, and required CI checks receive additional coverage. Harness timeouts clean up their process groups, and mutation-result aggregation verifies partition directories and completion journals. Security and dependency updates are included.

**Full changelog:** https://github.com/nodetool-ai/nodetool/compare/v0.8.3...v0.8.4

## [September 2026]

Shipped [v0.7.0](https://github.com/nodetool-ai/nodetool/releases/tag/v0.7.0).

### Added

#### UI/Frontend
- Guided creation flows for workflow, script, storyboard, timeline, and game documents
- Game flow that exports a Godot project
- Project picker above workspace tabs, with entities assigned to projects
- Multiple chat threads per project
- Memory as its own page, outside chat
- Reference-to-video mode in chat, providers, and storyboard render
- Shot editor under each storyboard card
- Timeline MIDI tracks (piano roll, tempo grid, instruments, agent ops)
- Timeline 3D clips, clip crop, film grain, audio-driven motion, subject mattes
- Speech and music generation in the timeline composer
- Chrome extension chat UI
- Timeline zip import and export

#### Nodes and runtime
- `packages/storyboard`, `packages/game-nodes`, `packages/godot`, `packages/godot-templates`, `packages/blender-nodes`
- Storyboard, script, and timeline graph nodes
- Graph-resource examples, fixtures, and harness
- Recipes shipped as apps, not loose workflows
- GPT Image 2.5, Flux 3 Video Edit, and new FAL, KIE, and AtlasCloud models
- Video upscale, interpolate, and outpaint task types
- `audio_to_audio` provider capability
- External MCP servers on the agent toolbelt
- Generation recovery after reload or browser disconnect

### Changed

#### UI/Frontend
- Left-panel navigation consolidated
- Setup and connect model pickers redesigned
- Chat model stored per conversation

#### Nodes
- Dropped the `lib.apple` node library

### Removed
- Godot project export, with `packages/godot` and `packages/godot-templates`. Games run in the built-in game engine. Removed after v0.8.0 ([#5916](https://github.com/nodetool-ai/nodetool/pull/5916)), so v0.8.1 and later do not include it

## [August 2026]

### Added

#### UI/Frontend
- Projects as the workspace unit: data layer, overview, tab group, and new-project chat
- New-project surface that starts from a brief or a skill
- Mini-app deploy to a hidden URL without login
- SVG as its own document, with agent visibility of the drawing
- Sketch Deform transform; agents can place images and assets on sketch layers
- App Builder form, capture, compare, pick, and Sketch Pad widgets
- Cost estimates in timeline and sketch editors before a render
- Chrome extension
- Telegram package

#### Agents
- Immutable system skills
- Plan mode with a real planner; plan results render as a document
- Live browser as an agent capability (local headless Chrome screenshots)
- OpenAI and Gemini web search; Brave image search with chat previews
- Audio and video measurement tools, not only descriptions
- Storyboard production skills
- QuickJS sandbox-compiler and sandbox-packs

#### Runtime
- `packages/model3d`, `packages/browser`, `packages/system-skills`
- AtlasCloud: 60 more image and video models
- Topaz, Reve, Aki, Meshy, Rodin in the GenSpend price inventory
- Timeline JS for custom clip animations; agents can inspect a rendered frame
- Motion-graphics skill

### Changed

#### UI/Frontend
- Dashboard removed; onboarding moved into the new-project surface
- Starter tracks replaced with examples and tutorials
- Storyboard restyled as a shot grid
- Project agent uses the shared chat surface

#### Nodes
- Retired 24 nodes already covered by the sandbox and Code node
- Dropped plan mode from the Agent node
- Package Manager no longer lists bash, ruby, or lua

### Removed
- Cloud-profile browser tools under the production profile
- Dashboard home

## [July 2026]

### Added

#### UI/Frontend
- Script editor: author, voice, timeline bridge, SRT/VTT export, agent tools
- Storyboard surface with still/clip gallery, render queue, and assistant panel
- Entities in @ mentions and storyboard shots
- Code Node AI authoring with typed handles
- Mini-app widgets: Sketch, Timeline, chat, AI, and the remaining Puck types
- Image-editor and 3D-scene assistant panels
- Undo/redo in script and storyboard
- Provider onboarding when a capability is blocked
- Shell-style prompt history in chat composers
- Claude Desktop `.mcpb` install from the app

#### Agents and CLI
- Thread-level memory with typed resource references
- Headless tool-loop evals for editor surfaces, app builder, and sub-agents
- `nodetool` CLI: local DB reads, RAG collections, cost tracking, asset output modes
- Google Workspace tools and nodes from Google login
- Claude subscription login for the Claude Agent provider
- VLM-judge creative critique tools

#### Runtime
- `packages/app-runtime`, `packages/model-pricing`, `packages/execution`
- In-process `node-llama-cpp` provider with native function calling
- 327 FAL models and 82 Replicate models (2026)
- KIE webhook callbacks
- Timeline preset motion design, animatable effects, per-word text animation
- Nightly GenSpend price catalog sync
- Flatpak as a Linux release target

## [June 2026]

### Added

#### UI/Frontend
- Library panel for global asset browsing
- Timeline agent tools for AI video editing
- 3D scene editing from chat
- Timeline project settings (canvas size, fps), track reorder, playhead-anchored zoom
- Optional node packs to thin the node menu
- Draggable, resizable node menu with compact tiles
- Dynamic outputs UI on content-card nodes
- Code node runs in the browser
- Beginner tutorials with Remotion demo videos
- Chrome extension documentation
- Movie Trailer Generator example and marketing page

#### Electron
- Switchable vaults (multiple databases)
- Local file references in desktop mode

#### Runtime
- `packages/reve-nodes`, `packages/huggingface-nodes`, `packages/minimax-nodes`, `packages/together-nodes`, `packages/compute`
- Static workflow validation and CLI tools
- xAI image and video generation
- Text-to-music as a provider capability
- Unified TTS picker for Fal, Kie, and ElevenLabs
- AppleScript macOS automation nodes
- Set/Get Variable nodes with Prompt-node UI
- Asset Collection node
- Claude Agent SDK with durable sessions
- Next.js workflow-runner examples (Vercel and Cloudflare)
- `nodetool generate` CLI

## [May 2026]

### Added

#### UI/Frontend
- Timeline package: tracks view, inspector, standalone player, frame-by-frame export
- Sketch / image-editor surface (tool rail, GENERATE inspector, selection action bar)
- In-browser audio sample editor as a workspace tab
- Canvas media composer; inline Run on the canvas
- Monaco editor and type-aware preview for text tabs (CSV, markdown)
- Queue view in the bottom panel
- Costs analytics dashboard
- "Run Node" as its own job; "Run From Here" as concurrent jobs
- Prompt mentions that expand assets, folders, audio, and video
- AtlasCloud in Settings → API Keys

#### Runtime
- `packages/timeline`, `packages/image-editor`, `packages/gpu`, `packages/sdk`, `packages/workflow-runner`
- Domain node packs: audio, automation, code, core, data, document, image, integration, llm, text, video, atlascloud, topaz
- AtlasCloud image and video nodes
- Long-term memory for chat and agents
- Browser as a fourth platform; WebGPU hybrid node tags
- MCP App UIs for catalog tools
- ElevenLabs v3 model and standard voice node
- ComfyUI dynamic schema, live save-node outputs, progress, and logs

### Changed

#### UI/Frontend
- Onboarding tour replaced with a dashboard welcome flow
- Floating toolbar became the canvas media composer
- Chat UX aligned with the design system type scale and spacing

## [April 2026]

### Added

#### UI/Frontend
- Guided onboarding tour
- Sandbox live view with VNC
- Marketing site (hero, developers, screenshots)
- Settings shortcut (Cmd/Ctrl+,)
- Multi-task and graph agent modes in chat
- Namespace icons in the node menu
- Report-this-issue on node errors

#### Runtime
- Docker image builds and serves the web app
- PostgreSQL / Supabase support and migration CLI
- OpenTelemetry tracing for agents, workflows, and LLM calls
- Sandbox workflow nodes, asset bridge, and auto-persist of sandbox outputs
- Transformers.js provider and nodes (NLP, vision, audio, Kokoro TTS)
- TensorFlow.js model nodes
- GraphPlanner, FindModelTool, and provider-backed media tools
- Pre-flight graph validation with per-property errors in the UI
- DeepSeek, xAI (Grok), Cohere, Voyage AI, and Jina embedding providers
- Together image, TTS, ASR, embedding, and video
- 53 new FAL endpoints
- `nodetool agent` CLI (YAML agents with traces)

## [March 2026]

### Added

#### Backend
- TypeScript backend packages: agents, auth, base-nodes, chat, cli, config, kernel, models, node-sdk, protocol, runtime, security, storage, websocket, deploy, dsl
- Provider codegen: FAL, Replicate, KIE
- Node packs: fal-nodes, replicate-nodes, kie-nodes, elevenlabs-nodes, huggingface, vectorstore
- Fastify WebSocket server
- Python nodes over a lazy stdio bridge (no Docker WebSocket bridge)
- ComfyUI executor: local and RunPod, with node-definition fetch
- Package Manager Runtimes tab (install, uninstall, workflow runtime check)
- Claude Agent provider (subscription login)
- Multi-agent TeamLead + Agent architecture
- MiniJSAgentTool: sandboxed JS for agents
- DSL snippet sidebar and generated DSL updates

#### UI/Frontend
- Portal home (conversational) in place of the dashboard
- Agent mode selector in the chat composer
- Code node in node-menu quick actions
- Phase 3 and 4 UI primitives (Checkbox, ContextMenu, TextInput, DataTable, and others)
- ARIA labels on icon-only buttons and chat mode toggles

### Changed

#### Runtime
- Server can start without Python; the bridge starts only when a graph needs it
- Local-only features gated with `NODETOOL_ENV=production`

## [February 2026]

### Added

#### UI/Frontend
- Standalone Chat App from the system tray
- Quick Add Node dialog
- Node snippets
- Inspector for single- and multi-select node properties
- File tabs (FileTabsStore, FileTabHeader, FileTabContent)
- WorkflowNode for sub-workflow execution
- ComfyUI graphs as workflow graphs in the editor
- Duplicate and Duplicate Vertical in the node context menu
- Run selected nodes
- Constant node from an output menu, with edge wiring
- Data-flow particle animation on edges
- Keyboard shortcut hints and KeyboardShortcutCard
- Real-time validation for required node settings
- Dynamic FAL schema node
- 3D generation
- Quick-action, favorite, and recent tiles in the node menu
- Minimap type colors and legend

#### Electron
- Configurable model-service startup and tray status
- Tray install buttons for managed services
- IPC log bridge (renderer to main)
- Windows Electron development mode
- Flatpak packaging for Linux

## [January 2026]

### Added

#### UI/Frontend
- Image editor on the asset panel (crop, rotate, flip, draw) with backend persistence
- Jobs panel with grouped jobs, duration, and a vertical toolbar
- Image, video, audio, and text list properties
- Native file picker for image properties in Electron
- Output node for workflow outputs
- Mini-app list inputs, cancel, duration tracking, and bypassed-node handling
- Custom edges
- Dialog UI primitive and a first set of shared primitives
- Clipboard paste for images, HTML, RTF, and text
- CSV/Excel drop zone on DataframeProperty
- EmbeddingModelProperty
- Enum support on properties
- Node bypass in the MiniApp runner

#### Runtime
- Z.AI provider (OpenAI-compatible client)
- Shell CLI installer with micromamba bootstrap

#### Documentation and tests
- Image editor docs, VibeCoding docs, mobile app docs
- E2E coverage for CRUD, accessibility, node ops, error handling, execution, import/export

## [Unreleased] - 2025-12-20

### Added

#### UI/Frontend
- Counter display on workflow edges for tracking data flow
- State persistence to panel stores for improved UX
- Chat toolbar with enhanced visual styling
- Agent execution UI with improved task tracking and tool call visibility
- Audio player for markdown links in chat interface
- Dismissible connection alerts
- Model pack UI for bundled model downloads
- Calendar event view in UI
- Native clipboard support for image copying
- Image copy buttons throughout UI
- Log viewer improvements
- Automatic input and output node naming
- Model text editor with improved styling
- Version conversion to PEP 440 format
- Enhanced search functionality with debounce timing
- Test documentation for AI coding assistants
- Comprehensive README sections and examples

#### Documentation
- Comprehensive agent system documentation (AGENTS.md files)
- HuggingFace integration documentation
- CUDA installation instructions and readme

#### nodetool-base Nodes
- DataframeInput node for data processing workflows
- ToString text node for type conversion
- Text processing nodes for comparison, transformation, and normalization
- Agent thread node for conversation management
- Agent-based research DSL example
- Text-to-video campaign DSL example
- Game encounter planner DSL example
- Supabase DSL examples and CRUD node implementations
- ImageToVideo node for video generation from images
- TextToVideo node for generating videos from text prompts
- Agent node support for autonomous web-based research and synthesis
- StructuredOutputGenerator for generating structured JSON objects
- Document and Excel processing nodes
- New audio, data, image, text, and video nodes for enhanced processing capabilities

#### nodetool-huggingface Nodes
- Nunchaku model packs for optimized inference
- Sentence transformers support
- FLUX models for image processing
- IP Adapter support for Stable Diffusion
- ControlNet models for SDXL
- Qwen Image models for vision tasks
- Text-to-video functionality
- GGUF model support
- Enhanced HuggingFace pipeline caching mechanism

### Changed

#### UI/Frontend
- Renamed agent SubTasks to Steps with comprehensive documentation updates
- Enhanced chat drag-and-drop to support assets
- Standardized WebSocket URLs with `/ws/` prefix
- Updated API schema for model packs
- Removed tool call result display for cleaner UI
- Improved dynamic property handling in nodes
- Streamlined property styling across components
- Refactored README sections for clarity
- Updated project title to "Local-First AI Workflow Builder"
- Extended Electron API interface
- Allowed external Ollama/llama.cpp installations
- Refactored logger file writing
- Improved UI tool calling display
- Enhanced model backend selection during installation
- Enabled pip prerelease installations
- Refined Electron test mocks
- Improved workflow settings styling
- Enhanced node search performance
- Optimized React rendering with strategic memoization
- Redesigned "New Workflow" and "New Chat" buttons
- Introduced custom tooltip styles
- Refined search input and Asset Explorer layouts
- Enhanced error handling in ModelListIndex and LlamaModelSelect
- Improved model download error handling and status tracking
- Refactored SecretsMenu wording for better UX
- Updated canvas and panel colors for improved aesthetics
- Enhanced search results computation

#### nodetool-core
- Standardized image handling to base64 for all providers
- Enhanced logging system with integrated display manager
- Improved execution tracking with structured events
- Refactored agent system for Step-based execution
- Simplified TaskPlanner to single-phase planning
- Updated Anthropic SDK to >=0.75.0
- Changed default port to 7777
- Streamlined HuggingFace model discovery
- Enhanced SQLiteConnectionPool to support multiple event loops
- Improved execution infrastructure

#### nodetool-base
- Enhanced Gemini audio voice options with new names
- Updated agent configurations and model definitions
- Enhanced provider retrieval in Agent class
- Streamlined imports and enhanced node processing
- Enhanced OCR result processing
- Updated metadata across multiple nodes
- Removed sentence_transformers dependency
- Updated Playwright to run without Docker

#### nodetool-huggingface
- Refactored HuggingFace pipeline loading and caching
- Switched to asynchronous Hugging Face caching (HF_FAST_CACHE)
- Implemented async cache resolution with cache key support
- Enhanced Nunchaku integration across multiple nodes
- Optimized pipelines for better performance
- Enhanced HuggingFaceLocalProvider with MPS device support
- Refactored model loading with improved logging
- Updated Flux model defaults
- Optimized dtype handling (automatic BF16 with fallback)
- Refactored CUDA availability checks
- Enhanced dependencies for improved compatibility

### Fixed

#### UI/Frontend
- Duplicate assistant message after streaming
- Templates scrolling issues
- Line height for multiline input styles
- Model download with allow patterns
- Electron build without code signing
- Download ID handling in ModelListItem component
- Path and version issues in release workflow
- Failing test assertions in web and electron test suites
- DictTable editing functionality
- Number input styling
- Tab separator height in TabsNodeEditor
- Download model functionality
- Various palette and color issues
- Backdrop rendering
- Import errors and linting issues
- Toolbar z-index conflicts
- Node search functionality
- Mini app inputs

#### nodetool-core
- Safe MLX import with consistent error handling
- Robust offline cache and patchable downloads for HuggingFace
- ModelManager.set_model legacy signature restoration
- Normalized decrypt failures in security module
- Stabilized agent execution and tool schemas
- Property schema and assignment backward compatibility
- ChromaDB collection handling issues
- Job execution problems
- API fixes (collection, file, job, admin, storage)
- Import-time crash with aiodns (pinned pycares version)
- Ollama model retrieval with specific connection error messages

#### nodetool-base
- Extract text from PDF functionality
- Import errors and linting issues
- Test and default values
- Forgiving join operations

#### nodetool-huggingface
- RealESRGAN functionality
- Nunchaku imports on macOS
- Device handling in Nunchaku transformer
- Caching issues
- Qwen Image model compatibility
- Flux model configuration
- SDXL ControlNet implementation
- Playground support in XL nodes
- Object detection visualization (plt.tight_layout typo)

### Removed

#### nodetool-core
- StepExecutor deprecated SubTaskContext implementation
- CoT agent implementation (replaced with Step-based system)
- Deprecated example files

#### nodetool-base
- RealtimeWhisper node (replaced with improved implementation)
- Unused environment variable nodes
- Simple Chat example files
- HuggingFace inference node implementations (moved to dedicated package)
- Leann node classes and related dependencies

#### nodetool-huggingface
- IP adapter feature (temporarily removed)
- BitsAndBytes dependency for non-Darwin platforms
- MLX dependencies (mlx_lm, mlx_vlm)
- Obsolete "Image To Audio Story" example
- Deprecated Hugging Face models from LORA and SDXL lists

### Security

- Updated Windows release process with code signing
- Enhanced Azure code signing for improved security

### Troubleshooting

#### Windows: Auto-update crash with "ENOENT: no such file or directory, app-update.yml"

If you encounter an error like:
```
Error: ENOENT: no such file or directory, open
'C:\Users\<user>\AppData\Local\Programs\Nodetool\resources\app-update.yml'
```

This is caused by a missing auto-update configuration file in older installations. To resolve:

1. Uninstall Nodetool from Windows Settings > Apps
2. Delete the installation directory: `C:\Users\<user>\AppData\Local\Programs\Nodetool\`
3. Download and install the latest version from [GitHub releases](https://github.com/nodetool-ai/nodetool/releases)

This issue has been fixed in the latest release, and future installations will include the required configuration file.

## [November 2025]

### Added

#### UI/Frontend
- Mini apps to dashboard
- Documentation to main menu
- CUDA installation instructions and readme

#### nodetool-core
- Model cache for disk-based caching of model metadata
- CLI command to list all cached HuggingFace models
- New HuggingFace model patterns and matchers
- Support for Flux and Qwen image types

#### nodetool-base
- Supabase integration enhancements
- Document processing improvements

#### nodetool-huggingface
- Enhanced Nunchaku integration
- Model reachability checking scripts

### Changed

#### UI/Frontend
- Search debounce timing for better performance
- Model download store to handle missing download entries
- Electron builder version upgrade
- Package lock updates

#### nodetool-core
- HuggingFace model search functionality refactored
- ModelManager iteration improvements
- Hosted Docker image usage

#### nodetool-huggingface
- Optimized imports and pipeline handling
- Enhanced device support (MPS, CUDA)

### Fixed

#### UI/Frontend
- Publisher name in releases
- Electron builder version compatibility
- Model download status tracking
- Floating toolbar visibility when model manager is open

#### nodetool-core
- Unreferenced variable issues
- Model loading edge cases

## [October 2025]

### Added

#### UI/Frontend
- Background agents support
- External Ollama support

#### nodetool-core
- Graph planner pattern examples
- Debugging reproduction scripts

#### nodetool-base
- New example workflows
- SQLite node enhancements

#### nodetool-huggingface
- FLUX models and IP Adapter support
- ControlNet models for SDXL
- Text-to-video functionality

### Changed

#### UI/Frontend
- Optimized hot paths with reduced algorithmic complexity

#### nodetool-core
- Example workflows updated for new patterns
- Documentation improvements

#### nodetool-base
- Testing configuration updates

#### nodetool-huggingface
- Enhanced provider with GGUF model support
- Unified provider interface implementation

### Fixed

- Various UI and functionality fixes across all packages

## [September 2025]

### Added

#### UI/Frontend
- Job reconnection for improved workflow state management
- Model download status tracking
- Infinite scrolling for model lists
- Fullscreen support for preview and markdown rendering
- Draggable scrolling in output renderer

#### nodetool-core
- Background job system with async handling and backpressure
- MLX provider with audio and vision model support
- Allow missing properties option for node validation
- Custom serializer for default values in Property model
- Docker-based code runners for multiple languages
- NodeInstanceTool for dynamic output handling

#### nodetool-base
- StructuredOutputGenerator for JSON objects
- Pattern matching functionality for image and input nodes
- Agent classes with image and audio support
- Streaming output support for multiple nodes
- ExecuteLua node for Lua code execution
- SaveTextFile node for file operations
- DataGenerator with streaming support

#### nodetool-huggingface
- Asynchronous pipeline execution across all nodes
- Kokoro TTS model implementation
- Multiple new model integrations

### Changed

#### UI/Frontend
- Switched installer to micromamba
- Enhanced Electron build configuration
- Refactored WebsocketRunner for real-time communication
- Improved model filtering and sorting
- Enhanced chat composer and input sections

#### nodetool-core
- Refactored to use TypedDict for output types
- Enhanced tool selection and UI proxy integration
- Improved async handling across API modules
- Migrated to async Chroma client
- Moved modules from common/ into domain packages
- Enhanced provider support and message handling

#### nodetool-base
- Refactored Agent class for improved output handling
- Updated to use ClassVar for tool exposure flags
- Enhanced node execution with execution mode support
- Refactored code nodes to remove dynamic outputs

#### nodetool-huggingface
- Standardized logging across all nodes
- Refactored model loading for async operations
- Improved type handling and dependency management

### Fixed

#### UI/Frontend
- Model download handling
- Package installation commands
- Various UI component issues

#### nodetool-core
- Memory URI cache thread-safety
- Node loading error handling
- Windows compatibility issues
- Async event loop on Windows

#### nodetool-base
- Test coverage and async operations
- File handling in various nodes

### Removed

#### nodetool-base
- Deprecated MLX and WhisperCpp nodes
- Redundant ListIterator node

## [May-August 2025]

### Added

#### UI/Frontend
- Connection guard hooks for connectivity management
- BASE_URL module for improved API client configuration
- Frontend tools for enhanced node management
- Search functionality across multiple components
- Sync mode selection in NodeHeader
- PCM16 audio streaming support
- Logging and notification system
- Edge animations
- Dynamic input property support
- Reroute node for workflow flexibility
- Monaco Editor integration
- Mobile responsive views

#### nodetool-core
- Help system consolidation with search guidelines
- Debug API endpoint for exporting bundles
- Cooperative shutdown features
- Graceful WebSocket shutdown
- Enhanced tool message processing
- OpenAI-compatible message formatting
- Llama.cpp support with server manager
- Verbose logging option for CLI
- HTTP default headers and timeout
- Persistent event loop for WebSocket

#### nodetool-base
- Calendly API integration nodes
- Collection node
- Evaluate Expression and Execute Python nodes
- Multiple Python standard library node wrappers (textwrap, random, zlib, hashlib, base64, ftplib, urllib, gzip, tarfile, difflib, HTML)
- SendEmail node
- Meeting Transcript Summarizer workflow
- Daily Digest workflow
- Enhanced agent descriptions

#### nodetool-huggingface
- OmniGen model support
- CogVideoX for text-to-video
- Perturbed-Attention Guidance (PAG) pipelines
- Image-to-text models
- AutoPipeline for image-to-image and inpainting
- SAM2 package integration
- Depth estimation capabilities
- Multiple new model variants

### Changed

#### UI/Frontend
- Renamed examples to templates
- Enhanced workflow management and API integration
- Improved output renderer with structured string display
- Refactored tabs and panel components
- Enhanced asset viewer and text editor
- Streamlined package management in Electron

#### nodetool-core
- Migrated from Poetry to Hatch for package management
- Transitioned to uv for dependency management
- Enhanced schema migration handling
- Improved workflow execution with pagination
- Refactored FastAPI lifecycle management
- Enhanced async file storage operations
- Improved provider model type handling

#### nodetool-base
- Transitioned from Poetry to uv for dependencies
- Refactored evaluation agents
- Enhanced math operation descriptions
- Updated agent configurations
- Improved asset loading consistency

#### nodetool-huggingface
- Switched from Poetry to Hatchling build system
- Refactored model loading parameters for torch_dtype
- Enhanced image generation with PAG parameters
- Improved import organization
- Updated dependency versions (diffusers, transformers)

### Fixed

#### UI/Frontend
- Various test failures and type errors
- AssetViewer navigation and downloading
- Workflow dirty state management
- Connection handling issues

#### nodetool-core
- Font file handling in ProcessingContext
- Asset query sanitization
- WorkflowRunner edge validation
- Global search for assets with underscores
- Agent tool error handling
- Windows file path handling

#### nodetool-base
- Multiple test case improvements
- Date processing to use UTC
- ChatInput test expectations
- Browser environment variable handling

#### nodetool-huggingface
- ControlNet for Apple MPS
- Style transfer examples
- Audio examples
- Import problems

## [January 2025]

### Added

#### UI/Frontend
- Workflow tabs for better organization
- Tag filtering for workflow lists
- Thumbnail URLs and tags for workflows
- Framer Motion for animated notifications
- Search functionality across multiple components (model recommendations, workflows, examples)
- PDF extraction nodes using pdfplumber and PyMuPDF
- Document and DocumentOutput nodes
- PDF viewer with zoom functionality
- EnumInput class for enumeration parameter selection
- Web support for running workflows as apps
- Mini apps with Chakra UI and chat interface
- Audio, video, and document input components for apps
- Workflow deletion functionality
- "Run as App" functionality in AppHeader
- Workflow selection component
- Expandable thought tag rendering in chat
- Welcome screen for local mode
- Connectable nodes search functionality

#### nodetool-core
- Streaming chat response for help endpoint
- Production node security and metadata filtering
- JSON schema support for agents
- Float data type support in JSON schema
- Ollama embeddings support
- Collection indexing with parallel processing and semantic splitting

#### nodetool-base
- SKLearn nodes for data processing and machine learning workflows
- Jinja templating support for MapTemplate nodes
- LangChain and LlamaIndex text splitting nodes
- Gmail label functionality for email processing
- Deepseek model recommendations
- FAL AI integration nodes (LLM, text-to-audio, video models)
- Elevenlabs integration
- Ollama embedding function with configurable timeout
- PDF extraction capabilities

#### Example Workflows
- Daily Digest using Deepseek R1 model
- Simple RAG workflow
- Audio to Spectrogram
- Style Transfer
- Transcribe Audio
- Image Chat
- Simple Chat
- Categorize Mails
- Movie Posters
- Paper2Podcast
- RSS Images
- Summarize RSS

### Changed

#### UI/Frontend
- Refactored NodeMenu UI with collapsible panels
- Improved namespace filtering and node selection
- Enhanced tooltip styling and timing for faster responsiveness
- Migrated node header and footer styles from CSS-in-JS to CSS
- Improved PropertyInput and PropertyLabel styling
- Optimized React component rendering with memoization (StaticNodeMenu, BaseNode, HelpChat, WorkflowChat)
- Enhanced file drop handler and asset management
- Improved workflow loading and editing behavior
- Refactored panel components for better layout
- Enhanced collection management UI
- Improved NodeMenu search behavior and performance
- Better dynamic property handling
- Streamlined input and output node handling
- Enhanced media handling in chat interface
- Faster workflow loading with optimized loaders
- Improved server startup error handling

#### nodetool-core
- Refactored text handling to remove TextRef type
- Enhanced index endpoint with editor redirect
- Improved Electron app functionality
- Updated model recommendations across workflows

#### nodetool-base
- Moved file nodes to nodetool namespace (removed lib.file)
- Moved image processing nodes from lib.image.pillow to nodetool.image
- Refactored Chroma and SKLearn dataset nodes
- Updated agent configurations
- Enhanced Collection indexing with semantic splitting

#### Package Management
- Added statsmodels support
- Updated dependencies and lock files
- Added Ollama embeddings to requirements

### Fixed

#### UI/Frontend
- Dragging from NodeMenu
- Workflow imports and type errors
- Asset viewer and explorer UI layout responsiveness
- NodeFooter visibility for constant nodes
- Handle tooltips positioning with FloatingUI
- Arrow keys in node search
- Connectable cache issues
- File extension extraction in storage API
- Performance issues with edge handlers and node dragging
- Context menu in group nodes
- Panel size saving
- Enum field connectivity and handles
- NodeMenu overflow and positioning
- Search highlighting in various components
- Tab navigation and panel state

#### nodetool-core
- Font path resolution in tests
- Collection creation with proper buffer settings
- Server health checks via HTTP

#### nodetool-base
- Test coverage improvements
- Image transform module imports

### Removed

#### UI/Frontend
- PermissionsPolicyMiddleware from server
- QuestionAnswerAgent
- Text splitting nodes (replaced with LangChain/LlamaIndex)
- Unused debug statements
- Framer Motion dependency

#### nodetool-base
- IndexRequest functionality
- Redundant file path modules

## [October-December 2024]

### Added

#### Initial Platform Development
- Core workflow engine foundation
- Node-based visual programming interface
- Basic UI components and layouts

#### Infrastructure
- Electron desktop application setup
- Package management system
- Development tooling and build process

### Changed

- Initial architecture decisions
- Core technology stack setup

### Fixed

- Early development bugs and issues

## [February-April 2025]

### Added

#### UI/Frontend
- Initial UI framework and components
- Workflow visualization
- Node editor capabilities

#### nodetool-core
- Core API infrastructure
- Database adapters (SQLite, PostgreSQL, Supabase)
- WebSocket support
- Initial provider integrations

#### nodetool-base
- Foundation node library
- Core processing nodes
- Initial examples

#### nodetool-huggingface
- Package initialization
- PaddleOCR dependencies
- Stable Diffusion scheduler
- Poetry configuration

### Changed

#### nodetool-core
- Dependency management improvements
- Model manager import paths

#### nodetool-huggingface
- Refactored imports from providers to nodes directory
- Updated Poetry lock and dependencies

### Removed

#### nodetool-huggingface
- Legacy dependency management files

## [September 2024]

### Added

#### UI/Frontend
- Enhanced agent framework with comprehensive tooling
- Package management infrastructure

#### nodetool-core
- Initial agent framework infrastructure
- Task planning and execution system

#### nodetool-base
- Initial comprehensive node library
- Audio, video, image, and text processing nodes

#### nodetool-huggingface
- Initial HuggingFace integration
- Pipeline-based node architecture

### Changed

#### UI/Frontend
- Improved workflow management architecture
- Enhanced UI components across the board

#### nodetool-core
- Core architecture enhancements for agent support

#### nodetool-base
- Core node architecture improvements

#### nodetool-huggingface
- Refactored for async pipeline execution

## [0.6.0]

### Added

- Agent framework and Agent nodes for all LLM providers
- Comprehensive Tool suite for agent system
- Brightdata integration
- Package management UI and API endpoints
- Node viewer component
- Workflow tabs for better organization
- Chat overlay window for improved accessibility
- Comprehensive test suites for DSL operations across multiple domains
- Cross-platform clipboard and notification nodes
- Apple Calendar nodes for event management
- macOS Dictionary Search node
- Workflow global shortcuts in Electron app
- SKLearn nodes for data processing and machine learning workflows
- Jinja templating support for MapTemplate nodes
- Gemini support for AI models
- PDF extraction nodes using pdfplumber and PyMuPDF
- Comprehensive module-level documentation for common modules
- Apple Speech node with advanced text-to-speech features

### Changed

- Refactored Electron app architecture for improved workflow management
- Enhanced media handling in chat interface
- Improved dynamic property handling
- Updated Ollama integration with structured output
- Refactored ComfyUI classes for better organization
- Enhanced RunPod WebSocket integration
- Improved error handling and notifications system
- Upgraded dependencies and package management
- Refactored workflow loading and editing behavior
- Enhanced UI styling and layout for improved user experience
- Improved node connection and edge handling
- Updated README with comprehensive project overview and use cases

### Fixed

- Improved performance of edge handlers and node dragging
- Fixed scrolling issues in various components
- Resolved conflicts with keyboard shortcuts and navigation
- Addressed issues with file paths on Windows
- Fixed asset deselection and navigation
- Corrected audio permissions handling in Electron

## [0.5.6]

### Added

- Azure code signing for improved security
- Proxy chat requests to worker in production environment
- VRAM saving options for Stable Diffusion
- More SD models and improved downloader
- Versioned requirements for better dependency management
- Persistence for workflow and workflow grid performance
- Randomize list node
- Node caching using memcached
- Plausible analytics integration
- Welcome menu on NodeTool icon
- Cancel workflows functionality
- Movie poster example
- Last workflow and workflow dirty indicators in AppHeader

### Changed

- Improved model downloads and Python requirements check
- Enhanced error handling in Electron
- Refactored and optimized various components (BaseNode, NodeMenu, etc.)
- Updated ComfyUI integration
- Improved asset handling and folder structure
- Enhanced workflow runner and job management
- Refined UI/UX for various components (AppHeader, Settings, etc.)
- Upgraded to React Query
- Improved documentation and examples

### Fixed

- Various fixes for Electron configuration and build
- Resolved issues with SD models and checkpoints
- Fixed broken image fields and node connections
- Corrected handling of empty inputs
- Addressed type errors and validation issues
- Fixed pasting of nodes from other tabs

## [0.5.6]

(Content unchanged)

## [0.3.1] - 2024-08-29

### Added

- Electron build process for desktop application
- New screenshot showcasing updated UI

### Changed

- Updated miniconda action in build process

### Fixed

- Various fixes for Electron configuration and build

## [0.3.0] - 2024-07-18

### Added

- Run Ollama in Docker setup

### Changed

- Improved state handling for model management

### Fixed

- Various UI and functionality fixes

## [0.2.9] - 2024-07-11

### Added

- API demo and token settings
- Direct upload for temporary assets

### Changed

- Improved asset handling and storage

### Fixed

- Various fixes for API and storage interactions

## [0.2.8] - 2024-07-09

### Added

- Text asset uploads
- New screenshot in documentation

### Changed

- Improved image/video drop functionality
- Enhanced ComfyUI integration

### Fixed

- Various UI and functionality fixes

## [0.2.7] - 2024-06-30

### Added

- Ollama worker integration

### Changed

- Improved workflow runner

### Fixed

- Various bug fixes and improvements

## [0.2.6] - 2024-06-29

### Fixed

- Claude tool use functionality

## [0.2.5] - 2024-06-29

### Added

- Ollama support for function calling backend

### Changed

- Improved agent workflows and tools

## [0.2.3] - 2024-06-29

### Added

- More tools for agents

### Changed

- Refactored modules for better organization

## [0.2.2] - 2024-06-17

### Added

- Plausible analytics integration

### Changed

- Improved logging and error handling

### Fixed

- Various UI and functionality fixes

## [0.2.1] - 2024-06-16

### Added

- Model status checking and warning system
- Improved job cancellation

### Changed

- Enhanced login redirect process
- Improved capability management

### Fixed

- Various bug fixes and improvements

## [0.2.0] - 2024-06-16

### Added

- New API for messages and tasks
- Improved handling of empty inputs

### Changed

- Enhanced workflow running process

### Fixed

- Various bug fixes and improvements

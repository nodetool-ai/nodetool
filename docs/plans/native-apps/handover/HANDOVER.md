# Handover: native timeline in local mode (branch `feat/host-native`)

Written 2026-12-07. This folder is not part of the repository history: never
commit `docs/plans/**`.

## 1. Where the work is

- Worktree: `/Users/mg/workspace/nodetool-host`, branch `feat/host-native`.
  The main checkout `/Users/mg/workspace/nodetool` is on another branch. Do
  not edit it.
- The branch is 106 commits ahead of `origin/feat/host-native`. Nothing is
  pushed. Push only when the user says so.
- Uncommitted files belong to the user. Never commit them: `.vscode/settings.json`,
  `.obsidian/`, everything in `docs/plans/native-apps/` (including this folder),
  `docs/assets/native-architecture/`.
- Read before work: `AGENTS.md`, `native/AGENTS.md`, `packages/AGENTS.md`, and
  the user's plans `docs/plans/native-apps/sidecar.md`,
  `architecture-learnings.md`, `sidecar-contracts.md`, `daemon.md`,
  `host-interface-native.md`. `sidecar-gap-analysis.md` in this folder lists
  what the full server does that the sidecar cannot.

## 2. Architecture in one screen

- **Local mode** (no NodeTool server): three processes.
  - `nodetool-daemon` (C++, `native/daemon`): owns SQLite in
    `~/.local/share/nodetool`, the file writes in project folders, and the
    master key. It is a storage engine only. No provider or agent logic.
  - The provider sidecar (`packages/sidecar`, bundled to
    `packages/sidecar/dist/sidecar.mjs`): a build profile of the server code on
    the daemon store. It runs providers, generations and the tier 1 commands.
    It has no SQLite and no native addon. `scripts/guard.mjs` and
    `npm run check:bundle` enforce this. Media calls that need the native
    module hit stubs that throw.
  - The timeline app (`native/timeline`, Qt). It holds the open document and
    talks to the daemon and the sidecar through `native/app-host`
    (`EndpointResolver`, `Providers`, `Assets`).
- **Remote mode:** the app talks to a NodeTool server through tRPC, the
  generation WebSocket and REST. The same `native/app-host` interfaces hide
  which host is in use.
- **Encoding in local mode** belongs in native C++ (its own LGPL FFmpeg), not
  in the sidecar.
- **MCP:** external agents reach the app through
  `nodetool-mcp-relay --app timeline` (installed by
  `nodetool mcp install --timeline`). The headless app that `ui-drive.mjs`
  starts registers as `timelineui`.
  - The app serves the editor tools in C++ (`native/timeline/src/mcp/`):
    `execute_code` with the guest objects `timeline`, `assets`, `generations`,
    `entities`, `storyboards`. Also `upload_asset`, `view_image`,
    `await_generation`, the `generate_*` tools that place a draft clip,
    `cancel_generation`, and the `ui_*` tools.
  - Five provider tools are the server's TypeScript tools:
    `find_model`, `list_providers`, `list_models`, `generate_text`,
    `transcribe_audio`. The sidecar serves them on `POST /mcp`, and the app
    forwards them through `TimelineMcpProxy`. Remote projects forward them to
    the server's `/mcp` (see Q4).
  - Argument names: `nodetool::mcp::conformArguments` accepts snake_case and
    camelCase and refuses unknown keys. `help()` shows snake_case.

## 3. Hard rules from the user

1. **Keychain.** Never start a build or run that needs the user's Keychain
   without asking. Details in section 5.
2. **Daemon relinks.** A touch of any source that `nodetool-daemon` links
   (`native/core`, `native/daemon`, `native/rows`, `native/documents`,
   `native/protocol`, `native/datastore`, `native/graph-runner`,
   `native/secrets`), even a revert, relinks the daemon. A relinked daemon
   asks for Keychain access at its next master key read. Change daemon code
   only with the user's OK, and batch daemon changes so the user sees one
   prompt.
3. **Headless only.** Never open a visible window. GUI tests run with
   `QT_QPA_PLATFORM=offscreen`.
4. **Processes.** Stop processes only by PIDs you started. Never by name.
5. **Builds.** Run every build through `locked.sh` (in this folder), from the
   repo root, with absolute build paths and named targets. Never build `all`.
   No new build folders. The approved folders: `native/timeline/build`,
   `native/daemon/build` (test hooks on), `native/daemon/build-tsan`,
   `native/app-host/build`. If the disk is full, tell the user before you
   delete anything.
6. **Git.**
   - Commit by path: `git commit -m "<conventional message>" -- <paths>`.
   - First check that `/Users/mg/workspace/nodetool/.git/worktrees/nodetool-host/MERGE_HEAD`
     does not exist.
   - No `Co-Authored-By` line and no `Claude-Session` line.
   - No bare `git stash`, no `git checkout -- <file>` on files you did not
     change.
7. **Words.** Never write "Claude Code" anywhere (say "the claude CLI").
   Keep the user's email private.
8. **Writing to the user.** ASD-STE100 Simplified Technical English. Label
   findings, decisions, options, risks, questions and actions with F1, D1, O1,
   R1, Q1, A1 and keep the codes stable. In use: F1 to F36, Q1 to Q5, R1 to
   R3, O1 to O4. Continue with F37, Q6, R4 and O5.
9. **Before a push:** `npm run test:affected`, `npm run typecheck`,
   `npm run lint`, `npm run dev:nodetool -- harness gate --base origin/main`.
10. Never run the anti-slop `:write` scripts without the user's approval.

## 4. Live environment now

| Process | PID | Notes |
|---|---|---|
| `nodetool-timeline` headless (`timelineui`) | 54143 | Started by `ui-drive.mjs` at 11:33 on the user's real data, timeline `dd01dbfabeeb4d5c9f43009bd3f92c1e`. |
| sidecar `dist/sidecar.mjs` | 54218 | Child of the app. It exits with the app. |
| `nodetool-daemon serve` | 95442 | Started 03:39 from the **old** binary, which the user approved in the Keychain. |

The daemon binary on disk (`native/timeline/build/nodetool-daemon`, mtime
1796639077) is newer. It has `assets.manage.v1` (commit 669367e51a). It has
never run against the real data.

## 5. Keychain mechanics

- `native/timeline/build` and `native/app-host/build` have
  `NODETOOL_DAEMON_TEST_HOOKS=OFF`. Their daemon reads the real Keychain on
  the first secret request (`SecretStore::loadKey`,
  `native/daemon/server/secrets_store.cpp:290`). Provider calls through the
  sidecar make such a request.
- `native/daemon/build` has the test hooks. There
  `NODETOOL_DAEMON_TEST_KEY_STORE=none` (or a file path) replaces the OS key
  entry.
- Any daemon takes `SECRETS_MASTER_KEY` from its environment first
  (`native/secrets/include/nodetool/secrets/master_key.h`). Set a random test
  key for every test that starts a daemon from a build without test hooks.
- The client reuses a running daemon and does not check its build. A daemon
  with no clients exits after about 25 s. So `ui-drive.mjs stop` followed at
  once by `start` keeps the old daemon (PID 95442) and shows no prompt. A
  restart after a longer pause starts the new binary, and the Keychain prompt
  blocks the app until the user answers it. Ask the user before that restart.
- Do not run `packages/sidecar` `sidecar.loopback` and `store.loopback`. They
  start a daemon with no test key store. `npm run test:loopback`
  (`daemon-link.loopback`) passed.

## 6. How to work

Builds:

```bash
H=/Users/mg/workspace/nodetool-host/docs/plans/native-apps/handover
$H/locked.sh 'cmake --build /Users/mg/workspace/nodetool-host/native/timeline/build --target nodetool-timeline tst_timeline_mcp -j 4'
$H/locked.sh 'cmake --build /Users/mg/workspace/nodetool-host/native/daemon/build --target tst_daemon_gaps nodetool-daemon -j 4'
$H/locked.sh 'npm run build --workspace=packages/sidecar'   # rebuilds dist/sidecar.mjs
```

- Run `stat -f %m native/timeline/build/nodetool-daemon` before and after
  each timeline build. A change means a relink.
- `ninja -n` in `native/timeline/build` always reruns CMake (glob checks), so
  a dry run proves nothing.
- A development run of the app reads `packages/sidecar/dist/sidecar.mjs`
  directly (`NT_SIDECAR_SCRIPT`). The bundle reads workspace packages from
  their `dist/`, so rebuild each changed package first and the bundle last.

Tests:

```bash
cd /Users/mg/workspace/nodetool-host/native/timeline/build && QT_QPA_PLATFORM=offscreen ctest -R 'tst_timeline_mcp' --output-on-failure
cd /Users/mg/workspace/nodetool-host/native/daemon/build && ctest -R 'tst_daemon_gaps' --output-on-failure
npm run test --workspace=packages/sidecar        # includes tests/tier1-smoke.test.ts
npm run check:bundle
```

Live driving (headless, real data):

```bash
D=native/timeline/scripts/ui-drive.mjs
node $D start --size 1600x1000 --timeline dd01dbfabeeb4d5c9f43009bd3f92c1e
node $D list
node $D call execute_code '{"code":"return await timeline.get_state({})"}' --timeout 60
node $D call find_model '{"capability":"text_to_image","limit":3}'
node $D stop
```

Relay probe (what an external client sees):

```bash
( printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'; sleep 6 ) \
  | timeout 20 native/timeline/build/nodetool-mcp-relay --app timelineui
```

Provider notes for live tests: the OpenAI account has no credit (429). Use
`openrouter` for text (`openai/gpt-4o-mini`) and transcription
(`deepgram/nova-3`), and `comfy_cloud` for media (about 37 USD left). Paid
calls cost the user money, so keep them few and small.

## 7. Done on 2026-12-07 (all committed)

| Topic | Result | Commits |
|---|---|---|
| MCP generate tools | All `generate_*` tools, `await_generation`, `cancel_generation` work in local mode. Arguments are checked. | e50ef0d62e, bcbf3319dc, b124b5ea1e, f201f56c37 |
| Relay install | `nodetool mcp install --timeline` writes the relay entry for each MCP client. | 6cc7204773, d929ad8946, 55ea317f4c |
| Frame capture offscreen (F12) | `capture_frame` uses the RHI scene graph in windowless processes. | a53aaafad1 |
| Generation ids (F22) | Every generation has a 32-hex id. | 1582955630 |
| Take attachments (F15) | Each take records its clip. `attach_generation` marks the selected take. A document observer sends marks. Marks wait on disk and retry with backoff (not tested live). | a00b33d7ca, 40d330c84b, 0d46653276, 07d82708eb, 977e517947 |
| Provider credit (F19) | `settings.providerCredits` on the sidecar. Comfy shows its balance. A refused provider is marked exhausted for 15 min, per process. | 5380dd6058 |
| Speech audio (F20) | `transcribeSpeech` in `packages/runtime/src/speech-audio.ts` makes uncompressed audio 16 kHz mono WAV at any size, copies a video's audio track, and maps times back. The tier 1 command and the MCP tool share it. Verified live with a 17 MB WAV. | 8829651fda, 60c4915530, 58e0fa8bb0 |
| Music refusal (F24 step 1) | Cloud music models are refused in the local Music panel before the provider call. Only local ACE-Step works there. Plain text-to-music clips and MCP `generate_music` store bytes without a decode and still work. | 345e845472, 297e18d278 |
| Sidecar smoke test (O4) | `packages/sidecar/tests/tier1-smoke.test.ts` runs every tier 1 command on the bundle with stubs. An error after a provider call fails the test. | 2702c983d1, ef54fb00b1 |
| Provider tools moved to TypeScript | The sidecar serves the five tools. The app proxies them. 1,450 lines of C++ copies removed. | a7325cd476, 41da3f3445, bc72881633 |
| Provider tool gaps | Empty text is an error (F29, not tested live). MCP annotations. Voices in `find_model` (F16, partly). `fake` hidden outside tests (F17). `notifications/tools/list_changed` and a first list that waits up to 10 s for the sidecar (F30). | e7bf8ea1bf, 84311e9c9e, 2345959ea6, 6957cb4dcf |
| Refusal codes (R2) | Local-only refusals use `NOT_IMPLEMENTED`, which no client retries. | 297e18d278 |
| Library writes (F25) | `Assets` service in `native/app-host` (remote: tRPC and upload, local: daemon). Import and tags work locally. | 0ee53637b0, fe4e3a6f70 |
| Daemon Library writes | `assets.manage.v1`: rename, move, favorite (`assets.updateMetadata`), `assets.createFolder`, `assets.delete`, `assets.relinkExternal`. A parity test runs 20 writes on the daemon and the Node server and compares rows and files. An old daemon keeps the clear Unsupported message. **Not tested live** (needs the new daemon, see Q5). | 669367e51a, a58a3229f0 |

## 8. Open decisions (ask the user)

- **Q5. One Keychain prompt or two.** F35 and F36 change the daemon again.
  Recommendation: fix F35 and F36 first, then restart once with the user
  present, accept one prompt, and test all Library writes, the folder list and
  a WAV import live.
- **Q4. Remote projects lost the five provider tools.** The server's `/mcp`
  refuses the app's `ntd_` device token and is off in production unless
  `NODETOOL_ENABLE_MCP=1`. Recommendation: the server serves the same five
  tools on a narrow `/mcp/providers` endpoint that accepts the device token
  and stays on in production. The token gains no power, because tRPC and the
  generation socket already give it the same data and commands. This changes
  a production security surface, so it needs the user's OK.

## 9. Open work, in the order I recommend

1. **F35** (daemon). The local Library list hides directories, so a folder made
   in a project is invisible and nothing can move into it. Add the server's
   directory listing as a daemon read, and answer a project file's parent as
   its directory id, as the server's `responseParentId` does. `Imported/` then
   shows as a folder, and the TypeScript read-parity tests need an update.
   Pointers: `native/daemon/server/read_store.cpp` (`listAssets`), the server's
   `assets.list` in `packages/websocket/src/trpc/routers/assets.ts`.
2. **F36** (daemon). An import can name a WAV file `.bin` when macOS reports an
   audio type that the daemon's extension table does not know. Seen with a
   test file. Check real WAV, AIFF, M4A and MP3 types.
3. **Live test after Q5:** all six Library writes in the headless app, then
   the take-mark retry (977e517947) and an empty `generate_text` answer (F29).
4. **F27.** Other import paths still use the server-only
   `nt::assets::importFile`: `MusicBounce.cpp`, `TimelineProjectFiles.cpp`,
   `FrameExporter.cpp`, `EntityLibrary.cpp`, `AssetImportCli.cpp`.
   `ClipMediaResolver` uses the server-only `writeClient`. Move all to
   `host->appHost()->assets()`. MCP `upload_asset`
   (`TimelineMcpStore.cpp` about line 1796) should call
   `assets()->importFile(AssetImport{file, name, contentType, projectId})`
   after it writes the base64 bytes to a temp file.
5. **F32.** The timeline's `generate_speech` requires a voice. Replicate and
   Comfy Cloud TTS models have no voice list in the server data, so agents
   cannot use them. Accept no voice when the model has no voice list.
6. **F33.** The five provider tools work only while the app runs. When no app
   runs, the relay answers from the last saved list (`$TMPDIR/nodetool-mcp/<app>.tools.json`)
   and every call fails. The plan was: the relay starts the sidecar and serves
   these tools without the app.
7. **F24 step 2.** Read any PCM WAV (16, 24 or 32 bit, any rate and channel
   count) in JavaScript and resample (reuse the F20 resampler), and ask
   providers for WAV output. A WASM decoder only if an important model gives
   only MP3 or AAC. Then the local Music panel can allow cloud models again.
8. **F20 next step.** Split long media into windows by packet copy, transcribe
   each window, and offset the word times. A 1-hour WAV is still 115 MB after
   compaction.
9. **F23.** Video edit or extend of a trimmed clip is refused in local mode.
   The native app should cut the clip window to H.264 MP4 with its own FFmpeg,
   frame-exact, store it through the daemon, and name it in the request
   (`window_asset_id`). The shared handler then uses that file on both hosts.
10. **F34.** Test suites leave about 30 `tst-*.tools.json` files in
    `$TMPDIR/nodetool-mcp`. The tests should delete them.
11. Smaller items:
    - Daemon writes do not probe duration on a relink, do not make thumbnails
      or proxies again, and do not update the search index. A recursive
      delete that stops partway loses the events of rows already deleted.
      A relink skips the local-file-roots and denylist check.
    - F18 cannot name the finish reason: the protocol `Message` has no
      `finish_reason` field.
    - `find_model` can recommend OpenAI in a fresh sidecar, because the
      exhausted mark exists only after a refused call.
    - OpenRouter credit shows none.
    - `cancel_generation` with a `request_id` answers `generation_id: null`.
    - The `ui_wait` schema shows `timeoutMs`.
    - Stale comment at `native/timeline/src/mcp/tst_timeline_mcp.cpp:358`.
    - Ledger takes that are never applied stay pending.
    - F1 (Library does not refresh after a generation) and F2 (generated
      files land in `Imported/`) were seen earlier and not checked again.
    - The relay cache for app `timeline` is from 01:27 and lists 8 tools. It
      refreshes when the normal app runs.

## 10. Known test failures that are not from this work

- `tst_assetbrowser` `localPaginationTraversesCursorsAndFiltersParentId`:
  "Could not locate native/datastore/build/modules". That folder does not
  exist here, and new build folders are not allowed.
- `packages/execution` `generation-recovery-worker.test.ts` "backs off an
  ambiguous submission and counts the check": fails with the store at HEAD
  too.
- `packages/runtime` `context.test.ts` "refuses a sandbox file in a folder the
  workspace names by its rows alone": ENOENT. Not checked against the base.
- `packages/agents` `capabilities-game-examples` (needs `npm run media:pull`)
  and `capabilities-game3d` (needs Chromium with WebGL2).

## 11. Test data left in the user's library

- Timeline `dd01dbfabeeb4d5c9f43009bd3f92c1e` has 3 clips (`fc23cbf8`,
  `ccb563cf`, `0c7ace9f`) and 2 tracks ("Signal Relay (master)", "Video").
  Clip `ccb563cf` is a draft from an MCP test.
- Test assets that can go after the user agrees: `mcp-test-red.png`, the boat
  image `8de36e60…`, the night image `d58da6ac…`, music `136eda6e…` and
  `29204f53…`, animation `8674f71b…`.
- Keep `7af7e60734fe4bf0b3de21bad1deb000` (`Imported/signal_relay_60s.wav`).
  It is the source of clip `fc23cbf8`.

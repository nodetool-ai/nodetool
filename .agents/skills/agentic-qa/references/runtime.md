# Runtime: environment and participant execution

This page is for the coordinator. Never give it to a participant.

## Why a subagent is not a participant

A subagent from the coordinator's own agent tool is contaminated in this
repository. It inherits the project instructions (`AGENTS.md`, `CLAUDE.md`),
user memory, the git status, the skill catalogue, and every MCP connector. A
conversation fork also inherits the coordinator's history. Browser MCP tools
such as Claude in Chrome return page text, element references, and the
accessibility tree (`read_page`, `find`, `get_page_text`), which fails the
visual-only contract below.

Run every participant through `web/tests/agentic-qa/runParticipant.ts`. It is
the only supported direct mode.

## Visual-only contract

A participant tool response may contain only:

- A viewport PNG at the packet's viewport size (1440 × 900 CSS pixels by
  default), device scale 1.
- A screenshot ID, the address bar URL, and the tab title.
- A neutral receipt: the action performed, the action count, and browser
  events that a person would see (a new tab, a dismissed dialog, a file picker,
  a downloaded file, a blocked navigation outside the permitted origins, the
  number of open tabs).

It must never contain DOM, page text extraction, element locators, an
accessibility tree, console output, network data, storage, or full-page captures.

## The participant runner

The runner starts one Claude Agent SDK session and one fresh Chromium context.
The session half lives in `participantLoop.ts`, which the desktop runner for
native apps (`runNativeParticipant.ts`, described in the ux-research skill's
[native-apps.md](../../ux-research/references/native-apps.md)) shares.

| Boundary | How the runner enforces it |
|---|---|
| Instructions | `systemPrompt` is `references/participant.md` plus a tool guide. `settingSources: []`, so no `CLAUDE.md` or settings load. |
| Memory and repository | `cwd` is a new empty temporary directory. Auto memory is off. The session is not persisted. |
| Account | The CLI adds the logged-in account's email address to every session. With `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY` set, or in a Claude Code cloud session (`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`, which authenticates through the host), the session uses an empty `CLAUDE_CONFIG_DIR`, which removes it. Otherwise `summary.json` records `accountContext: "account-email-visible"`. |
| Tools | Built-in tools are off (`tools: []` plus `disallowedTools`). The only MCP server is the in-process `browser` server. `strictMcpConfig` and `ENABLE_CLAUDEAI_MCP_SERVERS=false` drop user and account connectors. `skills: []` hides every skill. |
| Browser | Viewport screenshots only. Coordinate click, hover, drag, scroll, type (one key every 15 ms), key press, bounded wait, Back, Forward, Reload, close tab, and file choice from packet assets. No URL navigation tool. Each receipt states the number of open tabs, as a tab strip shows it. The tool guide names the host platform, so the participant uses Control rather than Meta for editing shortcuts on Linux. |
| Origins | Top-level navigations outside `allowedOrigins` are aborted and reported as a visible event. |
| Limits | Actions past `maxActions` are refused. At `maxMinutes` every action is refused so the participant writes its account. The session is aborted three minutes later. |

The runner audits the SDK `init` message before the first action. The tool list
must equal the browser tool allowlist and the only MCP server must be `browser`.
Otherwise the session stops with `BLOCKED_ENVIRONMENT` and `validity: unverified`.
The init still lists discovered skills, plugins, and agent types. These are
unreachable because the `Skill` and `Agent` tools are absent. The runner keeps
them in `summary.json` as evidence.

### Context probe

Run the probe before a campaign and after an SDK upgrade:

```bash
cd web
npx tsx tests/agentic-qa/probeContext.ts
```

It starts a session with the participant options and asks it to quote all
context beyond its own prompt. It exits 1 when the answer shows an email
address, project instructions, the product name, a git repository, or a
callable tool. On a shared login it fails with `LEAK: email address`. Set a
token first. Report the probe result in the run contract.

`npm run test:agentic-qa` (from `web/`) checks the origin guard offline,
including a link that opens another origin in a new tab, and the native
runner's desktop when its X11 tools are installed.

### Packet

```json
{
  "sessionId": "app-first-use",
  "kind": "discovery",
  "entryUrl": "http://127.0.0.1:3010/",
  "persona": "An adult who uses websites and web apps every day. You have not used this product before.",
  "goal": "You just opened this app for the first time. Find out what you can do with it, and try one thing that looks useful to you.",
  "maxActions": 20,
  "maxMinutes": 10,
  "allowedOrigins": ["http://127.0.0.1:3010"],
  "permittedActions": "This is a disposable test copy. You may create, edit, and run things inside it, and paste the test key listed below if the app asks for one. Do not enter real personal data, sign in to other sites, or pay.",
  "assets": [{ "name": "holiday-photo.jpg", "path": "/abs/path/holiday-photo.jpg" }],
  "credentials": [{ "label": "OpenAI API key (test)", "value": "sk-test-4f9a2c7e1b" }],
  "viewport": { "width": 1280, "height": 720 }
}
```

`viewport` is optional and defaults to 1440 × 900 CSS pixels. The tool guide
and the coordinate bounds follow it, so the system prompt hash differs between
viewport sizes.

`locale` (default `en-US`) and `timezoneId` set the browser's language and
time zone, so the app picks its catalog the way it does for a real user in
that country. `blockedHosts` lists host names whose requests fail with a
connection error, as a national firewall does. A host also blocks its
subdomains. The contract in `summary.json` records all three. For a mainland
China session use `"locale": "zh-CN"`, `"timezoneId": "Asia/Shanghai"` and
block the Google, OpenAI, Anthropic, Hugging Face, YouTube, X, Discord and
Facebook hosts.

`localStorage` maps keys to string values written to the entry origin's
storage before the first page load, for a returning person whose browser
already holds them. A key the page has set is left alone. Use it to skip the
first-run fold on Home with
`{"nodetool-onboarding": "{\"state\":{\"completedSteps\":[],\"dismissed\":true,\"firstResult\":true},\"version\":4}"}`.
The contract records the keys.

`kind` is `discovery`, `task`, or `continuation`. `assets` is optional. The
participant sees asset names only. `credentials` is optional: keys the persona
owns and may paste when the app asks. Use it with `--state empty`, where the
fake runtime accepts any key, so the participant goes through provider
onboarding the way a new user with an API key does. Never put a real
credential in a packet. Keep packet wording neutral: no product
terms, feature names, routes, or expected steps.

### Run

```bash
cd web
npx tsx tests/agentic-qa/runParticipant.ts \
  --packet agentic-qa-runs/<run>/packets/<session>.json \
  --out agentic-qa-runs/<run>/<session> \
  [--model sonnet] [--headed] [--protocol <participant.md>]
```

`--protocol` replaces the participant protocol. The
[ux-research](../../ux-research/SKILL.md) skill passes its think-aloud
protocol this way. The default is this skill's [participant.md](participant.md).

The runner authenticates through `CLAUDE_CODE_OAUTH_TOKEN` or
`ANTHROPIC_API_KEY` when set, and otherwise through the machine's Claude login.
It removes nested-session variables from the child environment. Where the
Playwright-pinned Chromium is not installed (a cloud container ships its own
build), set `PLAYWRIGHT_CHROMIUM_PATH`, for example
`PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium`. A failed launch is written
to `private/runner-error.txt`.

### Output

Keep run directories under `web/agentic-qa-runs/`, which git ignores. Never
put them under `web/test-results/`: every Playwright run, including a
journey test you write while diagnosing, deletes that directory and with it
the blind record. Round 4 lost its first four sessions' screenshots that way.

| File | Content | Share with participants |
|---|---|---|
| `contract.json` | Packet, rendered prompt, protocol SHA-256, tool allowlist, browser settings, SDK options without env | No |
| `screenshots/S###.png` | Every viewport the participant received | No |
| `steps.jsonl` | Every receipt, in order, with elapsed time | No |
| `participant-log.md` | The participant's own step notes, verbatim | No |
| `participant-report.md` | The participant's final account | No |
| `transcript.jsonl` | Full SDK stream with image data omitted | No |
| `summary.json` | Outcome, validity, action count, elapsed, browser time, overhead, agent cost, init audit | No |
| `private/browser.jsonl` | Console, page errors, failed requests, HTTP errors, blocked navigations, tool errors | No, and not before the blind record is frozen |

`overheadMs` is elapsed time minus browser action time. It is model and tool
overhead, not human think time.

## Disposable app

```bash
cd web
npx tsx tests/agentic-qa/serveApp.ts [--state empty|failing-run|other-provider|working-run|unwired-run|seeded-demo] \
  [--backend-port 7790] [--web-port 3010] [--no-web]
```

`--no-web` starts only the backend, for a native app that connects to it.

Run `npm run build:packages` first. In a sandbox that blocks
`cdn.sheetjs.com`, `npm install` stops with `E403` on `xlsx`. Point the
lockfile's `xlsx` entries at the npm registry's `0.18.5` for the install, then
restore `package-lock.json` before committing. The backend imports built packages, and
an unbuilt tree fails at startup with `ERR_MODULE_NOT_FOUND` for a
`dist/index.js`.

This starts the journey suite's backend
(`packages/websocket/src/screenshot-server.ts`) with
`NODETOOL_FAKE_PROVIDERS=1` and a Vite server proxied to it. The ports differ
from a developer's `npm run dev`, so the live app on :7777 and :3000 is never
touched. Set `NODETOOL_FAKE_PROVIDERS=0` only when the user approves provider spend.

Choose the data state per campaign and label it in the report:

| `--state` | Data | Providers | Use for |
|---|---|---|---|
| `empty` | Nothing: no workflows, threads, assets, or keys | Unconnected until the participant pastes a key from `credentials` | First-time-user sessions (`empty-new-account`) |
| `failing-run` | The empty account plus one workflow, "Trip summary", whose Agent node has no model, so a run stops on validation | As `empty` | The `run-failure` journey |
| `other-provider` | The empty account plus one workflow, "Packing list", whose Agent uses the Anthropic test model, so a run with only an OpenAI key stops at the credential check | As `empty` | A run error that the canvas does not show before the run |
| `working-run` | The empty account plus the same "Packing list" workflow on the OpenAI test model, which runs as left | OpenAI connected | Changing a working graph on the canvas |
| `unwired-run` | The `working-run` account and workflow without the wire from "Trip notes" to the Agent's prompt, so a run writes a list that never reads the notes | OpenAI connected | Reading and repairing a graph's wires |
| `storyboard` | The empty account plus the installed "Cold brew pour" example storyboard, renamed "Cold brew ad", whose four stills are shipped package files | OpenAI connected | Editing, reordering, previewing and exporting a storyboard |
| `timeline` | The empty account plus one photo video, "City at night": three photos on a Video track (wet street 0 to 4 s, motorbike at dusk 4 to 12 s, tunnel 12 to 16 s) and a 16 s music clip on a Music track, with the four files in the Library | OpenAI connected | Editing an existing video in the timeline editor |
| `seeded-demo` (default) | Example workflows, threads, assets, and seven provider keys | Every provider connected | Returning-user or feature sessions |

Nothing seeds the browser in any state unless the packet sets
`localStorage`, so onboarding, the model picker, and preferences are in their
first-run state.

Reset between sessions with:

```bash
curl -X POST http://127.0.0.1:7790/api/test/reset
```

The backend is one in-memory database. Run app sessions in series and reset
between them:

```bash
cd web
R=agentic-qa-runs/<run>
for s in app-first-use task-automation; do
  curl -s -X POST http://127.0.0.1:7790/api/test/reset >/dev/null
  npx tsx tests/agentic-qa/runParticipant.ts --packet $R/packets/$s.json --out $R/$s
done
```

Vite compiles the app on its first page load, so the first session after a
start sees a black viewport for several seconds. Load the app once in a
scripted browser before that session, then reset the backend.

Each `serveApp.ts` gets its own project-folder directory
(`NODETOOL_WORKSPACES_DIR` under the system temporary directory). Reset clears
the database, not those folders, so a file a participant saved stays for the
next session on the same server. Clear the directory between sessions when
that matters.

Restart `serveApp.ts` after changing backend source such as
`fake-runtime.ts`. Vite reloads web changes without a restart. To stop it, end
the `serveApp.ts` process by its PID. `pkill -f` with a pattern that also
appears in your own command line kills the calling shell. A public-website session can run beside an app session because
it shares no state.

### A fake local ComfyUI

For sessions where the participant brings their own ComfyUI, start a stand-in
on ComfyUI's default address before the sessions:

```bash
cd web
npx tsx tests/agentic-qa/fakeComfyServer.ts --log <run>/comfy-requests.jsonl
```

It serves ComfyUI's native API on `127.0.0.1:8188` (`--port` to move it): a
node catalog of core nodes plus Video Helper Suite, a lived-in model list
(`fakeComfyCatalog.ts`, no FLUX.1 schnell), ComfyUI's own validation errors,
its WebSocket progress events, painted pictures and push-in clips. Give the
address to the participant as a credential. The request log shows whether the
app ever contacted the server. Every lane can share one fake ComfyUI.

### What the fake runtime shows a participant

The fakes in `packages/websocket/src/fake-runtime.ts` make every generation
goal completable, with placeholder content:

- OpenAI lists "Test Chat Model" and "Test Image Model". Anthropic lists "Test
  Assistant Model". No other provider lists a model.
- Chat replies read "deterministic e2e response". So does an Agent or other
  node with a language-model setting, which runs for real against the fake
  provider. Other faked nodes' text outputs read "deterministic e2e output".
- The guided workflow planner gets a fixed plan that builds and runs: one text
  input, a Code step that returns it in capital letters, and one output.
- A request that forces a tool (structured output: an image brief, a workflow
  plan, a Director screenplay) gets arguments that fit the schema, with the
  string "fake" in every text field.
- Generated images, and edits of an uploaded image, are a 256 × 256 colour
  gradient. "Test Image Model" is listed for both text-to-image and
  image-to-image.
- "Test Voice Model" (voices `alloy` and `verse`) reads text as silence,
  a quarter second per word and at least one second, so a voiced line shows
  a clip with a duration.
- `NODETOOL_FAKE_CHINA_PROVIDERS=1` adds models from providers that work in
  mainland China: DeepSeek, Alibaba Cloud (Qwen, Wan), Kimi and Z.ai (GLM).
- `NODETOOL_FAKE_MAINLAND_KEYS` is a comma-separated list of keys that work
  only on a provider's mainland China host. The Settings test rejects such a
  key until a `*_REGION` setting is `china` (the real check then saves the
  region), and every generation with it fails with a 401, as the real
  international host answers. Use it to study the region setting.
- Any other key passes the onboarding key check without a network call, and the
  Settings "Test" button answers "The key was accepted.", as a real check
  that passes does. Text that a participant can see must read like the real
  product: a fixture that says it is fake steers the participant away from
  the path under test.

Judge the outcome on mechanics (a result appeared, persisted, and can be found
again), not on content quality. A participant that reports "fake" text, the
fixed reply, or a missing GPT model list is describing the fixture. Record
these as fixture artifacts, not findings. The same holds for these known
fixture gaps:

- `worker.*` tRPC calls answer 500 because the test server has no worker
  manager, and `/api/config` answers 404. Neither is visible.
- Execution bypasses the provider check. With `--state empty`, a request runs
  through a fake even before a key is stored, while the pickers and the image
  step still say no provider is connected.
- The image flow's brief arrives with "fake" in all five fields. In round 6
  both `image-reuse` participants retyped every field and used about 15 of
  their 50 actions on it, so neither reached the reload check. Give a goal
  that passes through the image flow more actions, or count the retyping
  when you judge the outcome.

### Studying the App flow on a real model

The fakes cannot write an app design that follows what a participant typed.
With the user's approval for subscription use, start `serveApp.ts` with:

```bash
env -u CLAUDECODE IS_SANDBOX=1 \
  NODETOOL_STUDY_APP_MODEL=claude_agent_sdk/sonnet \
  NODETOOL_REAL_PROVIDERS=claude_agent_sdk \
  npx tsx tests/agentic-qa/serveApp.ts --state empty
```

`NODETOOL_STUDY_APP_MODEL` makes the test server's `/api/applications/spec`
and `/api/applications/build` design, plan, author and judge on that model,
whatever the request picked. `NODETOOL_REAL_PROVIDERS` keeps the Claude Agent
provider real, so the built app's runs and the chat answer for real. Without
it the app's run returns the fixed reply and the judge fails every build.
`IS_SANDBOX=1` lets the CLI run as root. The judge shares the builder's model,
because it is the only real provider.

## Brokered fallback

Use brokered mode only when the runner cannot start, for example without a
Claude login. The coordinator executes one participant action at a time and
returns only the next viewport and a neutral receipt. The participant must still
start from an empty context with no project instructions, which a subagent
in this repository cannot satisfy. If no clean context is available, stop with
`BLOCKED_ENVIRONMENT`.

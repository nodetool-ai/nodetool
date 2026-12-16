---
layout: page
title: "Chrome Extension"
description: "Drive your real, logged-in Chrome browser from NodeTool workflows and agents."
---

The Chrome extension adds a CDP proxy to your browser. It relays the Chrome DevTools Protocol between your local NodeTool server and a tab you are already signed in to, so a workflow or agent can click, type, scroll, and screenshot inside that tab.

> **Runs:** in desktop Chrome 116 or newer, on the machine that runs the NodeTool server (the proxy is local-only). **Needs:** the extension loaded unpacked from source (it is not in the Chrome Web Store) and a running local NodeTool server. **Not available on nodetool.ai.**
{: .callout-note}

For headless browsing that needs no login, use the regular [Browser node](developer/node-reference.md). Use the proxy when a site requires your signed-in session.

---

## Installing

On a local install, the first launch with no API key stored opens a two-step onboarding. It signs in to ChatGPT and Claude, then sets up the extension with a live connection status. The desktop app points Load unpacked at the extension folder it ships. **Settings → Integrations → Browser extension** has the same **Connect to Chrome** button. ChatGPT image generation and every Gemini request (chat, images, Veo video) run through the extension.

```bash
git clone https://github.com/nodetool-ai/nodetool.git
cd nodetool/chrome-extension
npm install        # standalone install — the extension lives outside the root npm workspace
npm run build       # vite build -> dist/
```

Then load it into Chrome:

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `chrome-extension/dist`.

The extension icon appears in your toolbar. Click it to open the popup: a connection status (*Not paired*, *Waiting for NodeTool*, *Connected to NodeTool* or *Token rejected*), **Attach current tab** and **Detach** buttons, and a collapsible **Connection settings** form with the server WebSocket URL and pairing token.

### Pairing

The extension connects to `ws://127.0.0.1:<port>/ws/extension` on your local server and authenticates with a pairing token the server keeps in `~/.nodetool/extension-bridge-token`. Click **Connect extension** (or **Connect to Chrome**) in **Settings → Integrations → Browser extension** to pair in one step. To pair by hand, paste the WebSocket URL and token into **Connection settings** in the popup and click **Connect**. The extension accepts only `ws://localhost` and `ws://127.0.0.1` URLs, and stops reconnecting when the server rejects its token until you pair again.

> **Standalone package**: `chrome-extension/` is intentionally outside the root npm workspace, Turbo pipeline, and CI — it has its own `package.json` and is built on demand. `npm run build:packages` at the repo root does **not** build it.


### Downloading a prebuilt copy

A server with the extension built serves it zipped, so you do not need to clone the repo on the machine running Chrome. The desktop app's install helper uses this.

```bash
curl "http://localhost:7777/api/extension/download" -o nodetool-chrome-extension.zip
unzip nodetool-chrome-extension.zip -d nodetool-extension
```

Load `nodetool-extension/` with **Load unpacked**. A server with no build to hand out answers `404` with `{"detail": "Extension build not found"}` — build from source as above, or point the server at an existing build with `NODETOOL_EXTENSION_DIST`. See [API Reference](api-reference.md#downloading-the-chrome-extension).

### Development commands

```bash
cd chrome-extension
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm run dev         # vite build --watch, for iterating on the extension itself
npm run clean       # remove dist/
```


## Driving your logged-in browser

Sites such as Midjourney, Sora, Runway, and ElevenLabs often block headless Chrome or require a logged-in account with 2FA and session cookies. With the extension attached to a signed-in tab, a workflow's browser-automation node drives that tab through the same action loop (click, type, scroll, extract, screenshot) it uses against a headless browser.

### Recipe: generate an image on a logged-in site

1. **Install** the extension ([Installing](#installing)) and pin it to your toolbar.
2. **Sign in** to the target site (e.g. Midjourney) in a normal Chrome tab.
3. **Pair once** with a running local server: click **Connect to Chrome** in the app (onboarding or **Settings → Integrations → Browser extension**), then reload the extension in `chrome://extensions` if the popup asks for it. The popup shows *Connected to NodeTool* when it works.
4. **Open the extension popup** on the signed-in tab and click **Attach current tab**. Chrome shows its standard "Nodetool is debugging this browser" banner while attached.
5. **Ask the agent**, run a workflow, or call a provider such as `nodetool generate dreamina …`. The `browser_*` tools drive the attached tab — `browser_status` first to confirm the extension is connected, then `browser_restart` with `transport: "extension"` if the process is still on its headless Chrome (or set `NODETOOL_BROWSER_TRANSPORT=extension` before starting it — see [Transport selection](#transport-selection)).
6. **Run it**. The action loop drives your attached tab: it types the prompt, submits the form, waits for the result, and captures a screenshot or the generated asset into your library.
7. **Detach** from the popup (or just close the tab) when you're done — an attachment lasts only for the current browser session.

### Example: the Dreamina provider

The `dreamina` provider generates images, videos and music through your own logged-in Dreamina tab, so it needs no API key and exists on local installs only. Keep a signed-in `dreamina.capcut.com` tab open and the extension connected (the popup shows *Connected to NodeTool*). The provider asks the extension for that tab by URL, so the active tab does not matter.

```bash
nodetool generate dreamina --list-models
nodetool generate dreamina high_aes_general_v50p_large "a red apple" --aspect-ratio 16:9 -o apple.png
```

Images go through `textToImage` and `imageToImage`. Image-to-image uses the site's blend mode, takes up to nine source images and a `strength` from 0 to 1, and works on models that list `byte_edit`. Video goes through the provider API: `textToVideo` for every model Dreamina lists, `imageToVideo` for models that list `first_frame` (the image is the first frame, and `endImage` is the last frame on models that list `end_frame`), and `referenceToVideo` for the Seedance 2.x models (up to nine reference images, three reference videos and three reference audios, placed in the prompt with `[Image N]`, `[Video N]` and `[Audio N]` markers). A reference audio needs an image or video beside it. Multiframes, smart edit and long video are not supported. Music goes through `textToMusic`. The `instrumental` model needs no model key and returns a WAV track (44.1 kHz stereo) of the length you ask for in whole seconds, 10 seconds by default. Vocal models, with optional lyrics, appear in `getAvailableMusicModels` only when your Dreamina account lists them. The calls spend your Dreamina credits.


### How it works

The extension has no CDP logic. Browser-automation semantics (element selection, waiting, the action loop) live in the server process, and the extension carries the bytes.

```
NodeTool server (in-process extension hub)
        │  JSON frames over WebSocket, ws://127.0.0.1:<port>/ws/extension
        ▼
Chrome Extension (service worker)
        │  chrome.debugger.sendCommand / onEvent
        ▼
   Your real, logged-in Chrome tab
```

- **Background service worker** (`src/background/service-worker.ts`) owns the relay. It restarts the relay on `chrome.runtime.onInstalled`/`onStartup` because Manifest V3 service workers get evicted and need to reconnect, and it uses a `chrome.alarms` keepalive (about every 25 seconds) that sends a `ping` heartbeat and reconnects while paired.
- **CDP relay** (`src/lib/cdp-relay.ts`) holds the WebSocket to the server and reconnects with exponential backoff (1–30s) if it drops. It sends a `hello` frame with the extension version, protocol version `2` and its capabilities (`cdp`, `multi-session`, and `tab-groups` when Chrome's tab group API is available).
- **Attach is a user gesture, with exceptions**: `chrome.debugger.attach` is never called on page load. The popup's **Attach current tab** button is the intended path, but a server `attach` frame also attaches a tab: the active debuggable tab, or the most recently used one, or a tab it opens itself when the frame carries `createUrl`. Tabs the server opens, and tabs matched by `urlMatch`, go into a cyan **NodeTool** tab group. Anything that holds the pairing token and reaches `/ws/extension` on loopback can drive those tabs. Attaching is mutually exclusive with having Chrome DevTools open on the same tab.
- **Wire protocol**: JSON frames over the WebSocket. The frames in use are `hello`, `cdp` / `cdp_result` / `cdp_event` (command/response/event relay), `attach` / `attached` / `detach` (session lifecycle), `ping` / `pong` (heartbeat), `update_available` (a newer bundled build exists), and `error` (fatal, such as the user closing the tab or the DevTools banner). Three more are **declared but not implemented**: `asset_chunk` (server → extension, a file-upload injection) and `media_chunk` / `media_end` (extension → server, a `chrome.downloads` capture). Uploads reach a file input through an in-page `DataTransfer` injection instead, and media is captured with `Network.getResponseBody` or an in-page `fetch`.
- **Older builds**: an extension from before the WebSocket relay talked to a native messaging host over a unix socket. The server still falls back to that host when no WebSocket extension is connected, and `nodetool extension install` still registers it. The current extension does not request the `nativeMessaging` permission, so it never uses the host.

#### Transport selection

One browser session exists per server process, driven by either transport: a headless Chrome the server launches, or your attached tab. Only the CDP client differs, so nothing built for headless browsing needs changes to use the logged-in session.

Set the default before the server starts:

```bash
# Use the extension-attached browser instead of a headless one
NODETOOL_BROWSER_TRANSPORT=extension nodetool serve

```

Or switch a running server from the agent side:

```jsonc
{"tool": "browser_restart", "arguments": {"transport": "extension"}}
```

Restarting is the only point the transport can change, because the session is a process singleton: switching tears the current one down first. On the local transport that kills Chrome and relaunches it (cookies and history gone); on the extension transport it only detaches and re-attaches the debugger, leaving your browser alone.

When the extension transport is selected but no extension is connected, the attach fails at once with *"The NodeTool browser extension is not connected. Set it up in Settings → Integrations → Browser extension: …"*. `browser_status` is how an agent finds this out first.

### As an agent capability

The same fourteen `browser_*` capability names reach the chat agent, an `AgentNode` in a workflow, MCP clients, CodeAct, a Code node, and a JS script, and all of them drive the same page.

| Capability | What it does |
|---|---|
| `browser_status` | Which transport is live, whether an extension is attached, where an open session is pointed |
| `browser_view` | URL, title, viewport, indexed interactive elements, screenshot |
| `browser_navigate` | Load a URL |
| `browser_restart` | Restart the session; the one place `transport` changes |
| `browser_click`, `browser_input_text`, `browser_press_key`, `browser_select_option`, `browser_move_mouse`, `browser_scroll` | Act on the page, addressing elements by their `browser_view` index or by coordinates |
| `browser_console_exec`, `browser_console_view` | Evaluate an expression in the page; read recent console messages |
| `browser_capture_media` | Save an image/video/audio the page produced as a NodeTool asset |
| `browser_upload_asset` | Inject an existing asset into a page file input |

Element indexes are rebuilt on every `browser_view`, so an agent views before it acts on an index.

`browser_status` is the one to call first when a task needs the logged-in session:

```json
{
  "transport": "extension",
  "session_open": false,
  "extension_connected": false,
  "url": null,
  "title": null,
  "hint": "The NodeTool browser extension is not connected. Set it up in Settings → Integrations → Browser extension:\n1. Install or load the NodeTool Chrome extension.\n2. Click Connect extension in Browser extension settings to pair Chrome.\n3. Open the site in Chrome and sign in.\nIf it is already installed, reload it in chrome://extensions and reconnect."
}
```

`extension_connected` is `null` on the local transport, where the question does not apply.

**Not available on nodetool.ai.** The cloud profile drops all fourteen: the
browser session is one page per server process, shared by every caller, which
is a single-tenant shape — and the extension transport would put one user's own
Chrome behind a shared server. They are offered
where the machine belongs to its user: the desktop app, a local server, or a
self-hosted install (`NODETOOL_NODE_PROFILE=full`).

Permission-wise: reading the page (`browser_status`, `browser_view`, `browser_console_view`) is classified `read`, `browser_restart` and `browser_console_exec` are `execute`, and everything that acts on the page — a click, a keystroke, an upload — is `external`, because it lands on a third-party site inside the user's own logged-in session.

---

## Limitations

- **Some pages cannot be attached.** `chrome.debugger` refuses `chrome://`, `chrome-untrusted://`, `devtools://`, `edge://` and `about:` pages, other extensions' pages, and the Chrome Web Store. The popup shows the error. Switch to a normal page and retry.
- **One tab at a time.** The extension proxies a single `chrome.debugger` session; attach a different tab and the previous one is implicitly detached.
- **Mutually exclusive with DevTools.** Both use `chrome.debugger`, so DevTools cannot be open on an attached tab.
- **Session-only.** Attaching does not persist across Chrome restarts — reattach after restarting your browser.
- **Exclusive tab ownership.** The server queues clients that want the same tab. Each browser provider holds the tab through submission, response polling, and downloads, then releases it. Update the extension together with NodeTool so release acknowledgments can advance the queue. The popup cannot change tabs while a client owns the debugger.
- **Parallel generations use separate tabs.** The ChatGPT, Gemini web and Google Flow providers open up to four tabs and run generations in parallel, serializing only the submit step. Raise or lower the cap with `NODETOOL_BROWSER_CONCURRENCY`, or per provider with `NODETOOL_CHATGPT_CONCURRENCY`, `NODETOOL_GEMINI_WEB_CONCURRENCY` and `NODETOOL_GOOGLE_FLOW_CONCURRENCY` (see [Environment Variables](environment-variables.md)). Run `NODETOOL_BROWSER_CONCURRENCY=1` to keep everything on one tab.
- **Manual build.** A diff touching it does run the `live-browser` surface's selfcheck through `nodetool harness gate`, but that covers the capability seam, not the relay: the extension → `chrome.debugger` → page round trip runs only in `npm run test:integration --workspace=packages/browser`, which needs Chrome and port 7777. Keep the two protocol definitions (`chrome-extension/src/lib/protocol.ts` and `packages/browser/src/extension/protocol.ts`) in sync by hand if you change the wire format.


---

## Troubleshooting

### Popup shows "Waiting for NodeTool" or "Not paired"

- *Not paired* means no token is stored. Pair from **Settings → Integrations → Browser extension**, or paste the URL and token into **Connection settings**.
- *Waiting for NodeTool* means the extension is paired but cannot reach the server. Start the local server and check that the URL in **Connection settings** matches its port.
- *Token rejected* means the server refused the token. Pair again.

### "No browser extension is connected" error from a workflow

- Pair the extension and keep the server running. Attach a tab with **Attach current tab**, or let a browser provider open its own tabs.
- Verify `NODETOOL_BROWSER_TRANSPORT=extension` is set on the process running the workflow, or call `browser_restart` with `transport: "extension"`.

### Chrome shows "Nodetool is debugging this browser" and I can't open DevTools

- Expected while attached. Detach from the popup, or use a different tab for DevTools.

### Attach fails or the tab appears frozen

- Close any open DevTools panel on that tab first, then retry **Attach current tab**.
- If the tab was closed or navigated away unexpectedly, the relay reports a fatal error and tears down the session — reopen the target page and reattach.

---

Related: [Getting Started](getting-started.md), [Developer: Node Reference](developer/node-reference.md), [API Reference](api-reference.md), [WebSocket API](websocket-api.md).

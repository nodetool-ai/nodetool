/**
 * Uploads source audio to the user's Suno library through a signed-in
 * `suno.com` tab in their Chrome, reached through the NodeTool extension.
 *
 * Suno's MCP server takes no raw audio outside ChatGPT, so a cover, extend or
 * stem split of a file Suno did not make starts here: the bytes go through
 * suno.com's own upload flow (`/a/api/uploads/audio/` -> S3 POST ->
 * `/upload-finish/` -> poll -> `/initialize-clip/`), and the returned clip id
 * goes to the MCP tools. The tab must be signed in to the same Suno account
 * as the MCP sign-in, or the MCP tools cannot see the clip.
 */
import { sniffSpeechAudioMimeOrNull } from "./audio-mime.js";
import {
  createExtensionTabPool,
  sleepWithSignal,
  stageBytesInTab,
  type ExtensionTab,
  type ExtensionTabFactory,
  type ExtensionTabSlot
} from "./extension-tab.js";

const HOST = "suno.com";
const CREATE_URL = `https://${HOST}/create`;
const UPLOAD_TIMEOUT_MS = 3 * 60_000;
const UPLOAD_POLL_INTERVAL_MS = 2_000;

const sunoUploadPool = createExtensionTabPool({
  host: HOST,
  createUrl: CREATE_URL,
  maxConcurrency: 1
});

/** Replace the pool with a single injected tab. Tests use this to avoid a real browser. */
export function setSunoTab(next: ExtensionTab | null): void {
  sunoUploadPool.setSingleTab(next);
}

/** Inject a tab factory. Pass `null` to restore real tabs. */
export function setSunoTabFactory(factory: ExtensionTabFactory | null): void {
  sunoUploadPool.setTabFactory(factory);
}

/**
 * Builds the `Authorization`, `Device-Id` and `Browser-Token` headers for
 * suno.com's same-origin `/a/api/*` proxy from the Clerk `__session` cookie,
 * refreshing an expired session token first.
 */
const AUTH_PREAMBLE = `const __cookies = Object.fromEntries(document.cookie.split(";").map((s) => {
  const i = s.indexOf("=");
  return i < 0 ? [s.trim(), ""] : [s.slice(0, i).trim(), s.slice(i + 1).trim()];
}));
let __jwt = __cookies.__session || Object.entries(__cookies).find(([k, v]) => k.startsWith("__session_") && v)?.[1] || "";
const __deviceId = __cookies.suno_device_id || "";
const __decodeJwt = (t) => {
  const parts = t.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(parts[1].length + (4 - parts[1].length % 4) % 4, "=");
    return JSON.parse(atob(b64));
  } catch { return null; }
};
const __claims = __jwt ? __decodeJwt(__jwt) : null;
const __nowSec = Math.floor(Date.now() / 1000);
if ((!__jwt || (__claims && typeof __claims.exp === "number" && __claims.exp - __nowSec < 30)) && __claims && typeof __claims.sid === "string") {
  try {
    const __r = await fetch("/api/clerk/v1/client/sessions/" + encodeURIComponent(__claims.sid) + "/tokens", {
      method: "POST",
      credentials: "include"
    });
    if (__r.ok) {
      const __d = await __r.json();
      if (__d && typeof __d.jwt === "string" && __d.jwt) __jwt = __d.jwt;
    }
  } catch {}
}
if (!__jwt) throw new Error("NT_NOT_SIGNED_IN");
const __headers = {
  authorization: "Bearer " + __jwt,
  "browser-token": JSON.stringify({ token: btoa(JSON.stringify({ timestamp: Date.now() })) }),
  ...(__deviceId ? { "device-id": __deviceId } : {})
};`;

function signInError(): Error {
  return new Error(
    "Uploading audio to Suno needs suno.com signed in in Chrome with the NodeTool extension. " +
      "Open https://suno.com, sign in to the same account as the Suno sign-in in Settings > Providers, and try again"
  );
}

async function evaluate<T>(
  slot: ExtensionTabSlot,
  expression: string,
  signal: AbortSignal | undefined,
  timeoutMs?: number
): Promise<T> {
  signal?.throwIfAborted();
  try {
    return (await slot.tab.evaluate(expression, timeoutMs, signal)) as T;
  } catch (error) {
    if (error instanceof Error && error.message.includes("NT_NOT_SIGNED_IN")) {
      throw signInError();
    }
    throw error;
  }
}

function isSunoHostname(raw: string): boolean {
  const host = raw.trim().toLowerCase();
  return host === HOST || host.endsWith(`.${HOST}`);
}

export function audioExtensionForMime(mime: string): string {
  const normalized = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  switch (normalized) {
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/mp4":
    case "audio/x-m4a":
    case "audio/aac":
      return "m4a";
    case "audio/ogg":
    case "audio/opus":
      return "ogg";
    case "audio/flac":
    case "audio/x-flac":
      return "flac";
    case "audio/webm":
      return "webm";
    default:
      return "wav";
  }
}

async function upload(
  slot: ExtensionTabSlot,
  source: Uint8Array,
  mime: string,
  signal: AbortSignal | undefined
): Promise<string> {
  const host = await evaluate<string>(slot, `/*nt:suno-host*/ location.hostname`, signal);
  if (!isSunoHostname(host)) {
    await slot.tab.navigate(CREATE_URL, signal);
  }
  const ext = audioExtensionForMime(mime);
  const stageId = await stageBytesInTab(slot.tab, source, signal);

  const started = await evaluate<{
    httpStatus: number;
    uploadId?: string;
    error?: string;
  }>(
    slot,
    `/*nt:suno-audio-upload*/ (async () => {
      const __b64 = window.__ntStage?.[${JSON.stringify(stageId)}] ?? "";
      delete window.__ntStage?.[${JSON.stringify(stageId)}];
      ${AUTH_PREAMBLE}
      const bin = atob(__b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: ${JSON.stringify(mime)} });

      const initRes = await fetch("/a/api/uploads/audio/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({ extension: ${JSON.stringify(ext)}, is_stem_mix: false, upload_type: "file_upload" })
      });
      if (initRes.status === 401 || initRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData?.id || !initData?.url) {
        return {
          httpStatus: initRes.status,
          error: initData?.detail || initData?.error_message || ("Audio upload presign HTTP " + initRes.status)
        };
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(initData.fields || {})) {
        if (typeof v === "string") form.append(k, v);
      }
      form.append("file", blob, "input." + ${JSON.stringify(ext)});
      const s3Res = await fetch(initData.url, { method: "POST", body: form });
      if (!s3Res.ok) {
        return { httpStatus: s3Res.status, error: "S3 audio upload HTTP " + s3Res.status };
      }
      const finRes = await fetch("/a/api/uploads/audio/" + encodeURIComponent(initData.id) + "/upload-finish/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({
          upload_type: "file_upload",
          upload_filename: "input." + ${JSON.stringify(ext)},
          agreed_to_vip_upload_terms: false
        })
      });
      if (finRes.status === 401 || finRes.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      if (!finRes.ok) {
        const finData = await finRes.json().catch(() => ({}));
        return { httpStatus: finRes.status, error: finData?.detail || ("Audio upload finish HTTP " + finRes.status) };
      }
      return { httpStatus: finRes.status, uploadId: initData.id };
    })()`,
    signal,
    UPLOAD_TIMEOUT_MS
  );
  if (!started.uploadId || started.error) {
    throw new Error(
      `Suno audio upload failed: ${started.error ?? `HTTP ${started.httpStatus}`}`
    );
  }
  const uploadId = JSON.stringify(started.uploadId);

  const deadline = Date.now() + UPLOAD_TIMEOUT_MS;
  for (;;) {
    const status = await evaluate<{
      status?: string;
      error_message?: string;
      error_type?: string;
    }>(
      slot,
      `/*nt:suno-audio-upload-poll*/ (async () => {
        ${AUTH_PREAMBLE}
        const res = await fetch("/a/api/uploads/audio/" + encodeURIComponent(${uploadId}) + "/", { headers: __headers });
        if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
        if (!res.ok) return { status: "processing" };
        return await res.json();
      })()`,
      signal
    );
    if (status.status === "complete") break;
    if (status.status === "error") {
      throw new Error(
        `Suno rejected the uploaded audio: ${status.error_message || status.error_type || "audio processing failed"}`
      );
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for Suno to process audio upload ${started.uploadId}`);
    }
    await sleepWithSignal(UPLOAD_POLL_INTERVAL_MS, signal);
  }

  const initialized = await evaluate<{
    httpStatus: number;
    clip_id?: string;
    detail?: string;
  }>(
    slot,
    `/*nt:suno-audio-init-clip*/ (async () => {
      ${AUTH_PREAMBLE}
      const res = await fetch("/a/api/uploads/audio/" + encodeURIComponent(${uploadId}) + "/initialize-clip/", {
        method: "POST",
        headers: { ...__headers, "content-type": "application/json" },
        body: JSON.stringify({})
      });
      if (res.status === 401 || res.status === 403) throw new Error("NT_NOT_SIGNED_IN");
      const data = await res.json().catch(() => ({}));
      return { httpStatus: res.status, clip_id: data?.clip_id, detail: data?.detail };
    })()`,
    signal
  );
  if (
    initialized.httpStatus < 200 ||
    initialized.httpStatus >= 300 ||
    !initialized.clip_id
  ) {
    throw new Error(
      `Suno could not make a clip from the uploaded audio: ${initialized.detail ?? `HTTP ${initialized.httpStatus}`}`
    );
  }
  return initialized.clip_id;
}

/**
 * Upload `source` to the Suno library of the account signed in to suno.com in
 * Chrome and return the new clip's id.
 */
export async function uploadSunoAudio(
  source: Uint8Array,
  mimeType: string | null | undefined,
  signal?: AbortSignal
): Promise<string> {
  if (source.byteLength === 0) {
    throw new Error("Suno audio upload requires non-empty audio bytes");
  }
  const mime = mimeType?.trim() || sniffSpeechAudioMimeOrNull(source) || "audio/wav";
  return sunoUploadPool.runSerialized({
    signal,
    run: (slot) => upload(slot, source, mime, signal)
  });
}

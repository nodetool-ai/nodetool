import { safeProcessEnv } from "./node-import.js";

/** Mask PEM private keys in one pass, including unfinished blocks. */
export function redactPrivateKeys(text: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let start = -1;
  for (const marker of text.matchAll(/-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g)) {
    if (marker[1] === "BEGIN") {
      if (start < 0) { start = marker.index; }
    } else if (start >= 0) {
      parts.push(text.slice(cursor, start), "[REDACTED:private-key]");
      cursor = marker.index + marker[0].length;
      start = -1;
    }
  }
  // A missing closing marker must not expose the remaining key material.
  if (start >= 0) {
    parts.push(text.slice(cursor, start), "[REDACTED:private-key]");
  } else {
    parts.push(text.slice(cursor));
  }
  return parts.join("");
}

/** Credential-only fallback used before a database-backed trace sanitizer is installed. */
export function redactTraceText(text: string, secretValues: ReadonlySet<string> = new Set()): string {
  return createTraceTextRedactor(secretValues)(text);
}

/**
 * Build a redactor that reads secret-named environment variables once.
 * Use it to redact every string of one record, since scanning the environment per string dominates large traces.
 */
export function createTraceTextRedactor(secretValues: ReadonlySet<string> = new Set()): (text: string) => string {
  const secrets = new Set(secretValues);
  for (const [key, secret] of Object.entries(safeProcessEnv())) {
    if (secret && secret.length >= 8 && /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIALS?|DATABASE_URL|_DSN)$/i.test(key)) { secrets.add(secret); }
  }
  const ordered = [...secrets].filter((secret) => secret.length > 0).sort((a, b) => b.length - a.length);
  return (text) => {
    let value = text;
    for (const secret of ordered) { value = value.split(secret).join("[REDACTED:secret]"); }
    return redactPrivateKeys(value)
      .replace(/\b(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "[REDACTED:authorization]")
      .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{20,}|r8_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, "[REDACTED:api-key]")
      .replace(/\b(?:nts_eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:ndt|nda|ntg)_[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,})\b/g, "[REDACTED:token]")
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED:jwt]")
      .replace(/([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
      .replace(/(["']?[\w.-]{0,40}(?:api[_-]?key|token|secret|password|authorization|cookie|signature)[\w.-]{0,40}["']?\s*[:=]\s*)(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|[^\s,;}"']+)/gi, "$1[REDACTED:credential]")
      .replace(/data:[^\s"']+/gi, "[REDACTED:media]")
      .replace(/\b[A-Za-z0-9_+/=-]{100,}\b/g, "[REDACTED:blob]");
  };
}

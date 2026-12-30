const REDACTED = "«redacted»";

/**
 * Value shapes that identify a credential on their own. Ordered by
 * specificity; each is replaced wholesale rather than partially masked,
 * because a prefix is often enough to identify an account.
 */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b(api[_-]?key|secret|token|password|credential)["'\s]*[:=]["'\s]*[^\s"',}]{8,}/gi
];

/** Replace credential-shaped substrings and inlined media in free text. */
export function redactSecretsInText(text: string): string {
  let result = text;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, REDACTED);
  }
  return result.replace(
    /data:([\w/+.-]+)?(;base64)?,[A-Za-z0-9+/=]{100,}/g,
    (_match, mime: string | undefined) => `<inline ${mime ?? "data"}>`
  );
}

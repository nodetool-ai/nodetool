/**
 * No key, token or secret appears in a log line (contract D). The sidecar
 * knows each secret it holds: the bearer token, and every value the daemon's
 * `secrets.get` answered. Every write to stdout and stderr passes through
 * {@link Redactor.redact}, so a library that logs a request header is covered
 * too.
 */

/** Values shorter than this are not secrets worth a search of every line. */
const MIN_SECRET_LENGTH = 6;

export const REDACTED = "[redacted]";

export class Redactor {
  private readonly secrets = new Set<string>();

  /** Hide `value` in every later line. */
  add(value: string | null | undefined): void {
    if (typeof value === "string" && value.length >= MIN_SECRET_LENGTH) {
      this.secrets.add(value);
    }
  }

  redact(text: string): string {
    let out = text;
    for (const secret of this.secrets) {
      if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    }
    return out;
  }

  /**
   * Route every write of `stream` through {@link redact}. Returns the
   * function that puts the original write back.
   */
  install(stream: NodeJS.WriteStream): () => void {
    const original = stream.write;
    const decoder = new TextDecoder();
    // SAFETY: the replacement keeps the overloads of `write`. Only a string
    // or byte chunk changes; the other arguments pass through unchanged.
    stream.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
      const text =
        typeof chunk === "string"
          ? chunk
          : chunk instanceof Uint8Array
            ? decoder.decode(chunk)
            : null;
      const next = text === null ? chunk : this.redact(text);
      return (original as (...args: unknown[]) => boolean).call(stream, next, ...rest);
    }) as NodeJS.WriteStream["write"];
    return () => {
      stream.write = original;
    };
  }
}

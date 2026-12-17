/**
 * The stderr line a server prints when it cannot start because another
 * process holds `writer.lock`. The process that started the server, such as
 * the desktop app, finds the line and names the holder. It does not parse the
 * error message.
 *
 * The line is the signal name, one space, and a JSON object on one line:
 * `nodetool:writer-lock-busy {"lockPath":"…","holder":{"pid":…,"appName":"…"}}`.
 */
import { z } from "zod";
import type { WriterLockMetadata } from "./writer-lock.js";

export const WRITER_LOCK_BUSY_SIGNAL = "nodetool:writer-lock-busy";

export interface WriterLockBusySignal {
  readonly lockPath: string;
  readonly holder?: WriterLockMetadata;
}

const HolderText = z.string().trim().min(1).optional().catch(undefined);

/** Each holder field is judged on its own, as in the lock file record. */
const BusySignalSchema = z.object({
  lockPath: z.string().min(1),
  holder: z
    .object({
      pid: z.number().int().positive().optional().catch(undefined),
      instanceId: HolderText,
      appName: HolderText,
      acquiredAt: HolderText
    })
    .optional()
    .catch(undefined)
});

/** One line, with no line break. */
export function formatWriterLockBusySignal(signal: WriterLockBusySignal): string {
  const payload: WriterLockBusySignal = signal.holder
    ? { lockPath: signal.lockPath, holder: signal.holder }
    : { lockPath: signal.lockPath };
  return `${WRITER_LOCK_BUSY_SIGNAL} ${JSON.stringify(payload)}`;
}

/** The valid holder fields, or undefined when none is left. */
function holderOf(fields: WriterLockMetadata): WriterLockMetadata | undefined {
  const holder: { -readonly [K in keyof WriterLockMetadata]: WriterLockMetadata[K] } = {};
  if (fields.pid !== undefined) holder.pid = fields.pid;
  if (fields.instanceId !== undefined) holder.instanceId = fields.instanceId;
  if (fields.appName !== undefined) holder.appName = fields.appName;
  if (fields.acquiredAt !== undefined) holder.acquiredAt = fields.acquiredAt;
  return Object.keys(holder).length > 0 ? holder : undefined;
}

/** The first signal line in `output`, which can hold several lines. */
export function findWriterLockBusySignal(output: string): WriterLockBusySignal | undefined {
  const prefix = `${WRITER_LOCK_BUSY_SIGNAL} `;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(prefix)) continue;
    let decoded: unknown;
    try {
      decoded = JSON.parse(line.slice(prefix.length));
    } catch {
      continue;
    }
    const parsed = BusySignalSchema.safeParse(decoded);
    if (!parsed.success) continue;
    const holder = parsed.data.holder ? holderOf(parsed.data.holder) : undefined;
    return holder ? { lockPath: parsed.data.lockPath, holder } : { lockPath: parsed.data.lockPath };
  }
  return undefined;
}

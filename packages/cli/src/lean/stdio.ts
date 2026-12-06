/**
 * Make stdout and stderr writes to a pipe synchronous.
 *
 * Node writes to a pipe asynchronously: what the 64 KiB pipe buffer cannot
 * take at once waits in the stream's queue. Commands end with
 * `process.exit`, which discards that queue, so `nodetool … --json | jq` got
 * the first 64 KiB of a larger report. Files and terminals are already
 * written synchronously on POSIX, so only pipe handles change.
 */
interface StdioStream extends NodeJS.WriteStream {
  /** Node's internal libuv wrapper. Pipe and TTY handles expose `setBlocking`. */
  _handle?: { setBlocking?: (blocking: boolean) => unknown } | null;
}

export function blockPipedStdio(streams: readonly StdioStream[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    stream._handle?.setBlocking?.(true);
  }
}

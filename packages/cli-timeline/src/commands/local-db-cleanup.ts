/**
 * Close the local database and release `writer.lock` before a command exits.
 * `process.exit()` skips Node's `beforeExit` hook, so every command action
 * that may have opened the local DB closes it explicitly before exiting.
 */
export async function closeLocalDbSafely(): Promise<void> {
  const { closeLocalDb } = await import("@nodetool-ai/cli-local/local-db");
  await closeLocalDb().catch(() => undefined);
}

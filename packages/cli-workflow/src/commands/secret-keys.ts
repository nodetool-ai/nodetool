/** A page of stored secrets and a cursor that is empty on the last page, as `Secret.listForUser` returns. */
type ListSecrets<T> = (userId: string, limit: number) => Promise<readonly [T[], string]>;

/**
 * Every secret a user stored, in key order. `Secret.listForUser` takes a limit
 * but no cursor, so the page is widened until the store reports nothing left.
 */
export async function listAllSecrets<T extends { key: string }>(
  list: ListSecrets<T>,
  userId: string
): Promise<T[]> {
  let limit = 100;
  let [items, next] = await list(userId, limit);
  while (next) {
    limit *= 10;
    [items, next] = await list(userId, limit);
  }
  return [...items].sort((a, b) => a.key.localeCompare(b.key));
}

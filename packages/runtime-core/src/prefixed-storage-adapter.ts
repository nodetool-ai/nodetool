import { normalizeStorageKey } from "@nodetool-ai/storage/storage-keys";
import {
  type StorageAdapter,
  type StorageListResult,
  type StorageStat,
  type StoreIfAbsentOptions
} from "@nodetool-ai/storage";

/**
 * A `StorageAdapter` that carves a key prefix out of another one.
 *
 * Cloud deployments keep one bucket. Giving each user a workspace inside it
 * means their keys have to be namespaced, and the namespacing has to be
 * invisible to whatever holds the adapter — a caller that stores `notes.md`
 * must read it back as `notes.md`, not as `workspaces/u1/notes.md`. Every key
 * going in gains the prefix and every key coming out loses it again.
 *
 * The prefix is applied to *keys*, never to URIs: a URI is opaque and already
 * carries the full key, so it passes through untouched.
 */
export class PrefixedStorageAdapter implements StorageAdapter {
  /** Normalized prefix with no trailing slash. */
  readonly prefix: string;

  constructor(
    private readonly inner: StorageAdapter,
    prefix: string
  ) {
    this.prefix = normalizeStorageKey(prefix);
  }

  private scope(key: string): string {
    return `${this.prefix}/${normalizeStorageKey(key)}`;
  }

  /** Strip the prefix from a key the inner adapter reported. */
  private unscope(key: string): string | null {
    const head = `${this.prefix}/`;
    return key.startsWith(head) ? key.slice(head.length) : null;
  }

  store(key: string, data: Uint8Array, contentType?: string): Promise<string> {
    return this.inner.store(this.scope(key), data, contentType);
  }

  /**
   * Exclusive create under the prefix. Null when the key is taken, and also
   * the inner adapter's own answer when it has no such operation.
   */
  storeIfAbsent(
    key: string,
    data: Uint8Array,
    contentType?: string,
    options?: StoreIfAbsentOptions
  ): Promise<string | null> {
    if (!this.inner.storeIfAbsent) {
      return Promise.reject(
        new Error("The storage behind this prefix has no exclusive create")
      );
    }
    return this.inner.storeIfAbsent(
      this.scope(key),
      data,
      contentType,
      options
    );
  }

  retrieve(uri: string): Promise<Uint8Array | null> {
    return this.inner.retrieve(uri);
  }

  copy(fromUri: string, toKey: string): Promise<string | null> {
    // A store with no copy of its own leaves the caller to read and write.
    return this.inner.copy
      ? this.inner.copy(fromUri, this.scope(toKey))
      : Promise.resolve(null);
  }

  retrieveRange(
    uri: string,
    range: { start: number; end: number }
  ): Promise<Uint8Array | null> {
    if (this.inner.retrieveRange) return this.inner.retrieveRange(uri, range);
    // A store with no ranged read gives the whole object, cut here.
    return this.inner.retrieve(uri).then((bytes) =>
      !bytes || range.start >= bytes.byteLength
        ? null
        : bytes.subarray(range.start, range.end + 1)
    );
  }

  exists(uri: string): Promise<boolean> {
    return this.inner.exists(uri);
  }

  uriForKey(key: string): string {
    return this.inner.uriForKey(this.scope(key));
  }

  async list(
    prefix: string,
    opts: { delimiter?: string } = {}
  ): Promise<StorageListResult> {
    // An empty prefix means "everything in the workspace", which is the
    // adapter's own prefix with a trailing slash so delimited S3 listings
    // enumerate children instead of collapsing the workspace prefix itself.
    const scoped =
      prefix === ""
        ? `${this.prefix}/`
        : prefix.endsWith("/")
          ? `${this.scope(prefix)}/`
          : this.scope(prefix);
    const result = await this.inner.list(scoped, opts);
    const head = `${this.prefix}/`;
    return {
      entries: result.entries.flatMap((entry) => {
        const key = this.unscope(entry.key);
        return key ? [{ ...entry, key }] : [];
      }),
      commonPrefixes: result.commonPrefixes.flatMap((p) =>
        p.startsWith(head) ? [p.slice(head.length)] : []
      )
    };
  }

  delete(uri: string): Promise<boolean> {
    return this.inner.delete(uri);
  }

  async stat(uri: string): Promise<StorageStat | null> {
    const st = await this.inner.stat(uri);
    if (!st) return null;
    const key = this.unscope(st.key);
    return key ? { ...st, key } : st;
  }

  localPath(uri: string): Promise<string | null> {
    return this.inner.localPath(uri);
  }
}

/**
 * URI-based asset storage interface used by the runtime.
 *
 * Storage backends (file, S3, Supabase, in-memory) implement this interface
 * and round-trip data through opaque URIs that callers hand back unchanged.
 */
export interface StorageAdapter {
  /** Store an asset and return a URI. */
  store(key: string, data: Uint8Array, contentType?: string): Promise<string>;

  /**
   * Store an object only when none exists under `key`. Returns its URI, or
   * null when the key was taken, in which case nothing is written and the
   * existing object is untouched.
   *
   * The check and the write are one step in the backend, so two writers
   * racing for one key, in this process or another, cannot both succeed and
   * neither replaces the other. `store` gives no such guarantee.
   *
   * Optional so a test double need not implement it. A caller that needs the
   * guarantee must treat its absence as "not supported", never fall back to
   * `store`.
   */
  storeIfAbsent?(
    key: string,
    data: Uint8Array,
    contentType?: string,
    options?: StoreIfAbsentOptions
  ): Promise<string | null>;

  /** Retrieve an asset by URI (as returned by store). */
  retrieve(uri: string): Promise<Uint8Array | null>;

  /**
   * Retrieve bytes `start` to `end` (inclusive) of an asset, or fewer when it
   * ends sooner. Null when the asset is missing or `start` is past its end.
   *
   * An object store answers with just those bytes, so a caller that needs a
   * file's first kilobytes, or one range of a video, reads that and not the
   * whole object. Optional: a caller falls back to `retrieve` without it.
   */
  retrieveRange?(
    uri: string,
    range: { start: number; end: number }
  ): Promise<Uint8Array | null>;

  /**
   * Copy the object at `fromUri` to `toKey` inside the store, replacing any
   * object there, and return its URI. The bytes never reach this process.
   *
   * Null when nothing was copied: the source is missing or belongs to
   * another store. A caller then falls back to `retrieve` and `store`, which
   * report a missing source in their own way. Optional: only the object
   * stores have it.
   */
  copy?(fromUri: string, toKey: string): Promise<string | null>;

  /** Check if an asset exists by URI. */
  exists(uri: string): Promise<boolean>;

  /** Return the URI that store() would produce for this key, without any I/O. */
  uriForKey(key: string): string;

  /**
   * List entries under a key prefix.
   *
   * When `delimiter` is supplied (FS-readdir style), direct children are
   * returned as `entries` and "subdirectory" prefixes (keys containing the
   * delimiter beyond the prefix) collapse into `commonPrefixes`. Without a
   * delimiter the listing is flat — all keys with the prefix are returned,
   * recursive subkeys included.
   *
   * `prefix` is a storage key (no scheme); the empty string lists from root.
   */
  list(
    prefix: string,
    opts?: { delimiter?: string }
  ): Promise<StorageListResult>;

  /**
   * Delete an entry by URI (as returned by store / uriForKey).
   * Returns `true` if an entry was deleted, `false` if it didn't exist.
   */
  delete(uri: string): Promise<boolean>;

  /**
   * Conditionally delete an entry only when its current bytes (and optional
   * modification timestamp) match the caller's expected snapshot.
   *
   * Returns `"deleted"` when removed, `"mismatch"` when another writer
   * replaced the object (leaving it intact), or `"missing"` when absent.
   * Optional so adapters without atomic conditional delete need not implement it.
   */
  deleteIfMatch?(
    uri: string,
    expected: { bytes: Uint8Array; modifiedAt?: number }
  ): Promise<"deleted" | "mismatch" | "missing">;

  /**
   * Stat an entry by URI. Returns null if it doesn't exist, and also when
   * the backend could not be asked.
   */
  stat(uri: string): Promise<StorageStat | null>;

  /**
   * Stat an entry by URI, telling a missing entry from a failed lookup.
   * Returns null only when the backend answered that nothing is stored under
   * the key. Throws when it could not answer, for example on a network or
   * permission error.
   *
   * A caller that deletes or skips data because an entry is absent needs
   * this, since `stat` answers both cases with null. Optional so a test
   * double need not implement it.
   */
  statStrict?(uri: string): Promise<StorageStat | null>;

  /**
   * The absolute path of a local file holding the entry's bytes, so a caller
   * such as libav can read it in place instead of loading it into memory.
   * Returns null when the entry is missing or the backend keeps no local file
   * (object stores and the in-memory store). The path is for reading only.
   */
  localPath(uri: string): Promise<string | null>;

  /**
   * Mint a short-lived target the *client* can upload to directly, so object
   * bytes never pass through the API process. The key is chosen by the
   * caller (the server), never by the browser, so a client can only ever
   * write where it was told to.
   *
   * Returns `null` on backends with no such concept — the local file store
   * and the in-memory store — which is the signal to fall back to a
   * server-side upload.
   */
  createUploadUrl?(
    key: string,
    opts?: UploadUrlOptions
  ): Promise<UploadTarget | null>;

  /**
   * Mint a short-lived HTTPS URL the *client* can GET the object from, so a
   * cloud object is readable without the bucket being public and without the
   * bytes passing through the API process.
   *
   * Returns `null` when the URI does not belong to this adapter, when the
   * backend has no such concept (the local file store and the in-memory
   * store), or when signing fails — every one of which is the signal to fall
   * back to another URL form.
   */
  createDownloadUrl?(
    uri: string,
    opts?: DownloadUrlOptions
  ): Promise<string | null>;
}

export interface StoreIfAbsentOptions {
  /**
   * A file name beside the key that belongs to the caller alone. A backend
   * that writes a file in steps writes the bytes under this name first and
   * gives them to the key in one step, so the key holds the whole object or
   * nothing, also when the process dies during the write. Whatever is under
   * the name when the call starts is what such a writer left, and is removed.
   * A backend whose exclusive create is already one step ignores it.
   */
  stagingName?: string;
}

export interface DownloadUrlOptions {
  /** Lifetime in seconds. Backends may clamp this to their own maximum. */
  expiresIn?: number;
}

export interface UploadUrlOptions {
  /** Sent as the object's Content-Type when the client uploads. */
  contentType?: string;
  /** Lifetime in seconds. Backends may clamp this to their own maximum. */
  expiresIn?: number;
}

/** A one-shot, key-scoped upload target handed to a client. */
export interface UploadTarget {
  /** Absolute URL the client sends the bytes to. */
  url: string;
  /** HTTP method the client must use. */
  method: "PUT" | "POST";
  /** Headers the client must send verbatim (e.g. Content-Type). */
  headers: Record<string, string>;
  /** Epoch milliseconds after which the target stops working. */
  expiresAt: number;
}

export interface StorageEntry {
  /** Storage key (relative to root, no scheme). */
  key: string;
  /** URI you can pass to retrieve / delete / stat. */
  uri: string;
  /** Byte size of the stored object. */
  size: number;
  /** Last-modified timestamp in ms since epoch. */
  modifiedAt: number;
  /** Content-type if the backend stores it; otherwise undefined. */
  contentType?: string;
}

export interface StorageListResult {
  /** Direct entries under the prefix. */
  entries: StorageEntry[];
  /**
   * "Subdirectory" prefixes when `delimiter` was supplied. Each entry is a
   * full key prefix ending with the delimiter (e.g. `reports/`). Empty when
   * `delimiter` was omitted.
   */
  commonPrefixes: string[];
}

export interface StorageStat {
  /** Storage key. */
  key: string;
  /** Byte size. */
  size: number;
  /** Last-modified timestamp in ms since epoch. */
  modifiedAt: number;
  /** Content-type if the backend stores it. */
  contentType?: string;
  /** The `Cache-Control` the backend serves the object with, if it stores one. */
  cacheControl?: string;
}

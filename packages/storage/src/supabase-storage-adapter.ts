import {
  createSupabaseStorageClient,
  hasDotSegment,
  type SupabaseObjectEntry,
  type SupabaseStorageApi,
  type SupabaseUploadOptions
} from "./supabase-rest.js";
import type {
  DownloadUrlOptions,
  StorageAdapter,
  StorageEntry,
  StorageListResult,
  StorageStat,
  UploadTarget,
  UploadUrlOptions
} from "./storage-adapter.js";
import { SIGNED_URL_TTL } from "@nodetool-ai/config";
import { compareStorageKeys, normalizeStorageKey } from "./storage-keys.js";
import {
  assertUploadWithinLimit,
  UploadTooLargeError
} from "./storage-limits.js";
import { objectCacheControl } from "./cache-control.js";

/** Supabase upload tokens last two hours and the sign call takes no TTL. */
const SUPABASE_UPLOAD_URL_TTL_MS = 2 * 60 * 60 * 1000;

/** Entries read per `list` call. Supabase returns no more than this. */
const LIST_PAGE_SIZE = 1000;

export interface SupabaseStorageAdapterOptions {
  url: string;
  apiKey: string;
  bucket: string;
  /** Optional pre-built client (used by tests). */
  client?: SupabaseStorageApi;
}

/**
 * Supabase Storage adapter using the in-house fetch-backed REST client
 * (see supabase-rest.ts).
 *
 * URI scheme: `supabase://<bucket>/<key>`. Use `getPublicUrl(uri)` to obtain a
 * client-facing HTTPS URL (the temp-url resolver in the websocket runner does
 * this for `temp_url` asset output mode).
 */
/** Storage answered a `HEAD` with an error other than not found. */
class StorageStatError extends Error {
  override name = "StorageStatError";
}

export class SupabaseStorageAdapter implements StorageAdapter {
  readonly bucket: string;
  readonly url: string;
  private readonly apiKey: string;
  private client: SupabaseStorageApi | null;

  constructor(opts: SupabaseStorageAdapterOptions) {
    if (!opts.url) throw new Error("Supabase URL is required");
    if (!opts.apiKey) throw new Error("Supabase API key is required");
    if (!opts.bucket) throw new Error("Supabase bucket is required");
    this.url = opts.url;
    this.apiKey = opts.apiKey;
    this.bucket = opts.bucket;
    this.client = opts.client ?? null;
  }

  private getClient(): SupabaseStorageApi {
    if (!this.client) {
      this.client = createSupabaseStorageClient(this.url, this.apiKey);
    }
    return this.client;
  }

  private parseUri(uri: string): { bucket: string; key: string } | null {
    if (!uri.startsWith("supabase://")) return null;
    const withoutScheme = uri.slice("supabase://".length);
    const slashIndex = withoutScheme.indexOf("/");
    if (slashIndex <= 0 || slashIndex === withoutScheme.length - 1) {
      return null;
    }
    const key = withoutScheme.slice(slashIndex + 1);
    // A dot segment would climb out of the key once `fetch` parses the URL.
    if (hasDotSegment(key)) return null;
    return { bucket: withoutScheme.slice(0, slashIndex), key };
  }

  async store(
    key: string,
    data: Uint8Array,
    contentType?: string
  ): Promise<string> {
    assertUploadWithinLimit(key, data.byteLength);
    const uploadOptions: SupabaseUploadOptions = {
      upsert: true,
      cacheControl: objectCacheControl()
    };
    if (contentType) {
      uploadOptions.contentType = contentType;
    }
    const { error } = await this.getClient()
      .storage.from(this.bucket)
      .upload(key, data, uploadOptions);
    if (error) {
      const message = `Supabase upload failed for "${key}": ${error.message}`;
      // The project's global file size limit answers 413 ("The object
      // exceeded the maximum allowed size") before any bucket limit applies.
      if (error.status === 413 || /maximum allowed size/i.test(error.message)) {
        throw new UploadTooLargeError(message, data.byteLength, null);
      }
      throw new Error(message);
    }
    return `supabase://${this.bucket}/${key}`;
  }

  /**
   * An upload without `x-upsert`. Storage refuses it with 409 ("The resource
   * already exists") when an object is under the key, and leaves that object
   * as it was.
   */
  async storeIfAbsent(
    key: string,
    data: Uint8Array,
    contentType?: string
  ): Promise<string | null> {
    assertUploadWithinLimit(key, data.byteLength);
    const uploadOptions: SupabaseUploadOptions = {
      upsert: false,
      cacheControl: objectCacheControl()
    };
    if (contentType) {
      uploadOptions.contentType = contentType;
    }
    const { error } = await this.getClient()
      .storage.from(this.bucket)
      .upload(key, data, uploadOptions);
    if (error) {
      if (error.status === 409 || /already exists/i.test(error.message)) {
        return null;
      }
      const message = `Supabase upload failed for "${key}": ${error.message}`;
      if (error.status === 413 || /maximum allowed size/i.test(error.message)) {
        throw new UploadTooLargeError(message, data.byteLength, null);
      }
      throw new Error(message);
    }
    return `supabase://${this.bucket}/${key}`;
  }

  uriForKey(key: string): string {
    return `supabase://${this.bucket}/${key}`;
  }

  async retrieve(uri: string): Promise<Uint8Array | null> {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    const { data, error } = await this.getClient()
      .storage.from(parsed.bucket)
      .download(parsed.key);
    if (error || !data) return null;
    const buf = await data.arrayBuffer();
    return new Uint8Array(buf);
  }

  async retrieveRange(
    uri: string,
    range: { start: number; end: number }
  ): Promise<Uint8Array | null> {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    const { data, error } = await this.getClient()
      .storage.from(parsed.bucket)
      .download(parsed.key, range);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  }

  async copy(fromUri: string, toKey: string): Promise<string | null> {
    const parsed = this.parseUri(fromUri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    const destination = normalizeStorageKey(toKey);
    const { error } = await this.getClient()
      .storage.from(parsed.bucket)
      .copy(parsed.key, destination);
    if (error) {
      // Storage answers a missing source with 404, or with 400 and the real
      // status in the body. The caller then reads and writes, which reports it.
      if (error.status === 404 || error.status === 400) return null;
      throw new Error(
        `Supabase copy failed for "${parsed.key}": ${error.message}`
      );
    }
    return `supabase://${this.bucket}/${destination}`;
  }

  async exists(uri: string): Promise<boolean> {
    // A HEAD of the exact key. The folder `list` search this used to run
    // scans a directory page and is far slower in a directory of many files.
    try {
      return (await this.statStrict(uri)) !== null;
    } catch (error) {
      // A lookup that failed says nothing, and reads as absent as before.
      if (error instanceof StorageStatError) return false;
      throw error;
    }
  }

  async delete(uri: string): Promise<boolean> {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return false;
    if (!(await this.exists(uri))) return false;
    const { error } = await this.getClient()
      .storage.from(parsed.bucket)
      .remove([parsed.key]);
    return !error;
  }

  async list(
    prefix: string,
    opts: { delimiter?: string } = {}
  ): Promise<StorageListResult> {
    const delimiter = opts.delimiter ?? null;
    // Supabase storage `list(path)` lists the immediate children of `path`
    // (a pseudo-directory). With a "/" delimiter that is the answer. Without
    // one the listing is flat, as the StorageAdapter contract requires, so
    // every pseudo-directory is listed in turn.
    // Normalize the (possibly caller-supplied) prefix the way the file and S3
    // adapters do. normalizeStorageKey rejects path-traversal keys and uses no
    // polynomial regex, avoiding the ReDoS that `prefix.replace(/\/+$/, "")`
    // suffered on long `/`-runs reachable from asset refs (CWE-1333). Invalid
    // keys yield an empty listing rather than escaping the bucket.
    let dir = "";
    if (prefix && prefix !== "/") {
      try {
        dir = normalizeStorageKey(prefix);
      } catch {
        return { entries: [], commonPrefixes: [] };
      }
    }
    // path.normalize can leave a single trailing slash (e.g. "a/"); strip it so
    // childKey construction below never produces "dir//name".
    if (dir.endsWith("/")) {
      dir = dir.slice(0, -1);
    }

    const entries: StorageEntry[] = [];
    const commonPrefixes: string[] = [];
    const directories = [dir];
    for (let next = directories.pop(); next !== undefined; next = directories.pop()) {
      for (const item of await this.listDirectory(next)) {
        const childKey = next ? `${next}/${item.name}` : item.name;
        // Supabase entries with `id == null` are pseudo-directories.
        if (item.id == null) {
          if (delimiter === "/") {
            commonPrefixes.push(`${childKey}/`);
          } else {
            directories.push(childKey);
          }
          continue;
        }
        const entry: StorageEntry = {
          key: childKey,
          uri: `supabase://${this.bucket}/${childKey}`,
          size: item.metadata?.size ?? 0,
          modifiedAt: item.updated_at
            ? new Date(item.updated_at).getTime()
            : Date.now()
        };
        if (item.metadata?.mimetype) {
          entry.contentType = item.metadata.mimetype;
        }
        entries.push(entry);
      }
    }
    return {
      entries: entries.sort((a, b) => compareStorageKeys(a.key, b.key)),
      commonPrefixes: commonPrefixes.sort()
    };
  }

  /**
   * Every child of one pseudo-directory. A listing that cannot be read
   * throws. Callers judge from it whether a directory holds another project's
   * folder, so an empty answer for a failed call would let the outer
   * workspace reach that folder. The call returns at most one page, so every
   * page is read: an entry past the first page, a `.nodetool` marker among
   * them, must not go unseen.
   */
  private async listDirectory(dir: string): Promise<SupabaseObjectEntry[]> {
    const data: SupabaseObjectEntry[] = [];
    for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
      const { data: page, error } = await this.getClient()
        .storage.from(this.bucket)
        .list(dir, { limit: LIST_PAGE_SIZE, offset });
      if (error || !page) {
        throw new Error(
          `Supabase list failed for "${dir}": ${error?.message ?? "no data"}`
        );
      }
      data.push(...page);
      if (page.length < LIST_PAGE_SIZE) return data;
    }
  }

  /**
   * Read the object's metadata with a `HEAD` of its exact key rather than a
   * `list` folder search, so the result does not depend on the list
   * endpoint's name filter or result limit.
   */
  async stat(uri: string): Promise<StorageStat | null> {
    try {
      return await this.statStrict(uri);
    } catch (error) {
      // An error Storage answered with reads as no object, as it always
      // has. A request that could not be sent still throws.
      if (error instanceof StorageStatError) return null;
      throw error;
    }
  }

  /**
   * As {@link stat}, but only an answer that the object is not found reads
   * as no object. Storage answers a missing key with 404, or with 400 and
   * the real status in a body that a `HEAD` does not carry. Any other
   * failure throws.
   */
  async statStrict(uri: string): Promise<StorageStat | null> {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    const { data, error } = await this.getClient()
      .storage.from(parsed.bucket)
      .info(parsed.key);
    if (error) {
      if (error.status === 404 || error.status === 400) return null;
      throw new StorageStatError(`Could not stat ${parsed.key}: ${error.message}`);
    }
    if (!data) return null;
    const stat: StorageStat = {
      key: parsed.key,
      size: data.size,
      modifiedAt: data.modifiedAt ?? Date.now()
    };
    if (data.contentType) {
      stat.contentType = data.contentType;
    }
    if (data.cacheControl) {
      stat.cacheControl = data.cacheControl;
    }
    return stat;
  }

  /** Objects live in the bucket, not on this host. */
  async localPath(_uri: string): Promise<string | null> {
    return null;
  }

  /**
   * One-shot Supabase upload token for `key`. The browser PUTs the bytes to
   * the returned URL, so they never transit this process. The token is bound
   * to this exact key server-side, so a client holding it cannot write
   * anywhere else — that is what lets the browser upload without ever seeing
   * the service-role key.
   */
  async createUploadUrl(
    key: string,
    opts: UploadUrlOptions = {}
  ): Promise<UploadTarget | null> {
    const normalized = normalizeStorageKey(key);
    const { data, error } = await this.getClient()
      .storage.from(this.bucket)
      .createSignedUploadUrl(normalized);
    if (error || !data) {
      throw new Error(
        `Supabase upload URL failed for key "${key}": ${error?.message ?? "no data"}`
      );
    }
    // The browser sends these with its PUT, and Supabase stores the
    // Cache-Control on the object as it does for a server upload.
    const headers: UploadTarget["headers"] = {
      "cache-control": objectCacheControl()
    };
    if (opts.contentType) headers["content-type"] = opts.contentType;
    return {
      url: data.signedUrl,
      method: "PUT",
      headers,
      // Supabase upload tokens are valid for two hours and the TTL is not
      // configurable on the sign call, so report that rather than echoing a
      // requested value we cannot enforce.
      expiresAt: Date.now() + SUPABASE_UPLOAD_URL_TTL_MS
    };
  }

  /**
   * Signed GET URL for `uri`, valid for `expiresIn` seconds (default
   * `SIGNED_URL_TTL`). Unlike `getPublicUrl` this works on a private bucket —
   * Supabase's `/object/public/…` route resolves only buckets marked public,
   * and answers `NoSuchBucket` for every private one.
   *
   * Returns `null` when the URI belongs to another adapter or the sign call
   * fails, so callers fall back rather than surfacing a URL that 404s.
   */
  async createDownloadUrl(
    uri: string,
    opts: DownloadUrlOptions = {}
  ): Promise<string | null> {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    const expiresIn = Math.min(opts.expiresIn ?? SIGNED_URL_TTL, SIGNED_URL_TTL);
    const { data, error } = await this.getClient()
      .storage.from(parsed.bucket)
      .createSignedUrl(parsed.key, expiresIn);
    if (error || !data) return null;
    return data.signedUrl;
  }

  /**
   * Convert an internal `supabase://bucket/key` URI to a public HTTPS URL.
   * Only usable when the bucket is public — prefer `createDownloadUrl`.
   * Returns `null` if the URI does not belong to this adapter.
   */
  getPublicUrl(uri: string): string | null {
    const parsed = this.parseUri(uri);
    if (!parsed || parsed.bucket !== this.bucket) return null;
    return this.getClient().storage.from(parsed.bucket).getPublicUrl(parsed.key)
      .data.publicUrl;
  }
}

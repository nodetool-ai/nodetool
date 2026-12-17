// Upload size guard (shared by all backends)
export {
  getMaxUploadBytes,
  getMaxLocalUploadBytes,
  assertUploadWithinLimit,
  UploadTooLargeError
} from "./storage-limits.js";

// URI-based asset storage (used by the runtime / websocket server)
export type {
  DownloadUrlOptions,
  StorageAdapter,
  StorageEntry,
  StorageListResult,
  StorageStat,
  StoreIfAbsentOptions,
  UploadTarget,
  UploadUrlOptions
} from "./storage-adapter.js";

// Storage key helpers (owner-prefixed asset layout + legacy fallback)
export {
  normalizeStorageKey,
  joinStorageKey,
  compareStorageKeys,
  assetObjectKey,
  assetKeyCandidates,
  assetKeyOwner
} from "./storage-keys.js";
export { InMemoryStorageAdapter } from "./memory-storage-adapter.js";
export { objectCacheControl } from "./cache-control.js";
export {
  FileStorageAdapter,
  setAssetFolderPathLookup,
  type ExternalPathLookup,
  type FileStorageAdapterOptions
} from "./file-storage-adapter.js";
export {
  S3StorageAdapter,
  ConditionalWriteUnsupportedError,
  type S3StorageAdapterOptions
} from "./s3-storage-adapter.js";
export {
  SupabaseStorageAdapter,
  type SupabaseStorageAdapterOptions
} from "./supabase-storage-adapter.js";
export {
  createSupabaseStorageClient,
  type SupabaseStorageApi,
  type SupabaseBucketApi,
  type SupabaseObjectEntry,
  type SupabaseSignedUrlEntry
} from "./supabase-rest.js";
export { createStorageAdapter, type StorageConfig } from "./factory.js";

// In-house SigV4 S3 client
export {
  S3Client,
  S3Error,
  type S3Api,
  type S3ClientOptions,
  type S3ObjectRef,
  type S3PutObjectInput,
  type S3PutObjectResult,
  type S3GetObjectResult,
  type S3HeadObjectResult,
  type S3CopyObjectInput,
  type S3ListObjectsV2Input,
  type S3ListObjectsV2Result,
  type S3ObjectSummary,
  type S3BucketSummary,
  type S3PresignGetObjectInput,
  type S3PresignPutObjectInput,
  type S3RetryOptions,
  type SigV4Credentials,
  createDefaultCredentialProvider,
  type CredentialProvider,
  type ResolvedCredentials
} from "./s3/index.js";

// URL builder
export { createAssetUrlBuilder, type AssetUrlBuilder } from "./url-builder.js";
export { retrieveByteRange } from "./byte-range.js";

// Caches
export { MemoryUriCache } from "./memory-uri-cache.js";
export { MemoryNodeCache } from "./memory-node-cache.js";

/**
 * Symlink-safe confined staging writers (`TS-17`) and confined project file
 * readers (`TS-18`) shared by `DaemonAssetBackend`, `DaemonTextDocuments`,
 * `WorkspaceAssetBackend`, `withAssetMediaHooks`, and `local-asset-upload`.
 */
import { constants, createReadStream, type WriteStream } from "node:fs";
import {
  lstat,
  open,
  realpath,
  type FileHandle
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { isRecord, isString } from "@nodetool-ai/protocol";
import {
  AssetForbiddenError,
  AssetNotFoundError,
  AssetValidationError
} from "./types.js";

const STRICT_HEX_32 = /^[0-9a-f]{32}$/;

function errnoCode(cause: unknown): string | undefined {
  return isRecord(cause) && isString(cause["code"]) ? cause["code"] : undefined;
}

/** Validate a caller-supplied stable asset creation ID as 32 lowercase hex characters. */
export function assertStrictAssetId(
  id: string,
  label = "assetId"
): void {
  if (!STRICT_HEX_32.test(id)) {
    throw new AssetValidationError(
      `${label} must be 32 lowercase hexadecimal characters`
    );
  }
}

async function assertSafeStagingParents(stagingPath: string): Promise<void> {
  if (!isAbsolute(stagingPath) || stagingPath.includes("\0")) {
    throw new AssetForbiddenError("Staging path must be an absolute path");
  }
  const stagingDir = dirname(stagingPath);
  const stagingDirInfo = await lstat(stagingDir).catch((error) => {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AssetNotFoundError("The staging directory is gone");
    }
    throw error;
  });
  if (stagingDirInfo.isSymbolicLink() || !stagingDirInfo.isDirectory()) {
    throw new AssetForbiddenError("Staging directory cannot be a symlink");
  }
  const parentDir = dirname(stagingDir);
  if (
    basename(stagingDir) === "staging" &&
    basename(parentDir) === ".nodetool"
  ) {
    const nodetoolInfo = await lstat(parentDir).catch((error) => {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw new AssetNotFoundError("The staging directory is gone");
      }
      throw error;
    });
    if (nodetoolInfo.isSymbolicLink() || !nodetoolInfo.isDirectory()) {
      throw new AssetForbiddenError(
        "Project .nodetool directory cannot be a symlink"
      );
    }
  }
}

/**
 * Open an already-created staging `.part` file for writing without following
 * symlinks, verifying regular-file type, single link count, and owner UID via
 * `fstat` before truncating.
 */
export async function openSafeStagingFileForWrite(
  stagingPath: string,
  expectedOwnerUid?: number
): Promise<FileHandle> {
  await assertSafeStagingParents(stagingPath);

  const noFollowFlag = constants.O_NOFOLLOW ?? 0;
  const openFlags = constants.O_WRONLY | noFollowFlag;

  let handle: FileHandle;
  try {
    handle = await open(stagingPath, openFlags);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ELOOP") {
      throw new AssetForbiddenError(
        "Refusing to write through a symlinked staging file"
      );
    }
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new AssetNotFoundError("The staging file is gone");
    }
    throw error;
  }

  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new AssetForbiddenError("Staging path is not a regular file");
    }
    if (fdStat.nlink > 1) {
      throw new AssetForbiddenError("Staging file cannot be hardlinked");
    }
    const currentUid = process.getuid?.();
    if (currentUid !== undefined) {
      const expectedUid = expectedOwnerUid ?? currentUid;
      if (fdStat.uid !== expectedUid) {
        throw new AssetForbiddenError("Staging file owner mismatch");
      }
    }
    // Re-check parent directories and verify the path still names the opened inode.
    await assertSafeStagingParents(stagingPath);
    const pathStat = await lstat(stagingPath);
    if (
      pathStat.isSymbolicLink() ||
      pathStat.dev !== fdStat.dev ||
      pathStat.ino !== fdStat.ino
    ) {
      throw new AssetForbiddenError(
        "Staging file changed during open verification"
      );
    }
    await handle.truncate(0);
    return handle;
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function nextChunkWithAbort(
  iterator: AsyncIterator<Uint8Array>,
  signal?: AbortSignal
): Promise<IteratorResult<Uint8Array>> {
  if (!signal) {
    return iterator.next();
  }
  signal.throwIfAborted();
  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([iterator.next(), abortPromise]);
  } catch (error) {
    await iterator.return?.().catch(() => undefined);
    throw error;
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

/** Write `bytes` safely into an existing staging file without following symlinks. */
export async function writeBytesToSafeStagingFile(
  stagingPath: string,
  bytes: Uint8Array
): Promise<void> {
  const handle = await openSafeStagingFileForWrite(stagingPath);
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await handle.write(
        bytes,
        offset,
        bytes.byteLength - offset
      );
      if (bytesWritten <= 0) {
        throw new Error("Short write to staging file");
      }
      offset += bytesWritten;
    }
  } finally {
    await handle.close();
  }
}

/** Stream `sourcePath` safely into an existing staging file without following symlinks. */
export async function copyFileToSafeStagingFile(
  sourcePath: string,
  stagingPath: string
): Promise<void> {
  const handle = await openSafeStagingFileForWrite(stagingPath);
  try {
    const reader = createReadStream(sourcePath, { highWaterMark: 1024 * 1024 });
    for await (const chunk of reader) {
      // SAFETY: a read stream opened without an encoding yields Buffers/Uint8Arrays.
      const bytes = chunk as Uint8Array;
      let offset = 0;
      while (offset < bytes.byteLength) {
        const { bytesWritten } = await handle.write(
          bytes,
          offset,
          bytes.byteLength - offset
        );
        if (bytesWritten <= 0) {
          throw new Error("Short write copying into staging file");
        }
        offset += bytesWritten;
      }
    }
  } finally {
    await handle.close();
  }
}

/** Stream `stream` safely into an existing staging file with abort support. */
export async function writeStreamToSafeStagingFile(
  stagingPath: string,
  stream: AsyncIterable<Uint8Array>,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  const iterator = stream[Symbol.asyncIterator]();
  const handle = await openSafeStagingFileForWrite(stagingPath);
  try {
    for (;;) {
      const step = await nextChunkWithAbort(iterator, signal);
      if (step.done) {
        break;
      }
      if (step.value.byteLength > 0) {
        let offset = 0;
        while (offset < step.value.byteLength) {
          const { bytesWritten } = await handle.write(
            step.value,
            offset,
            step.value.byteLength - offset
          );
          if (bytesWritten <= 0) {
            throw new Error("Short write streaming into staging file");
          }
          offset += bytesWritten;
        }
      }
    }
    signal?.throwIfAborted();
  } finally {
    await handle.close();
  }
}

/**
 * Open a Node `WriteStream` backed by an `O_NOFOLLOW` + `fstat`-verified
 * staging file descriptor (used by multipart `local-asset-upload.ts`).
 */
export async function openSafeStagingWriteStream(
  stagingPath: string
): Promise<WriteStream> {
  const handle = await openSafeStagingFileForWrite(stagingPath);
  try {
    return handle.createWriteStream({ autoClose: true });
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Read a regular file at `relSegments` beneath `projectRoot` without following
 * any symlink at either an intermediate directory or the leaf file (`TS-18`).
 *
 * Returns `null` when the file or an intermediate directory does not exist.
 * Throws `AssetForbiddenError` if any path component is a symlink, escapes
 * `projectRoot`, or the leaf is not a regular file.
 */
export async function readConfinedRegularFile(
  projectRoot: string,
  relSegments: readonly string[]
): Promise<Uint8Array | null> {
  if (relSegments.length === 0) {
    throw new AssetForbiddenError("Empty project file path");
  }
  const realRoot = await realpath(projectRoot).catch((error) => {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  });
  if (realRoot === null) {
    return null;
  }

  let cursor = realRoot;
  for (let i = 0; i < relSegments.length; i += 1) {
    const segment = relSegments[i];
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("\0")
    ) {
      throw new AssetForbiddenError("Invalid project file path segment");
    }
    cursor = join(cursor, segment);
    const info = await lstat(cursor).catch((error) => {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw error;
    });
    if (info === null) {
      return null;
    }
    if (info.isSymbolicLink()) {
      throw new AssetForbiddenError(
        "Refusing to read a symlinked path inside project folder"
      );
    }
    if (i < relSegments.length - 1) {
      if (!info.isDirectory()) {
        return null;
      }
    } else if (!info.isFile()) {
      throw new AssetForbiddenError(
        "Project document path is not a regular file"
      );
    }
  }

  const noFollowFlag = constants.O_NOFOLLOW ?? 0;
  let handle: FileHandle;
  try {
    handle = await open(cursor, constants.O_RDONLY | noFollowFlag);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    if (code === "ELOOP") {
      throw new AssetForbiddenError(
        "Refusing to read a symlinked path inside project folder"
      );
    }
    throw error;
  }

  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new AssetForbiddenError(
        "Project document path is not a regular file"
      );
    }
    const parentReal = await realpath(dirname(cursor));
    const expectedPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    if (parentReal !== realRoot && !parentReal.startsWith(expectedPrefix)) {
      throw new AssetForbiddenError("Project file escaped project root");
    }
    const leafCheck = await lstat(cursor);
    if (
      leafCheck.isSymbolicLink() ||
      leafCheck.dev !== fdStat.dev ||
      leafCheck.ino !== fdStat.ino
    ) {
      throw new AssetForbiddenError(
        "Project file changed during confined open verification"
      );
    }
    const buf = await handle.readFile();
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } finally {
    await handle.close();
  }
}

/**
 * Verify that `relativePath` under `rootDir` is a confined regular file with no
 * symlink component anywhere along the path (`TS-6`, `TS-18`). Throws
 * `AssetForbiddenError` on symlinks, non-regular files, or root escapes, and
 * returns `false` when the path does not exist.
 */
export async function assertConfinedRegularFile(
  rootDir: string,
  relativePath: string
): Promise<boolean> {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("\0")) {
    throw new AssetForbiddenError("Invalid project file path");
  }
  const relSegments = normalized.split("/");
  const realRoot = await realpath(rootDir).catch((error) => {
    if (errnoCode(error) === "ENOENT") {
      return null;
    }
    throw error;
  });
  if (!realRoot) {
    return false;
  }

  let cursor = realRoot;
  for (let i = 0; i < relSegments.length; i += 1) {
    const segment = relSegments[i];
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("\0")
    ) {
      throw new AssetForbiddenError("Invalid project file path segment");
    }
    cursor = join(cursor, segment);
    const info = await lstat(cursor).catch((error) => {
      const code = errnoCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw error;
    });
    if (info === null) {
      return false;
    }
    if (info.isSymbolicLink()) {
      throw new AssetForbiddenError(
        "Refusing to adopt a symlinked path inside project folder"
      );
    }
    if (i < relSegments.length - 1) {
      if (!info.isDirectory()) {
        return false;
      }
    } else if (!info.isFile()) {
      throw new AssetForbiddenError("Project path is not a regular file");
    }
  }

  const noFollowFlag = constants.O_NOFOLLOW ?? 0;
  let handle: FileHandle;
  try {
    handle = await open(cursor, constants.O_RDONLY | noFollowFlag);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    if (code === "ELOOP") {
      throw new AssetForbiddenError(
        "Refusing to adopt a symlinked path inside project folder"
      );
    }
    throw error;
  }

  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile()) {
      throw new AssetForbiddenError("Project path is not a regular file");
    }
    const parentReal = await realpath(dirname(cursor));
    const expectedPrefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
    if (parentReal !== realRoot && !parentReal.startsWith(expectedPrefix)) {
      throw new AssetForbiddenError("Project file escaped project root");
    }
    const leafCheck = await lstat(cursor);
    if (
      leafCheck.isSymbolicLink() ||
      leafCheck.dev !== fdStat.dev ||
      leafCheck.ino !== fdStat.ino
    ) {
      throw new AssetForbiddenError(
        "Project file changed during confined open verification"
      );
    }
    return true;
  } finally {
    await handle.close();
  }
}

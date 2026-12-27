/**
 * The daemon store on a Node host: the request function of a `DaemonClient`
 * and the file operations that write the daemon's staging files.
 */
import { copyFile, readdir, readFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import type { DaemonStoreFiles } from "./assets.js";
import { createDaemonStore, type DaemonStoreOptions } from "./store.js";
import { codeOf, type DaemonCall, type DaemonCallOptions } from "./wire.js";

/** The request method of a `DaemonClient` that the store needs. */
export interface DaemonClientLike {
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    options?: DaemonCallOptions
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
  /** Capabilities advertised by the connected daemon, when exposed by the client. */
  readonly capabilities?: ReadonlySet<string>;
  /** Client session's 32-hex writer instance id, when exposed by the client. */
  readonly instance?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The {@link DaemonCall} of a client: JSON in and out of the request and response payloads. */
export function daemonClientCall(client: DaemonClientLike): DaemonCall {
  return async (method, params = {}, payload, options) => {
    const bytes = payload === undefined ? undefined : encoder.encode(JSON.stringify(payload));
    const reply = await client.call(method, params, bytes, options);
    const body = reply.payload && reply.payload.byteLength > 0 ? JSON.parse(decoder.decode(reply.payload)) : null;
    return { result: reply.result, payload: body };
  };
}

/** The file operations of this process. */
export function nodeStoreFiles(): DaemonStoreFiles {
  return {
    copyFile: (source, target) => copyFile(source, target),
    async writeStream(target, stream, signal) {
      await pipeline(Readable.from(stream), createWriteStream(target), signal ? { signal } : {});
    },
    async readFile(path) {
      return new Uint8Array(await readFile(path));
    },
    async listDir(dirPath) {
      try {
        return await readdir(dirPath);
      } catch (error) {
        if (codeOf(error) === "ENOENT") return [];
        throw error;
      }
    }
  };
}

/**
 * The store port on the daemon `client` reaches, with this process's files.
 * `ownerId` is the daemon's owner, `LOCAL_USER_ID` for a local daemon.
 * Reads `client.capabilities` dynamically at call time unless explicit
 * `options.supports` or `options.capabilities` overrides are provided.
 *
 * OpenRaster `.sketch.ora` encoding lives in `@nodetool-ai/project-services`
 * (which depends on image/ZIP libraries outside the lean daemon-store graph);
 * hosts that want generic `rows.write` saves for folder-backed sketches supply
 * `options.sketchFile`, otherwise folder-backed sketches fall back cleanly to
 * `documents.save` while folderless sketches write over `rows.write`.
 */
export function daemonStoreOf(
  client: DaemonClientLike,
  ownerId: string,
  options: DaemonStoreOptions = {}
): ProcessingContextModelInterfaces {
  const hasExplicitCapabilities =
    options.supports !== undefined || options.capabilities !== undefined;
  const defaults: DaemonStoreOptions = { files: nodeStoreFiles() };
  if (client.instance) {
    defaults.writerInstance = client.instance;
  }
  if (!hasExplicitCapabilities) {
    defaults.supports = (capability: string) => client.capabilities?.has(capability) ?? false;
  }
  return createDaemonStore(daemonClientCall(client), ownerId, {
    ...defaults,
    ...options
  });
}

export { createAssetConnection, createNativeAssetService, type NativeAssetService } from "./native-assets.js";

/**
 * The daemon store on a Node host: the request function of a `DaemonClient`
 * and the file operations that write the daemon's staging files.
 */
import { copyFile, readFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime-core";

import type { DaemonStoreFiles } from "./assets.js";
import { createDaemonStore, type DaemonStoreOptions } from "./store.js";
import type { DaemonCall } from "./wire.js";

/** The request method of a `DaemonClient` that the store needs. */
export interface DaemonClientLike {
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array
  ): Promise<{ result: unknown; payload?: Uint8Array }>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The {@link DaemonCall} of a client: JSON in and out of the request and response payloads. */
export function daemonClientCall(client: DaemonClientLike): DaemonCall {
  return async (method, params = {}, payload) => {
    const bytes = payload === undefined ? undefined : encoder.encode(JSON.stringify(payload));
    const reply = await client.call(method, params, bytes);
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
    }
  };
}

/**
 * The store port on the daemon `client` reaches, with this process's files.
 * `ownerId` is the daemon's owner, `LOCAL_USER_ID` for a local daemon.
 */
export function daemonStoreOf(
  client: DaemonClientLike,
  ownerId: string,
  options: DaemonStoreOptions = {}
): ProcessingContextModelInterfaces {
  return createDaemonStore(daemonClientCall(client), ownerId, { files: nodeStoreFiles(), ...options });
}

import { DocumentValidationError } from "@nodetool-ai/document-client";
import {
  isFullResourceId,
  isRecord,
  isShortResourceId,
  sha256Hex,
  shortResourceId
} from "@nodetool-ai/protocol";
import type * as mutations from "./wasm.js";

export type MutationEngine = typeof mutations;

export interface HostContext {
  readonly userId: string;
  readonly projectId: string;
  now(): number;
  checkOpen(): void;
  checkWritable(): MutationEngine;
}

export function newId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/** Search short IDs only among the resources visible to this caller. */
export function findResource<T extends { readonly id: string }>(
  resources: ReadonlyMap<string, T>,
  id: string,
  visible: (item: T) => boolean = () => true
): T | undefined {
  const exact = resources.get(id);
  if (exact && visible(exact)) {
    return exact;
  }
  if (!isShortResourceId(id)) {
    return undefined;
  }
  let match: T | undefined;
  for (const item of resources.values()) {
    if (isFullResourceId(item.id) && shortResourceId(item.id) === id && visible(item)) {
      if (match) {
        throw new DocumentValidationError(`Ambiguous resource ID ${id}`);
      }
      match = item;
    }
  }
  return match;
}

/** Retry identity is independent of object key order. Preserve array order. */
export function fingerprint<T>(value: T): string {
  return sha256Hex(JSON.stringify(value, (_key, item) => {
    if (!isRecord(item) || Array.isArray(item)) {
      return item;
    }
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  }));
}

export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Saves in the same clock tick still need distinct compare-and-swap tokens. */
export function updatedAt(time: number, previous?: string): string {
  return new Date(previous ? Math.max(Date.parse(previous) + 1, time) : time).toISOString();
}

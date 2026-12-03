// The write instance stores no asset bytes and installs no FileStorageAdapter lookup.
export { InMemoryStorageAdapter } from "../host/storage.mjs";
export const setAssetFolderPathLookup = () => {};
export class FileStorageAdapter {
  constructor() {
    throw new Error("the documents write instance has no asset store");
  }
}

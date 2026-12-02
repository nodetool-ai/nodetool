// Required change 3: link, readlink and a writable exclusive FileHandle
// (writeFile, sync, utimes), which folder-lock-file.ts uses.
import * as base from "../../../guest/host/fs-promises.mjs";
export * from "../../../guest/host/fs-promises.mjs";

const errno = (text, path) => {
  const error = new Error(`${text}: ${path}`);
  error.code = text;
  return error;
};
const call = (fn, path) => {
  try {
    return fn();
  } catch (e) {
    throw errno(e.message, path);
  }
};
class WriteHandle {
  #fd;
  constructor(fd) {
    this.#fd = fd;
  }
  async writeFile(text) {
    globalThis.__spike.write(this.#fd, text);
  }
  async sync() {
    globalThis.__spike.fsync(this.#fd);
  }
  async utimes() {
    globalThis.__spike.touch(this.#fd);
  }
  async close() {
    globalThis.__spike.close(this.#fd);
  }
}
export async function open(path, flags = "r") {
  if (flags !== "wx") return base.open(path, flags);
  return new WriteHandle(call(() => globalThis.__spike.openExclusive(path), path));
}
export const link = async (from, to) => call(() => globalThis.__spike.link(from, to), to);
export const readlink = async (path) => call(() => globalThis.__spike.readlink(path), path);
export default { ...base.default, open, link, readlink };

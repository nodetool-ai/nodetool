// node:fs/promises for the write instance: the guest's files capability, and
// the exclusive create, link and readlink of the folder lock file.
import { promises } from "../../../host/fs.mjs";
export * from "../../../host/fs-promises.mjs";

const folders = () => globalThis.__host.folders;
const errnoOf = (error, path) => {
  const code = /^E[A-Z]+/.exec(String(error?.message))?.[0] ?? "EIO";
  return Object.assign(new Error(`${code}: ${path}`), { code, path });
};
const wrap = (fn, path) => {
  try {
    return fn();
  } catch (error) {
    throw errnoOf(error, path);
  }
};
class WriteHandle {
  #fd;
  constructor(fd) {
    this.#fd = fd;
  }
  async writeFile(data) {
    wrap(() => folders().write(this.#fd, typeof data === "string" ? data : new TextDecoder().decode(data)), "");
  }
  async sync() {
    wrap(() => folders().fsync(this.#fd), "");
  }
  async utimes() {
    wrap(() => folders().touch(this.#fd), "");
  }
  async close() {
    wrap(() => folders().close(this.#fd), "");
  }
}
export async function open(path, flags = "r") {
  if (flags !== "wx") return promises.open(path, flags);
  return new WriteHandle(wrap(() => folders().openExclusive(String(path)), path));
}
export const link = async (from, to) => wrap(() => folders().link(String(from), String(to)), to);
export const readlink = async (path) => wrap(() => folders().readlink(String(path)), path);
export default { ...promises, open, link, readlink };

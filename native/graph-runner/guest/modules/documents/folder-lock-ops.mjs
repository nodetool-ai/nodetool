// QuickJS FolderLockOps adapter backed by `globalThis.__host.folders`
// (src/host/folders.cpp). Replaces the `node:fs/promises` slice for
// cross-process folder locks (`openExclusive`, `link`, `readlink`, `rmdir`).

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

class GuestFolderLockHandle {
  #folders;
  #fd;

  constructor(folders, fd) {
    this.#folders = folders;
    this.#fd = fd;
  }

  async writeFile(data) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    wrap(() => this.#folders.write(this.#fd, text), "");
  }

  async sync() {
    wrap(() => this.#folders.fsync(this.#fd), "");
  }

  async utimes() {
    wrap(() => this.#folders.touch(this.#fd), "");
  }

  async close() {
    wrap(() => this.#folders.close(this.#fd), "");
  }
}

/**
 * Create a `FolderLockOps` implementation backed by `globalThis.__host.folders`
 * (and `globalThis.__host.files.rmdir` for legacy directory guards).
 */
export function createQuickJsFolderLockOps(getHost = () => globalThis.__host) {
  const folders = () => {
    const f = getHost()?.folders;
    if (!f) throw new Error("guest: the folders host capability is not installed");
    return f;
  };
  const files = () => getHost()?.files;

  return {
    async openExclusive(path) {
      const f = folders();
      const target = String(path);
      return new GuestFolderLockHandle(f, wrap(() => f.openExclusive(target), target));
    },
    async link(existingPath, newPath) {
      const to = String(newPath);
      wrap(() => folders().link(String(existingPath), to), to);
    },
    async readlink(path) {
      const target = String(path);
      return wrap(() => folders().readlink(target), target);
    },
    async rmdir(path) {
      const target = String(path);
      const f = files();
      if (!f) throw errnoOf(new Error("ENOSYS"), target);
      if (f.bound?.() && typeof f.rmdirAsync === "function") {
        try {
          await f.rmdirAsync(target);
        } catch (error) {
          throw errnoOf(error, target);
        }
        return;
      }
      wrap(() => f.rmdir(target), target);
    }
  };
}

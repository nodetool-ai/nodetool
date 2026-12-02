// Required change 7: the guest's LocalWorkspace writes in place. The contract
// of Workspace.write is a temporary file and a rename, which this adds.
import { LocalWorkspace } from "../../../guest/host/workspace.mjs";
import * as fs from "../../../guest/host/fs.mjs";

// Required change 9: LocalWorkspace.isNestedFolder looks for `.nodetool/`
// below the granted folder, and the files capability refuses every such path
// with EACCES. The check needs a host operation of its own.
class AtomicWorkspace extends LocalWorkspace {
  async isNestedFolder(path) {
    return path !== "" && globalThis.__spike.isDirectory(`${this.localDir}/${path}/.nodetool`);
  }
  async write(path, data) {
    const file = this.file(path);
    const slash = file.lastIndexOf("/");
    if (slash > this.localDir.length) await fs.promises.mkdir(file.slice(0, slash), { recursive: true });
    const temporary = `${file}.${globalThis.crypto.randomUUID()}.tmp`;
    await fs.promises.writeFile(temporary, typeof data === "string" ? new TextEncoder().encode(data) : data);
    await fs.promises.rename(temporary, file);
  }
}
export const makeWorkspace = (dir) => new AtomicWorkspace(dir);

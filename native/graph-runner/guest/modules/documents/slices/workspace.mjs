// A project folder as a Workspace: the guest's LocalWorkspace with the write
// contract of Workspace.write, a temporary file and a rename.
import { LocalWorkspace } from "../../../host/workspace.mjs";
import * as fs from "../../../host/fs.mjs";

class ProjectFolder extends LocalWorkspace {
  async isNestedFolder(path) {
    return path !== "" && globalThis.__host.folders.isDirectory(`${this.localDir}/${path}/.nodetool`);
  }
  async write(path, data) {
    const file = this.file(path);
    const slash = file.lastIndexOf("/");
    if (slash > this.localDir.length) await fs.promises.mkdir(file.slice(0, slash), { recursive: true });
    const temporary = `${file}.${globalThis.__host.folders.randomUUID()}.tmp`;
    await fs.promises.writeFile(temporary, typeof data === "string" ? new TextEncoder().encode(data) : data);
    await fs.promises.rename(temporary, file);
  }
}
export const makeWorkspace = (dir) => new ProjectFolder(dir);

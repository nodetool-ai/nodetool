// A service module entry for the build tests: one procedure, the path
// builtin through the module contract, and the slice table's `echo:slice`.
import { join } from "node:path";
import { greeting } from "echo:slice";

globalThis.__module = {
  manifest: () => "{}",
  echo: (text) => `${greeting} ${join("a", text)}`
};

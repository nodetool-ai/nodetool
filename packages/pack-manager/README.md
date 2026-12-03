# Pack manager

Canonical authorized npm pack installation, removal, repair and CLI feature loading.
Catalog metadata lives in `@nodetool-ai/pack-core` so execution processes do not
depend on the installer.

## Pack project

Global and local CLIs install packs into an npm project the installer owns,
never into the CLI's own directory:

```
<data dir>/packs/<core version>/
  current.json          names the active generation
  g-<time>-<random>/    package.json, package-lock.json, node_modules/
  .nodetool-packs.lock  serializes installers
```

`package.json` records the requested pack and runtime library ids under
`nodetool` and their exact catalog versions under `dependencies`. npm resolves
the rest, and the lockfile is the source of truth for the tree.

Every add, remove and repair builds a new generation: copy the active
lockfile, write the new `package.json`, run `npm install --package-lock-only`
and check the planned tree against the catalog pins before any tarball is
fetched, run `npm install` with scripts off, check the pins again on disk, run
allowlisted install scripts, and load the packs and native addons in a fresh
process. Only then does `current.json` move to the new generation, with one
atomic rename. A failure leaves the active generation untouched and keeps the
new one, marked by `.nodetool-install-failed`, for inspection. The next
successful install deletes it. The previous generation stays for running
servers. Older generations are deleted.

Each core version gets its own `<core version>/` directory, and another CLI
install may still use an older one, so upgrades do not delete them. A
successful install names the ones left behind, `packs doctor` reports their
size, and `nodetool packs prune` deletes them.

`src/packs/project.ts` owns this layout and `src/packs/installer.ts` the
transaction.

## Module resolution

A pack's own `node_modules` can hold copies of core packages such as
`@nodetool-ai/config`. Each core package must exist once per process, so
`src/packs/resolution.ts` registers a `module.registerHooks` resolve hook
(Node.js 22.15 or later) when the CLI loads its pack snapshot:

- An import from inside the pack project of an `@nodetool-ai/*` package that is
  not a catalog pack, or of a catalog shared-identity library, resolves from
  the CLI when the CLI has that package at the expected version: the core
  version, or the catalog pin. Otherwise the project's copy is used.
- The same applies to a project package whose install script npm skipped
  because no catalog pack allowlists it. Its native addon is unbuilt in the
  project, so the CLI's built copy (for example `better-sqlite3`) is used when
  its version matches the project's copy. The load check loads each native
  addon's binary from the copy this rule selects.
- A bare import from host code that the CLI's tree cannot satisfy resolves from
  the pack project, so core code reaches runtime libraries installed as packs.

Lookups never go above two boundaries: the pack project for its own modules,
and the CLI install for CLI copies. The CLI boundary is the CLI package in a
global install and the project that lists the CLI in a local one. A
`node_modules` folder in a parent directory, such as the home directory, is
never used. An import from the pack project that neither boundary satisfies
fails with `ERR_MODULE_NOT_FOUND` and names the ignored outside copy.
`packs doctor` lists such copies as `shadowing_package` warnings.

`require.resolve` bypasses hooks, so load checks use `resolvePackDependency`,
which applies the same rule. A failed load check prints the path and version
each shared dependency resolved to. `packs add --verbose` prints the same
report after a successful one.

A command feature installed in the pack project has no CLI among its
ancestors, yet it configures the pack host from its own entry, sometimes in a
child process (`nodetool server serve`). Activation records the CLI root in
`NODETOOL_PACKS_CLI_ROOT`, and the host uses that CLI when the entry lies inside
its pack project.

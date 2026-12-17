type ElectronProcess = typeof process & { readonly type?: string };

/**
 * @llamaindex/liteparse bundles a webpack pdf.js whose `isNodeJS` heuristic
 * resolves to false inside Electron utilityProcess (process.type ===
 * "utility"), causing it to take browser-only code paths that reference the
 * global `document` and throw `ReferenceError: document is not defined` on
 * parse(). Reporting process.type as "browser" — the value Electron's main
 * process uses — flips the heuristic back to Node mode so
 * NodeBinaryDataFactory / fs-based asset loading is selected. No-op outside
 * Electron.
 *
 * Both the server and the search-indexer child call it before any document
 * is parsed.
 */
export function reportElectronMainProcessType(): void {
  // Electron adds these two to the Node `process`; on plain Node both reads
  // come back undefined and the check below fails, as it should.
  const electronVersion = process.versions["electron"];
  // SAFETY: `type` is Electron's addition to the Node `process`, so it is
  // declared optional here and reads undefined everywhere else.
  const processType = (process as ElectronProcess).type;
  if (electronVersion && processType && processType !== "browser") {
    try {
      Object.defineProperty(process, "type", {
        value: "browser",
        writable: true,
        configurable: true
      });
    } catch {
      // Property is non-configurable in some Electron builds; ignore.
    }
  }
}

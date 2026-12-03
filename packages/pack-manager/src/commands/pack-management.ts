import type { Command } from "commander";
import { printCommandError } from "../command-errors.js";
import { printTable } from "./output.js";
import type { PackListRow } from "../packs/management.js";

export interface PackAddOptions { readonly yes?: boolean; readonly restore?: boolean; readonly for?: string; readonly verbose?: boolean }
export interface PackDoctorOptions { readonly installed?: boolean; readonly json?: boolean; readonly repair?: boolean; readonly pack?: string[] }
export interface PackCommandServices {
  list(): Promise<readonly PackListRow[]>;
  add(ids: readonly string[], options: PackAddOptions): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  doctor(options: PackDoctorOptions): Promise<{ readonly healthy: boolean; readonly [key: string]: unknown }>;
  why(target: string): Promise<Record<string, unknown>>;
  /** Delete pack projects that other core versions left in the packs home. */
  prune(): Promise<{ readonly removed: readonly { readonly coreVersion: string; readonly path: string; readonly bytes: number }[] }>;
}

/** Register the command shape without reading the installed tree or constructing an installer. */
export function registerPackManagementCommands(packs: Command, loadServices: () => Promise<PackCommandServices>): void {
  packs.command("list").description("List available and installed node packs and runtime libraries")
    .option("--json", "Print the installed catalog report as JSON")
    .action(async (options: { json?: boolean }) => {
      try {
        const rows = await (await loadServices()).list();
        if (options.json) { console.log(JSON.stringify(rows, null, 2)); }
        else { printTable(rows.map(row => ({ id: row.id, kind: row.kind, installed: row.installed, version: row.version,
          bytes: row.installBytes, nodes: row.nodeCount, required_by: row.requiredBy.join(", ") }))); }
      } catch (error) { process.exitCode = printCommandError(error, options.json); }
    });
  packs.command("add [ids...]").alias("install").description("Install node packs or runtime libraries and their requirements")
    .option("--yes", "Confirm the install without prompting")
    .option("--restore", "Restore the desired set recorded for this install root")
    .option("--for <workflow|file>", "Install every pack needed by a saved workflow or an explicitly named local workflow file")
    .option("--verbose", "Print where each pack's shared dependencies resolved")
    .action(async (ids: string[], options: PackAddOptions) => {
      try {
        const selections = Number(ids.length > 0) + Number(Boolean(options.restore)) + Number(Boolean(options.for));
        if (selections !== 1) { throw new Error("Choose pack ids, --restore, or --for <workflow|file>"); }
        await (await loadServices()).add(ids, options);
      } catch (error) { process.exitCode = printCommandError(error); }
    });
  packs.command("remove <ids...>").alias("uninstall").description("Remove node packs while retaining requirements of installed packs")
    .action(async (ids: string[]) => {
      try { await (await loadServices()).remove(ids); }
      catch (error) { process.exitCode = printCommandError(error); }
    });
  packs.command("doctor").description("Check the install mode, versions, integrity, shared copies and registration")
    .option("--json", "Print the diagnostic report as JSON")
    .option("--installed", "Register installed packs in a fresh child process")
    .option("--pack <ids...>", "Limit registration checks to these pack ids")
    .option("--repair", "Verify and repair a dirty pack installation")
    .action(async (options: PackDoctorOptions) => {
      try {
        const report = await (await loadServices()).doctor(options);
        console.log(JSON.stringify(report, null, 2));
        if (!report.healthy) { process.exitCode = 1; }
      } catch (error) { process.exitCode = printCommandError(error, options.json); }
    });
  packs.command("prune").description("Delete pack projects left by other core versions of the CLI")
    .option("--json", "Print the removed projects as JSON")
    .action(async (options: { json?: boolean }) => {
      try {
        const { removed } = await (await loadServices()).prune();
        if (options.json) { console.log(JSON.stringify(removed, null, 2)); }
        else if (!removed.length) { console.log("No pack projects of other core versions."); }
        else {
          for (const entry of removed) { console.log(`Removed ${entry.coreVersion}: ${entry.path} (${Math.round(entry.bytes / 1_000_000)} MB)`); }
        }
      } catch (error) { process.exitCode = printCommandError(error, options.json); }
    });
  packs.command("why <node_type|id>").description("Explain a node owner, pack requirements or runtime library")
    .action(async (target: string) => {
      try { console.log(JSON.stringify(await (await loadServices()).why(target), null, 2)); }
      catch (error) { process.exitCode = printCommandError(error); }
    });
}

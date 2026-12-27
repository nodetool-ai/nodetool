/**
 * `nodetool apps` — application (mini app) bundles from the local database.
 *
 * An ApplicationBundle is one JSON file carrying an app together with the full
 * graph of every workflow its operations bind, so an app ships as a single
 * artifact. Inside the file an operation's `workflowId` is a bundle-local key;
 * importing creates the workflows and rewrites the keys to the new ids.
 *
 * These commands talk to the local DB directly, like `workflows export-bundle`
 * — no running server. The bundle logic itself is pure and lives in
 * `@nodetool-ai/app-runtime`; only the row writing is here.
 */

import type { Command } from "commander";
import {
  applyBundle,
  bundleFromApplication,
  operationTarget,
  parseApplicationBundle,
  pinScriptVersions,
  serializeApplicationBundle,
  type ApplicationBundle,
  type ApplicationDocument,
  type BundleWorkflowSource,
  type BundleJsScriptSource
} from "@nodetool-ai/app-runtime";
import {
  Application,
  ApplicationDeployment,
  JsScript,
  JsScriptVersion,
  Project,
  Workflow,
  listApplicationVersions,
  publishApplication,
  releaseApplicationVersion,
  createStableUuid,
  createTimeOrderedUuid,
  releasedApplicationRelease,
  createJsScriptResolver,
  type ApplicationVersionResponse
} from "@nodetool-ai/models";
import { checkoutPackageAssetsDir } from "@nodetool-ai/cli-common/package-assets";

import { asJson, printTable } from "@nodetool-ai/pack-manager/commands/output";
import {
  setupLocalDb,
  closeLocalDb,
  LOCAL_USER_ID
} from "@nodetool-ai/cli-local/local-db";
import { readMissingPackageMedia } from "@nodetool-ai/config";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/**
 * Run a DB-backed action and close SQLite / release `writer.lock` before
 * returning or propagating an error (so `fail()` never exits with an open DB).
 * Calls `setupLocalDb()` before entering `try/finally` so a failed lock
 * acquisition never closes an incumbent in-process DB connection.
 */
async function withLocalDb<T>(fn: () => Promise<T>): Promise<T> {
  await setupLocalDb();
  try {
    return await fn();
  } finally {
    await closeLocalDb().catch(() => undefined);
  }
}

async function loadApp(id: string): Promise<Application> {
  const app = await Application.getForUser<Application>(LOCAL_USER_ID, id);
  if (!app) {
    throw new Error(`Application not found: ${id}`);
  }
  return app;
}

/**
 * Strip workflow version pins carried from the exporting install. An import
 * writes no workflow version rows, so those numbers name nothing here.
 */
function unpinWorkflowVersions(
  document: ApplicationDocument
): ApplicationDocument {
  return {
    ...document,
    operations: document.operations.map((operation) => {
      const { workflowVersion: _workflowVersion, ...unpinned } = operation;
      if (unpinned.target?.kind !== "workflow") {
        return unpinned;
      }
      const { workflowVersion: _targetVersion, ...target } = unpinned.target;
      return { ...unpinned, target };
    })
  };
}

/**
 * Resolve `--project` (full id or exact 12-character prefix) within
 * `LOCAL_USER_ID`'s scope before writing any workflows, scripts, or app rows.
 */
async function resolveImportProjectId(projectRef?: string): Promise<string> {
  if (!projectRef || projectRef === "default") {
    return "default";
  }
  const project = await Project.findOwned(LOCAL_USER_ID, projectRef);
  if (!project) {
    throw new Error(`Project not found: ${projectRef}`);
  }
  return project.id;
}

/** One published version as the commands print it. */
function versionRow(version: ApplicationVersionResponse) {
  return {
    version: version.version,
    released: version.released,
    operations: version.document.operations.length,
    created_at: version.createdAt
  };
}

/**
 * A live public link serves the release to visitors, and the server checks a
 * release before it replaces the one a link serves. That check needs the
 * server's runtime, so the local commands leave such an app to the editor.
 */
async function refuseLiveLink(applicationId: string): Promise<void> {
  if (await ApplicationDeployment.findLive(applicationId)) {
    throw new Error(
      `Application ${applicationId} has a live public link. Publish it from ` +
        "the editor, which checks the release before visitors get it."
    );
  }
}

/** Keep a bundle's default filename from escaping the working directory. */
function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "") || "app";
}

/**
 * Bundle an app with the graph of every workflow its operations bind: the
 * draft and the current graphs, or the released snapshot and the graphs it
 * pinned.
 */
async function collectAppBundle(
  app: Application,
  released: boolean
): Promise<ApplicationBundle> {
  const release = released
    ? await releasedApplicationRelease(app.id, app.user_id)
    : null;
  if (released && !release) {
    throw new Error(`Application ${app.id} has no released version`);
  }
  const document = release ? release.document : app.toDocument();
  const pinned = new Map(
    (release?.workflows ?? []).map((entry) => [entry.workflowId, entry])
  );

  const sources: BundleWorkflowSource[] = [];
  const scripts: BundleJsScriptSource[] = [];
  const seenScripts = new Set<string>();
  const seen = new Set<string>();
  for (const operation of document.operations) {
    const target = operationTarget(operation);
    if (target.kind === "script") {
      if (seenScripts.has(target.scriptId)) continue;
      seenScripts.add(target.scriptId);
      const script = await createJsScriptResolver().resolve({ id: target.scriptId, version: target.scriptVersion }, LOCAL_USER_ID);
      if (script) scripts.push({ scriptId: target.scriptId, name: script.name, document: script.document, sourceId: target.scriptId, version: target.scriptVersion });
      continue;
    }
    if (seen.has(operation.workflowId)) continue;
    seen.add(operation.workflowId);
    const pin = pinned.get(operation.workflowId);
    const workflow = await Workflow.find(
      LOCAL_USER_ID,
      operation.workflowId
    );
    const graph = pin?.graph ?? workflow?.getGraph();
    if (!graph) {
      console.error(
        `  warning: operation '${operation.id}' binds missing workflow ` +
          `${operation.workflowId} (left unresolved in the bundle)`
      );
      continue;
    }
    sources.push({
      workflowId: operation.workflowId,
      name: workflow?.name ?? operation.name,
      description: workflow?.description ?? "",
      graph,
      version: pin?.version ?? null,
      graphHash: pin?.graphHash ?? null
    });
  }

  return bundleFromApplication(
    { name: app.name, description: app.description, document },
    sources,
    scripts
  );
}

/**
 * Where `package://<package>/<path>` sample files live: the configured
 * directory, then `nodetool/assets` of the installed base-nodes package.
 */
async function packageAssetRoots(): Promise<string[]> {
  const roots: string[] = [];
  const configured = process.env["NODETOOL_PACKAGE_ASSETS_DIR"];
  if (configured) roots.push(configured);
  const packageAssets = checkoutPackageAssetsDir();
  if (packageAssets) {
    roots.push(packageAssets);
  }
  return roots;
}

export function registerAppsCommands(program: Command): void {
  const apps = program
    .command("apps")
    .description("Mini app (application) management");

  apps
    .command("list")
    .description("List applications in the local database")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        await withLocalDb(async () => {
          const rows = (await Application.listByUser(LOCAL_USER_ID)).map((a) => ({
            id: a.id,
            name: a.name,
            operations: a.toDocument().operations.length,
            updated_at: a.updated_at
          }));
          if (opts.json) {
            asJson(rows);
            return;
          }
          printTable(rows, ["id", "name", "operations", "updated_at"]);
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    });

  // Publishing is withheld from agents (`applications.publish` and
  // `applications.release` in websocket `sandbox-coverage.ts`), so no
  // capability backs these three commands.
  apps
    .command("publish <application_id>")
    .description(
      "Publish the app's current draft as a new released version. Each " +
        "workflow it binds is pinned to a version written now."
    )
    .option("--json", "Output as JSON")
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        await withLocalDb(async () => {
          const app = await loadApp(id);
          await refuseLiveLink(app.id);
          const release = await publishApplication(app);
          const row = versionRow(release);
          if (opts.json) {
            asJson(row);
            return;
          }
          console.log(`Published ${app.name} as version ${release.version}.`);
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    });

  apps
    .command("versions <application_id>")
    .description("List the app's published versions, newest first")
    .option("--json", "Output as JSON")
    .action(async (id: string, opts: { json?: boolean }) => {
      try {
        await withLocalDb(async () => {
          const app = await loadApp(id);
          const rows = (
            await listApplicationVersions(app.id, undefined, app.user_id)
          ).map(versionRow);
          if (opts.json) {
            asJson(rows);
            return;
          }
          printTable(rows, ["version", "released", "operations", "created_at"]);
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    });

  apps
    .command("release <application_id> <version>")
    .description(
      "Serve an earlier published version again (rollback), or a newer one"
    )
    .option("--json", "Output as JSON")
    .action(async (id: string, version: string, opts: { json?: boolean }) => {
      try {
        const number = Number(version);
        if (!/^\d+$/.test(version) || !Number.isSafeInteger(number) || number < 1) {
          throw new Error(`version must be a positive integer, got '${version}'`);
        }
        await withLocalDb(async () => {
          const app = await loadApp(id);
          await refuseLiveLink(app.id);
          const released = await releaseApplicationVersion(
            app.id,
            number,
            app.user_id
          );
          if (!released) {
            throw new Error(`Application ${app.id} has no version ${number}`);
          }
          if (opts.json) {
            asJson(versionRow(released));
            return;
          }
          console.log(`${app.name} now serves version ${released.version}.`);
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    });

  apps
    .command("export-bundle <application_id>")
    .description(
      "Export an application as a portable bundle: the app document plus the " +
        "full graph of every workflow it binds, in a single JSON file"
    )
    .option("-o, --output <file>", "Output path (default: <name>.app.json)")
    .option(
      "--released",
      "Export the released snapshot and the graphs it pinned, not the draft"
    )
    .action(async (id: string, opts: { output?: string; released?: boolean }) => {
      try {
        const { writeFile } = await import("node:fs/promises");
        const { app, bundle } = await withLocalDb(async () => {
          const loaded = await loadApp(id);
          return {
            app: loaded,
            bundle: await collectAppBundle(loaded, opts.released === true)
          };
        });
        const outPath =
          opts.output ?? `${safeFileName(app.name)}.app.json`;
        await writeFile(outPath, serializeApplicationBundle(bundle), "utf8");
        console.error(
          `  bundled ${bundle.workflows.length} workflow(s) with app '${app.name}'`
        );
        console.log(outPath);
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    });

  apps
    .command("export-project <application_id_or_bundle_file>")
    .description(
      "Export an application as a standalone JavaScript project: a Vite UI " +
        "and a local Node server that runs its workflows, with no NodeTool " +
        "server. Takes an application id or an exported .app.json bundle"
    )
    .option("-o, --output <dir>", "Output folder (default: ./<app-name>)")
    .option(
      "--released",
      "Export the released snapshot and the graphs it pinned, not the draft"
    )
    .option("--force", "Write into an output folder that is not empty")
    .action(
      async (
        source: string,
        opts: { output?: string; released?: boolean; force?: boolean }
      ) => {
        try {
          const { mkdir, readFile, readdir, writeFile } = await import(
            "node:fs/promises"
          );
          const { existsSync } = await import("node:fs");
          const { dirname, join, relative, resolve } = await import("node:path");
          const {
            buildStandaloneProject,
            packageAssetUris,
            readPackageAssets,
            requiredSecretNames
          } = await import("@nodetool-ai/app-export");
          const { getProviderSecretKey, listRegisteredProviderIds } =
            await import("@nodetool-ai/runtime");
          const { buildFullRegistry } = await import("@nodetool-ai/cli-execution/node-registry");

          let bundle: ApplicationBundle | null;
          if (existsSync(source)) {
            bundle = parseApplicationBundle(
              JSON.parse(await readFile(source, "utf8"))
            );
            if (!bundle) {
              throw new Error(`Not a valid application bundle: ${source}`);
            }
          } else {
            bundle = await withLocalDb(async () =>
              collectAppBundle(await loadApp(source), opts.released === true)
            );
          }

          const secrets = requiredSecretNames(
            bundle,
            await buildFullRegistry(),
            getProviderSecretKey
          );
          const providerSecrets = listRegisteredProviderIds()
            .map(getProviderSecretKey)
            .filter((key): key is string => Boolean(key));
          const assetUris = packageAssetUris(bundle);
          const roots = await packageAssetRoots();
          const localAssets = readPackageAssets(assetUris, roots);
          const packageAssets = [
            ...localAssets,
            ...(await readMissingPackageMedia(
              assetUris,
              new Set(localAssets.map((file) => file.uri)),
              roots
            ))
          ];
          const project = buildStandaloneProject(bundle, {
            secrets,
            providerSecrets,
            packageAssets
          });
          const outDir = resolve(opts.output ?? project.name);
          if (
            existsSync(outDir) &&
            (await readdir(outDir)).length > 0 &&
            !opts.force
          ) {
            throw new Error(
              `${outDir} is not empty (pass --force to write into it)`
            );
          }
          for (const file of project.files) {
            const target = join(outDir, file.path);
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, file.content);
          }

          for (const warning of project.warnings) {
            console.error(`  warning: ${warning}`);
          }
          const shown = relative(process.cwd(), outDir) || ".";
          console.error(
            `  wrote ${project.files.length} files with ` +
              `${bundle.workflows.length} workflow(s) of '${bundle.name}'\n` +
              `  next: cd ${shown} && npm install && cp .env.example .env && npm run dev`
          );
          console.log(outDir);
        } catch (e) {
          fail(e instanceof Error ? e.message : String(e));
        }
      }
    );

  apps
    .command("import-bundle <bundle_file>")
    .description(
      "Import an application bundle into the local library: create its " +
        "workflows and the app, with operations rewired to the new ids"
    )
    .option("--json", "Output the created application as JSON")
    .option("--project <id>", "Project to create the app in", "default")
    .action(
      async (
        bundleFile: string,
        opts: { json?: boolean; project?: string }
      ) => {
        try {
          const { readFile } = await import("node:fs/promises");

          const bundle = parseApplicationBundle(
            JSON.parse(await readFile(bundleFile, "utf8"))
          );
          if (!bundle) {
            throw new Error(`Not a valid application bundle: ${bundleFile}`);
          }

          await withLocalDb(async () => {
            // Resolve and validate `--project` before creating any workflows or
            // scripts so a short, missing, or foreign project id never leaks rows.
            const projectId = await resolveImportProjectId(opts.project);

            // A workflow or script carrying a `sourceId` gets a row id derived
            // from it, so importing two bundles that ship the same template
            // reuses the row instead of duplicating it. Without a `sourceId`
            // every import creates fresh rows.
            const result = applyBundle(bundle, {
              newWorkflowId: (workflow) =>
                workflow.sourceId
                  ? createStableUuid(LOCAL_USER_ID, workflow.sourceId)
                  : createTimeOrderedUuid(),
              newScriptId: (script) =>
                script.sourceId
                  ? createStableUuid(LOCAL_USER_ID, script.sourceId)
                  : createTimeOrderedUuid()
            });

            // Workflows and scripts first, so the app never references a row
            // that does not exist yet.
            let reused = 0;
            for (const workflow of result.workflows) {
              if (
                workflow.sourceId &&
                (await Workflow.find(LOCAL_USER_ID, workflow.id))
              ) {
                reused += 1;
                continue;
              }
              await Workflow.create<Workflow>({
                id: workflow.id,
                user_id: LOCAL_USER_ID,
                project_id: projectId,
                name: workflow.name,
                description: workflow.description ?? "",
                access: "private",
                graph: workflow.graph
              });
            }

            // A script row has its own version numbering, so the number the
            // export pinned means nothing here: every carried script is
            // snapshotted and operations are re-pinned to the created version.
            const scriptVersions = new Map<string, number>();
            for (const script of result.scripts) {
              const existing = script.sourceId
                ? await JsScript.getForUser<JsScript>(LOCAL_USER_ID, script.id)
                : null;
              const row =
                existing ??
                (await JsScript.create<JsScript>({
                  id: script.id,
                  user_id: LOCAL_USER_ID,
                  project_id: projectId,
                  name: script.name,
                  document: JSON.stringify(script.document)
                }));
              const version = await JsScriptVersion.snapshot(
                {
                  id: row.id,
                  user_id: row.user_id,
                  document: JSON.stringify(script.document)
                },
                {
                  saveType: "manual",
                  name: `Imported with ${result.app.name}`
                }
              );
              scriptVersions.set(script.id, version.version);
            }

            const importedDocument = unpinWorkflowVersions(result.app.document);
            const document =
              scriptVersions.size > 0
                ? pinScriptVersions(importedDocument, scriptVersions)
                : importedDocument;

            const app = await Application.create<Application>({
              user_id: LOCAL_USER_ID,
              project_id: projectId,
              name: result.app.name,
              description: result.app.description,
              document: JSON.stringify(document)
            });

            const scriptSummary =
              result.scripts.length > 0
                ? ` and ${result.scripts.length} script(s)`
                : "";
            console.error(
              `  imported app '${app.name}' with ${result.workflows.length} workflow(s)${scriptSummary}` +
                (reused > 0 ? ` (${reused} already present, reused)` : "")
            );
            if (opts.json) {
              asJson({
                id: app.id,
                name: app.name,
                workflows: result.workflows.map((w) => ({
                  id: w.id,
                  name: w.name
                })),
                scripts: result.scripts.map((s) => ({
                  id: s.id,
                  name: s.name,
                  version: scriptVersions.get(s.id) ?? null
                }))
              });
            } else {
              console.log(app.id);
            }
          });
        } catch (e) {
          fail(e instanceof Error ? e.message : String(e));
        }
      }
    );
}

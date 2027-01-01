import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface StagedPlugin {
	readonly dir: string;
	cleanup(): Promise<void>;
}

/** Give the production facet builder its own installed plugin without a second copy of the Pi host. */
export async function stagePlugin(root = join(import.meta.dirname, "..")): Promise<StagedPlugin> {
	const dir = await mkdtemp(join(tmpdir(), "nodetool-connect-"));
	const cleanup = () => rm(dir, { recursive: true, force: true });
	try {
		for (const name of await readdir(root)) {
			if (name.startsWith(".") || ["node_modules", "test", "package-lock.json"].includes(name)) {
				continue;
			}
			await cp(join(root, name), join(dir, name), { recursive: true });
		}
		const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
			dependencies?: Record<string, string>;
		};
		for (const pkg of Object.keys(manifest.dependencies ?? {})) {
			if (!pkg.startsWith("@nodetool-ai/")) {
				continue;
			}
			const dependency = join("node_modules", ...pkg.split("/"));
			await cp(join(root, dependency), join(dir, dependency), { recursive: true, dereference: true });
		}
		return { dir, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

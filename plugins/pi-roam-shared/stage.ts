import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

export interface StagedPlugin {
	readonly dir: string;
	cleanup(): Promise<void>;
}

/** Run the same offline stage as an installation so tests cannot resolve a workspace or a second Pi SDK. */
export async function stageEditor(root: string): Promise<StagedPlugin> {
	const editor = basename(root).replace(/^pi-roam-/, "");
	const temp = await mkdtemp(join(tmpdir(), `nodetool-${editor}-`));
	const dir = join(temp, `nodetool-${editor}`);
	const cleanup = () => rm(temp, { recursive: true, force: true });
	try {
		const setup = join(root, "../../scripts/setup-pi-roam.mjs");
		await promisify(execFile)(process.execPath, [setup, "--plugin", editor, "--stage", dir], {
			cwd: root,
			env: { ...process.env, npm_config_cache: join(temp, "npm-cache"), npm_config_offline: "true" },
		});
		return { dir, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

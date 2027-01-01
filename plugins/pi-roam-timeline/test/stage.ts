import { join } from "node:path";
import { type StagedPlugin, stageEditor } from "../../pi-roam-shared/stage.ts";

export type { StagedPlugin };

export function stagePlugin(): Promise<StagedPlugin> {
	return stageEditor(join(import.meta.dirname, ".."));
}

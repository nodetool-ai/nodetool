import type {
	ConnectCostEstimate,
	ConnectGeneratorMode,
	ConnectModelInfo,
	ConnectRun,
	ConnectStatus,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import type {
	Change,
	Draw,
	GenerateLayerInput,
	GenerateLayerResult,
	ImageInput,
	Ink,
	Paper,
	Stroke,
} from "../contract.ts";

export interface SketchConnectPort {
	readonly status: ConnectStatus | null;
	issueUploadUrl(): Promise<{ url: string; expiresAt: number } | undefined>;
	listModels(mode: ConnectGeneratorMode): Promise<readonly ConnectModelInfo[]>;
	estimateCost(args: {
		provider: string;
		model: string;
		mode?: ConnectGeneratorMode;
	}): Promise<ConnectCostEstimate | undefined>;
	generateLayer(input: GenerateLayerInput): Promise<GenerateLayerResult | undefined>;
	listRuns(limit?: number): Promise<readonly ConnectRun[]>;
}

export interface SketchPort {
	readonly paper: Paper;
	readonly strokes: readonly Stroke[];
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly busy: boolean;
	readonly error?: string;
	dismiss(): void;
	readImage(layer: number): Promise<string | null>;
	readonly connect?: SketchConnectPort;
	readonly edit?: {
		id(): string;
		draw(stroke: Draw): Promise<boolean>;
		apply(change: Change, expectedRevision: number): Promise<Paper | undefined>;
		importImage(image: ImageInput): Promise<Paper | undefined>;
		history(direction: "undo" | "redo"): Promise<Paper | undefined>;
	};
}

export type Tip = Omit<Ink, "points">;
export type Tool = Ink["tool"] | "pan";

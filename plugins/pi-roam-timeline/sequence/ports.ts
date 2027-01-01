import type {
	ConnectCostEstimate,
	ConnectGeneratorMode,
	ConnectModelInfo,
	ConnectRun,
	ConnectStatus,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import type {
	Edit,
	GenerateClipArgs,
	GenerateClipResult,
	ImportNodeToolMedia,
	PreparedMedia,
	Sequence,
} from "../contract.ts";

export interface PreparedNodeToolMedia {
	readonly id: string;
	readonly expectedRevision: number;
	readonly trackId: string;
	readonly startMs: number;
	readonly durationMs: number;
	readonly name: string;
	readonly mime: string;
	readonly kind: "image" | "video" | "audio";
	readonly blob: Blob;
}

export interface TimelineConnectPort {
	readonly status: ConnectStatus;
	importNodeToolMedia(file: PreparedNodeToolMedia): Promise<boolean>;
	insertGeneratedClip(file: ImportNodeToolMedia): Promise<boolean>;
	listModels(mode: ConnectGeneratorMode): Promise<ConnectModelInfo[]>;
	estimateCost(args: {
		provider: string;
		model: string;
		mode?: ConnectGeneratorMode;
	}): Promise<ConnectCostEstimate | null>;
	generateClip(args: GenerateClipArgs): Promise<GenerateClipResult | null>;
	listRuns(limit?: number): Promise<ConnectRun[]>;
	sendToNodeTool(name: string): Promise<{ projectId: string; mediaId: string; uploadedLocalClips: number } | null>;
}

export interface TimelinePort {
	readonly name: string;
	readonly sequence: Sequence;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly busy: boolean;
	readonly error?: string;
	dismiss(): void;
	id(): string;
	readMedia(id: string): Promise<Blob | null>;
	resolveMediaUrl?(id: string): Promise<string | null>;
	readonly connect?: TimelineConnectPort;
	readonly edit?: {
		apply(expectedRevision: number, edits: Edit[]): Promise<boolean>;
		importMedia(file: PreparedMedia): Promise<boolean>;
		step(direction: "undo" | "redo"): Promise<boolean>;
	};
}

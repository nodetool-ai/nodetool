import type {
	BoardGenerationInput,
	BoardProposeRunInput,
	BoardWorkflowRunInput,
	Card,
	CardChange,
	ConnectCostEstimate,
	ConnectGeneratorMode,
	ConnectModelInfo,
	ConnectPreflightResult,
	ConnectProposalResult,
	ConnectRun,
	ConnectStatus,
	ConnectWorkflowInterface,
	ConnectWorkflowSummary,
	ImageInput,
	MediaKind,
} from "../contract.ts";
import type { Camera } from "./geometry.ts";

export interface Editing {
	apply(changes: CardChange[]): Promise<boolean>;
	importImage(image: ImageInput): Promise<boolean>;
	undo(): Promise<boolean>;
	redo(): Promise<boolean>;
}

export interface ConnectPort {
	readonly status: ConnectStatus | null;
	refreshStatus(): void;
	uploadMedia?: (file: File) => Promise<{ mediaId: string; mediaKind: MediaKind } | null>;
	listModels?: (mode: ConnectGeneratorMode) => Promise<ConnectModelInfo[]>;
	listWorkflows?: () => Promise<ConnectWorkflowSummary[]>;
	workflowInterface?: (workflowId: string) => Promise<ConnectWorkflowInterface | null>;
	estimateCost?: (args: {
		provider: string;
		model: string;
		mode?: ConnectGeneratorMode;
	}) => Promise<ConnectCostEstimate | null>;
	preflightWorkflow?: (args: {
		workflowId: string;
		params?: BoardWorkflowRunInput["params"];
		mediaInputs?: BoardWorkflowRunInput["mediaInputs"];
	}) => Promise<ConnectPreflightResult | null>;
	startGeneration?: (input: BoardGenerationInput) => Promise<ConnectRun | null>;
	startWorkflowRun?: (input: BoardWorkflowRunInput) => Promise<ConnectRun | null>;
	proposeRun?: (input: BoardProposeRunInput) => Promise<ConnectProposalResult | null>;
	listRuns?: (limit?: number) => Promise<ConnectRun[]>;
}

export interface BoardPort {
	readonly cards: readonly Card[];
	readonly camera: Camera | null;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly edit: Editing | undefined;
	readonly connect?: ConnectPort;
	readonly busy: boolean;
	readonly error: string | undefined;
	dismissError(): void;
	id(): string;
	saveCamera(camera: Camera): void;
	readImage(mediaId: string, refresh?: boolean): Promise<string | null>;
}

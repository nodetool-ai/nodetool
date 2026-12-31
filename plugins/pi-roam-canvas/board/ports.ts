import type { Card, CardChange, ImageInput } from "../contract.ts";
import type { Camera } from "./geometry.ts";

export interface Editing {
	apply(changes: CardChange[]): Promise<boolean>;
	importImage(image: ImageInput): Promise<boolean>;
	undo(): Promise<boolean>;
	redo(): Promise<boolean>;
}

export interface BoardPort {
	readonly cards: readonly Card[];
	readonly camera: Camera | null;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly edit: Editing | undefined;
	readonly busy: boolean;
	readonly error: string | undefined;
	dismissError(): void;
	id(): string;
	saveCamera(camera: Camera): void;
	readImage(mediaId: string, refresh?: boolean): Promise<string | null>;
}

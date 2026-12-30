import {
	type ArrowCommit,
	type CommitResult,
	type CoreArrowData,
	type CoreFrameData,
	type CoreImageData,
	type CoreInkData,
	type CoreNoteData,
	type CoreTextData,
	type ItemResize,
	type MoveCommit,
	type PointerIntent,
	type StageItem,
	type StageKeyboardBindings,
	type StageLabels,
	StageLimitError,
	type StageLimits,
	type StagePort,
	type StrokeCommit,
	useStageKeyboard,
} from "@nodetool-ai/canvas-stage";
import { useCallback, useMemo, useRef, useState } from "react";
import { createCard, eraseCard, resized, updateCard } from "../board/changes.ts";
import {
	buildStroke,
	INTERACTIVE_MIN_ZOOM,
	MAX_ZOOM,
	MIN_ZOOM,
	type Position,
	type Tool,
	type Writing,
} from "../board/geometry.ts";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "../board/limits.ts";
import type { BoardPort } from "../board/ports.ts";
import { type Card, type CardChange, MAX_CHANGES, MAX_POINTS, type Palette } from "../contract.ts";
import { useCardSheet } from "./useCardSheet.ts";
import { useImageImport } from "./useImageImport.ts";
import { useViewport } from "./useViewport.ts";

type Problem = "badFile" | "tooBig" | "importBusy" | "tooManySelected";

export type PiItemData =
	| (CoreNoteData & { readonly card: Card })
	| (CoreTextData & { readonly card: Card })
	| (CoreFrameData & { readonly card: Card })
	| (CoreImageData & { readonly card: Card })
	| (CoreInkData & { readonly card: Card })
	| (CoreArrowData & { readonly card: Card });

const PI_STAGE_LIMITS: StageLimits = {
	minCoordinate: MIN_COORDINATE,
	maxCoordinate: MAX_COORDINATE,
	minExtent: MIN_EXTENT,
	maxExtent: MAX_EXTENT,
	minZoom: MIN_ZOOM,
	maxZoom: MAX_ZOOM,
	interactiveMinZoom: INTERACTIVE_MIN_ZOOM,
	maxStrokePoints: MAX_POINTS,
	maxCommitItems: MAX_CHANGES,
};

const PI_KEYBOARD_BINDINGS: StageKeyboardBindings = {
	focusNavigation: true,
	toggleSelection: true,
	nudgeAndResize: true,
	activate: true,
	deleteSelection: true,
	history: true,
	escape: true,
};

const PALETTE_COLOR: Record<Palette, string> = {
	neutral: "var(--semantic-color-text-secondary)",
	yellow: "var(--semantic-color-text-message-sender-6)",
	blue: "var(--semantic-color-text-message-sender-1)",
	green: "var(--semantic-color-text-message-sender-3)",
	pink: "var(--semantic-color-text-message-sender-2)",
	purple: "var(--semantic-color-text-message-sender-4)",
};

function cardToStageItem(card: Card): StageItem<PiItemData> {
	const { id, x, y, width, height, version, color, body } = card;
	const z = body.kind === "frame" ? -1_000_000 + card.z : card.z;
	switch (body.kind) {
		case "note":
			return { id, type: "note", x, y, width, height, z, version, data: { text: body.text, color, card } };
		case "text":
			return { id, type: "text", x, y, width, height, z, version, data: { text: body.text, color, card } };
		case "frame":
			return { id, type: "frame", x, y, width, height, z, version, data: { title: body.text, color, card } };
		case "image":
			return {
				id,
				type: "image",
				x,
				y,
				width,
				height,
				z,
				version,
				data: { mediaId: body.mediaId, alt: body.alt, color, card },
			};
		case "ink":
			return {
				id,
				type: "ink",
				x,
				y,
				width,
				height,
				z,
				version,
				data: { points: body.points, coordinateSpace: "normalized", strokeWidth: body.width, color, card },
			};
		case "arrow":
			return {
				id,
				type: "arrow",
				x,
				y,
				width,
				height,
				z,
				version,
				data: { from: body.from, to: body.to, coordinateSpace: "normalized", strokeWidth: body.width, color, card },
			};
	}
}

function cardFromBase(base: StageItem, fallbackCards: readonly Card[]): Card | undefined {
	const data = base.data as Partial<PiItemData> | undefined;
	return data?.card ?? fallbackCards.find((c) => c.id === base.id);
}

export function useBoard(port: BoardPort, labels: StageLabels) {
	const { cards, edit } = port;
	const viewport = useViewport(port);
	const [selection, select] = useState<string[]>([]);
	const [tool, setTool] = useState<Tool>("select");
	const [color, setColor] = useState<Palette>("blue");
	const [error, setError] = useState<Problem | null>(null);
	const chosen = new Set(selection);
	const picked = cards.filter((card) => chosen.has(card.id));
	const selected = picked.map((card) => card.id);
	const single = picked.length === 1 ? picked[0] : undefined;

	const images = useImageImport({
		port,
		viewport,
		problem: setError,
		imported(id) {
			select([id]);
			setTool("select");
		},
	});
	const busy = port.busy || images.loading;
	const clearError = useCallback(() => {
		setError(null);
		port.dismissError();
	}, [port]);

	const focusItemRef = useRef<(id: string) => void>((id) => {
		viewport.stageRef.current?.focusItem(id);
	});
	const restoreFocus = useCallback((id: string) => {
		focusItemRef.current(id);
	}, []);

	async function commit(changes: CardChange[]) {
		if (!edit || busy || changes.length === 0) {
			return false;
		}
		if (changes.length > MAX_CHANGES) {
			setError("tooManySelected");
			return false;
		}
		setError(null);
		return edit.apply(changes);
	}

	const sheet = useCardSheet({
		restoreFocus,
		port,
		viewport,
		color,
		busy,
		select,
		commit,
		clearError,
	});

	function chooseTool(next: Tool) {
		setTool(next);
		select([]);
		viewport.stageRef.current?.focusItem(null);
	}
	function chooseColor(value: Palette) {
		if (busy) {
			return;
		}
		setColor(value);
		void commit(picked.filter((card) => card.color !== value).map((c) => updateCard(c, { color: value })));
	}
	async function remove() {
		if (await commit(picked.map(eraseCard))) {
			select([]);
			viewport.stageRef.current?.focusItem(null);
		}
	}
	function history(redo: boolean) {
		if (!edit || sheet.active || busy) {
			return;
		}
		clearError();
		if (redo && port.canRedo) {
			void edit.redo();
		}
		if (!redo && port.canUndo) {
			void edit.undo();
		}
		viewport.stageRef.current?.focusItem(null);
	}

	const stageItems = useMemo(() => cards.map(cardToStageItem), [cards]);
	const stageBusy = busy || sheet.active;
	const editable = !!edit;

	async function onCommitMove(moveCommit: MoveCommit): Promise<CommitResult> {
		const changes: CardChange[] = [];
		for (const move of moveCommit.moves) {
			const original = cardFromBase(move.base, cards);
			if (original) {
				changes.push(updateCard(original, { x: move.x, y: move.y }));
			}
		}
		return (await commit(changes)) ? "applied" : "rejected";
	}

	async function onCommitResize(resize: ItemResize): Promise<CommitResult> {
		const original = cardFromBase(resize.base, cards);
		if (!original) {
			return "rejected";
		}
		const changes =
			resize.source === "keyboard"
				? resized(original, { x: resize.width - original.width, y: resize.height - original.height })
				: [updateCard(original, { x: resize.x, y: resize.y, width: resize.width, height: resize.height })];
		return (await commit(changes)) ? "applied" : "rejected";
	}

	async function onCommitStroke(stroke: StrokeCommit): Promise<CommitResult> {
		const strokeColor = (stroke.style.colorToken as Palette | undefined) ?? color;
		const card = buildStroke(
			"ink",
			stroke.points.map(([x, y]) => ({ x, y })),
			strokeColor,
		);
		if (!card) {
			return "rejected";
		}
		return (await commit([createCard(port.id(), card)])) ? "applied" : "rejected";
	}

	async function onCommitArrow(arrow: ArrowCommit): Promise<CommitResult> {
		const arrowColor = (arrow.style.colorToken as Palette | undefined) ?? color;
		const card = buildStroke("arrow", [arrow.start, arrow.end], arrowColor);
		if (!card) {
			return "rejected";
		}
		return (await commit([createCard(port.id(), card)])) ? "applied" : "rejected";
	}

	function onPointerIntent(intent: PointerIntent) {
		if (stageBusy || !intent.itemId) {
			return;
		}
		const card = cards.find((c) => c.id === intent.itemId);
		if (!card) {
			return;
		}
		if (intent.kind === "doubleClick" && editable && tool === "select") {
			sheet.openCard(card);
		} else if (intent.kind === "tap" && !editable && "text" in card.body) {
			sheet.openCard(card);
		}
	}

	const stagePort: StagePort = {
		items: stageItems,
		camera: viewport.stageCamera,
		selectedIds: selected,
		editingId: sheet.draft?.id ?? sheet.readingId,
		tool,
		editable,
		busy: stageBusy,
		limits: PI_STAGE_LIMITS,
		strokeStyle: {
			color: PALETTE_COLOR[color],
			colorToken: color,
			width: 3,
		},
		labels,
		onCameraChange: viewport.onCameraChange,
		onSelectionChange: select,
		onCommitMove,
		onCommitResize,
		onCommitStroke,
		onCommitArrow,
		onCommitError(commitError) {
			if (commitError instanceof StageLimitError && commitError.code === "MAX_COMMIT_ITEMS") {
				setError("tooManySelected");
			}
		},
		onPointerIntent,
		onDrop(dataTransfer, at) {
			const file = dataTransfer.files[0];
			if (file && !sheet.active) {
				void images.addImage(file, at);
			}
		},
		onPaste(clipboardData, _at, event) {
			const file = clipboardData.files[0];
			if (file && !sheet.active) {
				event.preventDefault();
				void images.addImage(file);
			}
		},
	};

	const keyboard = useStageKeyboard({
		port: stagePort,
		stage: viewport.stageRef,
		bindings: PI_KEYBOARD_BINDINGS,
		onDeleteSelection: () => {
			void remove();
		},
		onHistory: (direction) => history(direction === "redo"),
		onEscapeIdle: () => chooseTool("select"),
		onActivateItem: (id) => {
			const card = cards.find((c) => c.id === id);
			if (card && "text" in card.body) {
				sheet.openCard(card);
			}
		},
	});
	focusItemRef.current = keyboard.focusItem;

	return {
		viewport,
		stagePort,
		keyboard,
		selected,
		single,
		picked,
		tool,
		chooseTool,
		color,
		chooseColor,
		error,
		clearError,
		...sheet,
		busy: busy || sheet.saving,
		add(kind: Writing) {
			setTool("select");
			sheet.add(kind);
		},
		remove,
		history,
		imageInput: images.imageInput,
		addImage(file: File, at?: Position) {
			if (!sheet.active) {
				void images.addImage(file, at);
			}
		},
	};
}

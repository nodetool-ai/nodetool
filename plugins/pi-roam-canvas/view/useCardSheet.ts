import { useSheet } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { content, newCard, placeCard, type Writing } from "../board/geometry.ts";
import type { BoardPort } from "../board/ports.ts";
import type { Card, CardChange, CardContent, Palette } from "../contract.ts";
import type { Viewport } from "./useViewport.ts";

export interface Draft {
	readonly id: string;
	readonly version: number;
	readonly initial: CardContent;
}

type OpenCard = { mode: "read"; id: string } | { mode: "edit"; draft: Draft };

const CARD_SHEET = "card";

export function useCardSheet(opts: {
	port: BoardPort;
	viewport: Viewport;
	color: Palette;
	busy: boolean;
	select(ids: string[]): void;
	clearError(): void;
	restoreFocus(id: string): void;
	commit(changes: CardChange[]): Promise<boolean>;
}) {
	const { port, viewport, color, busy, select, commit, clearError, restoreFocus } = opts;
	const sheet = useSheet();
	const [opened, setOpened] = useState<OpenCard | null>(null);
	const draft = opened?.mode === "edit" ? opened.draft : null;
	const previous = useRef<OpenCard | null>(null);
	const [savingId, setSavingId] = useState<string | null>(null);
	const visible = sheet.isOpen(CARD_SHEET);
	useEffect(() => {
		if (!opened && previous.current) {
			const last = previous.current;
			if (last.mode === "edit") {
				clearError();
			}
			restoreFocus(savingId ?? (last.mode === "read" ? last.id : last.draft.id));
			setSavingId(null);
		}
		previous.current = opened;
	}, [opened, clearError, restoreFocus, savingId]);

	// useSheet itself releases this owner's history entry on unmount or Back.
	useEffect(
		() => () => {
			previous.current = null;
		},
		[],
	);
	function open(next: OpenCard) {
		if (busy || opened || (next.mode === "edit" && !port.edit)) {
			return;
		}
		clearError();
		setOpened(next);
		sheet.open(CARD_SHEET, {
			ended: () => setOpened((current) => (current === next ? null : current)),
		});
	}

	function add(kind: Writing) {
		open({
			mode: "edit",
			draft: {
				id: port.id(),
				version: 0,
				initial: newCard(kind, viewport.middle(), port.cards, kind === "note" ? "yellow" : color),
			},
		});
	}
	function openCard(card: Card) {
		if ("text" in card.body) {
			// A touch reader has no focused trigger for the Pi drawer to return to.
			restoreFocus(card.id);
			open(
				port.edit
					? { mode: "edit", draft: { id: card.id, version: card.version, initial: content(card) } }
					: { mode: "read", id: card.id },
			);
		}
	}

	async function save(card: CardContent, asCopy: boolean) {
		if (!draft || busy || savingId !== null) {
			return;
		}
		const id = asCopy ? port.id() : draft.id;
		const expectedVersion = asCopy ? 0 : draft.version;
		// Keep the open-time position even when a phone keyboard resized the view.
		// Recheck the latest board in case another card has since occupied that space.
		const center = asCopy ? viewport.middle() : { x: card.x + card.width / 2, y: card.y + card.height / 2 };
		const target = expectedVersion === 0 ? { ...card, ...placeCard(center, card, port.cards) } : card;
		setSavingId(id);
		const saved = await commit([{ id, expectedVersion, card: target }]);
		if (previous.current !== opened || !sheet.isOpen(CARD_SHEET)) {
			return;
		}
		if (!saved) {
			setSavingId(null);
			return;
		}
		select([id]);
		viewport.reveal(target);
		sheet.close();
	}

	// The live row can arrive before its acknowledgement and the history traversal.
	const stale =
		!!draft &&
		draft.version > 0 &&
		savingId !== draft.id &&
		!port.cards.some((c) => c.id === draft.id && c.version === draft.version);
	return {
		active: opened !== null,
		saving: savingId !== null,
		readingId: visible && opened?.mode === "read" ? opened.id : null,
		draft: visible ? draft : null,
		stale,
		add,
		openCard,
		save,
		close: sheet.close,
	};
}

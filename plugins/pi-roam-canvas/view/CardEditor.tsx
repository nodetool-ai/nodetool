import { Button } from "@earendil-works/elanor-react";
import { SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CardContent, Palette } from "../contract.ts";
import { MAX_TEXT } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./board.module.css";
import { PalettePicker } from "./Toolbar.tsx";
import type { Draft } from "./useCardSheet.ts";

interface EditorProps {
	draft: Draft;
	stale: boolean;
	busy: boolean;
	error: ReactNode;
	cancel(): void;
	save(card: CardContent, asCopy: boolean): void;
}

export function CardEditor(p: EditorProps) {
	const { t } = useMessages(messages);
	const close = () => {
		if (!p.busy) {
			p.cancel();
		}
	};
	return (
		<SheetFrame title={t(p.draft.initial.body.kind)} onClose={close}>
			<EditorForm {...p} />
		</SheetFrame>
	);
}

function EditorForm(p: EditorProps) {
	const { t } = useMessages(messages);
	const { initial } = p.draft;
	const { body } = initial;
	const [text, setText] = useState("text" in body ? body.text : "");
	const [color, setColor] = useState<Palette>(initial.color);
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		ref.current?.focus();
		ref.current?.select();
	}, []);
	if (!("text" in body)) {
		return null;
	}

	const save = () => {
		if (p.busy || !text.trim()) {
			return;
		}
		if (!p.stale && p.draft.version > 0 && text === body.text && color === initial.color) {
			p.cancel();
			return;
		}
		p.save({ ...initial, color, body: { ...body, text } }, p.stale);
	};
	return (
		<form
			className={styles.composer}
			data-canvas-composer=""
			data-color={color}
			onSubmit={(event) => {
				event.preventDefault();
				save();
			}}
			onKeyDown={(e) => {
				if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					save();
				}
			}}
		>
			<textarea
				ref={ref}
				aria-label={t(body.kind)}
				value={text}
				readOnly={p.busy}
				maxLength={MAX_TEXT}
				onChange={(event) => setText(event.target.value)}
			/>
			{p.stale && <p role="alert">{t("changed")}</p>}
			{p.error}
			<div className={styles.actions}>
				<PalettePicker value={color} choose={setColor} disabled={p.busy} />
				<Button type="button" hierarchy="tertiary" disabled={p.busy} onClick={p.cancel}>
					{t("cancel")}
				</Button>
				<Button type="submit" hierarchy="primary" pending={p.busy} disabled={!text.trim()}>
					{p.stale ? t("keepBoth") : t("save")}
				</Button>
			</div>
		</form>
	);
}

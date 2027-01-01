import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	AddIcon,
	DeleteIcon,
	DrawIcon,
	EditIcon,
	ImageIcon,
	LayersIcon,
	OpenInFullIcon,
	RedoIcon,
	TitleIcon,
	UndoIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import type { Tool, Writing } from "../board/geometry.ts";
import type { Palette } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./board.module.css";

const colors: readonly Palette[] = ["neutral", "yellow", "blue", "green", "pink", "purple"];
const glyphs = {
	select: "M4 3l14 9-7 1-3 7Z",
	pan: "M8 6V3a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7c0 11-11 10-14 5L2 12q-1-3 2-2l4 4z",
	arrow: "M4 20 20 4M7 4h13v13",
	minus: "M5 12h14",
	plus: "M5 12h14M12 5v14",
};
function Glyph({ name }: { name: keyof typeof glyphs }) {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={glyphs[name]} />
		</svg>
	);
}

function Action({
	name,
	children,
	run,
	active,
	disabled,
}: {
	name: string;
	children: ReactNode;
	run: () => void;
	active?: boolean;
	disabled?: boolean;
}) {
	return (
		<IconButton
			title={name}
			aria-label={name}
			aria-pressed={active}
			disabled={disabled}
			onClick={run}
			hierarchy={active ? "secondary" : "tertiary"}
			density="compact"
		>
			{children}
		</IconButton>
	);
}

export function PalettePicker({
	value,
	choose,
	disabled,
}: {
	value: Palette;
	disabled?: boolean;
	choose(c: Palette): void;
}) {
	const { t } = useMessages(messages);
	return (
		<fieldset aria-label={t("color")} disabled={disabled} className={styles.group}>
			{colors.map((c) => (
				<button
					type="button"
					className={styles.swatch}
					key={c}
					title={t(c)}
					aria-label={t(c)}
					aria-pressed={value === c}
					data-color={c}
					onClick={() => choose(c)}
				/>
			))}
		</fieldset>
	);
}

export function Toolbar(p: {
	editable: boolean;
	busy: boolean;
	tool: Tool;
	color: Palette;
	setTool(tool: Tool): void;
	setColor(color: Palette): void;
	add(kind: Writing): void;
	upload(): void;
	undo?: () => void;
	redo?: () => void;
	remove?: () => void;
	edit?: () => void;
	connectOnline?: boolean;
	openGenerate?: () => void;
	openWorkflow?: () => void;
}) {
	const { t } = useMessages(messages);
	const showConnect = p.openGenerate !== undefined || p.openWorkflow !== undefined;
	return (
		<div
			className={styles.toolbar}
			onClickCapture={(event) => {
				if (p.busy) {
					event.preventDefault();
					event.stopPropagation();
				}
			}}
		>
			<fieldset className={styles.group} aria-label={t("tools")} aria-disabled={p.busy}>
				{p.editable && (
					<Action name={t("select")} active={p.tool === "select"} run={() => p.setTool("select")}>
						<Glyph name="select" />
					</Action>
				)}
				<Action name={t("pan")} active={!p.editable || p.tool === "pan"} run={() => p.setTool("pan")}>
					<Glyph name="pan" />
				</Action>
				{p.editable ? (
					<>
						<span className={styles.rule} />
						<Button aria-label={t("addNote")} density="compact" hierarchy="primary" onClick={() => p.add("note")}>
							<AddIcon />
							<span className={styles.noteLabel}>{t("addNote")}</span>
						</Button>
						<Action name={t("addText")} run={() => p.add("text")}>
							<TitleIcon />
						</Action>
						<Action name={t("addFrame")} run={() => p.add("frame")}>
							<LayersIcon />
						</Action>
						<Action name={t("addImage")} run={p.upload}>
							<ImageIcon />
						</Action>
						<Action name={t("draw")} active={p.tool === "ink"} run={() => p.setTool("ink")}>
							<DrawIcon />
						</Action>
						<Action name={t("addArrow")} active={p.tool === "arrow"} run={() => p.setTool("arrow")}>
							<Glyph name="arrow" />
						</Action>
						{showConnect && (
							<>
								<span className={styles.rule} />
								<Button
									density="compact"
									hierarchy="secondary"
									disabled={!p.connectOnline}
									title={p.connectOnline ? t("generate") : t("connectUnavailable")}
									onClick={() => p.openGenerate?.()}
								>
									{t("generate")}
								</Button>
								<Button
									density="compact"
									hierarchy="tertiary"
									disabled={!p.connectOnline}
									title={p.connectOnline ? t("runWorkflow") : t("connectUnavailable")}
									onClick={() => p.openWorkflow?.()}
								>
									{t("runWorkflow")}
								</Button>
								{!p.connectOnline && (
									<span className={styles.muted} data-connect-status="offline">
										{t("connectOffline")}
									</span>
								)}
							</>
						)}
						<span className={styles.rule} />
						<Action name={t("undo")} disabled={!p.undo} run={() => p.undo?.()}>
							<UndoIcon />
						</Action>
						<Action name={t("redo")} disabled={!p.redo} run={() => p.redo?.()}>
							<RedoIcon />
						</Action>
					</>
				) : (
					<span className={styles.muted}>{t("readOnly")}</span>
				)}
			</fieldset>
			{p.editable && (p.tool === "ink" || p.tool === "arrow" || p.remove) && (
				<fieldset aria-label={t("selection")} className={styles.group} aria-disabled={p.busy}>
					<span className={styles.rule} />
					<PalettePicker value={p.color} choose={p.setColor} />
					{p.edit && (
						<Action name={t("edit")} run={p.edit}>
							<EditIcon />
						</Action>
					)}
					{p.remove && (
						<Action name={t("remove")} run={p.remove}>
							<DeleteIcon />
						</Action>
					)}
				</fieldset>
			)}
		</div>
	);
}

export function ZoomBar({ zoom, step, fit }: { zoom: number; step(factor: number): void; fit(): void }) {
	const { t } = useMessages(messages);
	return (
		<fieldset className={styles.zoom} aria-label={t("zoom")}>
			<Action name={t("zoomOut")} run={() => step(0.8)}>
				<Glyph name="minus" />
			</Action>
			<button
				type="button"
				className={styles.percent}
				title={t("zoomReset")}
				aria-label={t("zoomReset")}
				onClick={() => step(1 / zoom)}
			>
				{zoom < 0.01 ? "<1" : Math.round(zoom * 100)}%
			</button>
			<Action name={t("zoomIn")} run={() => step(1.25)}>
				<Glyph name="plus" />
			</Action>
			<span className={styles.rule} />
			<Action name={t("fit")} run={fit}>
				<OpenInFullIcon />
			</Action>
		</fieldset>
	);
}

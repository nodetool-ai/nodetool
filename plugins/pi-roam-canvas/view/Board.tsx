import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	CanvasStage,
	type ItemResizeConfig,
	type StageInteractionOptions,
	type StageLabels,
} from "@nodetool-ai/canvas-stage";
import { createCoreItemSpecs } from "@nodetool-ai/canvas-stage/items";
import "@nodetool-ai/canvas-stage/styles.css";
import { useMemo, useState } from "react";
import { MAX_EXTENT, MIN_EXTENT } from "../board/limits.ts";
import type { BoardPort } from "../board/ports.ts";
import { messages } from "../messages.ts";
import { CardImage } from "./Art.tsx";
import styles from "./board.module.css";
import { CardEditor } from "./CardEditor.tsx";
import { CardReader } from "./CardReader.tsx";
import { GenerateSheet } from "./GenerateSheet.tsx";
import { Toolbar, ZoomBar } from "./Toolbar.tsx";
import { useBoard } from "./useBoard.ts";
import { WorkflowSheet } from "./WorkflowSheet.tsx";

const PI_INTERACTION: StageInteractionOptions = {
	emptyDrag: "pan",
	touchEmptyDrag: "pan",
	panButtons: [1],
	spacePan: true,
};

const CARD_RESIZE: ItemResizeConfig = {
	handles: ["se"],
	min: { width: 40, height: 40 },
	max: { width: MAX_EXTENT, height: MAX_EXTENT },
};

const STROKE_RESIZE: ItemResizeConfig = {
	handles: ["se"],
	min: { width: MIN_EXTENT, height: MIN_EXTENT },
	max: { width: MAX_EXTENT, height: MAX_EXTENT },
};

export function Board({ port }: { port: BoardPort }) {
	const { t } = useMessages(messages);
	const editable = !!port.edit;
	const labels: StageLabels = useMemo(
		() => ({
			viewport: t("view"),
			viewportDescription: editable ? t("dragHint") : t("panHint"),
			selected: t("picked"),
			resize: t("resize"),
			loadImageError: t("badImage"),
			retry: t("retry"),
			itemKinds: {
				note: t("note"),
				text: t("text"),
				frame: t("frame"),
				image: t("image"),
				ink: t("ink"),
				arrow: t("arrow"),
			},
		}),
		[editable, t],
	);
	const specs = useMemo(
		() =>
			createCoreItemSpecs({
				labels,
				renderImage: ({ item }, stageLabels) => (
					<CardImage key={item.data.mediaId} data={item.data} labels={stageLabels} readImage={port.readImage} />
				),
				resize: {
					note: CARD_RESIZE,
					text: CARD_RESIZE,
					frame: CARD_RESIZE,
					image: CARD_RESIZE,
					ink: STROKE_RESIZE,
					arrow: STROKE_RESIZE,
				},
			}),
		[labels, port.readImage],
	);

	const board = useBoard(port, labels);
	const { viewport, tool, single, picked, draft, busy } = board;
	const { camera } = viewport;
	const [activeConnectSheet, setActiveConnectSheet] = useState<"generate" | "workflow" | null>(null);
	const connectOnline = port.connect?.status?.online === true;
	const problem = board.error ? t(board.error) : port.error;
	const banner = problem ? (
		<div className={draft ? styles.feedback : styles.error}>
			<ErrorLine text={problem} />
			<button type="button" onClick={board.clearError}>
				{t("dismiss")}
			</button>
		</div>
	) : null;
	const emptyState = !port.cards.length ? (
		<div className={styles.empty}>
			{editable ? (
				<>
					<strong>{t("emptyTitle")}</strong>
					<p>{t("emptyHelp")}</p>
				</>
			) : (
				t("emptyRead")
			)}
		</div>
	) : undefined;
	return (
		<section className={styles.root} aria-label={t("kindTitle")} data-creative-canvas="" aria-busy={busy}>
			<div
				className={styles.workspace}
				onKeyDownCapture={(event) => {
					if (event.nativeEvent.isComposing || board.active) {
						return;
					}
					if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
						return;
					}
					if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) {
						return;
					}
					const inViewport = event.target instanceof Element && !!event.target.closest("[data-canvas-viewport]");
					if (event.key === "Escape") {
						if (inViewport) {
							return;
						}
						event.preventDefault();
						if (viewport.stageRef.current?.cancelGesture()) {
							return;
						}
						board.chooseTool("select");
						return;
					}
					if (!inViewport && editable && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
						event.preventDefault();
						board.history(event.shiftKey);
					}
				}}
			>
				<Toolbar
					editable={editable}
					busy={busy}
					tool={tool}
					color={single?.color ?? board.color}
					setTool={board.chooseTool}
					setColor={board.chooseColor}
					add={board.add}
					upload={() => board.imageInput.current?.click()}
					undo={port.canUndo ? () => board.history(false) : undefined}
					redo={port.canRedo ? () => board.history(true) : undefined}
					remove={picked.length ? board.remove : undefined}
					edit={single && "text" in single.body ? () => board.openCard(single) : undefined}
					connectOnline={connectOnline}
					openGenerate={port.connect ? () => setActiveConnectSheet("generate") : undefined}
					openWorkflow={port.connect ? () => setActiveConnectSheet("workflow") : undefined}
				/>
				{editable && (
					<input
						hidden
						ref={board.imageInput}
						type="file"
						accept={connectOnline ? "image/*,video/*,audio/*" : "image/png,image/jpeg,image/webp"}
						aria-label={t("addImage")}
						onChange={(e) => {
							const file = e.target.files?.[0];
							if (file) {
								void board.addImage(file);
							}
							e.currentTarget.value = "";
						}}
					/>
				)}
				<div className={styles.stage}>
					<CanvasStage
						ref={viewport.stageRef}
						port={board.stagePort}
						specs={specs}
						interaction={PI_INTERACTION}
						background="dots"
						tabStop={board.keyboard.tabStop}
						onKeyDown={board.keyboard.onKeyDown}
						onFocus={board.keyboard.onFocus}
						emptyState={emptyState}
					/>
					<ZoomBar zoom={camera.zoom} step={viewport.zoom} fit={viewport.fit} />
				</div>
			</div>
			{board.readingId !== null && (
				<CardReader card={port.cards.find((card) => card.id === board.readingId)} close={board.close} />
			)}
			{editable && activeConnectSheet === "generate" && (
				<GenerateSheet
					port={port}
					selectedCards={picked}
					anchor={viewport.middle()}
					close={() => setActiveConnectSheet(null)}
				/>
			)}
			{editable && activeConnectSheet === "workflow" && (
				<WorkflowSheet
					port={port}
					selectedCards={picked}
					anchor={viewport.middle()}
					close={() => setActiveConnectSheet(null)}
				/>
			)}
			{editable && draft ? (
				<CardEditor
					key={draft.id}
					error={banner}
					draft={draft}
					stale={board.stale}
					busy={busy}
					save={board.save}
					cancel={board.close}
				/>
			) : (
				banner
			)}
		</section>
	);
}

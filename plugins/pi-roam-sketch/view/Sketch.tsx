import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ConnectCostEstimate, ConnectModelInfo } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { type KeyboardEvent, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { type Change, type Draw, type Ink, MAX_LAYERS, MAX_NAME, MAX_SIZE } from "../contract.ts";
import { messages } from "../messages.ts";
import { INITIAL_COLOR, Settings, Toolbar } from "./Controls.tsx";
import { canvasToPngBlob, downloadPng, encodeImage, uploadToNodeTool, useReferences } from "./images.ts";
import { Layers } from "./Layers.tsx";
import { createPainter } from "./paint.ts";
import type { SketchPort, Tip, Tool } from "./ports.ts";
import { Surface } from "./Surface.tsx";
import styles from "./sketch.module.css";

interface Pending {
	stroke: Draw;
	failed: boolean;
}
type Problem = "badImage" | "exportFailed" | "generateFailed" | "wait" | "fullLayers" | "noCanvas";
const defaultSizes = { brush: 18, pencil: 4, eraser: 48 };
const hotkeys = new Map<string, Tool>([
	["b", "brush"],
	["p", "pencil"],
	["e", "eraser"],
	["h", "pan"],
]);

export function Sketch({ port }: { port: SketchPort }) {
	const { t } = useMessages(messages);
	const { edit, paper, strokes } = port;
	const root = useRef<HTMLElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const file = useRef<HTMLInputElement>(null);
	const painter = useRef<ReturnType<typeof createPainter>>(null);
	const thumbnails = useRef(new Map<number, HTMLCanvasElement>());
	const upload = useRef<AbortController | null>(null);
	const references = useReferences(port);
	const [wide, setWide] = useState(true);
	const [panel, setPanel] = useState<boolean>();
	const [selected, select] = useState<number>();
	const [tool, setTool] = useState<Tool>("brush");
	const [paint, setPaint] = useState<Ink["tool"]>("brush");
	const [sizes, setSizes] = useState(defaultSizes);
	const [opacity, setOpacity] = useState(100);
	const [color, setColor] = useState<string>(INITIAL_COLOR);
	const [layerOpacity, previewOpacity] = useState<{ id: number; value: number }>();
	const [pending, setPending] = useState<Pending[]>([]);
	const [problem, setProblem] = useState<Problem>();
	const [importing, setImporting] = useState(false);
	const [exported, setExported] = useState(false);
	const [exportingNodeTool, setExportingNodeTool] = useState(false);
	const [exportedNodeTool, setExportedNodeTool] = useState(false);
	const [generateOpen, setGenerateOpen] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [genElapsedSec, setGenElapsedSec] = useState(0);
	const [proposed, setProposed] = useState(false);
	const [genMode, setGenMode] = useState<"image_edit" | "inpaint" | "image">("image_edit");
	const [genModels, setGenModels] = useState<readonly ConnectModelInfo[]>([]);
	const [genModelKey, setGenModelKey] = useState("");
	const [genPrompt, setGenPrompt] = useState("");
	const [useMask, setUseMask] = useState(false);
	const [genEstimate, setGenEstimate] = useState<ConnectCostEstimate | null>(null);

	const connectOnline = !!port.connect?.status?.online;
	const layers = paper.layers;
	const current = layers.find(({ id }) => id === selected) ?? layers[layers.length - 1];
	const open = panel ?? wide;
	const busy = port.busy || importing || exportingNodeTool || generating;
	const failed = pending.find((item) => item.failed);
	const tip: Tip = { tool: paint, size: sizes[paint], opacity, color };
	const canImport = layers.length < MAX_LAYERS && !busy;
	const canDraw = edit && !importing && !failed && pending.length < 32 && (!port.busy || pending.length > 0);
	const empty = layers.every(({ image, strokes }) => !image && !strokes);
	const status = generating
		? `${t("generating")} (${genElapsedSec}s)`
		: exportingNodeTool
			? t("exportingNodeTool")
			: busy
				? t("saving")
				: !references.ready
					? t("loading")
					: proposed
						? t("proposedRun")
						: exportedNodeTool
							? t("exportedNodeTool")
							: exported
								? t("exporting")
								: edit
									? t("saved")
									: t("readOnly");

	useEffect(() => {
		const node = root.current;
		if (!node || typeof ResizeObserver === "undefined") {
			return;
		}
		const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 680));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const fetchModels = useEffectEvent((mode: "image_edit" | "inpaint" | "image") => port.connect?.listModels(mode));
	const fetchEstimate = useEffectEvent((provider: string, model: string, mode: "image_edit" | "inpaint" | "image") =>
		port.connect?.estimateCost({ provider, model, mode }),
	);
	useEffect(() => () => upload.current?.abort(), []);
	useEffect(() => {
		if (!generating) {
			setGenElapsedSec(0);
			return;
		}
		const startedAt = Date.now();
		setGenElapsedSec(0);
		const timer = setInterval(() => {
			setGenElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		}, 1_000);
		return () => clearInterval(timer);
	}, [generating]);
	useEffect(() => {
		if (!generateOpen || !connectOnline) {
			return;
		}
		let active = true;
		void fetchModels(genMode)?.then((models) => {
			if (!active) {
				return;
			}
			setGenModels(models);
			if (models.length > 0) {
				setGenModelKey((prev) =>
					models.some((m) => `${m.provider}:${m.id}` === prev) ? prev : `${models[0].provider}:${models[0].id}`,
				);
			} else {
				setGenModelKey("");
			}
		});
		return () => {
			active = false;
		};
	}, [generateOpen, connectOnline, genMode]);

	useEffect(() => {
		if (!generateOpen || !connectOnline || !genModelKey) {
			setGenEstimate(null);
			return;
		}
		const selectedModel = genModels.find((m) => `${m.provider}:${m.id}` === genModelKey);
		if (!selectedModel) {
			return;
		}
		let active = true;
		void fetchEstimate(selectedModel.provider, selectedModel.id, genMode)?.then((estimate) => {
			if (active) {
				setGenEstimate(estimate ?? null);
			}
		});
		return () => {
			active = false;
		};
	}, [generateOpen, connectOnline, genModelKey, genMode, genModels]);

	// Draw before paint so a completed stroke never flashes away between preview and its live row.
	useLayoutEffect(() => {
		if (!canvas.current) {
			return;
		}
		painter.current = createPainter(canvas.current);
		if (!painter.current) {
			setProblem("noCanvas");
		}
		return () => {
			painter.current = null;
		};
	}, []);
	useLayoutEffect(() => {
		const seen = new Set(strokes.map(({ id }) => id));
		const guesses = pending.flatMap(({ stroke }) => (seen.has(stroke.id) ? [] : [stroke]));
		const stack = layerOpacity
			? layers.map((layer) => (layer.id === layerOpacity.id ? { ...layer, opacity: layerOpacity.value } : layer))
			: layers;
		painter.current?.render(
			stack,
			[...strokes, ...guesses],
			references.images,
			open ? thumbnails.current : new Map(),
		);
	}, [strokes, pending, layers, layerOpacity, references.images, open]);

	function dismiss() {
		port.dismiss();
		setProblem(undefined);
		setExported(false);
		setExportedNodeTool(false);
		setProposed(false);
	}
	function choose(next: Tool) {
		setTool(next);
		if (next !== "pan") {
			setPaint(next);
		}
	}
	function change(values: Partial<Tip>) {
		if (values.color) {
			setColor(values.color);
			if (tool === "eraser" || tool === "pan") {
				choose("brush");
			}
		}
		if (values.size) {
			setSizes({ ...sizes, [paint]: values.size });
		}
		if (values.opacity) {
			setOpacity(values.opacity);
		}
	}
	function pick(id: number) {
		select(id);
		previewOpacity(undefined);
	}
	async function apply(change: Change, revision: number) {
		if (!edit || busy) {
			return false;
		}
		dismiss();
		const result = await edit.apply(change, revision);
		if (result && change.op === "add") {
			pick(result.revision);
		}
		return !!result;
	}
	function submit(stroke: Draw) {
		if (!edit) {
			return;
		}
		dismiss();
		setPending((previous) => [...previous.filter((item) => item.stroke.id !== stroke.id), { stroke, failed: false }]);
		void edit.draw(stroke).then((ok) => {
			setPending((previous) =>
				previous.flatMap((item) => (item.stroke.id !== stroke.id ? [item] : ok ? [] : [{ stroke, failed: true }])),
			);
		});
	}
	function history(direction: "undo" | "redo") {
		if (edit && !busy && (direction === "undo" ? port.canUndo : port.canRedo)) {
			dismiss();
			void edit.history(direction);
		}
	}
	async function addImage(source: File) {
		if (!edit) {
			return;
		}
		if (!canImport || upload.current) {
			setProblem(busy ? "wait" : "fullLayers");
			return;
		}
		dismiss();
		setImporting(true);
		const controller = new AbortController();
		upload.current = controller;
		try {
			const layerName = Array.from(source.name.trim()).slice(0, MAX_NAME).join("") || t("layer", layers.length + 1);
			if (connectOnline && port.connect) {
				const issued = await port.connect.issueUploadUrl();
				controller.signal.throwIfAborted();
				if (issued) {
					const uploaded = await uploadToNodeTool(
						issued.url,
						source,
						source.name || "reference.png",
						source.type || "image/png",
						controller.signal,
					);
					controller.signal.throwIfAborted();
					if (uploaded) {
						const result = await edit.importImage({
							mediaId: uploaded.mediaId,
							name: layerName,
							expectedRevision: paper.revision,
						});
						if (result && !controller.signal.aborted) {
							pick(result.revision);
						}
						return;
					}
				}
			}
			const image = await encodeImage(source, controller.signal);
			controller.signal.throwIfAborted();
			if (!image) {
				setProblem("badImage");
				return;
			}
			const result = await edit.importImage({
				src: image.src,
				name: image.name || t("layer", layers.length + 1),
				expectedRevision: paper.revision,
			});
			if (result && !controller.signal.aborted) {
				pick(result.revision);
			}
		} catch {
			if (!controller.signal.aborted) {
				setProblem("badImage");
			}
		} finally {
			upload.current = null;
			if (!controller.signal.aborted) {
				setImporting(false);
			}
		}
	}
	function download() {
		if (!canvas.current) {
			return;
		}
		dismiss();
		try {
			downloadPng(canvas.current);
			setExported(true);
		} catch {
			setProblem("exportFailed");
		}
	}
	async function exportToNodeTool() {
		if (!canvas.current || !port.connect || !connectOnline || busy) {
			return;
		}
		dismiss();
		setExportingNodeTool(true);
		try {
			const blob = await canvasToPngBlob(canvas.current);
			if (!blob) {
				setProblem("exportFailed");
				return;
			}
			const issued = await port.connect.issueUploadUrl();
			if (!issued) {
				setProblem("exportFailed");
				return;
			}
			const uploaded = await uploadToNodeTool(issued.url, blob, "sketch.png", "image/png");
			if (!uploaded) {
				setProblem("exportFailed");
				return;
			}
			setExportedNodeTool(true);
		} catch {
			setProblem("exportFailed");
		} finally {
			setExportingNodeTool(false);
		}
	}
	async function runGenerate(propose: boolean) {
		if (!edit || !port.connect || !connectOnline || !canvas.current || busy) {
			return;
		}
		const selectedModel = genModels.find((m) => `${m.provider}:${m.id}` === genModelKey);
		const prompt = genPrompt.trim();
		if (!selectedModel || !prompt) {
			return;
		}
		dismiss();
		setGenerating(true);
		try {
			let sourceMediaId: string | undefined;
			let maskMediaId: string | undefined;
			if (genMode !== "image") {
				const compositeBlob = await canvasToPngBlob(canvas.current);
				if (compositeBlob) {
					const issued = await port.connect.issueUploadUrl();
					if (issued) {
						const uploaded = await uploadToNodeTool(
							issued.url,
							compositeBlob,
							"sketch-composite.png",
							"image/png",
						);
						sourceMediaId = uploaded?.mediaId;
					}
				}
				if (useMask) {
					const activeThumb = thumbnails.current.get(current.id);
					const maskBlob = activeThumb ? await canvasToPngBlob(activeThumb) : null;
					if (maskBlob) {
						const issuedMask = await port.connect.issueUploadUrl();
						if (issuedMask) {
							const uploadedMask = await uploadToNodeTool(
								issuedMask.url,
								maskBlob,
								"sketch-mask.png",
								"image/png",
							);
							maskMediaId = uploadedMask?.mediaId;
						}
					}
				}
			}
			const result = await port.connect.generateLayer({
				expectedRevision: paper.revision,
				name: prompt.slice(0, MAX_NAME),
				mode: genMode,
				provider: selectedModel.provider,
				model: selectedModel.id,
				prompt,
				...(sourceMediaId ? { sourceMediaId } : {}),
				...(maskMediaId ? { maskMediaId } : {}),
				propose,
			});
			if (!result) {
				setProblem("generateFailed");
				return;
			}
			if (result.paper) {
				pick(result.paper.revision);
				setGenerateOpen(false);
			} else if (result.requestId && !result.autoApproved) {
				setProposed(true);
				setGenerateOpen(false);
			}
		} catch {
			setProblem("generateFailed");
		} finally {
			setGenerating(false);
		}
	}
	function keyDown(event: KeyboardEvent<HTMLElement>) {
		if (
			!edit ||
			event.defaultPrevented ||
			event.nativeEvent.isComposing ||
			event.target instanceof HTMLInputElement
		) {
			return;
		}
		const key = event.key.toLowerCase();
		if (event.ctrlKey || event.metaKey) {
			if (key === "z" || key === "y") {
				event.preventDefault();
				history(key === "y" || event.shiftKey ? "redo" : "undo");
			}
			return;
		}
		if (event.altKey) {
			return;
		}
		const next = hotkeys.get(key);
		if (next) {
			event.preventDefault();
			choose(next);
		} else if (key === "[" || key === "]") {
			event.preventDefault();
			change({ size: Math.min(MAX_SIZE, Math.max(1, tip.size + (key === "[" ? -1 : 1))) });
		}
	}

	const error = problem ? t(problem) : port.error;
	return (
		<section
			ref={root}
			className={styles.root}
			data-sketch=""
			data-revision={paper.revision}
			data-tool={edit ? tool : "pan"}
			aria-label={t("title")}
			aria-busy={busy}
			onKeyDown={keyDown}
			onDragOver={(event) => {
				if (edit && event.dataTransfer.types.includes("Files")) {
					event.preventDefault();
				}
			}}
			onDrop={(event) => {
				const source = event.dataTransfer.files[0];
				if (source) {
					event.preventDefault();
					void addImage(source);
				}
			}}
			onPaste={(event) => {
				if (edit && !(event.target instanceof HTMLInputElement) && event.clipboardData.files[0]) {
					event.preventDefault();
					void addImage(event.clipboardData.files[0]);
				}
			}}
		>
			<div className={styles.controls}>
				<Toolbar
					edit={!!edit}
					tool={tool}
					select={choose}
					undo={!busy && port.canUndo ? () => history("undo") : undefined}
					redo={!busy && port.canRedo ? () => history("redo") : undefined}
					open={open}
					toggle={() => setPanel(!open)}
					importImage={canImport ? () => file.current?.click() : undefined}
					generate={connectOnline && canImport ? () => setGenerateOpen((v) => !v) : undefined}
					generateOpen={generateOpen}
					exportNodeTool={connectOnline && references.ready && !busy ? () => void exportToNodeTool() : undefined}
					download={references.ready && !importing ? download : undefined}
				/>
				{edit && generateOpen && connectOnline && (
					<section className={styles.generatePanel} aria-label={t("generate")}>
						<div className={styles.generateRow}>
							<label>
								<span>{t("generateMode")}</span>
								<select
									aria-label={t("generateMode")}
									value={genMode}
									onChange={(event) =>
										setGenMode(event.currentTarget.value as "image_edit" | "inpaint" | "image")
									}
								>
									<option value="image_edit">{t("modeImageEdit")}</option>
									<option value="inpaint">{t("modeInpaint")}</option>
									<option value="image">{t("modeImage")}</option>
								</select>
							</label>
							<label>
								<span>{t("generateModel")}</span>
								<select
									aria-label={t("generateModel")}
									value={genModelKey}
									onChange={(event) => setGenModelKey(event.currentTarget.value)}
								>
									{genModels.map((model) => (
										<option key={`${model.provider}:${model.id}`} value={`${model.provider}:${model.id}`}>
											{model.name}
										</option>
									))}
								</select>
							</label>
							{genMode !== "image" && (
								<label className={styles.checkboxLabel}>
									<input
										type="checkbox"
										checked={useMask}
										onChange={(event) => setUseMask(event.currentTarget.checked)}
									/>
									<span>{t("useActiveLayerMask")}</span>
								</label>
							)}
						</div>
						<div className={styles.generateRow}>
							<input
								type="text"
								className={styles.promptInput}
								aria-label={t("generatePrompt")}
								placeholder={t("generatePrompt")}
								value={genPrompt}
								onChange={(event) => setGenPrompt(event.currentTarget.value)}
							/>
							{genEstimate?.estimatedUsd != null && (
								<span className={styles.muted}>
									{t("estimatedCost", `$${genEstimate.estimatedUsd.toFixed(2)}`)}
								</span>
							)}
							{port.connect?.status?.budgetRemainingUsd != null && (
								<span className={styles.muted}>
									{t("budgetRemaining", `$${port.connect.status.budgetRemainingUsd.toFixed(2)}`)}
								</span>
							)}
							<Button
								density="compact"
								hierarchy="primary"
								disabled={busy || !genPrompt.trim() || !genModelKey}
								onClick={() => void runGenerate(false)}
							>
								{t("runGenerate")}
							</Button>
							<Button
								density="compact"
								hierarchy="secondary"
								disabled={busy || !genPrompt.trim() || !genModelKey}
								onClick={() => void runGenerate(true)}
							>
								{t("proposeGenerate")}
							</Button>
						</div>
						{generating && (
							<div className={styles.generateRow}>
								<output className={styles.muted}>
									Generating… · {genModelKey.replace(":", "/")} · {genElapsedSec}s
								</output>
							</div>
						)}
					</section>
				)}
				{edit && (
					<>
						<Settings tip={tip} change={change} />
						<input
							hidden
							type="file"
							accept="image/png,image/jpeg,image/webp"
							ref={file}
							aria-label={t("importImage")}
							onChange={(event) => {
								const source = event.currentTarget.files?.[0];
								if (source) {
									void addImage(source);
								}
								event.currentTarget.value = "";
							}}
						/>
					</>
				)}
			</div>
			{(error || failed || references.failed || (edit && !current.visible)) && (
				<div className={styles.feedback}>
					{error && <ErrorLine text={error} />}
					{failed && (
						<>
							<span role="alert">{t("unsaved")}</span>
							<Button
								density="compact"
								hierarchy="secondary"
								disabled={busy || !current.visible}
								onClick={() => submit({ ...failed.stroke, layer: current.id })}
							>
								{t("retry")}
							</Button>
							<Button
								density="compact"
								hierarchy="tertiary"
								onClick={() => {
									dismiss();
									setPending((items) => items.filter((item) => item !== failed));
								}}
							>
								{t("discard")}
							</Button>
						</>
					)}
					{references.failed && (
						<>
							<span role="alert">{t("unavailable")}</span>
							<Button density="compact" hierarchy="secondary" onClick={references.retry}>
								{t("retry")}
							</Button>
						</>
					)}
					{edit && !current.visible && (
						<>
							<span>{t("hidden")}</span>
							<Button
								density="compact"
								hierarchy="secondary"
								disabled={busy}
								onClick={() =>
									void apply({ op: "visibility", layer: current.id, visible: true }, paper.revision)
								}
							>
								{t("show", current.name)}
							</Button>
						</>
					)}
					{error && !failed && (
						<Button density="compact" hierarchy="tertiary" onClick={dismiss}>
							{t("dismiss")}
						</Button>
					)}
				</div>
			)}
			<div className={styles.work}>
				<div className={styles.drawing}>
					<Surface
						canvas={canvas}
						layer={current}
						editable={!!edit}
						pan={tool === "pan"}
						empty={empty}
						tip={tip}
						footer={current.name}
						status={status}
						keygen={canDraw ? edit.id : undefined}
						preview={(draw) => painter.current?.preview(draw)}
						submit={submit}
					/>
				</div>
				{open && (
					<Layers
						current={current}
						paper={paper}
						busy={busy}
						edit={!!edit}
						select={pick}
						apply={apply}
						preview={(value) => previewOpacity(value ? { id: current.id, value } : undefined)}
						thumbnail={(id, ref) => {
							if (ref) {
								thumbnails.current.set(id, ref);
							} else {
								thumbnails.current.delete(id);
							}
						}}
					/>
				)}
			</div>
		</section>
	);
}

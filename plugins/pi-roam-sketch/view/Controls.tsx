import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	AddIcon,
	DownloadIcon,
	DrawIcon,
	EditIcon,
	ImageIcon,
	InkEraserIcon,
	LayersIcon,
	OpenInFullIcon,
	RedoIcon,
	UndoIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import { MAX_SIZE } from "../contract.ts";
import { messages } from "../messages.ts";
import type { Tip, Tool } from "./ports.ts";
import styles from "./sketch.module.css";

interface ActionProps {
	name: string;
	children: ReactNode;
	onClick(): void;
	pressed?: boolean;
	disabled?: boolean;
}
export function Action({ name, children, onClick, pressed, disabled }: ActionProps) {
	return (
		<IconButton
			title={name}
			aria-label={name}
			aria-pressed={pressed}
			hierarchy={pressed ? "secondary" : "tertiary"}
			disabled={disabled}
			onClick={onClick}
		>
			{children}
		</IconButton>
	);
}

const paths = {
	pan: "M8 11V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v7c0 9-11 10-14 3l-3-6q0-3 3-1l2 2Z",
	minus: "M5 12h14",
};
function Glyph({ name }: { name: keyof typeof paths }) {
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
			<path d={paths[name]} />
		</svg>
	);
}

const tips = { brush: DrawIcon, pencil: EditIcon, eraser: InkEraserIcon, pan: () => <Glyph name="pan" /> };
const tools: readonly Tool[] = ["brush", "pencil", "eraser", "pan"];

interface ToolbarProps {
	edit: boolean;
	tool: Tool;
	select(tool: Tool): void;
	undo?: () => void;
	redo?: () => void;
	open: boolean;
	toggle(): void;
	importImage?: () => void;
	generate?: () => void;
	generateOpen?: boolean;
	exportNodeTool?: () => void;
	download?: () => void;
}
export function Toolbar(p: ToolbarProps) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.toolbar}>
			<fieldset className={styles.group} aria-label={t("tools")}>
				{p.edit ? (
					tools.map((tool) => {
						const Icon = tips[tool];
						return (
							<Button
								key={tool}
								aria-label={t(tool)}
								title={t(tool)}
								density="compact"
								hierarchy={p.tool === tool ? "secondary" : "tertiary"}
								aria-pressed={p.tool === tool}
								onClick={() => p.select(tool)}
							>
								<Icon />
								<span className={styles.label}>{t(tool)}</span>
							</Button>
						);
					})
				) : (
					<span className={styles.muted}>{t("readOnly")}</span>
				)}
				{p.edit && (
					<>
						<span className={styles.divider} />
						<Action name={t("undo")} disabled={!p.undo} onClick={() => p.undo?.()}>
							<UndoIcon />
						</Action>
						<Action name={t("redo")} disabled={!p.redo} onClick={() => p.redo?.()}>
							<RedoIcon />
						</Action>
					</>
				)}
			</fieldset>
			<fieldset className={styles.group} aria-label={t("file")}>
				{p.edit && (
					<Button
						hierarchy="tertiary"
						density="compact"
						aria-label={t("importImage")}
						title={t("importImage")}
						disabled={!p.importImage}
						onClick={p.importImage}
					>
						<ImageIcon />
						<span className={styles.label}>{t("importImage")}</span>
					</Button>
				)}
				<Button
					hierarchy="tertiary"
					density="compact"
					aria-label={t("layers")}
					aria-expanded={p.open}
					title={t("layers")}
					onClick={p.toggle}
				>
					<LayersIcon />
					<span className={styles.label}>{t("layers")}</span>
				</Button>
				{p.edit && p.generate && (
					<Button
						hierarchy={p.generateOpen ? "secondary" : "tertiary"}
						density="compact"
						aria-label={t("generate")}
						aria-expanded={p.generateOpen}
						title={t("generate")}
						onClick={p.generate}
					>
						<span className={styles.label}>{t("generate")}</span>
					</Button>
				)}
				{p.edit && p.exportNodeTool && (
					<Button
						hierarchy="tertiary"
						density="compact"
						aria-label={t("exportNodeTool")}
						title={t("exportNodeTool")}
						onClick={p.exportNodeTool}
					>
						<span className={styles.label}>{t("exportNodeTool")}</span>
					</Button>
				)}
				<Button
					hierarchy="primary"
					density="compact"
					aria-label={t("export")}
					title={t("export")}
					disabled={!p.download}
					onClick={p.download}
				>
					<DownloadIcon />
					<span className={styles.label}>{t("export")}</span>
				</Button>
			</fieldset>
		</div>
	);
}

const palette = [
	["ink", "#252736"],
	["slate", "#71788b"],
	["white", "#ffffff"],
	["red", "#df4960"],
	["orange", "#f2853b"],
	["yellow", "#f2c450"],
	["green", "#24856a"],
	["blue", "#3267dc"],
	["violet", "#7851bb"],
	["rose", "#cf6295"],
] as const;
export const INITIAL_COLOR = palette[0][1];

interface SliderProps {
	name: string;
	value: number;
	unit: string;
	max: number;
	onChange(value: number): void;
}
export function Slider({ name, value, unit, max, onChange }: SliderProps) {
	return (
		<label className={styles.slider}>
			<span>{name}</span>
			<input
				type="range"
				min={1}
				max={max}
				value={value}
				aria-label={name}
				aria-valuetext={`${value}${unit}`}
				onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
			/>
			<span className={styles.number}>
				{value}
				{unit}
			</span>
		</label>
	);
}

export function Settings({ tip, change }: { tip: Tip; change(values: Partial<Tip>): void }) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.settings}>
			<fieldset className={styles.colors} aria-label={t("color")}>
				{palette.map(([name, color]) => (
					<button
						type="button"
						className={styles.swatch}
						key={color}
						style={{ backgroundColor: color }}
						title={t(name)}
						aria-label={t(name)}
						aria-pressed={tip.color === color}
						onClick={() => change({ color })}
					/>
				))}
				<span className={styles.divider} />
				<input
					type="color"
					className={styles.custom}
					aria-label={t("customColor")}
					title={t("customColor")}
					value={tip.color}
					onChange={(event) => change({ color: event.currentTarget.value })}
				/>
			</fieldset>
			<div className={styles.sliders}>
				<Slider name={t("size")} value={tip.size} unit="px" max={MAX_SIZE} onChange={(size) => change({ size })} />
				<Slider
					name={t("opacity")}
					value={tip.opacity}
					unit="%"
					max={100}
					onChange={(opacity) => change({ opacity })}
				/>
			</div>
		</div>
	);
}

export function Zoom({ zoom, step, fit }: { zoom: number; step(factor: number): void; fit(): void }) {
	const { t } = useMessages(messages);
	return (
		<fieldset className={styles.group} aria-label={t("zoom")}>
			<Action name={t("zoomOut")} disabled={zoom <= 1} onClick={() => step(1 / 1.5)}>
				<Glyph name="minus" />
			</Action>
			<span className={styles.number}>{Math.round(zoom * 100)}%</span>
			<Action name={t("zoomIn")} disabled={zoom >= 8} onClick={() => step(1.5)}>
				<AddIcon />
			</Action>
			<Action name={t("fit")} onClick={fit}>
				<OpenInFullIcon />
			</Action>
		</fieldset>
	);
}

import { Button, Input } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ArrowDownwardIcon,
	ArrowUpwardIcon,
	DeleteIcon,
	EditIcon,
	useMessages,
	VisibilityIcon,
	VisibilityOffIcon,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { type Change, type Layer, MAX_LAYERS, MAX_NAME, type Paper } from "../contract.ts";
import { messages } from "../messages.ts";
import { Action } from "./Controls.tsx";
import styles from "./sketch.module.css";

interface Props {
	paper: Paper;
	current: Layer;
	busy: boolean;
	edit: boolean;
	select(id: number): void;
	apply(change: Change, revision: number): Promise<boolean>;
	preview(opacity?: number): void;
	thumbnail(id: number, canvas: HTMLCanvasElement | null): void;
}

function Properties({ current, busy, paper, apply, preview }: Props) {
	const { t } = useMessages(messages);
	const [name, setName] = useState<{ value: string; revision: number }>();
	const [opacity, setOpacity] = useState<{ value: number; revision: number }>();
	const field = useRef<HTMLInputElement>(null);
	const renaming = !!name;
	const index = paper.layers.findIndex((layer) => layer.id === current.id);
	const layer = current.id;
	useEffect(() => {
		if (renaming) {
			field.current?.focus();
			field.current?.select();
		}
	}, [renaming]);
	const finish = () => {
		if (opacity) {
			setOpacity(undefined);
			if (opacity.value !== current.opacity && !busy) {
				void apply({ op: "opacity", layer, opacity: opacity.value }, opacity.revision).finally(() => preview());
			} else {
				preview();
			}
		}
	};
	return (
		<div className={styles.properties}>
			<label className={styles.slider}>
				<span>{t("layerOpacity")}</span>
				<input
					aria-label={t("layerOpacity")}
					type="range"
					min={1}
					max={100}
					disabled={busy}
					value={opacity?.value ?? current.opacity}
					aria-valuetext={`${opacity?.value ?? current.opacity}%`}
					onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
					onChange={(event) => {
						const value = event.currentTarget.valueAsNumber;
						setOpacity({ value, revision: opacity?.revision ?? paper.revision });
						preview(value);
					}}
					onPointerUp={finish}
					onKeyUp={finish}
					onBlur={finish}
					onPointerCancel={() => {
						preview();
						setOpacity(undefined);
					}}
				/>
				<span className={styles.number}>{opacity?.value ?? current.opacity}%</span>
			</label>
			{name ? (
				<form
					className={styles.group}
					onSubmit={(event) => {
						event.preventDefault();
						if (!busy && name.value.trim()) {
							void apply({ op: "rename", layer, name: name.value.trim() }, name.revision).then((saved) => {
								if (saved) {
									setName(undefined);
								} else {
									setName((draft) => draft && { ...draft, revision: paper.revision });
								}
							});
						}
					}}
				>
					<Input
						ref={field}
						aria-label={t("name")}
						maxLength={MAX_NAME}
						readOnly={busy}
						value={name.value}
						onChange={(event) => setName({ ...name, value: event.currentTarget.value })}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								setName(undefined);
							}
						}}
					/>
					<Button type="submit" hierarchy="primary" density="compact" disabled={busy || !name.value.trim()}>
						{t("save")}
					</Button>
					<Button type="button" hierarchy="tertiary" density="compact" onClick={() => setName(undefined)}>
						{t("cancel")}
					</Button>
				</form>
			) : (
				<div className={styles.layerTools}>
					<Action
						name={t("rename")}
						disabled={busy}
						onClick={() => setName({ value: current.name, revision: paper.revision })}
					>
						<EditIcon />
					</Action>
					<Action
						name={t("up")}
						disabled={busy || index === paper.layers.length - 1}
						onClick={() => void apply({ op: "move", layer, direction: "up" }, paper.revision)}
					>
						<ArrowUpwardIcon />
					</Action>
					<Action
						name={t("down")}
						disabled={busy || !index}
						onClick={() => void apply({ op: "move", layer, direction: "down" }, paper.revision)}
					>
						<ArrowDownwardIcon />
					</Action>
					<Action
						name={t("remove")}
						disabled={busy}
						onClick={() => void apply({ op: "remove", layer }, paper.revision)}
					>
						<DeleteIcon />
					</Action>
				</div>
			)}
		</div>
	);
}

export function Layers(p: Props) {
	const { t } = useMessages(messages);
	const { layers, revision } = p.paper;
	const full = layers.length >= MAX_LAYERS;
	const add = () => {
		let n = layers.length + 1;
		while (layers.some((layer) => layer.name === t("layer", n))) {
			n++;
		}
		void p.apply({ op: "add", name: t("layer", n) }, revision);
	};
	return (
		<aside className={styles.layers} aria-label={t("layers")}>
			<div className={styles.layerHeader}>
				<strong>{t("layers")}</strong>
				{p.edit && (
					<Button
						hierarchy="tertiary"
						density="compact"
						aria-label={t("add")}
						disabled={p.busy || full}
						iconStart={<AddIcon />}
						onClick={add}
					>
						{t("add")}
					</Button>
				)}
			</div>
			{full && p.edit && <span className={styles.muted}>{t("fullLayers")}</span>}
			<div className={styles.list}>
				{layers.toReversed().map((layer) => (
					<div
						key={layer.id}
						className={styles.layer}
						data-active={p.current.id === layer.id}
						data-visible={layer.visible}
						data-sketch-layer={layer.id}
					>
						<Button
							hierarchy="tertiary"
							className={styles.layerName}
							aria-label={layer.name}
							title={layer.name}
							aria-pressed={p.current.id === layer.id}
							onClick={() => p.select(layer.id)}
						>
							<canvas
								className={styles.thumbnail}
								ref={(canvas) => p.thumbnail(layer.id, canvas)}
								width={88}
								height={66}
							/>
							<span>{layer.name}</span>
						</Button>
						{p.edit && (
							<Action
								name={t(layer.visible ? "hide" : "show", layer.name)}
								disabled={p.busy}
								onClick={() =>
									void p.apply({ op: "visibility", layer: layer.id, visible: !layer.visible }, revision)
								}
							>
								{layer.visible ? <VisibilityIcon /> : <VisibilityOffIcon />}
							</Action>
						)}
					</div>
				))}
			</div>
			{p.edit && <Properties key={p.current.id} {...p} />}
		</aside>
	);
}

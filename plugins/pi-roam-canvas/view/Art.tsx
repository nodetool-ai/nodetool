import type { CoreImageData, StageLabels } from "@nodetool-ai/canvas-stage";
import { useEffect, useState } from "react";
import type { BoardPort } from "../board/ports.ts";
import type { Card, MediaKind } from "../contract.ts";
import styles from "./board.module.css";

export function CardImage({
	data,
	labels,
	readImage,
}: {
	data: CoreImageData & { readonly card?: Card };
	labels: StageLabels;
	readImage: BoardPort["readImage"];
}) {
	const [retry, setRetry] = useState(false);
	const [src, setSrc] = useState<string | null>();
	const mediaKind: MediaKind =
		data.card?.body.kind === "image" && data.card.body.mediaKind ? data.card.body.mediaKind : "image";
	useEffect(() => {
		if (src !== undefined) {
			return;
		}
		let active = true;
		void readImage(data.mediaId, retry).then((value) => {
			if (active) {
				setSrc(value);
			}
		});
		return () => {
			active = false;
		};
	}, [readImage, data.mediaId, src, retry]);
	if (src === null) {
		return (
			<button
				type="button"
				className={styles.retry}
				data-stage-interactive="drag select"
				onClick={() => {
					setRetry(true);
					setSrc(undefined);
				}}
			>
				{labels.loadImageError} {labels.retry}
			</button>
		);
	}
	if (!src) {
		return <span>{data.alt}</span>;
	}
	if (mediaKind === "video") {
		return (
			<video
				src={src}
				controls
				preload="metadata"
				aria-label={data.alt}
				data-stage-interactive="drag select"
				className={styles.media}
				onError={() => setSrc(null)}
			>
				<track kind="captions" />
			</video>
		);
	}
	if (mediaKind === "audio") {
		return (
			<div className={styles.audioCard} data-stage-interactive="drag select">
				<span>{data.alt}</span>
				<audio src={src} controls preload="metadata" aria-label={data.alt} onError={() => setSrc(null)}>
					<track kind="captions" />
				</audio>
			</div>
		);
	}
	return <img draggable={false} src={src} alt={data.alt} onError={() => setSrc(null)} />;
}

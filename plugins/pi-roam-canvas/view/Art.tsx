import type { CoreImageData, StageLabels } from "@nodetool-ai/canvas-stage";
import { useEffect, useState } from "react";
import type { BoardPort } from "../board/ports.ts";
import styles from "./board.module.css";

export function CardImage({
	data,
	labels,
	readImage,
}: {
	data: CoreImageData;
	labels: StageLabels;
	readImage: BoardPort["readImage"];
}) {
	const [retry, setRetry] = useState(false);
	const [src, setSrc] = useState<string | null>();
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
	return <img draggable={false} src={src} alt={data.alt} onError={() => setSrc(null)} />;
}

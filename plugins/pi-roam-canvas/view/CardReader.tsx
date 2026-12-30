import { SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Card } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./board.module.css";

export function CardReader({ card, close }: { card?: Card; close(): void }) {
	const { t } = useMessages(messages);
	const body = card?.body;
	const reading = body && "text" in body ? body : null;
	return (
		<SheetFrame title={reading ? t(reading.kind) : t("kindTitle")} onClose={close}>
			<article className={styles.reader} data-canvas-reader="">
				{reading ? reading.text : t("cardRemoved")}
			</article>
		</SheetFrame>
	);
}

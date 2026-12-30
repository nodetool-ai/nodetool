import { Buffer } from "node:buffer";
import { arr, int, obj, type Static } from "@earendil-works/pi-roam/v1";
import type { Card } from "../contract.ts";

const PAGE_BYTES = 48 * 1024;
export const CardIndex = arr(obj({ z: int(), stamp: int(), bytes: int() }));
export type CardIndex = Static<typeof CardIndex>;

/** Compact z-order metadata lets a transactional read count the tail without decoding its cards. */
export function indexCard(card: Card, stamp: number): CardIndex[number] {
	return { z: card.z, stamp, bytes: Buffer.byteLength(JSON.stringify(card)) };
}

/** Include a first oversized stroke whole so every cursor advances. */
export function pageWindow(index: CardIndex, after = -1, limit = 32) {
	const start = index.findIndex((row) => row.z > after);
	if (start < 0) {
		return { count: 0, more: 0 };
	}
	let bytes = 2;
	let end = start;
	while (end < index.length && end - start < limit) {
		bytes += index[end].bytes + Number(end !== start);
		if (bytes > PAGE_BYTES && end > start) {
			break;
		}
		end++;
	}
	return {
		count: end - start,
		more: index.length - end,
		...(end < index.length && { next: index[end - 1].z }),
	};
}

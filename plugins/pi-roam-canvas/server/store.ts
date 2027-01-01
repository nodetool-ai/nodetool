import {
	and,
	arr,
	eq,
	evolveTable,
	type FacetHost,
	gt,
	int,
	json,
	lit,
	method,
	nullable,
	num,
	obj,
	oneOf,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	type Tx,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "../board/limits.ts";
import {
	Applied,
	CanvasId,
	Card,
	CardId,
	CardPage,
	Changes,
	ImageData,
	ImageInput,
	MAX_POINTS,
	MAX_TEXT,
	Palette,
	Point,
	readPageParams,
} from "../contract.ts";
import { canvasPlugin } from "../plugin.ts";
import { type Action, emptyBoard, invalidEdit, Metadata, planEdit, Snapshot, Targets } from "./history.ts";
import { imageBytes } from "./image.ts";
import { CardIndex, pageWindow } from "./pages.ts";

const Board = obj({ board: CanvasId });
const caller = { board: CanvasId, actor: str() };
const HistoryHeads = obj({ undo: arr(str()), redo: arr(str()) });

export const Store = canvasPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		cards: queries(Card, { onBoard: Board }),
		history: queries(HistoryHeads, { onBoard: Board }),
		apply: method(obj({ ...caller, changes: Changes }), Applied),
		step: method(obj({ ...caller, direction: oneOf("undo", "redo") }), Applied),
		importImage: method(obj({ ...caller, image: ImageInput }), Applied),
		readImage: method(obj({ board: CanvasId, mediaId: CardId }), ImageData),
		readPage: method(obj({ board: CanvasId, ...readPageParams }), CardPage),
		drop: method(Board),
	},
});

const v1Stroke = num({ min: 0.25, max: 64 });
const v1Text = str({ max: MAX_TEXT });
const v1Coordinate = num({ min: MIN_COORDINATE, max: MAX_COORDINATE });
const v1Extent = num({ min: MIN_EXTENT, max: MAX_EXTENT });
const CardBodyV1 = union([
	obj({ kind: lit("note"), text: v1Text }),
	obj({ kind: lit("text"), text: v1Text }),
	obj({ kind: lit("frame"), text: v1Text }),
	obj({ kind: lit("ink"), points: arr(Point, { min: 2, max: MAX_POINTS }), width: v1Stroke }),
	obj({ kind: lit("arrow"), from: Point, to: Point, width: v1Stroke }),
	obj({ kind: lit("image"), mediaId: CardId, alt: v1Text }),
]);
const CardContentV1 = obj({
	x: v1Coordinate,
	y: v1Coordinate,
	width: v1Extent,
	height: v1Extent,
	color: Palette,
	body: CardBodyV1,
});
const SnapshotV1 = obj({ stamp: int(), z: int(), content: CardContentV1 });
const TargetsV1 = arr(nullable(SnapshotV1));

const CardsV1 = canvasPlugin.table("cards", {
	version: 1,
	columns: { board: CanvasId, id: str(), z: int(), version: int(), state: json(SnapshotV1, { version: 1 }) },
	key: ["board", "id"],
	indexes: { by_z: ["board", "z"] },
});
const Cards = evolveTable(CardsV1, (t) =>
	t.json("state", json(Snapshot, { version: 2, migrate: (old) => old as Static<typeof Snapshot> })),
);
const Boards = canvasPlugin.table("boards", {
	version: 1,
	columns: { board: CanvasId, meta: json(Metadata, { version: 1 }) },
	key: ["board"],
});
const JournalV1 = canvasPlugin.table("journal", {
	version: 1,
	columns: { board: CanvasId, id: int(), targets: json(TargetsV1, { version: 1 }) },
	key: ["board", "id"],
});
const Journal = evolveTable(JournalV1, (t) =>
	t.json("targets", json(Targets, { version: 2, migrate: (old) => old as Static<typeof Targets> })),
);
const Heads = canvasPlugin.table("heads", {
	version: 1,
	columns: { board: CanvasId, availability: json(HistoryHeads, { version: 1 }) },
	key: ["board"],
});
const Indexes = canvasPlugin.table("card-index", {
	version: 1,
	columns: { board: CanvasId, order: json(CardIndex, { version: 1 }) },
	key: ["board"],
});
const Images = canvasPlugin.table("images", {
	version: 1,
	columns: { board: CanvasId, mediaId: str(), src: str() },
	key: ["board", "mediaId"],
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const cards = self.table(Cards);
		const boards = self.table(Boards);
		const journal = self.table(Journal);
		const heads = self.table(Heads);
		const indexes = self.table(Indexes);
		const images = self.table(Images);

		async function edit(tx: Tx, board: CanvasId, actor: string, action: Action) {
			const meta = (await tx.get(boards, { board }))?.meta ?? emptyBoard();
			const current = { ...meta, order: (await tx.get(indexes, { board }))?.order ?? [] };
			const plan = await planEdit(
				current,
				actor,
				action,
				(id) => tx.get(cards, { board, id }),
				async (id) => (await tx.get(journal, { board, id }))?.targets,
			);
			if (plan.writes.size === 0) {
				return plan.result;
			}
			for (const [id, state] of plan.writes) {
				if (state) {
					tx.put(cards, { board, id, z: state.z, version: plan.meta.revision, state });
				} else {
					tx.delete(cards, { board, id });
				}
			}
			for (const mediaId of plan.expired) {
				tx.delete(images, { board, mediaId });
			}
			for (const id of plan.discarded) {
				tx.delete(journal, { board, id });
			}
			if (plan.entry) {
				tx.put(journal, { board, ...plan.entry });
			}
			tx.put(heads, { board, availability: plan.heads });
			const { order, ...next } = plan.meta;
			tx.put(indexes, { board, order });
			tx.put(boards, { board, meta: next });
			return plan.result;
		}

		return {
			cards: self.queries(
				cards,
				{
					map: ({ id, version, z, state }) => ({ id, z, version, ...state.content }),
					reads: ["id", "version", "z", "state"],
				},
				{
					onBoard: ({ board }: { board: CanvasId }) =>
						query(Cards)
							.where((row) => eq(row.board, board))
							.orderBy((row) => row.z, "asc"),
				},
			),
			history: self.queries(
				heads,
				{
					map: ({ availability }) => availability,
					reads: ["availability"],
				},
				{
					onBoard: ({ board }: { board: CanvasId }) => query(Heads).where((row) => eq(row.board, board)),
				},
			),
			apply: ({ board, actor, changes }, ctx) =>
				self.tx((tx) => edit(tx, board, actor, { kind: "apply", changes }), ctx),
			step: ({ board, actor, direction }, ctx) => self.tx((tx) => edit(tx, board, actor, { kind: direction }), ctx),
			importImage: ({ board, actor, image }, ctx) => {
				const { id, src, alt, ...layout } = image;
				const bytes = imageBytes(src);
				const mediaId = uuidv7();
				return self.tx(async (tx) => {
					const result = await edit(tx, board, actor, {
						kind: "apply",
						changes: [{ id, expectedVersion: 0, card: { ...layout, body: { kind: "image", mediaId, alt } } }],
						image: { id: mediaId, bytes },
					});
					tx.put(images, { board, mediaId, src });
					return result;
				}, ctx);
			},
			readImage: ({ board, mediaId }, ctx) =>
				self.tx(async (tx) => {
					const image = await tx.get(images, { board, mediaId });
					if (!image) {
						throw invalidEdit("invalidCard");
					}
					return { src: image.src };
				}, ctx),
			readPage: ({ board, after = -1, limit }, ctx) =>
				self.tx(async (tx) => {
					const index = (await tx.get(indexes, { board }))?.order ?? [];
					const { count, ...cursor } = pageWindow(index, after, limit);
					if (count === 0) {
						return { cards: [], more: 0 };
					}
					const rows = await tx.page(
						cards,
						query(Cards)
							.where((row) => and(eq(row.board, board), gt(row.z, after)))
							.orderBy((row) => row.z, "asc"),
						count,
					);
					return {
						cards: rows.items.map(({ id, z, version, state }) => ({ id, z, version, ...state.content })),
						...cursor,
					};
				}, ctx),
			drop: ({ board }, ctx) =>
				self.tx((tx) => {
					tx.deleteWhere(cards, (row) => eq(row.board, board));
					tx.deleteWhere(images, (row) => eq(row.board, board));
					tx.deleteWhere(journal, (row) => eq(row.board, board));
					tx.delete(heads, { board });
					tx.delete(boards, { board });
					tx.delete(indexes, { board });
					return null;
				}, ctx),
		};
	});
}

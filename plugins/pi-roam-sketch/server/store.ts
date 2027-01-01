import {
	and,
	arr,
	bool,
	eq,
	type FacetHost,
	gt,
	int,
	json,
	method,
	obj,
	oneOf,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import {
	Change,
	Draw,
	ImageData,
	ImageInput,
	Ink,
	LayerNumber,
	MAX_PAGE,
	Page,
	Paper,
	pageParams,
	Revision,
	SketchId,
	Stroke,
} from "../contract.ts";
import { sketchPlugin } from "../plugin.ts";
import { type Action, Book, editBook, emptyBook, headsOf, paperOf, refused } from "./history.ts";
import { checkImage } from "./image.ts";

const OnDrawing = obj({ drawing: SketchId });
const writer = { drawing: SketchId, actor: str() };
const Status = obj({ paper: Paper, undo: arr(str()), redo: arr(str()) });

export const Store = sketchPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		pages: queries(Status, { onDrawing: OnDrawing }),
		strokes: queries(Stroke, { onDrawing: OnDrawing }),
		draw: method(obj({ ...writer, draw: Draw }), Paper),
		apply: method(obj({ ...writer, expectedRevision: Revision, change: Change }), Paper),
		importImage: method(obj({ ...writer, image: ImageInput }), Paper),
		step: method(obj({ ...writer, expectedRevision: Revision, direction: oneOf("undo", "redo") }), Paper),
		readImage: method(obj({ drawing: SketchId, layer: LayerNumber }), ImageData),
		readPage: method(obj({ drawing: SketchId, ...pageParams }), Page),
		drop: method(OnDrawing),
	},
});

const Books = sketchPlugin.table("books", {
	version: 1,
	columns: { drawing: SketchId, book: json(Book, { version: 1 }), status: json(Status, { version: 1 }) },
	key: ["drawing"],
});
const Paths = sketchPlugin.table("paths", {
	version: 1,
	columns: {
		drawing: SketchId,
		id: str(),
		layer: int(),
		order: int(),
		visible: bool(),
		ink: json(Ink, { version: 1 }),
	},
	key: ["drawing", "id"],
	indexes: { by_order: ["drawing", "visible", "order"] },
});
const Images = sketchPlugin.table("images", {
	version: 1,
	columns: { drawing: SketchId, layer: int(), src: str() },
	key: ["drawing", "layer"],
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const books = self.table(Books);
		const paths = self.table(Paths);
		const images = self.table(Images);

		async function commit(tx: Tx, drawing: SketchId, actor: string, action: Action) {
			const current = (await tx.get(books, { drawing }))?.book ?? emptyBook();
			const { book, before, after, paths: added } = editBook(current, actor, action);
			const paper = paperOf(book);
			if (book === current) {
				return paper;
			}
			for (const id of before.strokes) {
				if (!after.strokes.has(id)) {
					tx.delete(paths, { drawing, id });
				} else if (before.visible.has(id) !== after.visible.has(id)) {
					tx.update(paths, { drawing, id }, { visible: after.visible.has(id) });
				}
			}
			for (const layer of before.images) {
				if (!after.images.has(layer)) {
					tx.delete(images, { drawing, layer });
				}
			}
			for (const stroke of added) {
				tx.put(paths, { drawing, ...stroke, visible: true });
			}
			tx.put(books, { drawing, book, status: { paper, ...headsOf(book) } });
			return paper;
		}

		const readPaper = async (tx: Tx, drawing: SketchId) =>
			(await tx.get(books, { drawing }))?.status.paper ?? paperOf(emptyBook());

		return {
			pages: self.queries(
				books,
				{ map: ({ status }) => status, reads: ["status"] },
				{
					onDrawing: ({ drawing }: { drawing: SketchId }) => query(Books).where((row) => eq(row.drawing, drawing)),
				},
			),
			strokes: self.queries(
				paths,
				{
					map: ({ id, layer, order, ink }) => ({ id, layer, order, ink }),
					reads: ["id", "layer", "order", "ink"],
				},
				{
					onDrawing: ({ drawing }: { drawing: SketchId }) =>
						query(Paths)
							.where((row) => and(eq(row.drawing, drawing), eq(row.visible, true)))
							.orderBy((row) => row.order, "asc"),
				},
			),
			draw: ({ drawing, actor, draw }, ctx) =>
				self.tx((tx) => commit(tx, drawing, actor, { kind: "draw", draw }), ctx),
			apply: ({ drawing, actor, change, expectedRevision }, ctx) =>
				self.tx((tx) => commit(tx, drawing, actor, { kind: "apply", change, expectedRevision }), ctx),
			step: ({ drawing, actor, direction, expectedRevision }, ctx) =>
				self.tx((tx) => commit(tx, drawing, actor, { kind: direction, expectedRevision }), ctx),
			importImage: ({ drawing, actor, image }, ctx) => {
				const storedSrc = image.mediaId ? `nodetool:${image.mediaId}` : image.src;
				if (!storedSrc) {
					throw refused("badImage");
				}
				if (!image.mediaId) {
					checkImage(storedSrc);
				}
				return self.tx(async (tx) => {
					const paper = await commit(tx, drawing, actor, {
						kind: "image",
						expectedRevision: image.expectedRevision,
						name: image.name,
					});
					tx.put(images, { drawing, layer: paper.revision, src: storedSrc });
					return paper;
				}, ctx);
			},
			readImage: ({ drawing, layer }, ctx) =>
				self.tx(async (tx) => {
					const paper = await readPaper(tx, drawing);
					if (!paper.layers.some((item) => item.id === layer && item.image)) {
						throw refused("changed");
					}
					const image = await tx.get(images, { drawing, layer });
					if (!image) {
						throw refused("badImage");
					}
					return { src: image.src };
				}, ctx),
			readPage: ({ drawing, after = 0, limit = MAX_PAGE }, ctx) =>
				self.tx(async (tx) => {
					const paper = await readPaper(tx, drawing);
					const rows = await tx.page(
						paths,
						query(Paths)
							.where((row) => and(eq(row.drawing, drawing), eq(row.visible, true), gt(row.order, after)))
							.orderBy((row) => row.order, "asc"),
						limit + 1,
					);
					const strokes: Stroke[] = [];
					let points = 0;
					for (const { id, order, layer, ink } of rows.items) {
						if (strokes.length && (points + ink.points.length > 1024 || strokes.length >= limit)) {
							break;
						}
						strokes.push({ id, order, layer, ink });
						points += ink.points.length;
					}
					const last = strokes.at(-1);
					return { paper, strokes, ...(last && strokes.length < rows.items.length && { next: last.order }) };
				}, ctx),
			drop: ({ drawing }, ctx) =>
				self.tx((tx) => {
					tx.delete(books, { drawing });
					tx.deleteWhere(paths, (row) => eq(row.drawing, drawing));
					tx.deleteWhere(images, (row) => eq(row.drawing, drawing));
					return null;
				}, ctx),
		};
	});
}

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	listOf,
	lit,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "./board/limits.ts";
import { messages } from "./messages.ts";
import { canvasPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const MAX_CARDS = 1_000;
export const MAX_CHANGES = 64;
export const MAX_POINTS = 2_048;
export const MAX_TEXT = 4_000;
export const MAX_IMAGE_BYTES = 512 * 1_024;
export const MAX_IMAGE_PIXELS = 16_777_216;
export const MAX_IMAGES_BYTES = 16 * 1_024 * 1_024;

export const Palette = oneOf("neutral", "yellow", "blue", "green", "pink", "purple");
export type Palette = Static<typeof Palette>;
export const CardId = str({ min: 1, max: 96 });
export type CardId = Static<typeof CardId>;
const unit = num({ min: 0, max: 1 });
/** Local coordinates scale with the card when a drawing is resized. */
export const Point = obj({ x: unit, y: unit });
export type Point = Static<typeof Point>;
const stroke = num({ min: 0.25, max: 64 });
const text = str({ max: MAX_TEXT });

export const CardBody = union([
	obj({ kind: lit("note"), text }),
	obj({ kind: lit("text"), text }),
	obj({ kind: lit("frame"), text }),
	obj({ kind: lit("ink"), points: arr(Point, { min: 2, max: MAX_POINTS }), width: stroke }),
	obj({ kind: lit("arrow"), from: Point, to: Point, width: stroke }),
	obj({ kind: lit("image"), mediaId: CardId, alt: text }),
]);
export type CardBody = Static<typeof CardBody>;

const coordinate = num({ min: MIN_COORDINATE, max: MAX_COORDINATE });
const extent = num({ min: MIN_EXTENT, max: MAX_EXTENT });
const layout = { x: coordinate, y: coordinate, width: extent, height: extent, color: Palette };
export const CardContent = obj({ ...layout, body: CardBody });
export type CardContent = Static<typeof CardContent>;
export const Card = obj({ ...layout, body: CardBody, id: CardId, z: int(), version: int({ min: 1 }) });
export type Card = Static<typeof Card>;

/** Version zero creates a new ID. A null card removes an existing version. */
export const CardChange = obj({ id: CardId, expectedVersion: int({ min: 0 }), card: nullable(CardContent) });
export type CardChange = Static<typeof CardChange>;
export const Changes = arr(CardChange, { min: 1, max: MAX_CHANGES });
export const Applied = obj({ cards: arr(Card) });
export type Applied = Static<typeof Applied>;
export const MAX_PAGE = 64;
export const readPageParams = { after: opt(int()), limit: opt(int({ min: 1, max: MAX_PAGE })) };
export const CardPage = obj({ cards: arr(Card), more: int({ min: 0 }), next: opt(int()) });
export type CardPage = Static<typeof CardPage>;

const src = str({ min: 1, max: 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 32 });
export const ImageInput = obj({ id: CardId, ...layout, alt: text, src });
export type ImageInput = Static<typeof ImageInput>;
export const ImageData = obj({ src });

export const CanvasView = canvasPlugin.view("board");
export const CanvasKind = canvasPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	input: obj({}),
	state: {
		cards: listOf(Card),
		canUndo: bool(),
		canRedo: bool(),
	},
	methods: {
		apply: method(obj({ changes: Changes }), Applied),
		importImage: method(ImageInput, Applied),
		readImage: method(obj({ mediaId: CardId }), ImageData),
		readPage: method(obj(readPageParams), CardPage),
		undo: method(obj({}), Applied),
		redo: method(obj({}), Applied),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["cards", "canUndo", "canRedo", "readImage", "readPage"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "apply", "importImage", "undo", "redo"],
			atLeast: participant,
		},
	},
});
export type CanvasId = IdOf<typeof CanvasKind>;
export const CanvasId = str<CanvasId>();

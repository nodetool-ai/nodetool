import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { LayersIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { CanvasKind, CanvasView } from "./contract.ts";
import { messages } from "./messages.ts";
import { BOARD_READ, BoardPage } from "./view/BoardPage.tsx";

export default defineFacet((_host, self) => {
	const title = messages.message("kindTitle");
	thingPage(self, CanvasKind, {
		title,
		icon: LayersIcon,
		views: [
			{ id: CanvasView, title: messages.message("view"), area: "main", component: BoardPage, read: BOARD_READ },
		],
	});
	thingMention(self, CanvasKind, { title, icon: LayersIcon });
	self.contribute(Translations, messages.translations);
});

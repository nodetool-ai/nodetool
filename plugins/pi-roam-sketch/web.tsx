import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { DrawIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { SketchKind, SketchView } from "./contract.ts";
import { messages } from "./messages.ts";
import { SKETCH_READ, SketchPage } from "./view/SketchPage.tsx";

export default defineFacet((_host, self) => {
	const title = messages.message("title");
	thingPage(self, SketchKind, {
		title,
		icon: DrawIcon,
		views: [{ id: SketchView, title, area: "main", component: SketchPage, read: SKETCH_READ }],
	});
	thingMention(self, SketchKind, { title, icon: DrawIcon });
	self.contribute(Translations, messages.translations);
});

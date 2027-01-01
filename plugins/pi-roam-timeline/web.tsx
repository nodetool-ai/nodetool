import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage, ViewAgendaIcon } from "@earendil-works/pi-roam/v1/web";
import { thingMention } from "@earendil-works/pi-roam/v1/web/mentions";
import { TimelineKind, TimelineView } from "./contract.ts";
import { messages } from "./messages.ts";
import { TIMELINE_READ, TimelinePage } from "./view/TimelinePage.tsx";

export default defineFacet((_host, self) => {
	const title = messages.message("kindTitle");
	thingPage(self, TimelineKind, {
		title,
		icon: ViewAgendaIcon,
		views: [{ id: TimelineView, title, area: "main", component: TimelinePage, read: TIMELINE_READ }],
	});
	thingMention(self, TimelineKind, { title, icon: ViewAgendaIcon });
	self.contribute(Translations, messages.translations);
});

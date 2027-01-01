import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind, ConnectionView } from "../contract.ts";
import { stagePlugin } from "./stage.ts";

it("renders NodeTool Connection admin form and saves config in a real Pi server", { skip: BROWSER_SKIP }, async () => {
	const staged = await stagePlugin();
	try {
		const page = await openPage({ plugins: [staged.dir], as: owner, viewport: DESKTOP }, context);
		const { browser, server } = page;
		try {
			assert.equal(server.errors.length, 0);
			const { pi: workspace } = await thingsStore(server.host, context);
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						ConnectionKind,
						{
							workspace,
							name: "NodeTool Connection",
							input: {},
							by: { kind: "person", person: page.as.person },
						},
						ctx,
					),
				context,
			);

			await page.open(`/w/${workspace}/t/${thing}?view=${ConnectionView}`);
			await browser.wait(`document.body.innerText.includes("NodeTool Connection")`);
			await browser.wait(`document.querySelector('section[aria-label="Admin configuration"]') !== null`);
			await browser.wait(`document.querySelector('section[aria-label="NodeTool sign-in"]') !== null`);

			// Fill in URL and daily USD budget, then save
			await browser.evaluate(`(() => {
					const urlInput = document.querySelector('input[aria-label="NodeTool server URL"]');
					const budgetInput = document.querySelector('input[aria-label="Daily USD budget"]');
					const setVal = (el, val) => {
						const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
						setter.call(el, val);
						el.dispatchEvent(new Event('input', { bubbles: true }));
						el.dispatchEvent(new Event('change', { bubbles: true }));
					};
					setVal(urlInput, 'http://127.0.0.1:7777');
					setVal(budgetInput, '5.00');
				})()`);

			await browser.click('section[aria-label="Admin configuration"] button');
			await browser.wait(`document.body.innerText.includes("Connection settings saved.")`);
			await browser.wait(`document.body.innerText.includes("$5.00/day")`);

			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await page.close(context);
		}
	} finally {
		await staged.cleanup();
	}
});

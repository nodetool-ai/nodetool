import { createRoot } from "react-dom/client";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import {
  StoryboardEditor,
  createStoryboardInstance,
  connectStoryboard
} from "@nodetool-ai/storyboard-editor";

const host = createMemoryHost({ projectId: "packed-project" });
const { id } = await host.storyboards.create({
  name: "Packed storyboard",
  projectId: host.projectId
});
const mount = document.createElement("main");
mount.style.height = "100vh";
document.body.append(mount);

async function waitForView(
  condition: () => boolean,
  description: string
): Promise<void> {
  const started = performance.now();
  while (!condition()) {
    if (performance.now() - started > 15000) {
      throw new Error(description + " " + mount.innerText.slice(0, 400));
    }
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  }
}

async function open(language: string) {
  const instance = createStoryboardInstance();
  const root = createRoot(mount);
  root.render(
    <StoryboardEditor
      host={host}
      instance={instance}
      documentId={id}
      language={language}
    />
  );
  await waitForView(
    () =>
      !!instance.store.getState().liveSessions[id]?.isReady() &&
      mount.textContent?.includes(
        language === "de" ? "Einstellung hinzufügen" : "Add shot"
      ) === true,
    "The storyboard or its locale did not load"
  );
  return { instance, close: () => root.unmount() };
}

const first = await open("en");
Array.from(mount.querySelectorAll("button"))
  .find((button) => button.textContent?.trim() === "Add shot")
  ?.click();
const field = () =>
  mount.querySelector<HTMLTextAreaElement>(
    '[data-testid="shot-edit-table"] textarea'
  );
await waitForView(
  () => Boolean(field()),
  "The storyboard input did not appear"
);
const input = field()!;
const setter = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  "value"
)?.set;
setter?.call(input, "Local");
input.dispatchEvent(new Event("input", { bubbles: true }));
await waitForView(
  () => first.instance.store.getState().boards[id].shots[0].action === "Local",
  "Typing did not change the storyboard"
);
if (!(await first.instance.flush()).ok) {
  throw new Error("The edit did not flush");
}
const second = createStoryboardInstance();
const connection = connectStoryboard(second, host, id);
if ((await connection.ready) !== "ready") {
  throw new Error("Second storyboard failed");
}
const state = second.store.getState();
state.updateShot(id, state.boards[id].shots[0].id, { action: "Remote" });
await second.flush();
await waitForView(
  () => field()?.value === "Remote",
  "The remote edit did not render"
);
first.instance.store.getState().undo(id);
await first.instance.flush();
await waitForView(
  () => field()?.value === "Local",
  "Undo did not restore the typed edit"
);
await first.instance.store.getState().checkpoint(id, { saveType: "manual" });
await connection.dispose();
first.close();
const next = await open("de");
await waitForView(() => field()?.value === "Local", "Reopening lost the edit");
next.close();
host.dispose();
document.body.dataset.ready = "true";

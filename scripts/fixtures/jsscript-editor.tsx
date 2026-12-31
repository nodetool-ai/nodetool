import { editor as first, host, id, mount, openEditor } from "../../examples/jsscript-editor/main";

async function waitForView(condition: () => boolean, description: string): Promise<void> {
  const started = performance.now();
  while (!condition()) {
    if (performance.now() - started > 15000) {
      throw new Error(description + " " + mount.innerText.slice(0, 400));
    }
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  }
}

async function waitForEditor({ instance }: typeof first, language: string) {
  await waitForView(() => !!mount.querySelector(".monaco-editor") &&
    Boolean(instance.store.getState().liveSessions[id]?.isReady()), "Monaco or WASM failed to load");
  await waitForView(() => mount.innerText.includes(language === "de" ? "Beschreibung" : "Description"),
    "Missing JS script translations");
}

await waitForEditor(first, "en");
const state = first.instance.store.getState();
if (state.scripts[id].document.code !== 'output("answer", 42);') {
  throw new Error("The standalone example did not load its initial script");
}
state.setCode(id, 'output("answer", inputs.input + 1);');
state.setPorts(id, { inputs: [{ name: "input", type: "int" }] });
if (!(await first.instance.flush()).ok) {
  throw new Error("Initial edit did not flush");
}
state.undo(id);
await first.instance.flush();
if (first.instance.store.getState().scripts[id].document.inputs.length !== 0) {
  throw new Error("Undo did not remove the port");
}
state.redo(id);
await first.instance.flush();
await state.checkpoint(id, { saveType: "manual" });
first.close();
const next = openEditor(mount, "de");
await waitForEditor(next, "de");
const saved = next.instance.store.getState().scripts[id].document;
if (saved.inputs[0]?.name !== "input" || saved.code !== 'output("answer", inputs.input + 1);') {
  throw new Error("Reopen lost the code or input port");
}
next.close();
host.dispose();
document.body.dataset.ready = "true";

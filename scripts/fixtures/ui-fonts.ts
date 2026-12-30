import "@nodetool-ai/ui/fonts";

for (const family of ["Inter", "JetBrains Mono"]) {
  const fonts = await document.fonts.load('400 1rem "' + family + '"', "NodeTool");
  if (!fonts.some((font) => font.status === "loaded")) {
    throw new Error("Missing packaged font " + family);
  }
}
document.body.dataset.ready = "true";

// Writes the save request for a fixture: the document with one clip moved.
//   node request.mjs <fixture-dir>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const document = JSON.parse(readFileSync(join(dir, "document.json"), "utf8"));
const write = (name, extra) => {
  // The host puts the call number here, so every save changes the document.
  document.clips[0].startMs = "$seq";
  writeFileSync(join(dir, name), JSON.stringify({ id: "$id", baseUpdatedAt: "$base", mutationId: "$mutation", editingInstance: "0123456789abcdef0123456789abcdef", ...extra, document }));
};
write("save.json", {});
write("save-snapshot.json", { forceSnapshot: true });
write("save-fail.json", { failInside: true });
write("save-alternative.json", { alternative: true });

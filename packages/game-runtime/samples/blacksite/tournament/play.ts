import { networkInterfaces } from "node:os";
import { parseArgs } from "node:util";
import { z } from "zod";
import { serve } from "./server.js";

const { values } = parseArgs({ options: { lan: { type: "boolean" }, port: { type: "string", default: "8894" } } });
const port = z.coerce.number().int().min(1).max(65535).parse(values.port);
await serve(values.lan ? "0.0.0.0" : "127.0.0.1", port);
process.stdout.write(`BLACKSITE  http://127.0.0.1:${port}/\n`);
if (values.lan) {
  for (const network of Object.values(networkInterfaces())) {
    for (const ip of network ?? []) {
      if (ip.family === "IPv4" && !ip.internal) {
        process.stdout.write(`LAN  http://${ip.address}:${port}/\n`);
      }
    }
  }
}

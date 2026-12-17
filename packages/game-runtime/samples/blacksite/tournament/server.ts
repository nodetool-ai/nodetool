import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { build } from "esbuild";
import { pack, unpack } from "msgpackr";
import { WebSocketServer, type WebSocket } from "ws";
import { assets } from "./arena.js";
import { Cup } from "./cup.js";
import { command, HZ } from "./protocol.js";

async function files() {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./client.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    write: false
  });
  const pages = new Map<string, [string, Uint8Array]>();
  pages.set("/client.js", ["text/javascript", bundle.outputFiles[0].contents]);
  pages.set("/", ["text/html", await readFile(new URL("./index.html", import.meta.url))]);
  const media: Record<string, [string, string[]]> = {
    glb: ["model/gltf-binary", ["facility", "rifle"]],
    ttf: ["font/ttf", ["font-display", "font-ui"]],
    wav: ["audio/wav", ["shot", "hit", "hurt", "reload", "victory", "destroyed"]],
    ogg: ["audio/ogg", ["score"]]
  };
  for (const [ext, [type, keys]] of Object.entries(media)) {
    for (const key of keys) {
      const binding = assets[key];
      const bytes = await readFile(new URL(`../assets/${binding.assetId}.${ext}`, import.meta.url));
      if (createHash("sha256").update(bytes).digest("hex") !== binding.digest) {
        throw new Error(`BLACKSITE asset changed: ${key}`);
      }
      pages.set("/" + key, [type, bytes]);
    }
  }
  return pages;
}

export async function serve(host: string, port: number) {
  const pages = await files();
  const http = createServer((req, res) => {
    const file = pages.get(req.url ?? "");
    if (req.url === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    if (req.method !== "GET" || !file) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": file[0],
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'self'; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'"
    });
    res.end(file[1]);
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 512, perMessageDeflate: false });
  const clients = new Map<WebSocket, number>();
  const cup = new Cup();
  http.on("upgrade", (req, socket, head) => {
    if (req.url !== "/cup" || req.headers.origin !== "http://" + req.headers.host || sockets.clients.size >= 12) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const timeout = setTimeout(() => ws.close(1008, "Join timed out"), 5000);
      let budget = 120;
      let since = performance.now();
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearTimeout(timeout);
        const id = clients.get(ws);
        if (id !== undefined) {
          cup.leave(id);
          clients.delete(ws);
        }
      });
      ws.on("message", (bytes, binary) => {
        const now = performance.now();
        budget = Math.min(120, budget + (now - since) * 0.09) - 1;
        since = now;
        if (!binary || budget < 0 || !Buffer.isBuffer(bytes)) {
          ws.close(1008, "Invalid traffic");
          return;
        }
        let raw: unknown;
        try {
          raw = unpack(bytes);
        } catch {
          ws.close(1007, "Invalid packet");
          return;
        }
        const parsed = command.safeParse(raw);
        if (!parsed.success) {
          ws.close(1008, "Invalid controls");
          return;
        }
        const msg = parsed.data;
        const id = clients.get(ws);
        if (msg.type === "join" && id === undefined) {
          const seat = cup.join(msg.name);
          if (seat < 0) {
            ws.close(4001, "Room full or between rounds. Try again shortly.");
            return;
          }
          clearTimeout(timeout);
          clients.set(ws, seat);
        } else if (id !== undefined && msg.type === "start") {
          cup.start(id);
        } else if (id !== undefined && msg.type === "input") {
          cup.input(id, msg);
        } else {
          ws.close(1008, "Join once before playing");
        }
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, resolve);
  });
  const address = http.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not start BLACKSITE");
  }
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    if (!clients.size) {
      last = now;
      return;
    }
    last = Math.max(last, now - 100);
    while (now - last >= 1000 / HZ) {
      last += 1000 / HZ;
      cup.step();
      if (cup.tick % 3 === 0) {
        for (const [ws, id] of clients) {
          if (ws.bufferedAmount < 32768) {
            ws.send(pack(cup.state(id)));
          }
        }
      }
    }
  }, 8);
  return {
    port: address.port,
    close: async () => {
      clearInterval(timer);
      for (const ws of sockets.clients) {
        ws.terminate();
      }
      sockets.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  };
}

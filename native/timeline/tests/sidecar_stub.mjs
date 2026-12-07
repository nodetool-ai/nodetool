// A stand-in for the provider sidecar of tst_sidecar. It follows contract D of
// docs/plans/native-apps/sidecar.md (section 4.1) with Node built-ins only:
// `--data-dir <folder>`, PORT, NODETOOL_SIDECAR_TOKEN and NODETOOL_DAEMON_PATH,
// GET /health without the token, and /ws with the bearer token in text mode.
//
// GET or POST /trpc/<name> answers from the JSON file NT_SIDECAR_STUB_TRPC,
// `{ "<name>": <data> }`, as `{"result":{"data":<data>}}` when the bearer token
// matches. A name not in the file answers the sidecar's NOT_FOUND error.
//
// POST /mcp answers each JSON-RPC message with `{"result":{"echo":<method>}}`
// and the header `Mcp-Session-Id: stub-session` when the bearer token
// matches, else with the sidecar's 401.
//
// attach_generation answers with an empty result, as for a take the store
// does not know.
//
// It writes what it saw to the JSON file NT_SIDECAR_STUB_RECORD after each
// event. It never writes the token: only its length, its form, and whether
// each upgrade carried it as the bearer. NT_SIDECAR_STUB_MODE=exit makes it
// fail before it listens. NT_SIDECAR_STUB_REFUSE_FIRST=1 answers the first
// /trpc call and the first /mcp message with the sidecar's 401, as for a
// token of an earlier start.
// The procedure `stub.exit` answers, then stops listening and exits with code 1
// after NT_SIDECAR_STUB_EXIT_DELAY_MS (default 1500), as the sidecar does when
// its daemon link gives up: the port is closed while the process still runs.
// With --exit-on-stdin-close it exits when its stdin closes, as the sidecar
// does when the app is gone. The record's `ended` names what ended it:
// "SIGTERM", "SIGINT" or "stdin".
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const token = process.env.NODETOOL_SIDECAR_TOKEN ?? "";
const record = {
  pid: process.pid,
  args: process.argv.slice(2),
  port: Number(process.env.PORT ?? 0),
  tokenLength: token.length,
  tokenIsHex64: /^[0-9a-f]{64}$/.test(token),
  daemonPath: process.env.NODETOOL_DAEMON_PATH ?? "",
  compileCache: process.env.NODE_COMPILE_CACHE ?? "",
  healthRequests: 0,
  upgrades: [],
  commands: [],
  trpc: [],
  mcp: [],
};
const save = () => {
  if (process.env.NT_SIDECAR_STUB_RECORD) {
    writeFileSync(process.env.NT_SIDECAR_STUB_RECORD, JSON.stringify(record));
  }
};
save();

if (token.length < 32) {
  console.error("stub sidecar: the token has fewer than 32 characters");
  process.exit(2);
}
if (process.env.NT_SIDECAR_STUB_MODE === "exit") {
  console.error("stub sidecar: the start fails on purpose");
  process.exit(3);
}

const frame = (opcode, payload) => {
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.from([0x80 | opcode, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
};
const sendJson = (socket, value) => socket.write(frame(0x1, Buffer.from(JSON.stringify(value))));

const handleText = (socket, text) => {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  record.commands.push({ command: message.command ?? "", request_id: message.request_id ?? "" });
  save();
  if (message.command === "set_mode") {
    sendJson(socket, { message: "Mode set to text" });
  } else if (message.command === "attach_generation") {
    sendJson(socket, { type: "rpc_response", request_id: message.request_id, command: message.command, result: { attachments: [] } });
  } else if (!["generate_media", "lookup_generations", "cancel_generation", "attach_generation", "generate_text", "transcribe_audio"].includes(message.command)) {
    sendJson(socket, { type: "error", request_id: message.request_id, error: "This needs a NodeTool server." });
  }
};

// Reads the client's frames: masked, unfragmented text, ping and close.
const readFrames = (socket) => {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0] & 0x0f;
      const masked = (pending[1] & 0x80) !== 0;
      let length = pending[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        length = Number(pending.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (pending.length < offset + maskLength + length) return;
      const mask = pending.subarray(offset, offset + maskLength);
      const payload = Buffer.from(pending.subarray(offset + maskLength, offset + maskLength + length));
      if (masked) {
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      }
      pending = pending.subarray(offset + maskLength + length);
      if (opcode === 0x1) handleText(socket, payload.toString("utf8"));
      else if (opcode === 0x9) socket.write(frame(0xa, payload));
      else if (opcode === 0x8) {
        socket.end(frame(0x8, Buffer.alloc(0)));
        return;
      }
    }
  });
};

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    record.healthRequests += 1;
    save();
    // The first answer is 503, as before the daemon connects, so the app polls.
    const ready = record.healthRequests > 1;
    response.writeHead(ready ? 200 : 503, { "content-type": "application/json" });
    response.end(JSON.stringify(ready ? { ok: true, service: "nodetool-sidecar" } : { ok: false }));
    return;
  }
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/mcp") {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      let message = {};
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        // Not JSON: the answer echoes no method.
      }
      const bearer = request.headers.authorization === `Bearer ${token}`;
      record.mcp.push({ method: request.method, bearer, rpc: message.method ?? "", session: request.headers["mcp-session-id"] ?? "" });
      save();
      if (!bearer || (process.env.NT_SIDECAR_STUB_REFUSE_FIRST === "1" && record.mcp.length === 1)) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "stub-session" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, result: { echo: message.method ?? "" } }));
    });
    return;
  }
  if (url.pathname.startsWith("/trpc/")) {
    const name = decodeURIComponent(url.pathname.slice("/trpc/".length));
    const bearer = request.headers.authorization === `Bearer ${token}`;
    record.trpc.push({ name, method: request.method, bearer, input: url.searchParams.get("input") });
    save();
    const reply = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (!bearer) return reply(401, { error: "Unauthorized" });
    if (process.env.NT_SIDECAR_STUB_REFUSE_FIRST === "1" && record.trpc.length === 1) {
      return reply(401, { error: "Unauthorized" });
    }
    if (name === "stub.exit") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ result: { data: null } }), () => {
        server.close();
        server.closeAllConnections();
        setTimeout(() => process.exit(1), Number(process.env.NT_SIDECAR_STUB_EXIT_DELAY_MS ?? 1500));
      });
      return;
    }
    const routes = process.env.NT_SIDECAR_STUB_TRPC ? JSON.parse(readFileSync(process.env.NT_SIDECAR_STUB_TRPC, "utf8")) : {};
    if (!Object.hasOwn(routes, name)) {
      return reply(404, {
        error: { message: "This needs a NodeTool server.", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404, path: name } },
      });
    }
    return reply(200, { result: { data: routes[name] } });
  }
  response.writeHead(404);
  response.end();
});

server.on("upgrade", (request, socket) => {
  const bearerMatches = request.headers.authorization === `Bearer ${token}`;
  record.upgrades.push({ path: request.url, bearerMatches });
  save();
  if (request.url !== "/ws" || !bearerMatches) {
    socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  const accept = createHash("sha1")
    .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  readFrames(socket);
});

const stop = (reason) => {
  record.ended = reason;
  save();
  server.close();
  process.exit(0);
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
if (process.argv.includes("--exit-on-stdin-close")) {
  for (const event of ["end", "close", "error"]) process.stdin.once(event, () => stop("stdin"));
  process.stdin.resume();
}

server.listen(record.port, "127.0.0.1", () => {
  console.log(`stub sidecar: listening on 127.0.0.1:${record.port}`);
});

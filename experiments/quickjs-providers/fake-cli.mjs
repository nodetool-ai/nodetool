// Fake subprocess fixture supporting 4 modes for testing Option B C++ host
// primitives (spawn, readLines, freeLoopbackPort, crypto, serveLoopbackJson):
//   --mode ndjson          Reads NDJSON on stdin, streams split NDJSON lines on stdout + stderr
//   --mode daemon --port N Starts a local HTTP daemon on 127.0.0.1:N (/health, /generate)
//   --mode mcp-client --port N --token T  Calls 127.0.0.1:N /tools (unauth + auth) and /mcp
//   --mode hold            Writes one NDJSON line and stays alive until SIGTERM

import http from "node:http";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const mode = flag("--mode");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (mode === "ndjson") {
  let stdinBuf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    stdinBuf += chunk;
  });
  process.stdin.on("end", async () => {
    const reqs = stdinBuf
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    process.stderr.write("fake-cli diagnostic line\n");

    const line1 = JSON.stringify({ type: "system", received: reqs.length }) + "\n";
    const line2Full = JSON.stringify({ type: "delta", text: "Hello from fake CLI" }) + "\r\n";
    const splitAt = Math.floor(line2Full.length / 2);
    const line3 = JSON.stringify({ type: "result", prompt: reqs[0]?.prompt ?? null, ok: true });

    process.stdout.write(line1);
    await sleep(5);
    // Split one JSON line across two writes + CRLF + trailing unterminated line.
    process.stdout.write(line2Full.slice(0, splitAt));
    await sleep(5);
    process.stdout.write(line2Full.slice(splitAt));
    await sleep(5);
    process.stdout.write(line3);
    process.exit(0);
  });
} else if (mode === "daemon") {
  const port = Number(flag("--port"));
  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ready" }));
      return;
    }
    if (req.url === "/generate" && req.method === "POST") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, echoPrompt: body.prompt, port }));
      });
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`listening:${port}\n`);
  });
  process.on("SIGTERM", () => {
    server.close(() => process.exit(0));
  });
} else if (mode === "mcp-client") {
  const port = Number(flag("--port"));
  const token = flag("--token");
  const base = `http://127.0.0.1:${port}`;
  const rUnauth = await fetch(`${base}/tools`, {
    method: "POST",
    headers: { authorization: "Bearer wrong-token", "content-type": "application/json" },
    body: "{}"
  });
  const rTools = await fetch(`${base}/tools`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}"
  });
  const toolsJson = await rTools.json();
  const rCall = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "get_weather", arguments: { city: "Berlin" } }
    })
  });
  const callJson = await rCall.json();
  process.stdout.write(
    JSON.stringify({
      unauthStatus: rUnauth.status,
      toolsStatus: rTools.status,
      tools: toolsJson.tools,
      callStatus: rCall.status,
      callResult: callJson
    }) + "\n"
  );
  process.exit(0);
} else if (mode === "hold") {
  process.stdout.write(JSON.stringify({ type: "ready" }) + "\n");
  // Stay open until killed by host.
  const keepAlive = setInterval(() => {}, 60_000);
  process.on("SIGTERM", () => {
    clearInterval(keepAlive);
    process.exit(143);
  });
} else {
  process.stderr.write(`Unknown mode: ${mode}\n`);
  process.exit(2);
}

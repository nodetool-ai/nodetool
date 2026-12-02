// Exercises all 5 Option B C++ host primitives inside native QuickJS-ng with
// zero JS polyfills:
//   S1: allowlist enforcement (__hostProcess.spawn rejects unlisted binaries)
//   S2: stdio NDJSON streaming (__hostProcess.spawn + C++ __hostProcess.readLines)
//   S3: local HTTP daemon (__hostProcess.freeLoopbackPort + spawn + C++ fetch + kill)
//   S4: loopback JSON bridge + Web Crypto (crypto.getRandomValues + randomUUID +
//       crypto.timingSafeEqual + __hostHttp.serveLoopbackJson)
//   S5: held subprocess cancellation (spawn + readLines + kill("SIGTERM") + exit)

const args = JSON.parse(globalThis.__exp.argsJson);
const { testCase, nodeBin, fakeCliPath } = args;

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

if (testCase === "S1") {
  let caught = null;
  try {
    globalThis.__hostProcess.spawn("/bin/sh", ["-c", "echo nope"]);
  } catch (err) {
    caught = String(err?.message ?? err);
  }
  globalThis.__exp.report(JSON.stringify({ case: "S1", caught }));
} else if (testCase === "S2") {
  const proc = globalThis.__hostProcess.spawn(nodeBin, [fakeCliPath, "--mode", "ndjson"]);
  proc.write(JSON.stringify({ type: "user", prompt: "hello-ndjson" }) + "\n");
  proc.end();

  const stdoutLines = [];
  for await (const line of globalThis.__hostProcess.readLines(proc.stdout)) {
    stdoutLines.push(JSON.parse(line));
  }
  const stderrLines = [];
  for await (const line of globalThis.__hostProcess.readLines(proc.stderr)) {
    stderrLines.push(line);
  }
  const exit = await proc.exit;
  globalThis.__exp.report(JSON.stringify({ case: "S2", stdoutLines, stderrLines, exit }));
} else if (testCase === "S3") {
  const port = globalThis.__hostProcess.freeLoopbackPort();
  const proc = globalThis.__hostProcess.spawn(nodeBin, [
    fakeCliPath,
    "--mode",
    "daemon",
    "--port",
    String(port)
  ]);

  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  let generated = null;
  if (ready) {
    const res = await fetch(`http://127.0.0.1:${port}/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "local-daemon-prompt" })
    });
    generated = await res.json();
  }

  proc.kill("SIGTERM");
  const exit = await proc.exit;
  globalThis.__exp.report(JSON.stringify({ case: "S3", port, ready, generated, exit }));
} else if (testCase === "S4") {
  const uuid = globalThis.crypto.randomUUID();
  const rawToken = new Uint8Array(32);
  globalThis.crypto.getRandomValues(rawToken);
  const token = bytesToHex(rawToken);
  const encoder = new TextEncoder();
  const expectedAuth = encoder.encode(`Bearer ${token}`);

  const server = globalThis.__hostHttp.serveLoopbackJson(async (req) => {
    const authHeader = encoder.encode(req.headers.authorization ?? "");
    const authorized =
      authHeader.length === expectedAuth.length &&
      globalThis.crypto.timingSafeEqual(authHeader, expectedAuth);
    if (!authorized) {
      return { status: 401, body: { error: "unauthorized" } };
    }
    if (req.url === "/tools") {
      return { status: 200, body: { tools: [{ name: "get_weather" }] } };
    }
    if (req.url === "/mcp") {
      const msg = JSON.parse(req.body);
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: msg.id,
          result: { city: msg.params?.arguments?.city, tempC: 18 }
        }
      };
    }
    return { status: 404, body: { error: "not found" } };
  });

  const proc = globalThis.__hostProcess.spawn(nodeBin, [
    fakeCliPath,
    "--mode",
    "mcp-client",
    "--port",
    String(server.port),
    "--token",
    token
  ]);
  const lines = [];
  for await (const line of globalThis.__hostProcess.readLines(proc.stdout)) {
    lines.push(JSON.parse(line));
  }
  const exit = await proc.exit;
  server.close();
  globalThis.__exp.report(
    JSON.stringify({
      case: "S4",
      uuid,
      tokenLength: token.length,
      serverPort: server.port,
      clientOutput: lines[0] ?? null,
      exit
    })
  );
} else if (testCase === "S5") {
  const proc = globalThis.__hostProcess.spawn(nodeBin, [fakeCliPath, "--mode", "hold"]);
  const lines = [];
  for await (const line of globalThis.__hostProcess.readLines(proc.stdout)) {
    lines.push(JSON.parse(line));
    proc.kill("SIGTERM");
    break;
  }
  const exit = await proc.exit;
  globalThis.__exp.report(JSON.stringify({ case: "S5", lines, exit }));
} else {
  throw new Error(`Unknown subprocess case: ${testCase}`);
}

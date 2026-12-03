// Extended fake provider routes covering all 59 HTTP providers in NodeTool
// (OpenAI-compat, Responses API, Bedrock EventStream, Ollama NDJSON, embeddings,
// image/video/audio/3D/ASR/MCP endpoints, and shared fake CDN).

import { encodeEventStreamMessage } from "../../packages/runtime/dist/providers/bedrock-transport.js";
import { FAKE_CDN_ORIGIN } from "./providers-catalog.mjs";

export const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

// Minimal valid MP4 ftyp header bytes (enough for binary parity checks).
export const TINY_MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32
]);

// Valid 12-byte glTF binary (GLB) header.
export const TINY_GLB = Buffer.from([
  0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00,
  0x0c, 0x00, 0x00, 0x00
]);

// Minimal MP3 frame header bytes.
export const TINY_MP3 = Buffer.from([
  0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
]);

// Valid 52-byte IEEE 32-bit float stereo WAV (required by AceStepProvider).
export function makeFloat32Wav() {
  const buf = Buffer.alloc(52);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(44, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // fmt chunk size
  buf.writeUInt16LE(3, 20); // IEEE float (format = 3)
  buf.writeUInt16LE(2, 22); // 2 channels
  buf.writeUInt32LE(48000, 24); // sample rate
  buf.writeUInt32LE(48000 * 2 * 4, 28); // byte rate
  buf.writeUInt16LE(8, 32); // block align
  buf.writeUInt16LE(32, 34); // bits per sample = 32
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(8, 40); // 1 stereo float frame
  buf.writeFloatLE(0.0, 44);
  buf.writeFloatLE(0.0, 48);
  return buf;
}

export const TINY_FLOAT_WAV = makeFloat32Wav();

function sendJson(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(obj));
}

function registerHeld(req, res, state, vendor) {
  state.heldConnections.add(res);
  const onClose = () => {
    if (state.heldConnections.delete(res)) {
      state.heldClosedCount += 1;
      state.heldClosedByVendor[vendor] =
        (state.heldClosedByVendor[vendor] ?? 0) + 1;
    }
  };
  req.on("close", onClose);
  res.on("close", onClose);
}

export function classifyExtendedVendor(pathname) {
  if (pathname.startsWith("/cdn/")) return { vendor: "cdn", group: "cdn" };
  if (pathname.startsWith("/compat/")) {
    const id = pathname.slice("/compat/".length).split("/")[0];
    return { vendor: id, group: "compat" };
  }
  if (pathname.startsWith("/meta/")) return { vendor: "meta", group: "responses" };
  if (pathname.startsWith("/codex/")) return { vendor: "codex", group: "responses" };
  if (pathname.startsWith("/gemini_vertex/")) return { vendor: "gemini_vertex", group: "gemini" };
  if (pathname.startsWith("/bedrock/")) return { vendor: "bedrock", group: "bedrock" };
  if (pathname.startsWith("/ollama/")) return { vendor: "ollama", group: "ollama" };
  if (pathname.startsWith("/embed/")) {
    const id = pathname.slice("/embed/".length).split("/")[0];
    return { vendor: id, group: "embed" };
  }
  if (pathname.startsWith("/media/")) {
    const id = pathname.slice("/media/".length).split("/")[0];
    return { vendor: id, group: "media" };
  }
  return null;
}

export function handleExtendedRoute({
  req,
  res,
  url,
  vendor,
  group,
  scenario,
  isStream,
  parsedBody,
  bodyText,
  state,
  writeChunked
}) {
  // --- Fake CDN downloads (public https:// URL rewritten via originMap) ---
  if (group === "cdn") {
    if (url.pathname.endsWith(".png")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(TINY_PNG);
      return true;
    }
    if (url.pathname.endsWith(".mp4")) {
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(TINY_MP4);
      return true;
    }
    if (url.pathname.endsWith(".glb")) {
      res.writeHead(200, { "content-type": "model/gltf-binary" });
      res.end(TINY_GLB);
      return true;
    }
    if (url.pathname.endsWith(".wav")) {
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(TINY_FLOAT_WAV);
      return true;
    }
    return false;
  }

  // --- Model discovery GET .../models for DiscoveredCompatProvider / AtlasCloud / Opper / Requesty ---
  if (group === "compat" && req.method === "GET" && url.pathname.endsWith("/models")) {
    const modelIds = [
      "atlas-chat-1",
      "morse-chat-1",
      "opper/chat-1",
      "openai/gpt-4o-mini",
      "runcrate-chat-1",
      "stdcmpt-chat-1",
      "uberllm-chat-1",
      "gpt-4o-mini"
    ];
    sendJson(res, 200, {
      object: "list",
      data: modelIds.map((id) => ({
        id,
        object: "model",
        capabilities: { tool_calling: true, function_calling: true },
        supported_parameters: ["tools", "tool_choice"],
        tools: true
      }))
    });
    return true;
  }

  // --- OpenAI Responses API (/meta/ and /codex/) ---
  if (group === "responses") {
    const model = parsedBody.model ?? (vendor === "meta" ? "muse-spark-1.3" : "gpt-5.1-codex");
    if (!isStream) {
      sendJson(res, 200, {
        id: `resp_${vendor}_1`,
        model,
        output_text: `Hello from fake ${vendor}.`,
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: `Hello from fake ${vendor}.` }]
          }
        ],
        usage: {
          input_tokens: 11,
          output_tokens: 6,
          input_tokens_details: { cached_tokens: 0 }
        }
      });
      return true;
    }

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive"
    });
    res.flushHeaders();

    if (scenario === "hold") {
      registerHeld(req, res, state, vendor);
      res.write(`data: ${JSON.stringify({ type: "response.created", response: { id: `resp_${vendor}_hold` } })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hold-start" })}\n\n`);
      return true;
    }

    if (scenario === "tool") {
      const ev0 = `data: ${JSON.stringify({ type: "response.created", response: { id: `resp_${vendor}_tool` } })}\n\n`;
      const ev1 = `data: ${JSON.stringify({
        type: "response.output_item.added",
        item: { type: "function_call", id: "fc_1", call_id: `call_${vendor}_1`, name: "get_weather" }
      })}\n\n`;
      const ev2 = `data: ${JSON.stringify({
        type: "response.function_call_arguments.delta",
        item_id: "fc_1",
        delta: '{"city":'
      })}\n\n`;
      const ev3Full = `data: ${JSON.stringify({
        type: "response.function_call_arguments.delta",
        item_id: "fc_1",
        delta: '"Berlin","unit":"celsius"}'
      })}\n\n`;
      const splitAt = Math.floor(ev3Full.length / 2);
      const ev4 = `data: ${JSON.stringify({
        type: "response.function_call_arguments.done",
        item_id: "fc_1",
        name: "get_weather",
        arguments: '{"city":"Berlin","unit":"celsius"}'
      })}\n\n`;
      const ev5 = `data: ${JSON.stringify({
        type: "response.output_item.done",
        item: { type: "function_call", id: "fc_1", call_id: `call_${vendor}_1`, name: "get_weather" }
      })}\n\n`;
      const ev6 = `data: ${JSON.stringify({
        type: "response.completed",
        response: { id: `resp_${vendor}_tool`, usage: { input_tokens: 18, output_tokens: 12 } }
      })}\n\n`;
      void writeChunked(res, [
        ev0,
        ev1,
        ev2,
        ev3Full.slice(0, splitAt),
        ev3Full.slice(splitAt),
        ev4,
        ev5,
        ev6
      ]);
      return true;
    }

    const ev0 = `data: ${JSON.stringify({ type: "response.created", response: { id: `resp_${vendor}_s1` } })}\n\n`;
    const ev1 = `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "Hel" })}\n\n`;
    const ev2Full = `data: ${JSON.stringify({ type: "response.output_text.delta", delta: `lo from ${vendor}!` })}\n\n`;
    const splitAt = Math.floor(ev2Full.length / 2);
    const ev3 = `data: ${JSON.stringify({
      type: "response.completed",
      response: { id: `resp_${vendor}_s1`, usage: { input_tokens: 12, output_tokens: 4 } }
    })}\n\n`;
    void writeChunked(res, [ev0, ev1, ev2Full.slice(0, splitAt), ev2Full.slice(splitAt), ev3]);
    return true;
  }

  // --- Bedrock (/bedrock/) ---
  if (group === "bedrock") {
    const isConverseStream = url.pathname.endsWith("/converse-stream");
    if (!isConverseStream) {
      sendJson(res, 200, {
        output: {
          message: {
            role: "assistant",
            content: [{ text: "Hello from fake bedrock." }]
          }
        },
        usage: { inputTokens: 11, outputTokens: 6 }
      });
      return true;
    }

    res.writeHead(200, { "content-type": "application/vnd.amazon.eventstream" });
    res.flushHeaders();
    const frame = (eventType, payload) =>
      encodeEventStreamMessage(
        { ":message-type": "event", ":event-type": eventType, ":content-type": "application/json" },
        Buffer.from(JSON.stringify(payload), "utf8")
      );

    if (scenario === "hold") {
      registerHeld(req, res, state, vendor);
      res.write(frame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hold-start" } }));
      return true;
    }
    if (scenario === "tool") {
      void writeChunked(res, [
        frame("contentBlockStart", {
          contentBlockIndex: 0,
          start: { toolUse: { toolUseId: "tu_bedrock_1", name: "get_weather" } }
        }),
        frame("contentBlockDelta", {
          contentBlockIndex: 0,
          delta: { toolUse: { input: '{"city":"Berlin","unit":"celsius"}' } }
        }),
        frame("contentBlockStop", { contentBlockIndex: 0 }),
        frame("metadata", { usage: { inputTokens: 18, outputTokens: 12 } })
      ]);
      return true;
    }
    void writeChunked(res, [
      frame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hel" } }),
      frame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "lo from bedrock!" } }),
      frame("metadata", { usage: { inputTokens: 12, outputTokens: 4 } })
    ]);
    return true;
  }

  // --- Ollama (/ollama/) ---
  if (group === "ollama") {
    if (url.pathname.endsWith("/api/show")) {
      sendJson(res, 200, {
        capabilities: ["tools"],
        model_info: { "llama.context_length": 8192 }
      });
      return true;
    }
    if (url.pathname.endsWith("/api/tags")) {
      sendJson(res, 200, { models: [{ name: "llama3.2" }] });
      return true;
    }
    if (url.pathname.endsWith("/api/chat")) {
      if (!isStream) {
        sendJson(res, 200, {
          message: { role: "assistant", content: "Hello from fake ollama." },
          done: true,
          prompt_eval_count: 11,
          eval_count: 6
        });
        return true;
      }
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.flushHeaders();
      if (scenario === "hold") {
        registerHeld(req, res, state, vendor);
        res.write(
          JSON.stringify({ message: { role: "assistant", content: "Hold-start" }, done: false }) + "\n"
        );
        return true;
      }
      if (scenario === "tool") {
        void writeChunked(res, [
          JSON.stringify({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                { function: { name: "get_weather", arguments: { city: "Berlin", unit: "celsius" } } }
              ]
            },
            done: false
          }) + "\n",
          JSON.stringify({
            message: { role: "assistant", content: "" },
            done: true,
            prompt_eval_count: 18,
            eval_count: 12
          }) + "\n"
        ]);
        return true;
      }
      const l1 = JSON.stringify({ message: { role: "assistant", content: "Hel" }, done: false }) + "\n";
      const l2 = JSON.stringify({ message: { role: "assistant", content: "lo from ollama!" }, done: false }) + "\n";
      const l3 = JSON.stringify({
        message: { role: "assistant", content: "" },
        done: true,
        prompt_eval_count: 12,
        eval_count: 4
      }) + "\n";
      const splitAt = Math.floor(l2.length / 2);
      void writeChunked(res, [l1, l2.slice(0, splitAt), l2.slice(splitAt), l3]);
      return true;
    }
    return false;
  }

  // --- Embeddings (/embed/<vendor>/) ---
  if (group === "embed") {
    if (vendor === "cohere") {
      sendJson(res, 200, { embeddings: { float: [[0.1, 0.2, 0.3, 0.4]] } });
      return true;
    }
    const batch = Array.isArray(parsedBody.input) ? parsedBody.input : [parsedBody.input ?? ""];
    sendJson(res, 200, {
      data: batch.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3, 0.4] }))
    });
    return true;
  }

  // --- Media / 3D / Audio / Video / ASR / MCP (/media/<vendor>/) ---
  if (group === "media") {
    const subPath = url.pathname.slice(`/media/${vendor}`.length);

    if (vendor === "fal_ai") {
      if (req.method === "POST") {
        sendJson(res, 200, { request_id: "fal-req-1" });
        return true;
      }
      if (subPath.endsWith("/status")) {
        sendJson(res, 200, { status: "COMPLETED" });
        return true;
      }
      sendJson(res, 200, { images: [{ url: `${FAKE_CDN_ORIGIN}/out.png` }] });
      return true;
    }

    if (vendor === "replicate") {
      sendJson(res, 201, {
        id: "rep-pred-1",
        status: "succeeded",
        output: [`${FAKE_CDN_ORIGIN}/out.png`]
      });
      return true;
    }

    if (vendor === "elevenlabs") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      res.end(TINY_MP3);
      return true;
    }

    if (vendor === "huggingface") {
      res.writeHead(200, { "content-type": "image/png", "x-request-id": "hf-req-1" });
      res.end(TINY_PNG);
      return true;
    }

    if (vendor === "kie") {
      if (req.method === "POST" && subPath.includes("/createTask")) {
        sendJson(res, 200, { code: 200, msg: "success", data: { taskId: "kie-task-1" } });
        return true;
      }
      if (subPath.includes("/recordInfo")) {
        sendJson(res, 200, {
          code: 200,
          msg: "success",
          data: {
            state: "success",
            resultJson: JSON.stringify({ resultUrls: [`${FAKE_CDN_ORIGIN}/out.png`] })
          }
        });
        return true;
      }
      return false;
    }

    if (vendor === "comfy_cloud") {
      if (subPath.endsWith("/openapi.json")) {
        sendJson(res, 200, {});
        return true;
      }
      if (req.method === "POST" && subPath.endsWith("/requests")) {
        sendJson(res, 200, { request_id: "comfy-req-1", status: "COMPLETED" });
        return true;
      }
      if (subPath.endsWith("/status")) {
        sendJson(res, 200, { status: "COMPLETED" });
        return true;
      }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(TINY_PNG);
      return true;
    }

    if (vendor === "topaz") {
      if (req.method === "POST" && subPath.includes("/enhance/async")) {
        sendJson(res, 200, { process_id: "topaz-proc-1" });
        return true;
      }
      if (subPath.includes("/status/")) {
        sendJson(res, 200, { status: "Completed" });
        return true;
      }
      if (subPath.includes("/download/")) {
        sendJson(res, 200, { download_url: `${FAKE_CDN_ORIGIN}/out.png` });
        return true;
      }
      return false;
    }

    if (vendor === "reve") {
      sendJson(res, 200, {
        image: TINY_PNG.toString("base64"),
        content_violation: false,
        request_id: "reve-req-1"
      });
      return true;
    }

    if (vendor === "higgsfield") {
      const uuid = "11111111-1111-4111-8111-111111111111";
      if (req.method === "POST") {
        sendJson(res, 200, {
          request_id: uuid,
          status_url: `https://api.higgsfield.ai/requests/${uuid}/status`,
          cancel_url: `https://api.higgsfield.ai/requests/${uuid}/cancel`
        });
        return true;
      }
      sendJson(res, 200, {
        request_id: uuid,
        status: "completed",
        images: [{ url: `${FAKE_CDN_ORIGIN}/out.png` }]
      });
      return true;
    }

    if (vendor === "useapi") {
      sendJson(res, 200, {
        jobid: "useapi-job-1",
        status: "completed",
        media: [{ image: { generatedImage: { encodedImage: TINY_PNG.toString("base64") } } }]
      });
      return true;
    }

    if (vendor === "vgenv") {
      sendJson(res, 200, {
        id: "vgenv-vid-1",
        status: "succeeded",
        output: { url: `${FAKE_CDN_ORIGIN}/out.mp4` }
      });
      return true;
    }

    if (vendor === "toapis") {
      sendJson(res, 200, {
        id: "toapis-task-1",
        status: "completed",
        result: { data: [{ url: `${FAKE_CDN_ORIGIN}/out.png` }] }
      });
      return true;
    }

    if (vendor === "kling") {
      sendJson(res, 200, {
        code: 0,
        message: "ok",
        data: {
          task_id: "kling-task-1",
          task_status: "succeed",
          task_result: { images: [{ url: `${FAKE_CDN_ORIGIN}/out.png` }] }
        }
      });
      return true;
    }

    if (vendor === "meshy") {
      if (req.method === "POST") {
        sendJson(res, 202, { result: "meshy-task-1" });
        return true;
      }
      sendJson(res, 200, {
        status: "SUCCEEDED",
        model_urls: { glb: `${FAKE_CDN_ORIGIN}/mesh.glb` }
      });
      return true;
    }

    if (vendor === "rodin") {
      if (subPath.endsWith("/rodin")) {
        sendJson(res, 200, { uuids: ["rodin-uuid-1"], subscription_key: "rodin-sub-1" });
        return true;
      }
      if (subPath.endsWith("/status")) {
        sendJson(res, 200, { jobs: [{ status: "DONE" }] });
        return true;
      }
      if (subPath.endsWith("/download")) {
        sendJson(res, 200, { model_url: `${FAKE_CDN_ORIGIN}/mesh.glb` });
        return true;
      }
      return false;
    }

    if (vendor === "whisper_cpp_server") {
      sendJson(res, 200, {
        text: "hello from fake whisper server",
        segments: [{ start: 0, end: 1.5, text: "hello from fake whisper server" }]
      });
      return true;
    }

    if (vendor === "acestep") {
      if (req.method === "POST" && subPath === "/lm") {
        sendJson(res, 200, { id: "job-lm" });
        return true;
      }
      if (req.method === "POST" && subPath === "/synth") {
        sendJson(res, 200, { id: "job-synth" });
        return true;
      }
      if (subPath === "/job") {
        const jobId = url.searchParams.get("id");
        const wantResult = url.searchParams.get("result") === "1";
        if (!wantResult) {
          sendJson(res, 200, { status: "done" });
          return true;
        }
        if (jobId === "job-lm") {
          sendJson(res, 200, [
            { task_type: "text2music", caption: "upbeat synth", audio_codes: "c1", seed: 42 }
          ]);
          return true;
        }
        const boundary = "acebound";
        const head = Buffer.from(
          `--${boundary}\r\nContent-Type: audio/wav\r\n\r\n`,
          "utf8"
        );
        const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
        res.writeHead(200, {
          "content-type": `multipart/mixed; boundary=${boundary}`
        });
        res.end(Buffer.concat([head, TINY_FLOAT_WAV, tail]));
        return true;
      }
      return false;
    }

    if (vendor === "wangp") {
      if (req.method === "DELETE" && subPath === "/mcp") {
        res.writeHead(204);
        res.end();
        return true;
      }
      if (req.method === "GET" && subPath.startsWith("/wangp_api/gallery/download/")) {
        res.writeHead(200, { "content-type": "video/mp4" });
        res.end(TINY_MP4);
        return true;
      }
      if (req.method === "POST" && subPath === "/mcp") {
        const rpcMethod = parsedBody.method;
        const rpcId = parsedBody.id;
        if (rpcMethod === "notifications/initialized") {
          res.writeHead(202);
          res.end();
          return true;
        }
        if (rpcMethod === "initialize") {
          sendJson(
            res,
            200,
            {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                serverInfo: { name: "wan2gp-fake", version: "2" }
              }
            },
            { "mcp-session-id": "wangp-sess-1" }
          );
          return true;
        }
        if (rpcMethod === "tools/list") {
          sendJson(res, 200, {
            jsonrpc: "2.0",
            id: rpcId,
            result: { tools: [{ name: "wangp_session" }, { name: "wangp_generate" }] }
          });
          return true;
        }
        if (rpcMethod === "tools/call") {
          const toolName = parsedBody.params?.name;
          const toolArgs = parsedBody.params?.arguments ?? {};
          if (toolName === "wangp_generate") {
            sendJson(res, 200, {
              jsonrpc: "2.0",
              id: rpcId,
              result: { structuredContent: { job_id: "wangp-job-1" } }
            });
            return true;
          }
          if (toolName === "wangp_session" && toolArgs.action === "get_job") {
            sendJson(res, 200, {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                structuredContent: {
                  done: true,
                  result: {
                    success: true,
                    gallery_items: [
                      { media_id: "m1", media_type: "video", filename: "out.mp4" }
                    ]
                  }
                }
              }
            });
            return true;
          }
          if (toolName === "wangp_session" && toolArgs.action === "create_gallery_download") {
            sendJson(res, 200, {
              jsonrpc: "2.0",
              id: rpcId,
              result: {
                structuredContent: {
                  download_url: "/wangp_api/gallery/download/m1",
                  method: "GET"
                }
              }
            });
            return true;
          }
        }
      }
      return false;
    }
  }

  void bodyText;
  return false;
}

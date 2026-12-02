import http from "node:http";
import { classifyExtendedVendor, handleExtendedRoute } from "./fake-server-extended.mjs";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectScenario(bodyText) {
  if (bodyText.includes("SCENARIO:tool")) return "tool";
  if (bodyText.includes("SCENARIO:429")) return "429";
  if (bodyText.includes("SCENARIO:hold")) return "hold";
  return "text";
}

async function writeChunked(res, parts, delayMs = 8) {
  for (const part of parts) {
    if (res.destroyed || res.writableEnded) return;
    res.write(part);
    if (delayMs > 0) await sleep(delayMs);
  }
  if (!res.destroyed && !res.writableEnded) {
    res.end();
  }
}

export function createFakeProviderServer() {
  const state = {
    requests: [],
    heldConnections: new Set(),
    heldClosedCount: 0,
    heldClosedByVendor: {},
    requestCountByVendor: {}
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    if (url.pathname === "/__control/state") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          requests: state.requests,
          heldClosedCount: state.heldClosedCount,
          heldClosedByVendor: state.heldClosedByVendor,
          requestCountByVendor: state.requestCountByVendor,
          activeHeldCount: state.heldConnections.size
        })
      );
      return;
    }

    if (url.pathname === "/__control/reset" && req.method === "POST") {
      for (const conn of state.heldConnections) {
        conn.destroy();
      }
      state.heldConnections.clear();
      state.requests = [];
      state.heldClosedCount = 0;
      state.heldClosedByVendor = {};
      state.requestCountByVendor = {};
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }

    const bodyChunks = [];
    req.on("data", (c) => bodyChunks.push(c));
    req.on("end", () => {
      const bodyText = Buffer.concat(bodyChunks).toString("utf8");
      let parsedBody = {};
      try {
        parsedBody = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        parsedBody = {};
      }

      let vendor = "unknown";
      let extendedGroup = null;
      if (url.pathname.startsWith("/openai/")) vendor = "openai";
      else if (url.pathname.startsWith("/groq/")) vendor = "groq";
      else if (url.pathname.startsWith("/anthropic/")) vendor = "anthropic";
      else if (url.pathname.startsWith("/gemini/")) vendor = "gemini";
      else {
        const ext = classifyExtendedVendor(url.pathname);
        if (ext) {
          vendor = ext.vendor;
          extendedGroup = ext.group;
        }
      }

      const scenario =
        req.headers["x-fake-scenario"] === "429"
          ? "429"
          : req.headers["x-fake-scenario"] === "400"
            ? "400"
            : detectScenario(bodyText);
      const isStream =
        vendor === "gemini" || extendedGroup === "gemini"
          ? url.pathname.includes(":streamGenerateContent")
          : Boolean(parsedBody.stream);

      state.requestCountByVendor[vendor] =
        (state.requestCountByVendor[vendor] ?? 0) + 1;
      state.requests.push({
        vendor,
        method: req.method,
        path: url.pathname + url.search,
        scenario,
        isStream,
        headers: { ...req.headers }
      });

      if (scenario === "400") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            detail: "Invalid input parameter",
            error: { message: "Invalid input parameter", type: "invalid_request_error" }
          })
        );
        return;
      }

      if (scenario === "429") {
        if (vendor === "anthropic") {
          res.writeHead(429, {
            "content-type": "application/json",
            "retry-after": "1",
            "request-id": "req_ant_429"
          });
          res.end(
            JSON.stringify({
              type: "error",
              error: {
                type: "rate_limit_error",
                message: "Rate limit exceeded"
              }
            })
          );
          return;
        }
        if (vendor === "gemini" || extendedGroup === "gemini") {
          res.writeHead(429, {
            "content-type": "application/json",
            "retry-after": "1"
          });
          res.end(
            JSON.stringify({
              error: {
                code: 429,
                message: "Resource has been exhausted (e.g. check quota).",
                status: "RESOURCE_EXHAUSTED"
              }
            })
          );
          return;
        }
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "1",
          "x-request-id": `req_${vendor}_429`
        });
        res.end(
          JSON.stringify({
            error: {
              message: "Rate limit exceeded for model",
              type: "rate_limit_error",
              code: "rate_limit_exceeded"
            }
          })
        );
        return;
      }

      if (extendedGroup && extendedGroup !== "gemini") {
        const handled = handleExtendedRoute({
          req,
          res,
          url,
          vendor,
          group: extendedGroup,
          scenario,
          isStream,
          parsedBody,
          bodyText,
          state,
          writeChunked
        });
        if (handled) return;
      }

      if (vendor === "openai" || vendor === "groq" || extendedGroup === "compat") {
        const model = parsedBody.model ?? (vendor === "openai" ? "gpt-4o-mini" : "llama-3.3-70b-versatile");
        if (!isStream) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id: `chatcmpl-${vendor}-1`,
              object: "chat.completion",
              created: 1733000000,
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: `Hello from fake ${vendor}.`
                  },
                  finish_reason: "stop"
                }
              ],
              usage: {
                prompt_tokens: 11,
                completion_tokens: 6,
                total_tokens: 17
              }
            })
          );
          return;
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        });
        res.flushHeaders();

        if (scenario === "hold") {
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
          res.write(
            `data: ${JSON.stringify({
              id: `chatcmpl-${vendor}-hold`,
              object: "chat.completion.chunk",
              created: 1733000000,
              model,
              choices: [
                { index: 0, delta: { role: "assistant", content: "Hold-start" }, finish_reason: null }
              ]
            })}\n\n`
          );
          return;
        }

        if (scenario === "tool") {
          const ev1 = `data: ${JSON.stringify({
            id: `chatcmpl-${vendor}-tool`,
            object: "chat.completion.chunk",
            created: 1733000000,
            model,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_${vendor}_weather_1`,
                      type: "function",
                      function: { name: "get_weather", arguments: '{"city":' }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          })}\n\n`;
          const ev2Full = `data: ${JSON.stringify({
            id: `chatcmpl-${vendor}-tool`,
            object: "chat.completion.chunk",
            created: 1733000000,
            model,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { arguments: '"Berlin","unit":"celsius"}' }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          })}\n\n`;
          const splitAt = Math.floor(ev2Full.length / 2);
          const ev3 = `data: ${JSON.stringify({
            id: `chatcmpl-${vendor}-tool`,
            object: "chat.completion.chunk",
            created: 1733000000,
            model,
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
          })}\n\n`;
          const ev4 = `data: ${JSON.stringify({
            id: `chatcmpl-${vendor}-tool`,
            object: "chat.completion.chunk",
            created: 1733000000,
            model,
            choices: [],
            usage: { prompt_tokens: 18, completion_tokens: 12, total_tokens: 30 }
          })}\n\n`;
          void writeChunked(res, [
            ev1,
            ev2Full.slice(0, splitAt),
            ev2Full.slice(splitAt),
            ev3,
            ev4,
            "data: [DONE]\n\n"
          ]);
          return;
        }

        // Standard streaming text with an event split across two writes.
        const ev1 = `data: ${JSON.stringify({
          id: `chatcmpl-${vendor}-s1`,
          object: "chat.completion.chunk",
          created: 1733000000,
          model,
          choices: [
            { index: 0, delta: { role: "assistant", content: "Hel" }, finish_reason: null }
          ]
        })}\n\n`;
        const ev2Full = `data: ${JSON.stringify({
          id: `chatcmpl-${vendor}-s1`,
          object: "chat.completion.chunk",
          created: 1733000000,
          model,
          choices: [
            { index: 0, delta: { content: `lo from ${vendor}` }, finish_reason: null }
          ]
        })}\n\n`;
        const splitAt = Math.floor(ev2Full.length / 2);
        const ev3 = `data: ${JSON.stringify({
          id: `chatcmpl-${vendor}-s1`,
          object: "chat.completion.chunk",
          created: 1733000000,
          model,
          choices: [{ index: 0, delta: { content: "!" }, finish_reason: null }]
        })}\n\n`;
        const ev4 = `data: ${JSON.stringify({
          id: `chatcmpl-${vendor}-s1`,
          object: "chat.completion.chunk",
          created: 1733000000,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        })}\n\n`;
        const ev5 = `data: ${JSON.stringify({
          id: `chatcmpl-${vendor}-s1`,
          object: "chat.completion.chunk",
          created: 1733000000,
          model,
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }
        })}\n\n`;
        void writeChunked(res, [
          ev1,
          ev2Full.slice(0, splitAt),
          ev2Full.slice(splitAt),
          ev3,
          ev4,
          ev5,
          "data: [DONE]\n\n"
        ]);
        return;
      }

      if (vendor === "anthropic") {
        const model = parsedBody.model ?? "claude-haiku-4-5";
        if (!isStream) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              id: "msg_test_1",
              type: "message",
              role: "assistant",
              model,
              content: [{ type: "text", text: "Hello from fake anthropic." }],
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 14, output_tokens: 7 }
            })
          );
          return;
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        });
        res.flushHeaders();

        const msgStart = `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_s1",
            type: "message",
            role: "assistant",
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 15, output_tokens: 0 }
          }
        })}\n\n`;

        if (scenario === "hold") {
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
          res.write(msgStart);
          res.write(
            `event: content_block_start\ndata: ${JSON.stringify({
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "" }
            })}\n\n`
          );
          res.write(
            `event: content_block_delta\ndata: ${JSON.stringify({
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: "Hold-start" }
            })}\n\n`
          );
          return;
        }

        if (scenario === "tool") {
          const bStart = `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "tool_use",
              id: "toolu_weather_1",
              name: "get_weather",
              input: {}
            }
          })}\n\n`;
          const d1 = `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: '{"city":' }
          })}\n\n`;
          const d2Full = `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "input_json_delta",
              partial_json: '"Berlin","unit":"celsius"}'
            }
          })}\n\n`;
          const splitAt = Math.floor(d2Full.length / 2);
          const bStop = `event: content_block_stop\ndata: ${JSON.stringify({
            type: "content_block_stop",
            index: 0
          })}\n\n`;
          const mDelta = `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "tool_use", stop_sequence: null },
            usage: { output_tokens: 11 }
          })}\n\n`;
          const mStop = `event: message_stop\ndata: {"type":"message_stop"}\n\n`;
          void writeChunked(res, [
            msgStart,
            bStart,
            d1,
            d2Full.slice(0, splitAt),
            d2Full.slice(splitAt),
            bStop,
            mDelta,
            mStop
          ]);
          return;
        }

        const bStart = `event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" }
        })}\n\n`;
        const d1 = `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hel" }
        })}\n\n`;
        const d2Full = `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "lo from anthropic!" }
        })}\n\n`;
        const splitAt = Math.floor(d2Full.length / 2);
        const bStop = `event: content_block_stop\ndata: ${JSON.stringify({
          type: "content_block_stop",
          index: 0
        })}\n\n`;
        const mDelta = `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 5 }
        })}\n\n`;
        const mStop = `event: message_stop\ndata: {"type":"message_stop"}\n\n`;
        void writeChunked(res, [
          msgStart,
          bStart,
          d1,
          d2Full.slice(0, splitAt),
          d2Full.slice(splitAt),
          bStop,
          mDelta,
          mStop
        ]);
        return;
      }

      if (vendor === "gemini" || extendedGroup === "gemini") {
        if (!isStream) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    role: "model",
                    parts: [{ text: "Hello from fake gemini." }]
                  },
                  finishReason: "STOP"
                }
              ],
              usageMetadata: {
                promptTokenCount: 9,
                candidatesTokenCount: 5,
                totalTokenCount: 14
              }
            })
          );
          return;
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive"
        });
        res.flushHeaders();

        if (scenario === "hold") {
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
          res.write(
            `data: ${JSON.stringify({
              candidates: [
                { content: { role: "model", parts: [{ text: "Hold-start" }] } }
              ]
            })}\r\n\r\n`
          );
          return;
        }

        if (scenario === "tool") {
          const evFull = `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    {
                      functionCall: {
                        id: "gem_call_1",
                        name: "get_weather",
                        args: { city: "Berlin", unit: "celsius" }
                      }
                    }
                  ]
                },
                finishReason: "STOP"
              }
            ],
            usageMetadata: {
              promptTokenCount: 10,
              candidatesTokenCount: 6,
              totalTokenCount: 16
            }
          })}\r\n\r\n`;
          const splitAt = Math.floor(evFull.length / 2);
          void writeChunked(res, [
            evFull.slice(0, splitAt),
            evFull.slice(splitAt)
          ]);
          return;
        }

        const ev1 = `data: ${JSON.stringify({
          candidates: [
            { content: { role: "model", parts: [{ text: "Hel" }] } }
          ],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 1,
            totalTokenCount: 11
          }
        })}\r\n\r\n`;
        const ev2Full = `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "lo from gemini!" }] },
              finishReason: "STOP"
            }
          ],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 4,
            totalTokenCount: 14
          }
        })}\r\n\r\n`;
        const splitAt = Math.floor(ev2Full.length / 2);
        void writeChunked(res, [
          ev1,
          ev2Full.slice(0, splitAt),
          ev2Full.slice(splitAt)
        ]);
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `Unknown fake route: ${url.pathname}` }));
    });
  });

  return {
    server,
    state,
    async start() {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const addr = server.address();
      return {
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`
      };
    },
    async stop() {
      for (const conn of state.heldConnections) {
        conn.destroy();
      }
      state.heldConnections.clear();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

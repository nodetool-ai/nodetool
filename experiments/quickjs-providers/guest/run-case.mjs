// Shared test case runner executed identically inside QuickJS-ng and plain Node.

const WEATHER_TOOL = {
  name: "get_weather",
  description: "Get the current weather for a city",
  input_schema: {
    type: "object",
    properties: {
      city: { type: "string" },
      unit: { type: "string", enum: ["celsius", "fahrenheit"] }
    },
    required: ["city"]
  }
};

function serializeError(err) {
  if (!err || typeof err !== "object") {
    return {
      name: typeof err,
      constructorName: typeof err,
      message: String(err),
      status: null
    };
  }
  return {
    name: String(err.name ?? "Error"),
    constructorName: String(err.constructor?.name ?? "Error"),
    message: String(err.message ?? ""),
    status: typeof err.status === "number" ? err.status : null
  };
}

export async function runCase(provider, args, nowMs) {
  const { testCase, model } = args;

  if (testCase === "C1") {
    return {
      case: "C1",
      ok: true,
      providerId: provider.provider,
      hasGenerateMessage: typeof provider.generateMessage === "function",
      hasGenerateMessages: typeof provider.generateMessages === "function"
    };
  }

  if (testCase === "C2" || testCase === "C7_provider" || testCase === "C7_host") {
    const prompt = args.prompt ?? "SCENARIO:text";
    const t0 = nowMs();
    const message = await provider.generateMessage({
      model,
      messages: [{ role: "user", content: prompt }],
      maxTokens: args.maxTokens ?? 64
    });
    const elapsedMs = nowMs() - t0;
    return {
      case: testCase,
      ok: true,
      message,
      usage: provider.usageTotals,
      elapsedMs
    };
  }

  if (testCase === "C3") {
    const prompt = args.prompt ?? "SCENARIO:text";
    const items = [];
    const t0 = nowMs();
    let ttfcMs = null;
    for await (const item of provider.generateMessages({
      model,
      messages: [{ role: "user", content: prompt }],
      maxTokens: args.maxTokens ?? 64
    })) {
      if (ttfcMs === null) ttfcMs = nowMs() - t0;
      items.push(item);
    }
    const elapsedMs = nowMs() - t0;
    return {
      case: "C3",
      ok: true,
      items,
      usage: provider.usageTotals,
      ttfcMs,
      elapsedMs
    };
  }

  if (testCase === "C4") {
    const items = [];
    const t0 = nowMs();
    let ttfcMs = null;
    for await (const item of provider.generateMessages({
      model,
      messages: [{ role: "user", content: "SCENARIO:tool" }],
      tools: [WEATHER_TOOL],
      maxTokens: 64
    })) {
      if (ttfcMs === null) ttfcMs = nowMs() - t0;
      items.push(item);
    }
    const elapsedMs = nowMs() - t0;
    return {
      case: "C4",
      ok: true,
      items,
      usage: provider.usageTotals,
      ttfcMs,
      elapsedMs
    };
  }

  if (testCase === "C5") {
    const controller = new AbortController();
    const items = [];
    let caught = null;
    let abortedAtMs = null;
    const t0 = nowMs();
    try {
      for await (const item of provider.generateMessages({
        model,
        messages: [{ role: "user", content: "SCENARIO:hold" }],
        signal: controller.signal,
        maxTokens: 64
      })) {
        items.push(item);
        if (!controller.signal.aborted) {
          abortedAtMs = nowMs() - t0;
          controller.abort();
        }
      }
    } catch (err) {
      caught = serializeError(err);
    }
    // Wait briefly so host curl_multi cancel and server close event settle
    // while the guest is still alive.
    await new Promise((resolve) => setTimeout(resolve, 120));
    return {
      case: "C5",
      ok: true,
      itemsBeforeAbort: items,
      signalAborted: controller.signal.aborted,
      rejected: caught !== null,
      error: caught,
      abortedAtMs,
      elapsedMs: nowMs() - t0
    };
  }

  if (testCase === "C6") {
    const t0 = nowMs();
    try {
      const message = await provider.generateMessage({
        model,
        messages: [{ role: "user", content: "SCENARIO:429" }],
        maxTokens: 64
      });
      return {
        case: "C6",
        ok: false,
        unexpectedSuccess: message,
        elapsedMs: nowMs() - t0
      };
    } catch (err) {
      return {
        case: "C6",
        ok: true,
        error: serializeError(err),
        elapsedMs: nowMs() - t0
      };
    }
  }

  throw new Error(`Unknown testCase: ${testCase}`);
}

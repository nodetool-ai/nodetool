import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VastProvider } from "../providers/vast.js";
import type { WorkerSpec } from "../providers/types.js";

// ---------------------------------------------------------------------------
// Setup — mock the global fetch the Vast HTTP transport uses.
// ---------------------------------------------------------------------------

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function jsonResponse(body: unknown, status = 200, ok = true): Response {
  const partial: Pick<Response, "ok" | "status" | "json" | "text" | "headers"> =
    {
      ok,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: new Headers(),
    };
  // SAFETY: the code under test reads only ok/status/json/text/headers.
  return partial as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const API_KEY = "test-vast-key";

function baseSpec(overrides: Partial<WorkerSpec> = {}): WorkerSpec {
  return {
    name: "hf-worker",
    image: "ghcr.io/nodetool-ai/nodetool-worker:0.7.3",
    target: "vast",
    gpu: "RTX_4090",
    token: "worker-secret",
    ...overrides,
  };
}

/** A ready instance object as returned by GET /instances/{id}/. */
function readyInstance(
  overrides: Record<string, unknown> = {}
) {
  return {
    id: 9001,
    actual_status: "running",
    public_ipaddr: "203.0.113.7",
    ports: {
      "7777/tcp": [{ HostIp: "0.0.0.0", HostPort: "41021" }],
    },
    ...overrides,
  };
}

describe("VastProvider.provision", () => {
  it("searches an offer, launches the spec image, polls until ready, and returns the attach handoff", async () => {
    // 1) PUT /bundles/ (offer search) → an offer matching the GPU
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    // 2) PUT /asks/555/ → launched, new contract id
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    // 3) GET /instances/9001/ → running with a public ip + port map
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    const result = await provider.provision(baseSpec());

    expect(result).toEqual({
      providerRef: "9001",
      wsUrl: "ws://203.0.113.7:41021",
      token: "worker-secret",
      status: "running",
    });

    // The launch call targets the searched offer and runs the spec image with
    // the worker token forwarded as env.
    const [launchUrl, launchInit] = mockFetch.mock.calls[1];
    expect(launchUrl).toBe("https://console.vast.ai/api/v0/asks/555/");
    expect((launchInit as RequestInit).method).toBe("PUT");
    const launchBody = JSON.parse((launchInit as RequestInit).body as string);
    expect(launchBody.image).toBe("ghcr.io/nodetool-ai/nodetool-worker:0.7.3");
    expect(launchBody.env.NODETOOL_WORKER_TOKEN).toBe("worker-secret");
  });

  it("destroys the launched instance when it never becomes reachable", async () => {
    // 1) PUT /bundles/ → an offer matching the GPU
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    // 2) PUT /asks/555/ → launched, new contract id (billing now active)
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    // 3) GET /instances/9001/ → terminal "exited" makes waitForReady throw
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: { id: 9001, actual_status: "exited" } })
    );
    // 4) DELETE /instances/9001/ → cleanup teardown
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    const provider = new VastProvider(API_KEY);
    await expect(provider.provision(baseSpec())).rejects.toThrow(
      /terminal status/
    );

    // The launched instance must be destroyed so it stops billing.
    const [destroyUrl, destroyInit] = mockFetch.mock.calls[3];
    expect(destroyUrl).toBe("https://console.vast.ai/api/v0/instances/9001/");
    expect((destroyInit as RequestInit).method).toBe("DELETE");
  });

  it("destroys the launched instance when it runs without a reachable port", async () => {
    // 1) PUT /bundles/ → an offer matching the GPU
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    // 2) PUT /asks/555/ → launched
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    // 3) GET /instances/9001/ → running but no port mapping exposed
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        instances: readyInstance({ ports: null }),
      })
    );
    // 4) DELETE /instances/9001/ → cleanup teardown
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    const provider = new VastProvider(API_KEY);
    await expect(provider.provision(baseSpec())).rejects.toThrow(
      /port mapping/
    );

    const [destroyUrl, destroyInit] = mockFetch.mock.calls[3];
    expect(destroyUrl).toBe("https://console.vast.ai/api/v0/instances/9001/");
    expect((destroyInit as RequestInit).method).toBe("DELETE");
  });

  it("surfaces the actual response body when launch returns no contract id", async () => {
    // 1) PUT /bundles/ → an offer matching the GPU
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    // 2) PUT /asks/555/ → Vast reports failure with no new_contract; the error
    //    surfaced to the developer must include this body so it is debuggable.
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: false, error: "no_such_ask", message: "gone" })
    );

    const provider = new VastProvider(API_KEY);
    await expect(provider.provision(baseSpec())).rejects.toThrow(
      /no_such_ask/
    );
  });

  it("reports the chosen offer's hourly cost from dph_total", async () => {
    // 1) PUT /bundles/ → the cheapest offer carries its dollars-per-hour total.
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        offers: [{ id: 555, gpu_name: "RTX 4090", dph_total: 0.31 }],
      })
    );
    // 2) PUT /asks/555/ → launched
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    // 3) GET /instances/9001/ → running
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    const result = await provider.provision(baseSpec());

    expect(result.costUsd).toBe(0.31);
  });

  it("constrains the offer search by the requested disk so the chosen offer can launch", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec({ disk: 250 }));

    // The first call is the offer search; its query must require enough disk.
    const [searchUrl, searchInit] = mockFetch.mock.calls[0];
    expect(searchUrl).toBe("https://console.vast.ai/api/v0/bundles/");
    const searchBody = JSON.parse((searchInit as RequestInit).body as string);
    expect(searchBody.q.disk_space).toEqual({ gte: 250 });
  });

  it("constrains the offer search by the requested GPU count and vCPU floor", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec({ gpuCount: 4, vcpu: 32 }));

    const [, searchInit] = mockFetch.mock.calls[0];
    const searchBody = JSON.parse((searchInit as RequestInit).body as string);
    // Without these the cheapest offer is a single-GPU box and the spec's
    // gpuCount/vcpu are silently dropped.
    expect(searchBody.q.num_gpus).toEqual({ gte: 4 });
    expect(searchBody.q.cpu_cores_effective).toEqual({ gte: 32 });
  });

  it("omits the GPU-count and vCPU filters when the spec does not ask for them", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec());

    const [, searchInit] = mockFetch.mock.calls[0];
    const searchBody = JSON.parse((searchInit as RequestInit).body as string);
    expect(searchBody.q.num_gpus).toBeUndefined();
    expect(searchBody.q.cpu_cores_effective).toBeUndefined();
  });

  it("publishes the worker port as a Docker flag in env, not as entrypoint args", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec());

    const [, launchInit] = mockFetch.mock.calls[1];
    const launchBody = JSON.parse((launchInit as RequestInit).body as string);
    // Vast reads `-p` mappings out of env; `args` reaches the image entrypoint
    // and would leave 7777 unpublished, so the attach URL could never resolve.
    expect(launchBody.env["-p 7777:7777"]).toBe("1");
    expect(launchBody.args).toBeUndefined();
    expect(launchBody.runtype).toBe("args");
  });

  it("labels the instance with the profile name", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec({ name: "sdxl-worker" }));

    const [, launchInit] = mockFetch.mock.calls[1];
    const launchBody = JSON.parse((launchInit as RequestInit).body as string);
    expect(launchBody.label).toBe("sdxl-worker");
  });

  it("passes an ssh public key as PUBLIC_KEY and publishes port 22", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(
      baseSpec({ sshPublicKey: "  ssh-ed25519 AAAAC3Nz key  " })
    );

    const [, launchInit] = mockFetch.mock.calls[1];
    const launchBody = JSON.parse((launchInit as RequestInit).body as string);
    expect(launchBody.env.PUBLIC_KEY).toBe("ssh-ed25519 AAAAC3Nz key");
    expect(launchBody.env["-p 22:22"]).toBe("1");
  });

  it("leaves port 22 unpublished when the spec carries no ssh key", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ offers: [{ id: 555, gpu_name: "RTX 4090" }] })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ success: true, new_contract: 9001 })
    );
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: readyInstance() })
    );

    const provider = new VastProvider(API_KEY);
    await provider.provision(baseSpec());

    const [, launchInit] = mockFetch.mock.calls[1];
    const launchBody = JSON.parse((launchInit as RequestInit).body as string);
    expect(launchBody.env.PUBLIC_KEY).toBeUndefined();
    expect(launchBody.env["-p 22:22"]).toBeUndefined();
  });
});

describe("VastProvider.status", () => {
  it("maps Vast instance states to WorkerStatus", async () => {
    const provider = new VastProvider(API_KEY);

    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: { actual_status: "running" } })
    );
    expect(await provider.status("9001")).toBe("running");

    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: { actual_status: "loading" } })
    );
    expect(await provider.status("9001")).toBe("provisioning");

    mockFetch.mockResolvedValueOnce(
      jsonResponse({ instances: { actual_status: "exited" } })
    );
    expect(await provider.status("9001")).toBe("stopped");
  });
});

describe("VastProvider.stop", () => {
  it("pauses the instance (PUT state=stopped), keeping its disk", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    const provider = new VastProvider(API_KEY);
    await provider.stop("9001");

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://console.vast.ai/api/v0/instances/9001/");
    expect((init as RequestInit).method).toBe("PUT");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      state: "stopped",
    });
  });
});

describe("VastProvider.terminate", () => {
  it("issues the real DELETE to destroy the instance and its disk", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));

    const provider = new VastProvider(API_KEY);
    await provider.terminate("9001");

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://console.vast.ai/api/v0/instances/9001/");
    expect((init as RequestInit).method).toBe("DELETE");
  });
});

describe("VastProvider.resume", () => {
  it("starts the instance (PUT state=running) and re-derives the ws URL", async () => {
    // PUT state=running, then GET → running with ip+port.
    mockFetch.mockResolvedValueOnce(jsonResponse({ success: true }));
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        instances: {
          id: 9001,
          actual_status: "running",
          public_ipaddr: "1.2.3.4",
          ports: { "7777/tcp": [{ HostPort: "41021" }] },
        },
      })
    );

    const provider = new VastProvider(API_KEY);
    const result = await provider.resume("9001");

    expect((mockFetch.mock.calls[0][1] as RequestInit).method).toBe("PUT");
    expect(
      JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)
    ).toEqual({ state: "running" });
    expect(result.providerRef).toBe("9001");
    expect(result.wsUrl).toBe("ws://1.2.3.4:41021");
    expect(result.status).toBe("running");
  });

  it("keeps polling across pre-transition stopped/exited reads until running", async () => {
    vi.useFakeTimers();
    try {
      mockFetch
        .mockResolvedValueOnce(jsonResponse({ success: true }))
        .mockResolvedValueOnce(
          jsonResponse({ instances: { id: 9001, actual_status: "exited" } })
        )
        .mockResolvedValueOnce(
          jsonResponse({ instances: { id: 9001, actual_status: "loading" } })
        )
        .mockResolvedValueOnce(
          jsonResponse({
            instances: {
              id: 9001,
              actual_status: "running",
              public_ipaddr: "1.2.3.4",
              ports: { "7777/tcp": [{ HostPort: "41021" }] },
            },
          })
        );

      const provider = new VastProvider(API_KEY);
      const pending = provider.resume("9001");
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;

      expect(result.wsUrl).toBe("ws://1.2.3.4:41021");
      expect(result.status).toBe("running");
      expect(mockFetch).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses (does not delete) the instance when resume fails after transitioning or lacks a port mapping", async () => {
    vi.useFakeTimers();
    try {
      mockFetch
        .mockResolvedValueOnce(jsonResponse({ success: true }))
        .mockResolvedValueOnce(
          jsonResponse({ instances: { id: 9001, actual_status: "loading" } })
        )
        .mockResolvedValueOnce(
          jsonResponse({ instances: { id: 9001, actual_status: "exited" } })
        )
        // Compensating PUT state=stopped
        .mockResolvedValueOnce(jsonResponse({ success: true }));

      const provider = new VastProvider(API_KEY);
      const pending = provider.resume("9001");
      const assertion = expect(pending).rejects.toThrow(/terminal status exited/);
      await vi.advanceTimersByTimeAsync(10_000);
      await assertion;

      const lastCall = mockFetch.mock.calls.at(-1);
      const lastInit = lastCall?.[1] as RequestInit | undefined;
      expect(lastCall?.[0]).toBe("https://console.vast.ai/api/v0/instances/9001/");
      expect(lastInit?.method).toBe("PUT");
      expect(JSON.parse(String(lastInit?.body))).toEqual({
        state: "stopped",
      });
    } finally {
      vi.useRealTimers();
    }

    mockFetch.mockReset();
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(
        jsonResponse({
          instances: readyInstance({ ports: null }),
        })
      )
      .mockResolvedValueOnce(jsonResponse({ success: true }));

    const provider = new VastProvider(API_KEY);
    await expect(provider.resume("9001")).rejects.toThrow(/reachable 7777 port/);
    const lastCall = mockFetch.mock.calls.at(-1);
    const lastInit = lastCall?.[1] as RequestInit | undefined;
    expect(lastInit?.method).toBe("PUT");
    expect(JSON.parse(String(lastInit?.body))).toEqual({
      state: "stopped",
    });
  });
});

describe("VastProvider.list", () => {
  it("returns the live instances as ProviderInstance[]", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        instances: [
          { id: 1, actual_status: "running" },
          { id: 2, actual_status: "exited" },
        ],
      })
    );

    const provider = new VastProvider(API_KEY);
    const instances = await provider.list();

    expect(instances).toEqual([
      { providerRef: "1", status: "running" },
      { providerRef: "2", status: "stopped" },
    ]);
  });
});

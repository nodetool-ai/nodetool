import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GenerationAttempt,
  GenerationOutput,
  Prediction,
  initTestDb
} from "@nodetool-ai/models";
import {
  ProcessingContext,
  GenerationAlreadyAcceptedError
} from "@nodetool-ai/runtime";
import {
  createDurableGenerationLifecycle,
  createFalGenerationLifecycleHooks,
  type DurableGenerationLifecycle
} from "../src/generation-lifecycle.js";
import { drizzleGenerationRecords } from "../src/generation-store.js";
import type { GenerationStore } from "@nodetool-ai/generation-services";

/**
 * The Drizzle records with the lease writes routed through a lease helper,
 * so a test can script and observe each claim, renewal and transition.
 */
function storeOverLifecycle(
  lifecycle: DurableGenerationLifecycle
): GenerationStore {
  const rowWrite = <T>(row: T | null) =>
    row
      ? { ok: true as const, row: row as never }
      : { ok: false as const, error: "conflict" as const };
  const write = (done: boolean) =>
    done
      ? { ok: true as const }
      : { ok: false as const, error: "conflict" as const };
  return {
    ...drizzleGenerationRecords(),
    claimGenerationLease: async ({ id, workerId, now, expiresAt }) =>
      rowWrite(await lifecycle.claim(id, workerId, { now, expiresAt })),
    claimAttemptLease: async ({ id, workerId, now, expiresAt }) =>
      rowWrite(await lifecycle.claimAttempt(id, workerId, { now, expiresAt })),
    renewGenerationLease: async ({ id, workerId, leaseVersion, expiresAt }) =>
      write(await lifecycle.renew(id, workerId, leaseVersion, expiresAt)),
    renewAttemptLease: async ({ id, workerId, leaseVersion, expiresAt }) =>
      write(await lifecycle.renewAttempt(id, workerId, leaseVersion, expiresAt)),
    bindGenerationRequest: async ({ id, workerId, leaseVersion, providerRequestId }) =>
      write(
        Boolean(
          await lifecycle.bindProviderRequest(
            id,
            workerId,
            leaseVersion,
            providerRequestId
          )
        )
      ),
    bindAttemptRequest: async ({ id, workerId, leaseVersion, providerRequestId }) =>
      write(
        Boolean(
          await lifecycle.bindAttemptProviderRequest(
            id,
            workerId,
            leaseVersion,
            providerRequestId
          )
        )
      ),
    transitionGeneration: async ({ id, workerId, leaseVersion, set }) =>
      rowWrite(await lifecycle.transition(id, workerId, leaseVersion, set)),
    transitionAttempt: async ({ id, workerId, leaseVersion, set }) =>
      rowWrite(await lifecycle.transitionAttempt(id, workerId, leaseVersion, set)),
    saveGenerationOutput: async ({ id, state, fence }) =>
      rowWrite(await lifecycle.saveOutput(id, state, fence))
  };
}

describe("DurableGenerationLifecycle", () => {
  beforeEach(() => initTestDb({ strictProjects: true }));

  it("retains workspace delivery failure on a successful durable generation", async () => {
    const hooks = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false
    });
    const request = {
      provider: "fal_ai",
      capability: "text_to_music" as const,
      model: "fal-ai/music",
      params: { prompt: "bed" }
    };
    await hooks.onGenerationAccepted?.({
      generationId: "workspace-delivery",
      request
    });
    const delivery = {
      status: "failed" as const,
      path: "audio/bed.wav",
      error: "workspace unavailable"
    };
    await hooks.onGenerationTerminal?.({
      generationId: "workspace-delivery",
      request,
      status: "completed",
      output: { audio: { url: "https://fal.media/bed.wav" } },
      receipt: null,
      assetIds: ["audio-asset"],
      delivery
    });
    expect(await Prediction.find("workspace-delivery")).toMatchObject({
      status: "completed",
      asset_ids: ["audio-asset"],
      metadata: { delivery, origin: expect.any(Object) }
    });
  });

  it("persists inline media inputs as a digest, not the data URI", async () => {
    const hooks = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false
    });
    const media = `data:image/png;base64,${"A".repeat(8192)}`;
    const request = {
      provider: "fal_ai",
      capability: "image_to_image" as const,
      model: "fal-ai/flux/dev/image-to-image",
      params: {
        prompt: "a cat",
        image_url: media,
        image_urls: ["https://example.com/cat.png", media],
        mask_url: "data:image/png;base64,AAAA"
      }
    };
    await hooks.onGenerationAccepted?.({
      generationId: "inline-media",
      request
    });
    const generation = await Prediction.find("inline-media");
    const omitted = expect.stringMatching(
      /^\[inline image\/png omitted: 8214 chars, sha256 [0-9a-f]{64}\]$/
    );
    const persisted = {
      prompt: "a cat",
      image_url: omitted,
      image_urls: ["https://example.com/cat.png", omitted],
      mask_url: "data:image/png;base64,AAAA"
    };
    expect(generation?.parameters).toEqual(persisted);
    const [attempt] = await GenerationAttempt.forGeneration("inline-media");
    expect(
      await GenerationAttempt.requestPayload(attempt?.id ?? "")
    ).toEqual(persisted);
  });

  it("returns one accepted generation and fences competing workers", async () => {
    const lifecycle = createDurableGenerationLifecycle();
    const input = {
      user_id: "u1",
      provider: "fal_ai",
      model: "flux",
      idempotency_key: "same-request",
      input_fingerprint: "fingerprint"
    };
    const first = await lifecycle.accept(input);
    const second = await lifecycle.accept(input);
    expect(second.created).toBe(false);
    expect(second.generation.id).toBe(first.generation.id);
    const claimed = await lifecycle.claim(first.generation.id, "worker-a", {
      now: "2026-09-13T10:00:00.000Z",
      expiresAt: "2026-09-13T10:01:00.000Z"
    });
    expect(claimed?.lease_version).toBe(1);
    expect(
      await lifecycle.claim(first.generation.id, "worker-b", {
        now: "2026-09-13T10:00:30.000Z",
        expiresAt: "2026-09-13T10:01:30.000Z"
      })
    ).toBeNull();
  });

  it("accepts FAL before the call and reuses the accepted id without a second call", async () => {
    const lifecycle = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false
    });
    const context = new ProcessingContext({
      jobId: "job-fal",
      userId: "u1",
      generationLifecycle: lifecycle
    });
    const events: string[] = [];
    const request = {
      provider: "fal_ai",
      capability: "text_to_image" as const,
      model: "fal-ai/flux/dev",
      origin: { request_id: "client-request-1" },
      params: { prompt: "a lighthouse" }
    };
    const first = await context.runGenerationWith(
      request,
      async () => {
        events.push("paid-post");
        return new Uint8Array([1]);
      },
      { withoutProvider: true }
    );
    expect(events).toEqual(["paid-post"]);

    await expect(
      context.runGenerationWith(
        { ...request, id: "different-local-id" },
        async () => {
          events.push("paid-post-again");
          return new Uint8Array([2]);
        },
        { withoutProvider: true }
      )
    ).rejects.toMatchObject({
      name: "GenerationAlreadyAcceptedError",
      generationId: first.id
    } satisfies Partial<GenerationAlreadyAcceptedError>);
    expect(events).toEqual(["paid-post"]);
  });

  it("uses decoder identities, fences output saves, and schedules raw-output recovery", async () => {
    const lifecycle = createDurableGenerationLifecycle();
    vi.spyOn(lifecycle, "claim").mockResolvedValue({
      lease_version: 3
    } as Prediction);
    vi.spyOn(lifecycle, "claimAttempt").mockResolvedValue({
      lease_version: 4
    } as GenerationAttempt);
    vi.spyOn(lifecycle, "renew").mockResolvedValue(true);
    vi.spyOn(lifecycle, "renewAttempt").mockResolvedValue(true);
    const transitionAttempt = vi
      .spyOn(lifecycle, "transitionAttempt")
      .mockResolvedValue({} as GenerationAttempt);
    const transitionGeneration = vi
      .spyOn(lifecycle, "transition")
      .mockResolvedValue({} as Prediction);
    const saveOutput = vi
      .spyOn(lifecycle, "saveOutput")
      .mockResolvedValue({} as GenerationOutput);
    vi.spyOn(GenerationOutput, "upsertOutput").mockResolvedValue(
      new GenerationOutput({ id: "output-1" })
    );

    const hooks = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false,
      store: storeOverLifecycle(lifecycle)
    });
    await hooks.onGenerationAccepted?.({
      generationId: "live-recovery-generation",
      request: {
        provider: "fal_ai",
        capability: "text_to_image",
        model: "fal-ai/flux/dev",
        params: { prompt: "a lighthouse" }
      }
    });
    await hooks.onGenerationTerminal?.({
      generationId: "live-recovery-generation",
      request: {
        provider: "fal_ai",
        capability: "text_to_image",
        model: "fal-ai/flux/dev",
        params: { prompt: "a lighthouse" }
      },
      status: "completed",
      output: { images: [{ url: "https://fal.example/image.png" }], seed: 7 },
      receipt: null,
      assetIds: []
    });

    expect(GenerationOutput.upsertOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        output_key: "images",
        output_index: 0,
        output_type: "media",
        provider_ref: "https://fal.example/image.png"
      })
    );
    expect(saveOutput).toHaveBeenCalledWith(
      "output-1",
      expect.objectContaining({ status: "retrying" }),
      {
        attemptId: expect.any(String),
        workerId: expect.any(String),
        leaseVersion: 4
      }
    );
    expect(transitionAttempt).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      4,
      expect.objectContaining({
        provider_status: "succeeded",
        next_check_at: expect.any(String),
        raw_result_ref: expect.any(String)
      })
    );
    expect(transitionGeneration).toHaveBeenLastCalledWith(
      "live-recovery-generation",
      expect.any(String),
      3,
      expect.objectContaining({
        status: "recovering",
        output_status: "retrying",
        next_check_at: expect.any(String)
      })
    );
  });

  it("preserves media positions when only a later live asset save succeeds", async () => {
    const lifecycle = createDurableGenerationLifecycle();
    vi.spyOn(lifecycle, "claim").mockResolvedValue({
      lease_version: 3
    } as Prediction);
    vi.spyOn(lifecycle, "claimAttempt").mockResolvedValue({
      lease_version: 4
    } as GenerationAttempt);
    vi.spyOn(lifecycle, "renew").mockResolvedValue(true);
    vi.spyOn(lifecycle, "renewAttempt").mockResolvedValue(true);
    vi.spyOn(lifecycle, "transitionAttempt").mockResolvedValue(
      {} as GenerationAttempt
    );
    vi.spyOn(lifecycle, "transition").mockResolvedValue({} as Prediction);
    const saveOutput = vi
      .spyOn(lifecycle, "saveOutput")
      .mockResolvedValue({} as GenerationOutput);
    vi.spyOn(GenerationOutput, "upsertOutput").mockImplementation(
      async (input) =>
        new GenerationOutput({
          id: `output-${input.output_index}`
        })
    );
    const hooks = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false,
      store: storeOverLifecycle(lifecycle)
    });
    const request = {
      provider: "fal_ai",
      capability: "text_to_image",
      model: "fal-ai/flux/dev",
      params: {}
    } as const;
    await hooks.onGenerationAccepted?.({
      generationId: "partial-assets-generation",
      request
    });
    await hooks.onGenerationTerminal?.({
      generationId: "partial-assets-generation",
      request,
      status: "completed",
      output: {
        images: [
          { url: "https://fal.example/first.png" },
          { url: "https://fal.example/second.png" }
        ]
      },
      receipt: null,
      assetIds: [null, "asset-second"]
    });

    expect(saveOutput).toHaveBeenCalledWith(
      "output-0",
      expect.objectContaining({ status: "retrying", asset_id: null }),
      expect.any(Object)
    );
    expect(saveOutput).toHaveBeenCalledWith(
      "output-1",
      expect.objectContaining({ status: "ready", asset_id: "asset-second" }),
      expect.any(Object)
    );
  });

  it("renews both live leases and stops the heartbeat after terminal finalization", async () => {
    vi.useFakeTimers();
    try {
      const lifecycle = createDurableGenerationLifecycle();
      vi.spyOn(lifecycle, "claim").mockResolvedValue({
        lease_version: 1
      } as Prediction);
      vi.spyOn(lifecycle, "claimAttempt").mockResolvedValue({
        lease_version: 1
      } as GenerationAttempt);
      const renew = vi.spyOn(lifecycle, "renew").mockResolvedValue(true);
      const renewAttempt = vi
        .spyOn(lifecycle, "renewAttempt")
        .mockResolvedValue(true);
      vi.spyOn(lifecycle, "transitionAttempt").mockResolvedValue(
        {} as GenerationAttempt
      );
      vi.spyOn(lifecycle, "transition").mockResolvedValue({} as Prediction);
      vi.spyOn(lifecycle, "saveOutput").mockResolvedValue(
        {} as GenerationOutput
      );
      vi.spyOn(GenerationOutput, "upsertOutput").mockResolvedValue(
        new GenerationOutput({ id: "output-1" })
      );
      const hooks = createFalGenerationLifecycleHooks({
        userId: "u1",
        callbacks: false,
        store: storeOverLifecycle(lifecycle)
      });
      await hooks.onGenerationAccepted?.({
        generationId: "live-heartbeat-generation",
        request: {
          provider: "fal_ai",
          capability: "text_to_image",
          model: "fal-ai/flux/dev",
          params: {}
        }
      });
      await vi.advanceTimersByTimeAsync(40_000);
      expect(renew).toHaveBeenCalled();
      expect(renewAttempt).toHaveBeenCalled();
      await hooks.onGenerationTerminal?.({
        generationId: "live-heartbeat-generation",
        request: {
          provider: "fal_ai",
          capability: "text_to_image",
          model: "fal-ai/flux/dev",
          params: {}
        },
        status: "completed",
        output: { images: [{ url: "https://fal.example/image.png" }] },
        receipt: null,
        assetIds: ["asset-1"]
      });
      const renewCount = renew.mock.calls.length;
      await vi.advanceTimersByTimeAsync(40_000);
      expect(renew).toHaveBeenCalledTimes(renewCount);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the heartbeat and schedules recovery after a transport failure", async () => {
    vi.useFakeTimers();
    try {
      const lifecycle = createDurableGenerationLifecycle();
      vi.spyOn(lifecycle, "claim").mockResolvedValue({
        lease_version: 1
      } as Prediction);
      vi.spyOn(lifecycle, "claimAttempt").mockResolvedValue({
        lease_version: 1
      } as GenerationAttempt);
      const renew = vi.spyOn(lifecycle, "renew").mockResolvedValue(true);
      vi.spyOn(lifecycle, "renewAttempt").mockResolvedValue(true);
      const transition = vi
        .spyOn(lifecycle, "transition")
        .mockResolvedValue({} as Prediction);
      const transitionAttempt = vi
        .spyOn(lifecycle, "transitionAttempt")
        .mockResolvedValue({} as GenerationAttempt);
      const hooks = createFalGenerationLifecycleHooks({
        userId: "u1",
        callbacks: false,
        store: storeOverLifecycle(lifecycle)
      });
      const request = {
        provider: "fal_ai",
        capability: "text_to_image",
        model: "fal-ai/flux/dev",
        params: {}
      } as const;
      await hooks.onGenerationAccepted?.({
        generationId: "transport-recovery-generation",
        request
      });
      await hooks.onGenerationTerminal?.({
        generationId: "transport-recovery-generation",
        request,
        status: "recovering",
        error: "poll timed out",
        receipt: null,
        assetIds: []
      });
      expect(transition).toHaveBeenLastCalledWith(
        "transport-recovery-generation",
        expect.any(String),
        1,
        expect.objectContaining({
          status: "recovering",
          next_check_at: expect.any(String)
        })
      );
      expect(transitionAttempt).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.any(String),
        1,
        expect.objectContaining({
          last_error: "poll timed out",
          next_check_at: expect.any(String)
        })
      );
      await vi.advanceTimersByTimeAsync(40_000);
      expect(renew).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

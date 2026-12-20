import { describe, expect, it } from "vitest";
import {
  deriveGenerationStatus,
  type DurablePublicGenerationStatus
} from "../src/generation-status.js";

type Row = Parameters<typeof deriveGenerationStatus>[0];

const base: Row = {
  status: "running",
  submission_status: "submitted",
  provider_status: "running",
  output_status: "pending",
  attachment_status: "pending"
};

const derive = (over: Partial<Row>): DurablePublicGenerationStatus =>
  deriveGenerationStatus({ ...base, ...over });

describe("deriveGenerationStatus", () => {
  const cases: Array<[string, Partial<Row>, DurablePublicGenerationStatus]> = [
    [
      "interrupted wins over every other column",
      {
        status: "interrupted",
        provider_status: "succeeded",
        output_status: "ready"
      },
      "interrupted"
    ],
    [
      "provider success with ready output is completed",
      { provider_status: "succeeded", output_status: "ready" },
      "completed"
    ],
    [
      "completed even when the row was cancelled after output landed",
      {
        status: "cancelled",
        provider_status: "succeeded",
        output_status: "ready"
      },
      "completed"
    ],
    [
      "ready output on a failed row needs attention",
      {
        status: "failed",
        provider_status: "succeeded",
        output_status: "ready"
      },
      "needs_attention"
    ],
    [
      "ready output after provider failure needs attention",
      { provider_status: "failed", output_status: "ready" },
      "needs_attention"
    ],
    [
      "ready output after provider cancel needs attention",
      { provider_status: "cancelled", output_status: "ready" },
      "needs_attention"
    ],
    [
      "provider success while output saves is recovering",
      { provider_status: "succeeded", output_status: "saving" },
      "recovering"
    ],
    [
      "provider success with output pending is recovering",
      { provider_status: "succeeded", output_status: "pending" },
      "recovering"
    ],
    [
      "cancelled row whose provider succeeded is recovering",
      { status: "cancelled", provider_status: "succeeded" },
      "recovering"
    ],
    [
      "cancelled row with a running provider is cancelled",
      { status: "cancelled" },
      "cancelled"
    ],
    [
      "provider cancel is cancelled",
      { provider_status: "cancelled" },
      "cancelled"
    ],
    ["provider failure is failed", { provider_status: "failed" }, "failed"],
    [
      "failed row is failed",
      { status: "failed", provider_status: "unknown" },
      "failed"
    ],
    [
      "unavailable output needs attention",
      { provider_status: "succeeded", output_status: "unavailable" },
      "needs_attention"
    ],
    [
      "retrying output needs attention",
      { provider_status: "succeeded", output_status: "retrying" },
      "needs_attention"
    ],
    [
      "retrying attachment with pending output needs attention",
      { attachment_status: "retrying", provider_status: "unknown" },
      "needs_attention"
    ],
    [
      "retrying attachment with saving output does not",
      {
        attachment_status: "retrying",
        provider_status: "succeeded",
        output_status: "saving"
      },
      "recovering"
    ],
    [
      "unknown submission needs attention",
      { submission_status: "submission_unknown", provider_status: "unknown" },
      "needs_attention"
    ],
    [
      "stored needs_attention is kept",
      {
        status: "needs_attention",
        provider_status: "unknown",
        submission_status: "accepted"
      },
      "needs_attention"
    ],
    [
      "stored completed row without ready output is recovering",
      {
        status: "completed",
        provider_status: "unknown",
        submission_status: "accepted"
      },
      "recovering"
    ],
    [
      "queued provider is running",
      {
        status: "pending",
        provider_status: "queued",
        submission_status: "accepted"
      },
      "running"
    ],
    [
      "submitted attempt is running",
      {
        status: "pending",
        provider_status: "unknown",
        submission_status: "submitted"
      },
      "running"
    ],
    [
      "accepted row is pending",
      {
        status: "pending",
        provider_status: "unknown",
        submission_status: "accepted"
      },
      "pending"
    ],
    [
      "cancel request on an unsubmitted row reads as running",
      {
        status: "pending",
        provider_status: "unknown",
        submission_status: "accepted",
        cancel_requested_at: "2026-01-01T00:00:00.000Z"
      },
      "running"
    ],
    [
      "null cancel request reads as pending",
      {
        status: "pending",
        provider_status: "unknown",
        submission_status: "accepted",
        cancel_requested_at: null
      },
      "pending"
    ]
  ];

  it.each(cases)("%s", (_name, over, expected) => {
    expect(derive(over)).toBe(expected);
  });

  it("passes a non-durable row's stored status through untouched", () => {
    expect(
      derive({
        lifecycle_owner: "legacy",
        status: "completed",
        provider_status: "failed"
      })
    ).toBe("completed");
  });

  it("treats a missing or empty lifecycle owner as durable", () => {
    const row = { provider_status: "failed" };
    expect(derive({ ...row, lifecycle_owner: null })).toBe("failed");
    expect(derive({ ...row, lifecycle_owner: "" })).toBe("failed");
    expect(derive({ ...row, lifecycle_owner: "durable" })).toBe("failed");
  });

  it("never reports completed unless the provider succeeded and the output is ready", () => {
    const statuses = [
      "pending",
      "running",
      "completed",
      "failed",
      "cancelled",
      "needs_attention",
      "interrupted"
    ];
    const providers = [
      "unknown",
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
      "unresolved"
    ];
    const outputs = ["pending", "saving", "ready", "retrying", "unavailable"];
    const submissions = [
      "accepted",
      "submitting",
      "submitted",
      "submission_unknown"
    ];
    const attachments = [
      "pending",
      "attached",
      "ready",
      "superseded",
      "target_deleted",
      "retrying"
    ];
    let checked = 0;
    for (const status of statuses)
      for (const provider_status of providers)
        for (const output_status of outputs)
          for (const submission_status of submissions)
            for (const attachment_status of attachments) {
              checked++;
              const result = deriveGenerationStatus({
                status,
                provider_status,
                output_status,
                submission_status,
                attachment_status
              });
              if (result === "completed") {
                expect({ provider_status, output_status }).toEqual({
                  provider_status: "succeeded",
                  output_status: "ready"
                });
                expect(status).not.toBe("failed");
              }
            }
    expect(checked).toBe(7 * 7 * 5 * 4 * 6);
  });
});

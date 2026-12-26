import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { stageBytesInTab, type ExtensionTab } from "../../src/providers/extension-tab.js";
import {
  BrowserChannelStreamDecoder,
  FLOW_AGENT_CONTRACT,
  FLOW_AGENT_MAX_BATCH_SIZE,
  FLOW_AGENT_MAX_REFERENCES,
  FlowAgentClient,
  FlowAgentError,
  buildBatchPromptHtml,
  buildFlowDownloadUrl,
  correlateBatchResponses,
  evaluateContractProbe,
  isFlowDriftError,
  normalizeFlowChipUrl,
  parseAgentStreamChunk,
  parseBatchExecuteMediaResponse,
  parseBatchExecuteMediaResponses,
  parseBatchExecuteUploadResponse,
  parseMucEvent,
  reduceMucEvents,
  selectFlowMediaUrlForType,
  validateBatchRequest,
  validateDownloadedMediaBytes,
  validateSettingsInput,
  type FlowMucEvent,
  type RawContractProbeSnapshot,
  type UploadedFlowReference
} from "../../src/providers/google-flow-agent-client.js";

// Valid 1x1 PNG bytes (magic header + minimal chunks)
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

// Valid minimal MP4 ftyp header
const MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31
]);

const PROJECT_ID = "ec041fa7-11f7-4f96-8edf-fddb903f8c07";
const REF_1_ID = "f2f0260f-cbfe-4917-9d2c-32f6801fbc06";
const REF_2_ID = "11111111-2222-4333-8444-555555555555";
const WF_1_ID = "61007509-b651-466f-a9f4-e1321af9e21d";
const OUT_1_ID = "aaaaaaaa-1111-4111-8111-111111111111";
const OUT_2_ID = "bbbbbbbb-2222-4222-8222-222222222222";
const OUT_3_ID = "cccccccc-3333-4333-8333-333333333333";

// Real captured maseQ & as29s payloads from live flow.google.com session
const LIVE_MASEQ_BODY =
  `)]}'\n\n597\n[["wrb.fr","maseQ","[[\\"${REF_1_ID}\\",\\"${PROJECT_ID}\\",\\"${WF_1_ID}\\",null,null,[[1797578737,756002000],null,null,null,null,null,[null,null,null,null,1],null,null,1,null,null,null,284],[null,[null,null,null,null,0,null,\\"image/jpeg\\"],[16,16]]],[\\"${WF_1_ID}\\",null,null,[\\"nt-test-ref-1.png\\",[1797578737,756002000],null,null,\\"${REF_1_ID}\\"],\\"${PROJECT_ID}\\"]]",null,null,null,"generic"],["di",5698]]\n25\n[["e",4,null,null,633]]\n`;

const LIVE_AS29S_BODY =
  `)]}'\n\n1055\n[["wrb.fr","as29s","[\\"${REF_1_ID}\\",\\"${PROJECT_ID}\\",\\"${WF_1_ID}\\",null,null,[[1797578737,756002000],null,null,null,null,null,[null,null,null,null,1],null,null,1,\\"https://lh3.googleusercontent.com/asb/TEST_TOKEN_1\\",null,null,284]]",null,null,null,"generic"]]\n`;

function makeAs29sBody(mediaId: string, url: string): string {
  const inner = JSON.stringify([mediaId, PROJECT_ID, WF_1_ID, null, null, [null, null, null, null, null, null, null, null, null, null, url]]);
  return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "as29s", inner, null, null, null, "generic"]])}\n`;
}

function makeMaseQBody(mediaId: string, fileName: string): string {
  const inner = JSON.stringify([
    [mediaId, PROJECT_ID, WF_1_ID],
    [WF_1_ID, null, null, [fileName, [1797578737, 0], null, null, mediaId], PROJECT_ID]
  ]);
  return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "maseQ", inner, null, null, null, "generic"]])}\n`;
}

function makeMucPuc(muc: {
  mediaId: string;
  statusCode: number;
  mediaTypeCode?: number;
  prompt?: string;
  referenceMediaIds?: string[];
  workflowId?: string;
  replacesMediaId?: string;
  errorCode?: string;
  errorMessage?: string;
}): unknown[] {
  const mucArr: unknown[] = new Array(20).fill(null);
  mucArr[0] = muc.mediaId;
  mucArr[1] = muc.statusCode;
  mucArr[2] = muc.mediaTypeCode ?? 1;
  mucArr[3] = "16:9";
  if (muc.errorCode) mucArr[6] = muc.errorCode;
  if (muc.workflowId) mucArr[8] = muc.workflowId;
  if (muc.referenceMediaIds) mucArr[10] = muc.referenceMediaIds;
  if (muc.prompt !== undefined) mucArr[13] = muc.prompt;
  if (muc.replacesMediaId) mucArr[15] = muc.replacesMediaId;
  if (muc.errorMessage) mucArr[19] = muc.errorMessage;

  const puc: unknown[] = new Array(28).fill(null);
  puc[0] = `evt-${muc.mediaId}-${muc.statusCode}`;
  puc[19] = mucArr;
  return puc;
}

function makeStreamFrame(pucs: unknown[][], done = false): string {
  const jca = ["turn-1", done, pucs];
  const channel = [[1, [jca]]];
  return `${JSON.stringify(channel).length}\n${JSON.stringify(channel)}\n`;
}

function healthyProbe(overrides: Partial<RawContractProbeSnapshot> = {}): RawContractProbeSnapshot {
  return {
    href: `https://flow.google.com/project/${PROJECT_ID}`,
    hostname: "flow.google.com",
    pathname: `/project/${PROJECT_ID}`,
    signedIn: true,
    flowBuildLabel: "boq_labs-ai-sandbox-frontend_20261216.12_p0",
    captchaVisible: false,
    blockingDialog: null,
    snackbar: null,
    selectors: {
      composerRoot: true,
      editor: true,
      addButton: true,
      settingsButton: true,
      submitOrStopButton: true
    },
    editorPlaceholder: "Describe your goal, @ to add media, / for direct prompting",
    legacyAgentSwitchPresent: false,
    isStreaming: false,
    composerText: "",
    ingredientCount: 0,
    unexpectedCards: [],
    ...overrides
  };
}

describe("validateBatchRequest & validateSettingsInput (preconditions)", () => {
  it("accepts a valid 24-frame batch with references", () => {
    const items = Array.from({ length: FLOW_AGENT_MAX_BATCH_SIZE }, (_, i) => ({
      prompt: `Frame ${i + 1} cinematic shot`,
      referenceKeys: i % 2 === 0 ? ["hero"] : []
    }));
    expect(() =>
      validateBatchRequest({
        mediaType: "image",
        items,
        references: [{ key: "hero", label: "Hero", bytes: PNG_BYTES }],
        settings: { aspectRatio: "16:9", outputCount: 1, confirmBeforeGenerating: "never" }
      })
    ).not.toThrow();
  });

  it("rejects empty batches and batches exceeding 24 items", () => {
    expect(() => validateBatchRequest({ mediaType: "image", items: [] })).toThrowError(FlowAgentError);
    const tooMany = Array.from({ length: FLOW_AGENT_MAX_BATCH_SIZE + 1 }, (_, i) => ({
      prompt: `Item ${i + 1}`
    }));
    try {
      validateBatchRequest({ mediaType: "image", items: tooMany });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FlowAgentError);
      expect((err as FlowAgentError).code).toBe("PRECONDITION_FAILED");
      expect(isFlowDriftError(err)).toBe(false);
    }
  });

  it("rejects >100 references, unknown reference keys, and non-image bytes", () => {
    const tooManyRefs = Array.from({ length: FLOW_AGENT_MAX_REFERENCES + 1 }, (_, i) => ({
      key: `r${i}`,
      bytes: PNG_BYTES
    }));
    expect(() =>
      validateBatchRequest({ mediaType: "image", items: [{ prompt: "a" }], references: tooManyRefs })
    ).toThrow(/100/);

    expect(() =>
      validateBatchRequest({
        mediaType: "image",
        items: [{ prompt: "a", referenceKeys: ["missing"] }],
        references: [{ key: "r1", bytes: PNG_BYTES }]
      })
    ).toThrow(/unknown key "missing"/);

    expect(() =>
      validateBatchRequest({
        mediaType: "image",
        items: [{ prompt: "a" }],
        references: [{ key: "bad", bytes: new Uint8Array([1, 2, 3, 4]) }]
      })
    ).toThrow(/recognized image container/);
  });

  it("blocks outputCount > 1 unless allowMultipleOutputs is explicitly true", () => {
    expect(() =>
      validateSettingsInput({ mediaType: "image", outputCount: 2 })
    ).toThrow(/allowMultipleOutputs=true/);

    expect(() =>
      validateSettingsInput({ mediaType: "image", outputCount: 2, allowMultipleOutputs: true })
    ).not.toThrow();

    expect(() =>
      validateSettingsInput({ mediaType: "video", aspectRatio: "1:1" })
    ).toThrow(/Unsupported video aspect ratio/);
  });
});

describe("evaluateContractProbe (DOM drift vs runtime blockers)", () => {
  it("returns projectId and build label for a healthy tab", () => {
    const res = evaluateContractProbe(healthyProbe(), { requireCleanComposer: true });
    expect(res.projectId).toBe(PROJECT_ID);
    expect(res.flowBuildLabel).toBe("boq_labs-ai-sandbox-frontend_20261216.12_p0");
    expect(res.composerDirty).toBe(false);
  });

  it("classifies missing required selectors as FLOW_DOM_CHANGED (drift=true)", () => {
    try {
      evaluateContractProbe(
        healthyProbe({
          selectors: {
            composerRoot: true,
            editor: false,
            addButton: true,
            settingsButton: false,
            submitOrStopButton: true
          },
          legacyAgentSwitchPresent: true
        })
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(FlowAgentError);
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_DOM_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.diagnostics.missingSelectors).toEqual(["editor", "settingsButton"]);
      expect(fe.diagnostics.flowBuildLabel).toBe("boq_labs-ai-sandbox-frontend_20261216.12_p0");
      expect(fe.message).toContain("legacy Flow Agent switch");
    }
  });

  it("classifies CAPTCHA, auth loss, non-project route, and stall cards as non-drift errors", () => {
    const check = (snap: RawContractProbeSnapshot, expectedCode: string): void => {
      try {
        evaluateContractProbe(snap);
        expect.unreachable("should have thrown");
      } catch (err) {
        const fe = err as FlowAgentError;
        expect(fe.code).toBe(expectedCode);
        expect(fe.drift).toBe(false);
      }
    };

    check(healthyProbe({ captchaVisible: true }), "FLOW_CHALLENGE_DETECTED");
    check(healthyProbe({ blockingDialog: "Agree to Terms of Service" }), "FLOW_CHALLENGE_DETECTED");
    check(healthyProbe({ signedIn: false }), "FLOW_NOT_SIGNED_IN");
    check(healthyProbe({ pathname: "/" }), "FLOW_NOT_IN_PROJECT");
    check(
      healthyProbe({ unexpectedCards: [{ kind: "permission", text: "Confirm credit spend" }] }),
      "FLOW_AGENT_STALLED_ON_CARD"
    );
  });

  it("enforces clean composer precondition when requested", () => {
    expect(() =>
      evaluateContractProbe(healthyProbe({ ingredientCount: 2 }), { requireCleanComposer: true })
    ).toThrow(/not clean/);
    expect(() =>
      evaluateContractProbe(healthyProbe({ isStreaming: true }), { requireCleanComposer: true })
    ).toThrow(/already streaming/);
  });
});

describe("batchexecute RPC parsers & drift detection", () => {
  it("parses real captured maseQ upload response", () => {
    const parsed = parseBatchExecuteUploadResponse(LIVE_MASEQ_BODY);
    expect(parsed).toEqual({
      mediaId: REF_1_ID,
      projectId: PROJECT_ID,
      workflowId: WF_1_ID,
      fileName: "nt-test-ref-1.png"
    });
  });

  it("parses real captured as29s media response", () => {
    const parsed = parseBatchExecuteMediaResponse(LIVE_AS29S_BODY);
    expect(parsed).toEqual({
      mediaId: REF_1_ID,
      projectId: PROJECT_ID,
      workflowId: WF_1_ID,
      fifeUrl: "https://lh3.googleusercontent.com/asb/TEST_TOKEN_1"
    });
  });

  it("throws FLOW_RPC_CHANGED (drift=true) when RPC ID or payload schema drifts", () => {
    const renamedRpc = LIVE_MASEQ_BODY.replace(`"maseQ"`, `"renamedRpc99"`);
    try {
      parseBatchExecuteUploadResponse(renamedRpc, "build-123");
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_RPC_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.diagnostics.flowBuildLabel).toBe("build-123");
    }

    const badUrl = makeAs29sBody(REF_1_ID, "https://evil.example.com/image.png");
    expect(() => parseBatchExecuteMediaResponse(badUrl)).toThrow(/unexpected origin/);
  });
});

describe("BrowserChannel stream parser & Muc drift detection", () => {
  it("parses Muc updates, retry chains, noop frames, and done signals", () => {
    const noopPayload = `[[0,["noop"]]]\n`;
    const noop = `${noopPayload.length}\n${noopPayload}`;
    const frame1 = makeStreamFrame([
      makeMucPuc({ mediaId: OUT_1_ID, statusCode: 2, prompt: "[NTB#1/2] sunset", referenceMediaIds: [REF_1_ID] })
    ]);
    const frame2 = makeStreamFrame(
      [
        makeMucPuc({ mediaId: OUT_1_ID, statusCode: 4, errorCode: "TEMP_ERR" }),
        makeMucPuc({
          mediaId: OUT_2_ID,
          statusCode: 3,
          replacesMediaId: OUT_1_ID,
          prompt: "[NTB#1/2] sunset",
          referenceMediaIds: [REF_1_ID]
        })
      ],
      true
    );

    const p0 = parseAgentStreamChunk(noop);
    expect(p0.unrecognizedFrameCount).toBe(0);
    expect(p0.events).toHaveLength(0);

    const p1 = parseAgentStreamChunk(frame1);
    const p2 = parseAgentStreamChunk(frame2);
    expect(p2.done).toBe(true);

    const mucs = [...p1.events, ...p2.events]
      .filter((e): e is Extract<typeof e, { kind: "muc" }> => e.kind === "muc")
      .map((e) => e.muc);
    const reduced = reduceMucEvents(mucs);
    expect(reduced.size).toBe(1);
    expect(reduced.has(OUT_1_ID)).toBe(false);
    expect(reduced.get(OUT_2_ID)?.status).toBe("success");
    expect(reduced.get(OUT_2_ID)?.referenceMediaIds).toEqual([REF_1_ID]);
  });

  it("detects stream errors and unexpected stall cards (tags 13, 15, 25, 26)", () => {
    const errPuc: unknown[] = new Array(28).fill(null);
    errPuc[0] = "e1";
    errPuc[12] = [32, "Quota exceeded"];
    const permPuc: unknown[] = new Array(28).fill(null);
    permPuc[0] = "e2";
    permPuc[14] = ["elic-1", null, 20];
    const planPuc: unknown[] = new Array(28).fill(null);
    planPuc[0] = "e3";
    planPuc[24] = ["plan-body", null, "Video Plan"];
    const qPuc: unknown[] = new Array(28).fill(null);
    qPuc[0] = "e4";
    qPuc[25] = ["q-1", "Which style?"];

    const parsed = parseAgentStreamChunk(makeStreamFrame([errPuc, permPuc, planPuc, qPuc]));
    expect(parsed.events.map((e) => e.kind)).toEqual([
      "error",
      "permission_card",
      "plan_card",
      "question_card"
    ]);
  });

  it("throws FLOW_STREAM_CHANGED (drift=true) on unknown Muc status or mediaType enum", () => {
    const unknownStatus = new Array(20).fill(null);
    unknownStatus[0] = OUT_1_ID;
    unknownStatus[1] = 99;
    unknownStatus[2] = 1;
    try {
      parseMucEvent(unknownStatus);
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.drift).toBe(true);
    }

    const unknownMedia = new Array(20).fill(null);
    unknownMedia[0] = OUT_1_ID;
    unknownMedia[1] = 3;
    unknownMedia[2] = 42;
    expect(() => parseMucEvent(unknownMedia)).toThrow(/mediaType enum/);
  });

  it("parses real live concatenated BrowserChannel chunks and handshake ack frames without drift", () => {
    const handshakeAck = `8\n[0,0,7]\n`;
    const ackParsed = parseAgentStreamChunk(handshakeAck);
    expect(ackParsed.unrecognizedFrameCount).toBe(0);
    expect(ackParsed.events).toHaveLength(0);

    // Real captured live concatenated BrowserChannel frame (no newline between frame 3 and 213\n)
    const frameA = JSON.stringify([[3, [["7d4967c1-d3eb-4799-86cc-55d8660b39d3", null, [makeMucPuc({
      mediaId: OUT_1_ID,
      statusCode: 3,
      prompt: "[NTB_LIVE#1/2] Cathedral",
      referenceMediaIds: [REF_1_ID]
    })]]]]]);
    const frameB = JSON.stringify([[4, [["7d4967c1-d3eb-4799-86cc-55d8660b39d3", true, [makeMucPuc({
      mediaId: OUT_2_ID,
      statusCode: 3,
      prompt: "[NTB_LIVE#2/2] Octopus",
      referenceMediaIds: [REF_2_ID]
    })]]]]]);
    const concatenated = `${frameA.length}\n${frameA}${frameB.length}\n${frameB}`;

    const parsed = parseAgentStreamChunk(concatenated);
    expect(parsed.unrecognizedFrameCount).toBe(0);
    expect(parsed.done).toBe(true);
    expect(parsed.events).toHaveLength(2);
    expect(parsed.events[0]!.kind === "muc" && parsed.events[0]!.muc.mediaId).toBe(OUT_1_ID);
    expect(parsed.events[1]!.kind === "muc" && parsed.events[1]!.muc.mediaId).toBe(OUT_2_ID);
  });
});

describe("buildBatchPromptHtml & correlateBatchResponses", () => {
  const uploadedRefs: UploadedFlowReference[] = [
    { key: "char", label: "Hero <1>", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "a.png" },
    { key: "bg", label: "Desert", mediaId: REF_2_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "b.png" }
  ];

  it("escapes HTML and binds per-frame mention-chips accurately", () => {
    const composed = buildBatchPromptHtml(
      "image",
      [
        { prompt: "Close-up of hero & sand <tag>", referenceKeys: ["char"] },
        { prompt: "Wide shot in dunes", referenceKeys: ["char", "bg"] }
      ],
      uploadedRefs,
      "NTB_TEST"
    );

    expect(composed.itemMarkers).toEqual(["[NTB_TEST#1/2]", "[NTB_TEST#2/2]"]);
    expect(composed.expectedMentions).toHaveLength(3);
    expect(composed.html).toContain("&lt;tag&gt;");
    expect(composed.html).toContain(`data-mention-id="${REF_1_ID}"`);
    expect(composed.html).toContain(`data-media-id="${REF_2_ID}"`);
    expect(composed.html).toContain("Hero &lt;1&gt;");
  });

  it("correlates out-of-order outputs by exact marker and prompt similarity, auditing references and extras", () => {
    const items = [
      { id: "shot-1", prompt: "Portrait of smiling astronaut in red suit", referenceKeys: ["char"] },
      { id: "shot-2", prompt: "Wide shot of crystal desert mountains at dawn", referenceKeys: ["bg"] },
      { id: "shot-3", prompt: "Macro shot of glowing blue lotus flower", referenceKeys: [] },
      { id: "shot-4", prompt: "Vintage train crossing misty stone viaduct", referenceKeys: [] }
    ];
    const markers = ["[B#1/4]", "[B#2/4]", "[B#3/4]", "[B#4/4]"];
    const OUT_4_ID = "00000000-0000-4000-8000-000000000004";

    const mucByMediaId = new Map<string, FlowMucEvent>([
      // Shot 2 returned first with exact marker and matching reference
      [
        OUT_2_ID,
        {
          mediaId: OUT_2_ID,
          statusCode: 3,
          status: "success",
          mediaTypeCode: 1,
          mediaType: "image",
          aspectRatio: "16:9",
          collectionId: null,
          errorCode: null,
          workflowId: "wf-2",
          baseMediaId: null,
          referenceMediaIds: [REF_2_ID],
          prompt: "[B#2/4] Wide shot of crystal desert mountains at dawn",
          modelUsageKey: null,
          replacesMediaId: null,
          creditCost: 10,
          errorMessage: null
        }
      ],
      // Shot 1 returned with exact marker, but missing expected ref -> flagged as referenceMismatch!
      [
        OUT_1_ID,
        {
          mediaId: OUT_1_ID,
          statusCode: 3,
          status: "success",
          mediaTypeCode: 1,
          mediaType: "image",
          aspectRatio: "16:9",
          collectionId: null,
          errorCode: null,
          workflowId: "wf-1",
          baseMediaId: null,
          referenceMediaIds: [],
          prompt: "[B#1/4] Close portrait of smiling astronaut wearing red suit",
          modelUsageKey: null,
          replacesMediaId: null,
          creditCost: 10,
          errorMessage: null
        }
      ],
      // Shot 3 paraphrased without marker, with matching empty reference set -> matched via prompt-similarity!
      [
        OUT_4_ID,
        {
          mediaId: OUT_4_ID,
          statusCode: 3,
          status: "success",
          mediaTypeCode: 1,
          mediaType: "image",
          aspectRatio: "16:9",
          collectionId: null,
          errorCode: null,
          workflowId: "wf-4",
          baseMediaId: null,
          referenceMediaIds: [],
          prompt: "Close macro shot of glowing blue lotus flower",
          modelUsageKey: null,
          replacesMediaId: null,
          creditCost: 10,
          errorMessage: null
        }
      ],
      // Extra unexpected output (e.g. x2 leakage)
      [
        OUT_3_ID,
        {
          mediaId: OUT_3_ID,
          statusCode: 3,
          status: "success",
          mediaTypeCode: 1,
          mediaType: "image",
          aspectRatio: "16:9",
          collectionId: null,
          errorCode: null,
          workflowId: "wf-extra",
          baseMediaId: null,
          referenceMediaIds: [],
          prompt: "Completely unrelated extra image",
          modelUsageKey: null,
          replacesMediaId: null,
          creditCost: 10,
          errorMessage: null
        }
      ]
    ]);

    const fifeUrlByMediaId = new Map<string, string>([
      [OUT_1_ID, "https://lh3.googleusercontent.com/asb/IMG1=s512-rw"],
      [OUT_2_ID, "https://lh3.googleusercontent.com/asb/IMG2=s512-rw"],
      [OUT_4_ID, "https://lh3.googleusercontent.com/asb/IMG4=s512-rw"]
    ]);

    const result = correlateBatchResponses({
      mediaType: "image",
      items,
      itemMarkers: markers,
      uploadedRefs,
      mucByMediaId,
      fifeUrlByMediaId
    });

    expect(result.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(result.items[0]!.matchConfidence).toBe("exact-marker");
    expect(result.items[0]!.referenceMismatch).toBe(true);
    expect(result.items[0]!.downloadUrl).toBe("https://lh3.googleusercontent.com/asb/IMG1=s0");

    expect(result.items[1]!.mediaId).toBe(OUT_2_ID);
    expect(result.items[1]!.matchConfidence).toBe("exact-marker");
    expect(result.items[1]!.referenceMismatch).toBe(false);

    expect(result.items[2]!.mediaId).toBe(OUT_4_ID);
    expect(result.items[2]!.matchConfidence).toBe("prompt-similarity");
    expect(result.items[2]!.referenceMismatch).toBe(false);
    expect(result.items[2]!.downloadUrl).toBe("https://lh3.googleusercontent.com/asb/IMG4=s0");

    expect(result.items[3]!.status).toBe("missing");
    expect(result.unexpectedMediaIds).toEqual([OUT_3_ID]);
    expect(result.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it("builds lossless image (=s0) and video (=mm,22,15) URLs, preserves signed flow-content.google URLs, and validates bytes", () => {
    expect(buildFlowDownloadUrl("https://lh3.googleusercontent.com/asb/ABC=s512-rw", "image")).toBe(
      "https://lh3.googleusercontent.com/asb/ABC=s0"
    );
    expect(buildFlowDownloadUrl("https://lh3.googleusercontent.com/asb/ABC=s512-rw", "video")).toBe(
      "https://lh3.googleusercontent.com/asb/ABC=mm,22,15"
    );
    const signed = "https://flow-content.google/image/040881a3-56e0-4731-b88c-856eb9113d6b?Expires=1797602733&KeyName=labs-flow-prod-cdn-key&Signature=6HCDxxDat9eIHUeAdTCDGWl88Vk";
    expect(buildFlowDownloadUrl(signed, "image")).toBe(signed);
    expect(parseBatchExecuteMediaResponse(makeAs29sBody(OUT_1_ID, signed)).fifeUrl).toBe(signed);

    expect(validateDownloadedMediaBytes(PNG_BYTES, "image", OUT_1_ID)).toBe("image/png");
    expect(validateDownloadedMediaBytes(MP4_BYTES, "video", OUT_2_ID)).toBe("video/mp4");

    const htmlErrorPage = new TextEncoder().encode("<!DOCTYPE html><html>Sign in</html>");
    expect(() => validateDownloadedMediaBytes(htmlErrorPage, "image", OUT_1_ID)).toThrow(/HTML page instead of image/i);
    const shortError = new TextEncoder().encode("error");
    expect(() => validateDownloadedMediaBytes(shortError, "image", OUT_1_ID)).toThrow(/magic-byte validation/i);
  });
});

describe("FlowAgentClient end-to-end orchestration & drift guards", () => {
  function createMockTab(opts?: {
    invalidMention?: boolean;
    unrecognizedStream?: boolean;
    stallOnCard?: boolean;
    confirmNever?: boolean;
    probeOverrides?: Partial<RawContractProbeSnapshot>;
    unexpectedDialogAtGuard?: string | null;
    unexpectedDialogAtClose?: string | null;
    customStreamRecords?: () => { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[];
  }): ExtensionTab & {
    state: {
      confirmNever: boolean;
      resetCalled: number;
      submitClicks: number;
      confirmNeverClicks: number;
      confirmAlwaysClicks: number;
      defaultsDialogReads: number;
      observerReleased: number;
      unstagedIds: string[];
      staged: Record<string, string>;
    };
  } {
    let seq = 0;
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    let confirmNever = opts?.confirmNever ?? true;
    let x1Selected = false;
    let uploadedCount = 0;
    const uploadedMediaIds: string[] = [];
    let streaming = false;
    let batchMarkers: string[] = [];
    let composedMediaIds: string[] = [];
    let lastPastedNormalizedText = "";
    const state = {
      get confirmNever() {
        return confirmNever;
      },
      resetCalled: 0,
      submitClicks: 0,
      confirmNeverClicks: 0,
      confirmAlwaysClicks: 0,
      defaultsDialogReads: 0,
      observerReleased: 0,
      unstagedIds: [] as string[],
      staged: {} as Record<string, string>
    };

    const evaluate = vi.fn(async (expr: string): Promise<unknown> => {
      const initStage = /window\.__ntStage\[("[^"]+")\] = ""/.exec(expr);
      if (initStage) {
        state.staged[JSON.parse(initStage[1]!) as string] = "";
        return true;
      }
      const appendStage = /window\.__ntStage\[("[^"]+")\] \+= ("[^"]*")/.exec(expr);
      if (appendStage) {
        state.staged[JSON.parse(appendStage[1]!) as string] += JSON.parse(appendStage[2]!) as string;
        return true;
      }
      if (expr.includes("nt:flow-agent:unstage-ref")) {
        const m = /delete window\.__ntStage\[("[^"]+")\]/.exec(expr);
        if (m) {
          const id = JSON.parse(m[1]!) as string;
          delete state.staged[id];
          state.unstagedIds.push(id);
        }
        return true;
      }
      if (expr.includes("nt:flow-agent:probe")) {
        return healthyProbe({ isStreaming: streaming, ...opts?.probeOverrides });
      }
      if (expr.includes("nt:flow-agent:install-observer")) {
        return { installed: true, seq, buildLabel: "boq_labs-ai-sandbox-frontend_20261216.12_p0" };
      }
      if (expr.includes("nt:flow-agent:release-observer")) {
        state.observerReleased += 1;
        return true;
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        const m = /r\.seq > (\d+)/.exec(expr);
        const since = m ? Number(m[1]) : 0;
        return {
          installed: true,
          buildLabel: "boq_labs-ai-sandbox-frontend_20261216.12_p0",
          records: records.filter((r) => r.seq > since),
          activeStreams: streaming ? 1 : 0
        };
      }
      if (expr.includes("nt:flow-agent:dialog-guard")) {
        return {
          captchaVisible: false,
          blockingDialog: opts?.unexpectedDialogAtGuard ?? null
        };
      }
      if (expr.includes("nt:flow-agent:close-overlays")) {
        return { isStreaming: streaming, closed: false };
      }
      if (expr.includes("nt:flow-agent:reset-composer")) {
        state.resetCalled += 1;
        uploadedCount = 0;
        uploadedMediaIds.length = 0;
        return { text: "", ingredientCount: 0 };
      }
      if (expr.includes("nt:flow-agent:close-add-menu")) {
        return false;
      }
      if (expr.includes("nt:flow-agent:settings-btn")) {
        return { x: 1000, y: 840, expanded: false };
      }
      if (expr.includes("nt:flow-agent:read-popover")) {
        return {
          opened: true,
          confirmButtons: [
            { label: "Always info", checked: !confirmNever, x: 746, y: 448 },
            { label: "Never info", checked: confirmNever, x: 940, y: 448 }
          ],
          defaultsRow: {
            text: x1Selected
              ? "Image defaults Nano Banana 3, 16:9, 1 output"
              : "Image defaults Nano Banana 3, 16:9, 2 outputs",
            x: 843,
            y: 525
          },
          modeOptions: [
            { text: "Standard", checked: true, x: 800, y: 650 },
            { text: "Deep thinking", checked: false, x: 800, y: 710 }
          ]
        };
      }
      if (expr.includes("nt:flow-agent:verify-confirm")) {
        return expr.includes("verify-confirm:always") ? !confirmNever : confirmNever;
      }
      if (expr.includes("nt:flow-agent:read-defaults-dlg")) {
        state.defaultsDialogReads += 1;
        return {
          opened: true,
          unexpectedDialog: null,
          radios: [
            { text: "Nano Banana 3", checked: true, x: 650, y: 350 },
            { text: "x1", checked: x1Selected, x: 594, y: 574 },
            { text: "x2", checked: !x1Selected, x: 677, y: 574 }
          ],
          aspectTrigger: { aria: "Aspect ratio: 16:9", text: "16:9", x: 718, y: 505 },
          closeBtn: { x: 884, y: 199 }
        };
      }
      if (expr.includes("nt:flow-agent:verify-x1")) {
        return x1Selected;
      }
      if (expr.includes("nt:flow-agent:verify-dlg-closed")) {
        return {
          stillOpen: Boolean(opts?.unexpectedDialogAtClose),
          unexpectedDialog: opts?.unexpectedDialogAtClose ?? null
        };
      }
      if (expr.includes("nt:flow-agent:paste-ref")) {
        uploadedCount += 1;
        const mediaId = uploadedCount === 1 ? REF_1_ID : REF_2_ID;
        uploadedMediaIds.push(mediaId);
        const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
        const pastedFileName = fnM ? (JSON.parse(fnM[1]!) as string) : `ref-${uploadedCount}.png`;
        seq += 1;
        records.push({
          seq,
          kind: "maseQ",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
          status: 200,
          body: makeMaseQBody(mediaId, pastedFileName),
          ts: Date.now()
        });
        seq += 1;
        records.push({
          seq,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(mediaId, `https://lh3.googleusercontent.com/asb/REF_${uploadedCount}`),
          ts: Date.now()
        });
        return true;
      }
      if (expr.includes("nt:flow-agent:check-chips")) {
        return {
          total: uploadedCount,
          settled: uploadedCount,
          settledMediaIds: [...uploadedMediaIds],
          unreadableSettledCount: 0,
          snackbar: null
        };
      }
      if (expr.includes("nt:flow-agent:final-chip-count")) {
        return { total: uploadedCount, mediaIds: [...uploadedMediaIds], unreadableCount: 0 };
      }
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const htmlM = /dt\.setData\("text\/html", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
        const htmlText = htmlM ? (JSON.parse(htmlM[1]!) as string) : expr;
        lastPastedNormalizedText = plainText.replace(/\s+/g, " ").trim();
        const markerMatches = plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [];
        batchMarkers = [...new Set(markerMatches)];
        composedMediaIds = [...htmlText.matchAll(/data-media-id="([0-9a-f-]+)"/gi)].map((m) => m[1]!);
        return {
          editorFound: true,
          ingredientCount: uploadedCount,
          observedIngredientIds: [...uploadedMediaIds],
          unreadableIngredientCount: 0
        };
      }
      if (expr.includes("nt:flow-agent:verify-compose")) {
        return {
          editorFound: true,
          chips: composedMediaIds.map((id, idx) => ({
            mediaId: id,
            mentionId: id,
            text: `Ref ${idx + 1}`,
            contentEditable: "false",
            isInvalid: Boolean(opts?.invalidMention)
          })),
          submitDisabled: false,
          editorTextLength: lastPastedNormalizedText.length || 120,
          normalizedText: lastPastedNormalizedText
        };
      }
      if (expr.includes("nt:flow-agent:submit-rect")) {
        return { x: 1071, y: 840, disabled: false };
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:poll-dom")) {
        streaming = false;
        return {
          isStreaming: false,
          captchaVisible: false,
          unexpectedCards: opts?.stallOnCard ? [{ kind: "plan", text: "Review plan before generating" }] : [],
          galleryMediaUrls: {}
        };
      }
      return true;
    });

    const clickAt = vi.fn(async (x: number, y: number): Promise<void> => {
      if (x === 940 && y === 448) {
        state.confirmNeverClicks += 1;
        confirmNever = true;
      } else if (x === 746 && y === 448) {
        state.confirmAlwaysClicks += 1;
        confirmNever = false;
      } else if (x === 594 && y === 574) {
        x1Selected = true;
      } else if (x === 1071 && y === 840) {
        state.submitClicks += 1;
        streaming = true;
        if (opts?.customStreamRecords) {
          for (const rec of opts.customStreamRecords()) {
            seq += 1;
            records.push({ ...rec, seq });
          }
        } else if (opts?.unrecognizedStream) {
          seq += 1;
          const badFrame = '[{"newFormat":"v99"}]\n';
          records.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: `${badFrame.length}\n${badFrame}`,
            ts: Date.now()
          });
        } else {
          seq += 1;
          records.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame(
              [
                makeMucPuc({
                  mediaId: OUT_1_ID,
                  statusCode: 3,
                  prompt: `${batchMarkers[0] ?? "[M#1/2]"} Frame one`,
                  referenceMediaIds: [REF_1_ID],
                  workflowId: "wf-out-1"
                }),
                makeMucPuc({
                  mediaId: OUT_2_ID,
                  statusCode: 3,
                  prompt: `${batchMarkers[1] ?? "[M#2/2]"} Frame two`,
                  referenceMediaIds: [REF_2_ID],
                  workflowId: "wf-out-2"
                })
              ],
              true
            ),
            ts: Date.now()
          });
          seq += 1;
          records.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/OUT_1=s512-rw"),
            ts: Date.now()
          });
          seq += 1;
          records.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/OUT_2=s512-rw"),
            ts: Date.now()
          });
        }
      }
    });

    return {
      evaluate,
      clickAt,
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES),
      state
    };
  }

  it("runs full batch workflow with per-frame references, x1 guard, correlation, and download validation", async () => {
    const tab = createMockTab();
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });

    const res = await client.runBatch({
      mediaType: "image",
      references: [
        { key: "r1", label: "Hero", bytes: PNG_BYTES },
        { key: "r2", label: "Scene", bytes: PNG_BYTES }
      ],
      items: [
        { id: "f1", prompt: "Hero in neon rain", referenceKeys: ["r1"] },
        { id: "f2", prompt: "Wide cityscape at dusk", referenceKeys: ["r2"] }
      ],
      strict: true,
      download: true
    });

    expect(res.projectId).toBe(PROJECT_ID);
    expect(res.uploadedReferences.map((r) => r.mediaId)).toEqual([REF_1_ID, REF_2_ID]);
    expect(res.items).toHaveLength(2);
    expect(res.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(res.items[0]!.referenceMismatch).toBe(false);
    expect(res.items[0]!.mimeType).toBe("image/png");
    expect(res.items[0]!.bytes).toEqual(PNG_BYTES);
    expect(res.items[1]!.mediaId).toBe(OUT_2_ID);
    expect(res.items[1]!.referenceMismatch).toBe(false);
    expect(res.unexpectedMediaIds).toEqual([]);
  });

  it("detects FLOW_MENTION_SCHEMA_CHANGED (drift=true) when ProseMirror marks attached mentions invalid", async () => {
    const tab = createMockTab({ invalidMention: true });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });

    try {
      await client.runBatch({
        mediaType: "image",
        references: [{ key: "r1", bytes: PNG_BYTES }],
        items: [{ prompt: "Shot with ref", referenceKeys: ["r1"] }]
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_MENTION_SCHEMA_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.phase).toBe("compose");
    }
  });

  it("detects FLOW_STREAM_CHANGED (drift=true) when stream frames no longer match protobuf-JSON schema", async () => {
    const tab = createMockTab({ unrecognizedStream: true });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });

    try {
      await client.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot one" }]
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.phase).toBe("observe");
    }
  });

  it("detects FLOW_AGENT_STALLED_ON_CARD (drift=false) when Flow shows a plan card", async () => {
    const tab = createMockTab({ stallOnCard: true });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });

    try {
      await client.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot one" }]
      });
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_AGENT_STALLED_ON_CARD");
      expect(fe.drift).toBe(false);
    }
  });

  // F2: 24 items generated, item 24 download fails -> 23 survive, 0 extra generations
  it("preserves all 23 succeeded items when the 24th download fails and never resubmits (F2)", async () => {
    const mediaIds = Array.from(
      { length: 24 },
      (_, i) => `11111111-2222-4333-8444-${String(i + 1).padStart(12, "0")}`
    );
    let markers: string[] = [];
    let lastPastedText = "";
    let seq = 0;
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    let streaming = false;
    let submitClicks = 0;

    const tab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe({ isStreaming: streaming });
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: records.filter((r) => r.seq > since), activeStreams: streaming ? 1 : 0 };
        }
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          lastPastedText = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: lastPastedText.length || 500, normalizedText: lastPastedText };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          streaming = false;
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        return true;
      }),
      clickAt: vi.fn(async (x: number, y: number) => {
        if (x === 1071 && y === 840) {
          submitClicks += 1;
          streaming = true;
          seq += 1;
          records.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame(
              mediaIds.map((mediaId, idx) =>
                makeMucPuc({
                  mediaId,
                  statusCode: 3,
                  prompt: `${markers[idx]!} Shot ${idx + 1}`
                })
              ),
              true
            ),
            ts: Date.now()
          });
          for (let i = 0; i < 24; i += 1) {
            seq += 1;
            records.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: makeAs29sBody(mediaIds[i]!, `https://lh3.googleusercontent.com/asb/OUT_${i + 1}=s512-rw`),
              ts: Date.now()
            });
          }
        }
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async (url: string) => {
        if (url.includes("OUT_24")) {
          throw new Error("CDN 502 on final item");
        }
        return PNG_BYTES;
      })
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    const items = Array.from({ length: 24 }, (_, i) => ({ id: `shot-${i + 1}`, prompt: `Shot ${i + 1}` }));
    const res = await client.runBatch({ mediaType: "image", items, download: true, strict: false });

    expect(submitClicks).toBe(1);
    expect(res.items).toHaveLength(24);
    expect(res.items.slice(0, 23).every((it) => it.status === "succeeded" && it.bytes?.byteLength === PNG_BYTES.byteLength)).toBe(true);
    expect(res.items[23]!.status).toBe("failed");
    expect(res.items[23]!.mediaId).toBe(mediaIds[23]);
    expect(res.items[23]!.downloadUrl).toBe("https://lh3.googleusercontent.com/asb/OUT_24=s0");
    expect(res.items[23]!.errorMessage).toContain("CDN 502 on final item");
    expect(res.warnings.some((w) => w.includes(mediaIds[23]!))).toBe(true);
  });

  // F3: split stream at every character boundary + non-ASCII + truncated trailing bytes
  it("decodes BrowserChannel streams identically across every character split boundary, non-ASCII payloads, and detects truncated streams (F3)", () => {
    const frame1 = makeStreamFrame([
      makeMucPuc({ mediaId: OUT_1_ID, statusCode: 2, prompt: "[NTB#1/2] Neon rain" })
    ]);
    const frame2 = makeStreamFrame(
      [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "[NTB#1/2] Neon rain" })],
      true
    );
    const fullStream = `)]}'\n\n${frame1}${frame2}`;
    const baseline = parseAgentStreamChunk(fullStream);
    expect(baseline.done).toBe(true);
    expect(baseline.events).toHaveLength(2);
    expect(baseline.unrecognizedFrameCount).toBe(0);
    expect(baseline.unconsumedTrailingBytes).toBe(0);

    // Every single split point from 1..length-1 (plus leading whitespace chunk).
    for (let split = 1; split < fullStream.length; split += 1) {
      const dec = new BrowserChannelStreamDecoder();
      const ws = dec.push("   \n");
      const a = dec.push(fullStream.slice(0, split));
      const b = dec.push(fullStream.slice(split));
      const end = dec.finish();
      const combinedEvents = [...ws.events, ...a.events, ...b.events, ...end.events];
      expect(combinedEvents).toEqual(baseline.events);
      expect(ws.done || a.done || b.done || end.done).toBe(true);
      expect(ws.unrecognizedFrameCount + a.unrecognizedFrameCount + b.unrecognizedFrameCount + end.unrecognizedFrameCount).toBe(0);
      expect(end.unconsumedTrailingBytes).toBe(0);
    }

    // Non-ASCII payload with both UTF-16 code-unit length prefix and UTF-8 byte length prefix.
    const nonAsciiChannel = JSON.stringify([
      [1, [["turn-jp", true, [makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: "[NTB#1/1] 東京の夜景 🎬 café" })]]]]
    ]);
    for (const prefixLen of [nonAsciiChannel.length, Buffer.byteLength(nonAsciiChannel, "utf8")]) {
      const wire = `${prefixLen}\n${nonAsciiChannel}\n`;
      const dec = new BrowserChannelStreamDecoder();
      const events = [];
      let done = false;
      for (const ch of wire) {
        const res = dec.push(ch);
        events.push(...res.events);
        done = done || res.done;
      }
      const fin = dec.finish();
      events.push(...fin.events);
      expect(done || fin.done).toBe(true);
      expect(fin.unconsumedTrailingBytes).toBe(0);
      expect(events).toHaveLength(1);
      expect(events[0]!.kind === "muc" && events[0]!.muc.prompt).toContain("東京の夜景 🎬 café");
    }

    // Truncated stream leaves unconsumed trailing bytes on finish().
    const truncated = fullStream.slice(0, fullStream.length - 15);
    const truncDec = new BrowserChannelStreamDecoder();
    truncDec.push(truncated);
    const truncFin = truncDec.finish();
    expect(truncFin.unconsumedTrailingBytes).toBeGreaterThan(0);
    expect(truncFin.unrecognizedFrameCount).toBe(1);
  });

  // F4: near-identical prompts, reordered outputs, duplicate prompts, extra unexpected reference ID
  it("prevents greedy cross-shot swaps, rejects ambiguous duplicates, and flags extra unexpected reference IDs (F4)", () => {
    const makeMuc = (mediaId: string, prompt: string, referenceMediaIds: string[] = []): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds,
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // Near-identical prompts with only Blue car output: Red car must NOT steal Blue car's image.
    const nearIdentical = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "red", prompt: "Red car under bright street lights" },
        { id: "blue", prompt: "Blue car under bright street lights" }
      ],
      itemMarkers: ["[B#1/2]", "[B#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([[OUT_2_ID, makeMuc(OUT_2_ID, "Blue car under bright street lights")]]),
      fifeUrlByMediaId: new Map([[OUT_2_ID, "https://lh3.googleusercontent.com/asb/BLUE"]])
    });
    expect(nearIdentical.items[0]!.status).toBe("missing");
    expect(nearIdentical.items[0]!.matchConfidence).toBe("unmatched");
    expect(nearIdentical.items[1]!.mediaId).toBe(OUT_2_ID);
    expect(nearIdentical.items[1]!.matchConfidence).toBe("prompt-similarity");

    // Reordered markerless outputs match globally to their exact prompts.
    const reordered = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "red", prompt: "Red car under bright street lights" },
        { id: "blue", prompt: "Blue car under bright street lights" }
      ],
      itemMarkers: ["[B#1/2]", "[B#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_2_ID, makeMuc(OUT_2_ID, "Blue car under bright street lights")],
        [OUT_1_ID, makeMuc(OUT_1_ID, "Red car under bright street lights")]
      ]),
      fifeUrlByMediaId: new Map([
        [OUT_1_ID, "https://lh3.googleusercontent.com/asb/RED"],
        [OUT_2_ID, "https://lh3.googleusercontent.com/asb/BLUE"]
      ])
    });
    expect(reordered.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(reordered.items[1]!.mediaId).toBe(OUT_2_ID);

    // Duplicate prompts without markers are ambiguous and left unmatched.
    const duplicates = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "d1", prompt: "Golden retriever running across snowy meadow" },
        { id: "d2", prompt: "Golden retriever running across snowy meadow" }
      ],
      itemMarkers: ["[D#1/2]", "[D#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "Golden retriever running across snowy meadow")],
        [OUT_2_ID, makeMuc(OUT_2_ID, "Golden retriever running across snowy meadow")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(duplicates.items[0]!.matchConfidence).toBe("unmatched");
    expect(duplicates.items[1]!.matchConfidence).toBe("unmatched");

    // Extra unexpected reference ID is flagged as referenceMismatch even when shot expected 0 refs or 1 ref.
    const uploadedRefs: UploadedFlowReference[] = [
      { key: "r1", label: "Hero", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "r1.png" },
      { key: "r2", label: "Villain", mediaId: REF_2_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "r2.png" }
    ];
    const extraRef = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "no-ref", prompt: "Empty desert canyon", referenceKeys: [] },
        { id: "one-ref", prompt: "Hero standing alone", referenceKeys: ["r1"] }
      ],
      itemMarkers: ["[E#1/2]", "[E#2/2]"],
      uploadedRefs,
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "[E#1/2] Empty desert canyon", [REF_2_ID])],
        [OUT_2_ID, makeMuc(OUT_2_ID, "[E#2/2] Hero standing alone", [REF_1_ID, REF_2_ID])]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(extraRef.items[0]!.referenceMismatch).toBe(true);
    expect(extraRef.items[1]!.referenceMismatch).toBe(true);
  });

  // F6: unrelated dialog between probe and cleanup + Always confirmation preserved/restored
  it("stops without dismissing or mutating confirmation when an unrelated dialog appears, and preserves/restores Always confirmation (F6)", async () => {
    // 1. Unrelated dialog appearing between probe and settings click -> abort, 0 confirm clicks, 0 submit clicks.
    const dialogTab = createMockTab({
      confirmNever: false,
      unexpectedDialogAtGuard: "Confirm updated Terms of Service before continuing"
    });
    const dialogClient = new FlowAgentClient({ tab: dialogTab, pollIntervalMs: 10 });
    await expect(
      dialogClient.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot one" }],
        settings: { allowDisableConfirmation: true }
      })
    ).rejects.toMatchObject({ code: "FLOW_CHALLENGE_DETECTED", phase: "settings" });
    expect(dialogTab.state.confirmNeverClicks).toBe(0);
    expect(dialogTab.state.submitClicks).toBe(0);

    // 2. Always confirmation WITHOUT allowDisableConfirmation -> refuses, leaves Always untouched, 0 submits.
    const alwaysTab = createMockTab({ confirmNever: false });
    const alwaysClient = new FlowAgentClient({ tab: alwaysTab, pollIntervalMs: 10 });
    await expect(
      alwaysClient.runBatch({ mediaType: "image", items: [{ prompt: "Shot one" }] })
    ).rejects.toMatchObject({ code: "FLOW_CHALLENGE_DETECTED", phase: "settings" });
    expect(alwaysTab.state.confirmNever).toBe(false);
    expect(alwaysTab.state.confirmNeverClicks).toBe(0);
    expect(alwaysTab.state.submitClicks).toBe(0);

    // 3. Always confirmation WITH allowDisableConfirmation: true -> temporarily switches to Never, restores Always in finally without reopening defaults dialog.
    const optInTab = createMockTab({ confirmNever: false });
    const optInClient = new FlowAgentClient({ tab: optInTab, pollIntervalMs: 10 });
    await optInClient.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot one" }, { prompt: "Shot two" }],
      settings: { allowDisableConfirmation: true },
      download: false
    });
    expect(optInTab.state.confirmNeverClicks).toBe(1);
    expect(optInTab.state.confirmAlwaysClicks).toBe(1);
    expect(optInTab.state.confirmNever).toBe(false);
    // Defaults dialog read ONCE during forward settings, NOT reopened during restoreSettings!
    expect(optInTab.state.defaultsDialogReads).toBe(1);
  });

  it("keeps Never in a project that NodeTool created, also when a later setting fails", async () => {
    const tab = createMockTab({ confirmNever: false });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    await client.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot one" }],
      settings: { projectCreatedByNodeTool: true },
      download: false
    });
    expect(tab.state).toMatchObject({ confirmNever: true, confirmNeverClicks: 1, confirmAlwaysClicks: 0, submitClicks: 1 });

    const failingTab = createMockTab({ confirmNever: false });
    await expect(
      new FlowAgentClient({ tab: failingTab, pollIntervalMs: 10 }).configureSettings({
        mediaType: "image",
        confirmBeforeGenerating: "never",
        projectCreatedByNodeTool: true,
        modelLabel: "No Such Model"
      })
    ).rejects.toMatchObject({ code: "FLOW_MODEL_OPTION_MISSING" });
    expect(failingTab.state).toMatchObject({ confirmNever: true, confirmAlwaysClicks: 0 });
  });

  // F10: populated composer & active streaming composer not cleared
  it("refuses to clear a populated user draft or an active streaming composer (F10)", async () => {
    const draftTab = createMockTab({ probeOverrides: { composerText: "My unfinished draft prompt" } });
    const draftClient = new FlowAgentClient({ tab: draftTab, pollIntervalMs: 10 });
    await expect(
      draftClient.runBatch({ mediaType: "image", items: [{ prompt: "Shot one" }] })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "probe" });
    expect(draftTab.state.resetCalled).toBe(0);
    expect(draftTab.state.submitClicks).toBe(0);

    const streamingTab = createMockTab({ probeOverrides: { isStreaming: true } });
    const streamingClient = new FlowAgentClient({ tab: streamingTab, pollIntervalMs: 10 });
    await expect(
      streamingClient.runBatch({ mediaType: "image", items: [{ prompt: "Shot one" }], allowResetComposer: true })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "probe" });
    expect(streamingTab.state.resetCalled).toBe(0);
    expect(streamingTab.state.submitClicks).toBe(0);
  });

  // F11: multi-burst stream with idle gap, trailing stream records during settle, unknown Puc event tag
  it("waits across idle gaps between bursts, reduces trailing stream records during settle, and flags unknown Puc event tags (F11)", async () => {
    let seq = 0;
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    let readCount = 0;
    let markers: string[] = [];
    let burstLastPasted = "";

    const burstTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          burstLastPasted = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: burstLastPasted.length || 100, normalizedText: burstLastPasted };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          readCount += 1;
          // Read 3: burst 1 emits item 1 done. Reads 4-5: idle gap triggers settle.
          // Read 6 (during settle): trailing stream record emits item 2 pending -> keeps observing.
          // Read 7: item 2 completes.
          if (readCount === 3) {
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} Shot 1` })], false),
              ts: Date.now()
            });
            seq += 1;
            records.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/B1=s512-rw"),
              ts: Date.now()
            });
          } else if (readCount === 6) {
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: makeStreamFrame([makeMucPuc({ mediaId: OUT_2_ID, statusCode: 2, prompt: `${markers[1]!} Shot 2` })], false),
              ts: Date.now()
            });
          } else if (readCount === 7) {
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: makeStreamFrame([makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: `${markers[1]!} Shot 2` })], true),
              ts: Date.now()
            });
            seq += 1;
            records.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/B2=s512-rw"),
              ts: Date.now()
            });
          }
          return { installed: true, buildLabel: "b1", records: records.filter((r) => r.seq > since), activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        return true;
      }),
      clickAt: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const burstClient = new FlowAgentClient({ tab: burstTab, pollIntervalMs: 10 });
    const burstRes = await burstClient.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
      download: true,
      strict: true
    });
    expect(burstRes.items.map((i) => i.mediaId)).toEqual([OUT_1_ID, OUT_2_ID]);

    // Unknown Puc event tag inside valid envelope -> FLOW_STREAM_CHANGED (drift=true).
    const unknownPuc: unknown[] = new Array(28).fill(null);
    unknownPuc[0] = "evt-unknown";
    unknownPuc[22] = ["future-tag-payload", 123];
    const parsedUnknown = parseAgentStreamChunk(makeStreamFrame([unknownPuc], true));
    expect(parsedUnknown.unknownEventCount).toBe(1);
    expect(parsedUnknown.recognizedEventCount).toBe(0);

    const unknownTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([unknownPuc], true),
          ts: Date.now()
        }
      ]
    });
    const unknownClient = new FlowAgentClient({ tab: unknownTab, pollIntervalMs: 10 });
    await expect(
      unknownClient.runBatch({ mediaType: "image", items: [{ prompt: "Shot 1" }] })
    ).rejects.toMatchObject({ code: "FLOW_STREAM_CHANGED", drift: true, phase: "observe" });
  });

  // F14: media validation rejects short text, JSON, HTML with leading newlines, wrong media types
  it("rejects invalid media payloads including short text, JSON, leading-newline HTML, and mismatched containers (F14)", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(() => validateDownloadedMediaBytes(enc("error"), "image", OUT_1_ID)).toThrow(/magic-byte validation/i);
    expect(() => validateDownloadedMediaBytes(enc('{"error":"denied"}'), "image", OUT_1_ID)).toThrow(/magic-byte validation/i);
    expect(() => validateDownloadedMediaBytes(enc("\n\n  <!DOCTYPE html><html>Verify you are human captcha</html>"), "image", OUT_1_ID)).toThrowError(FlowAgentError);
    try {
      validateDownloadedMediaBytes(enc("\n\n  <!DOCTYPE html><html>Verify you are human captcha</html>"), "image", OUT_1_ID);
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as FlowAgentError).code).toBe("FLOW_CHALLENGE_DETECTED");
    }
    expect(() => validateDownloadedMediaBytes(PNG_BYTES, "video", OUT_1_ID)).toThrow(/magic-byte validation/i);
    expect(() => validateDownloadedMediaBytes(MP4_BYTES, "image", OUT_1_ID)).toThrow(/magic-byte validation/i);
    expect(() => validateDownloadedMediaBytes(new Uint8Array([0x89, 0x50]), "image", OUT_1_ID)).toThrow(/magic-byte validation/i);
  });

  // F15: abort after staging cleans __ntStage; observer release clears records & restores fetch/XHR
  it("cleans __ntStage after abort during upload and restores fetch/XHR when observer is released (F15)", async () => {
    const abortCtrl = new AbortController();
    const staged: Record<string, string> = {};
    let unstageRan = false;
    const uploadTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:read-observer")) return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        const initStage = /window\.__ntStage\[("[^"]+")\] = ""/.exec(expr);
        if (initStage) {
          staged[JSON.parse(initStage[1]!) as string] = "";
          return true;
        }
        const appendStage = /window\.__ntStage\[("[^"]+")\] \+= ("[^"]*")/.exec(expr);
        if (appendStage) {
          staged[JSON.parse(appendStage[1]!) as string] += JSON.parse(appendStage[2]!) as string;
          // Abort immediately after staging finishes, before paste-ref runs!
          abortCtrl.abort(new Error("aborted after staging"));
          return true;
        }
        if (expr.includes("nt:flow-agent:unstage-ref")) {
          unstageRan = true;
          const m = /delete window\.__ntStage\[("[^"]+")\]/.exec(expr);
          if (m) delete staged[JSON.parse(m[1]!) as string];
          return true;
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const uploadClient = new FlowAgentClient({ tab: uploadTab, pollIntervalMs: 10 });
    await expect(
      uploadClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }], abortCtrl.signal)
    ).rejects.toThrow(/aborted after staging/i);
    expect(unstageRan).toBe(true);
    expect(Object.keys(staged)).toHaveLength(0);

    // Real JSDOM observer lifecycle: install -> records -> release clears records & restores fetch/XHR.
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: `https://flow.google.com/project/${PROJECT_ID}`,
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & typeof globalThis & {
      __ntFlowAgentObserver?: { records: unknown[]; active: boolean; totalBytes: number };
    };
    const origFetch = vi.fn(async () => ({
      status: 200,
      clone: () => ({ text: async () => "body" })
    })) as unknown as typeof fetch;
    win.fetch = origFetch;
    const origOpen = win.XMLHttpRequest.prototype.open;
    const origSend = win.XMLHttpRequest.prototype.send;
    const jsdomTab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: async () => undefined,
      download: async () => PNG_BYTES
    };

    const obsClient = new FlowAgentClient({ tab: jsdomTab });
    await obsClient.installObserver();
    expect(win.fetch).not.toBe(origFetch);
    expect(win.XMLHttpRequest.prototype.open).not.toBe(origOpen);
    expect(win.XMLHttpRequest.prototype.send).not.toBe(origSend);
    expect(win.__ntFlowAgentObserver).toBeDefined();

    // Trigger an observed stream fetch so records are populated, then verify release clears everything.
    await win.fetch(`https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}?bl=test`);
    await new Promise((r) => setTimeout(r, 10));
    expect(win.__ntFlowAgentObserver!.records.length).toBeGreaterThan(0);

    await obsClient.releaseObserver();
    expect(win.__ntFlowAgentObserver).toBeUndefined();
    expect(win.fetch).toBe(origFetch);
    expect(win.XMLHttpRequest.prototype.open).toBe(origOpen);
    expect(win.XMLHttpRequest.prototype.send).toBe(origSend);
    dom.window.close();
  });

  // Malformed media URL diagnostic scrubbing
  it("scrubs query parameters when reporting malformed media URLs", async () => {
    const tab = createMockTab();
    const client = new FlowAgentClient({ tab });
    try {
      await client.downloadMedia(OUT_1_ID, "not-a-valid-url?Signature=SUPER_SECRET_SIG", "image");
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_RPC_CHANGED");
      expect(fe.message).not.toContain("SUPER_SECRET_SIG");
      expect(JSON.stringify(fe.diagnostics)).not.toContain("SUPER_SECRET_SIG");
    }
  });

  // F1: permission card + missing selectors must classify as FLOW_AGENT_STALLED_ON_CARD (never FLOW_DOM_CHANGED)
  it("prioritizes permission cards, active streams, and dirty composers ahead of missing selectors (F1)", () => {
    try {
      evaluateContractProbe(
        healthyProbe({
          selectors: {
            composerRoot: true,
            editor: true,
            addButton: true,
            settingsButton: true,
            submitOrStopButton: false
          },
          unexpectedCards: [{ kind: "permission", text: "Approve credit spend" }]
        })
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_AGENT_STALLED_ON_CARD");
      expect(fe.drift).toBe(false);
    }

    try {
      evaluateContractProbe(
        healthyProbe({
          selectors: {
            composerRoot: true,
            editor: true,
            addButton: true,
            settingsButton: true,
            submitOrStopButton: false
          },
          isStreaming: true
        }),
        { requireCleanComposer: true }
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect((err as FlowAgentError).code).toBe("PRECONDITION_FAILED");
    }
  });

  // F2: download challenge on item 2 preserves item 1 bytes and remaining mediaIds while stopping further downloads
  it("preserves completed download bytes and mediaIds when a later download hits a challenge (F2)", async () => {
    const tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Unique alpha mountain" }),
              makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: "Unique beta ocean" }),
              makeMucPuc({ mediaId: OUT_3_ID, statusCode: 3, prompt: "Unique gamma forest" })
            ],
            true
          ),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/DL_1=s512-rw"),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/DL_2=s512-rw"),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_3_ID, "https://lh3.googleusercontent.com/asb/DL_3=s512-rw"),
          ts: Date.now()
        }
      ]
    });
    const downloadCalls: string[] = [];
    tab.download = vi.fn(async (url: string) => {
      downloadCalls.push(url);
      if (url.includes("DL_2")) {
        return new TextEncoder().encode("<!DOCTYPE html><html>Verify you are human captcha</html>");
      }
      return PNG_BYTES;
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    try {
      await client.runBatch({
        mediaType: "image",
        items: [
          { id: "i1", prompt: "Unique alpha mountain" },
          { id: "i2", prompt: "Unique beta ocean" },
          { id: "i3", prompt: "Unique gamma forest" }
        ],
        download: true,
        strict: false
      });
      expect.unreachable("expected FLOW_CHALLENGE_DETECTED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_CHALLENGE_DETECTED");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(downloadCalls).toHaveLength(2);
      expect(fe.diagnostics.partialItems).toHaveLength(3);
      expect(fe.diagnostics.partialItems![0]).toMatchObject({
        status: "succeeded",
        mediaId: OUT_1_ID,
        bytes: PNG_BYTES
      });
      expect(fe.diagnostics.partialItems![1]).toMatchObject({
        status: "failed",
        mediaId: OUT_2_ID
      });
      expect(fe.diagnostics.partialItems![2]).toMatchObject({
        status: "failed",
        mediaId: OUT_3_ID
      });
    }
  });

  // F3 & F11: mixed valid text/media event + truncated frame or unknown Puc tag still triggers FLOW_STREAM_CHANGED
  it("reports FLOW_STREAM_CHANGED when a stream mixes valid events with a truncated frame or unknown Puc tag (F3, F11)", async () => {
    const textPuc: unknown[] = new Array(28).fill(null);
    textPuc[0] = "evt-text";
    textPuc[9] = ["Generating your images now..."];
    const validFrame = makeStreamFrame([textPuc], false);
    const fullMediaFrame = makeStreamFrame(
      [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Shot one" })],
      true
    );
    const truncatedTail = fullMediaFrame.slice(0, fullMediaFrame.length - 12);

    const mixedTruncTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: validFrame + truncatedTail,
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "stream_end",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: "",
          ts: Date.now()
        }
      ]
    });
    const client1 = new FlowAgentClient({ tab: mixedTruncTab, pollIntervalMs: 10 });
    await expect(
      client1.runBatch({ mediaType: "image", items: [{ prompt: "Shot one" }], download: false })
    ).rejects.toMatchObject({ code: "FLOW_STREAM_CHANGED", drift: true, phase: "observe" });

    // L7 + F11:
    // (a) Additive unknown Puc tag alongside 100%-correlated items succeeds with warning (L7).
    const unknownPuc: unknown[] = new Array(28).fill(null);
    unknownPuc[0] = "evt-unk";
    unknownPuc[22] = ["unexpected-future-tag"];
    const additiveUnknownTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Shot one sunset" }),
              unknownPuc
            ],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const client2 = new FlowAgentClient({ tab: additiveUnknownTab, pollIntervalMs: 10 });
    const additiveResult = await client2.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot one sunset" }],
      download: false
    });
    expect(additiveResult.items[0]?.mediaId).toBe(OUT_1_ID);
    expect(additiveResult.items[0]?.status).toBe("succeeded");
    expect(additiveResult.warnings.some((w) => /additive unknown Flow stream Puc event tag/i.test(w))).toBe(true);

    // (b) Unknown Puc tag when requested items are missing/unaccounted -> still throws FLOW_STREAM_CHANGED & preserves partialItems (F11/L7)!
    const missingWithUnknownTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Shot one sunset" }),
              unknownPuc
            ],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const client3 = new FlowAgentClient({ tab: missingWithUnknownTab, pollIntervalMs: 10 });
    try {
      await client3.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot one sunset" }, { prompt: "Shot two missing" }],
        download: false
      });
      expect.unreachable("expected FLOW_STREAM_CHANGED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F4: exact max-cardinality max-weight bipartite matching (non-greedy) + mediaType/ref exclusion
  it("uses exact maximum-cardinality maximum-weight bipartite assignment and excludes incompatible mediaType/references (F4)", () => {
    const makeMuc = (
      mediaId: string,
      prompt: string,
      opts?: { mediaType?: "image" | "video"; refs?: string[] }
    ): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: opts?.mediaType === "video" ? 2 : 1,
      mediaType: opts?.mediaType ?? "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: opts?.refs ?? [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // Non-greedy bipartite case: greedy assigns A to item 1 leaving item 2 unmatched,
    // while exact max-cardinality max-weight assigns B->item 1 (0.50) and A->item 2 (0.75) = 1.25.
    const optimal = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "r1", prompt: "red car street" },
        { id: "r2", prompt: "red car street night" }
      ],
      itemMarkers: ["[X#1/2]", "[X#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "red car street")],
        [OUT_2_ID, makeMuc(OUT_2_ID, "car street blue")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(optimal.items[0]!.mediaId).toBe(OUT_2_ID);
    expect(optimal.items[1]!.mediaId).toBe(OUT_1_ID);

    // Incompatible mediaType ("video" for an "image" batch) and foreign reference IDs are excluded before markerless matching.
    const excluded = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "img-1", prompt: "Neon lighthouse on cliff", referenceKeys: [] },
        { id: "img-2", prompt: "Desert canyon sunset", referenceKeys: [] }
      ],
      itemMarkers: ["[Y#1/2]", "[Y#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "Neon lighthouse on cliff", { mediaType: "video" })],
        [OUT_2_ID, makeMuc(OUT_2_ID, "Desert canyon sunset", { refs: [REF_2_ID] })]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(excluded.items[0]!.status).toBe("missing");
    expect(excluded.items[1]!.status).toBe("missing");
  });

  // F6: opted-in Always -> Never restored even when a later settings option throws FLOW_MODEL_OPTION_MISSING
  it("restores Always confirmation immediately when a later setting fails after switching to Never (F6)", async () => {
    const tab = createMockTab({ confirmNever: false });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    await expect(
      client.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot one" }],
        settings: {
          allowDisableConfirmation: true,
          modelLabel: "Nonexistent Model 99"
        }
      })
    ).rejects.toMatchObject({ code: "FLOW_MODEL_OPTION_MISSING", phase: "settings" });

    expect(tab.state.confirmNeverClicks).toBe(1);
    expect(tab.state.confirmAlwaysClicks).toBe(1);
    expect(tab.state.confirmNever).toBe(false);
    expect(tab.state.submitClicks).toBe(0);
  });

  // F8: cancelling an item during failed download attempt 1 skips attempt 2 and retry sleep
  it("skips download retry attempt 2 immediately when an individual item aborts during attempt 1 (F8)", async () => {
    const item1Abort = new AbortController();
    const tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Alpha lighthouse" }),
              makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: "Beta submarine" })
            ],
            true
          ),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/IT_1=s512-rw"),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/IT_2=s512-rw"),
          ts: Date.now()
        }
      ]
    });
    const downloadsByUrl: string[] = [];
    tab.download = vi.fn(async (url: string) => {
      downloadsByUrl.push(url);
      if (url.includes("IT_1")) {
        item1Abort.abort(new Error("cancelled during attempt 1"));
        throw new Error("transient network glitch");
      }
      return PNG_BYTES;
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    const res = await client.runBatch({
      mediaType: "image",
      items: [
        { id: "i1", prompt: "Alpha lighthouse", signal: item1Abort.signal },
        { id: "i2", prompt: "Beta submarine" }
      ],
      download: true,
      strict: false
    });

    // Item 1 must NOT be retried a 2nd time; item 2 completes cleanly.
    expect(downloadsByUrl.filter((u) => u.includes("IT_1"))).toHaveLength(1);
    expect(downloadsByUrl.filter((u) => u.includes("IT_2"))).toHaveLength(1);
    expect(res.items[0]!.status).toBe("failed");
    expect(res.items[1]!.status).toBe("succeeded");
    expect(res.items[1]!.bytes).toEqual(PNG_BYTES);
  });

  // F10: unexpected text before compose or active stream before submit rejects without wiping/submitting
  it("refuses to overwrite unexpected draft text in composeBatchPrompt or submit when streaming started (F10)", async () => {
    const dirtyComposeTab = createMockTab();
    const origEval = dirtyComposeTab.evaluate;
    dirtyComposeTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        return { editorFound: true, isStreaming: false, existingTextLength: 27 };
      }
      return origEval(expr);
    });
    const client1 = new FlowAgentClient({ tab: dirtyComposeTab, pollIntervalMs: 10 });
    await expect(
      client1.composeBatchPrompt("image", [{ prompt: "New prompt" }], [])
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });

    // Streaming starts between compose and submitComposedPrompt -> submit must abort cleanly.
    const racingStreamTab = createMockTab();
    let probeCount = 0;
    const origEval2 = racingStreamTab.evaluate;
    racingStreamTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:probe")) {
        probeCount += 1;
        // 1st probe (prepareAndSubmitBatch) & 2nd probe (configureSettings) are idle; 3rd probe (submitComposedPrompt) sees isStreaming!
        return healthyProbe({ isStreaming: probeCount >= 3 });
      }
      return origEval2(expr);
    });
    const client2 = new FlowAgentClient({ tab: racingStreamTab, pollIntervalMs: 10 });
    await expect(
      client2.runBatch({ mediaType: "image", items: [{ prompt: "Shot 1" }] })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", drift: false });
    expect(racingStreamTab.state.submitClicks).toBe(0);
  });

  // F15: mid-chunk stageBytesInTab cleanup + standalone attachReferences/submitAndObserve release observer
  it("cleans partially staged bytes on mid-chunk abort and releases observer on standalone public methods (F15)", async () => {
    // 1. Multi-chunk (> 400KB) stageBytesInTab abort on chunk 2 deletes partial window.__ntStage[id].
    const largeBytes = new Uint8Array(450_000);
    const staged: Record<string, string> = {};
    let appendCount = 0;
    const abortCtrl = new AbortController();
    const chunkTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        const initM = /window\.__ntStage\[("[^"]+")\] = ""/.exec(expr);
        if (initM) {
          staged[JSON.parse(initM[1]!) as string] = "";
          return true;
        }
        const appendM = /window\.__ntStage\[("[^"]+")\] \+= ("[^"]*")/.exec(expr);
        if (appendM) {
          appendCount += 1;
          staged[JSON.parse(appendM[1]!) as string] += JSON.parse(appendM[2]!) as string;
          if (appendCount === 1) {
            abortCtrl.abort(new Error("aborted mid-stage"));
          }
          return true;
        }
        const delM = /delete window\.__ntStage\[("[^"]+")\]/.exec(expr);
        if (delM) {
          delete staged[JSON.parse(delM[1]!) as string];
          return true;
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    await expect(stageBytesInTab(chunkTab, largeBytes, abortCtrl.signal)).rejects.toThrow(/aborted mid-stage/);
    expect(Object.keys(staged)).toHaveLength(0);

    // 2. Standalone attachReferences releases observer automatically in finally.
    const refTab = createMockTab();
    const refClient = new FlowAgentClient({ tab: refTab, pollIntervalMs: 10 });
    await refClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }]);
    expect(refTab.state.observerReleased).toBe(1);

    // 3. Standalone submitAndObserve releases observer automatically in finally.
    const subTab = createMockTab();
    const subClient = new FlowAgentClient({ tab: subTab, pollIntervalMs: 10 });
    await subClient.submitAndObserve({
      mediaType: "image",
      items: [{ prompt: "Frame one" }, { prompt: "Frame two" }],
      uploadedRefs: [],
      composed: {
        batchTag: "NTB_STAND",
        html: "<p></p>",
        plainText: "",
        itemMarkers: ["[M#1/2]", "[M#2/2]"],
        expectedMentions: []
      }
    });
    expect(subTab.state.observerReleased).toBe(1);
  });

  // F17: fetchMediaUrlByRpc rejects mismatched mediaId or projectId instead of attaching another image's URL
  it("rejects mismatched mediaId or projectId returned by fetchMediaUrlByRpc (F17)", async () => {
    const wrongMediaTab: ExtensionTab = {
      evaluate: vi.fn(async () => makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/WRONG_IMAGE=s512-rw")),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client1 = new FlowAgentClient({ tab: wrongMediaTab });
    await expect(
      client1.fetchMediaUrlByRpc(OUT_1_ID, undefined, PROJECT_ID)
    ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "observe" });

    const otherProjectId = "99999999-9999-4999-8999-999999999999";
    const wrongProjectBody = `)]}'\n\n200\n${JSON.stringify([
      [
        "wrb.fr",
        "as29s",
        JSON.stringify([OUT_1_ID, otherProjectId, WF_1_ID, null, null, [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/OTHER_PROJ=s512-rw"]]),
        null,
        null,
        null,
        "generic"
      ]
    ])}\n`;
    const wrongProjectTab: ExtensionTab = {
      evaluate: vi.fn(async () => wrongProjectBody),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client2 = new FlowAgentClient({ tab: wrongProjectTab });
    await expect(
      client2.fetchMediaUrlByRpc(OUT_1_ID, undefined, PROJECT_ID)
    ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "observe" });
  });

  // F1 (Round 3): isStreaming and dirty composer take precedence over missing selectors even when requireCleanComposer is false/omitted
  it("classifies active streams and dirty composers as PRECONDITION_FAILED ahead of missing selectors regardless of requireCleanComposer (F1)", () => {
    const missingSelectors = {
      composerRoot: true,
      editor: true,
      addButton: true,
      settingsButton: true,
      submitOrStopButton: false
    };

    for (const opts of [undefined, { requireCleanComposer: false }]) {
      try {
        evaluateContractProbe(healthyProbe({ isStreaming: true, selectors: missingSelectors }), opts);
        expect.unreachable("should have thrown PRECONDITION_FAILED");
      } catch (err) {
        const fe = err as FlowAgentError;
        expect(fe.code).toBe("PRECONDITION_FAILED");
        expect(fe.drift).toBe(false);
      }

      try {
        evaluateContractProbe(
          healthyProbe({ composerText: "User draft text", selectors: missingSelectors }),
          opts
        );
        expect.unreachable("should have thrown PRECONDITION_FAILED");
      } catch (err) {
        const fe = err as FlowAgentError;
        expect(fe.code).toBe("PRECONDITION_FAILED");
        expect(fe.drift).toBe(false);
      }
    }

    // Owned composer text is permitted when allowOwnedComposer is explicitly true and selectors are intact.
    const owned = evaluateContractProbe(
      healthyProbe({ composerText: "[NTB_TEST#1/1] Composed prompt" }),
      { allowOwnedComposer: true }
    );
    expect(owned.composerDirty).toBe(true);
  });

  // F4 (Round 3): strict reference-set equality prevents referenced items from stealing reference-free candidates
  it("prevents referenced requests from stealing reference-free markerless outputs in Pass 2 (F4)", () => {
    const makeMuc = (mediaId: string, prompt: string, refs: string[] = []): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: refs,
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    const refs: UploadedFlowReference[] = [
      { key: "char", label: "Hero", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "char.png" }
    ];

    const res = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "with-ref", prompt: "Close portrait of smiling astronaut in red suit", referenceKeys: ["char"] },
        { id: "no-ref", prompt: "Portrait of smiling astronaut in red suit", referenceKeys: [] }
      ],
      itemMarkers: ["[R#1/2]", "[R#2/2]"],
      uploadedRefs: refs,
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "Close portrait of smiling astronaut in red suit", [])]
      ]),
      fifeUrlByMediaId: new Map()
    });

    expect(res.items[0]!.status).toBe("missing");
    expect(res.items[0]!.matchConfidence).toBe("unmatched");
    expect(res.items[1]!.mediaId).toBe(OUT_1_ID);
    expect(res.items[1]!.matchConfidence).toBe("prompt-similarity");
    expect(res.items[1]!.referenceMismatch).toBe(false);
  });

  // F20: duplicate or conflicting explicit markers are quarantined and never matched in Pass 2
  it("quarantines duplicate and multi-marker outputs instead of assigning them in Pass 2 (F20)", () => {
    const makeMuc = (mediaId: string, prompt: string): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // Two outputs both carry [M#1/2]; second resembles item 2's prompt -> BOTH must be quarantined!
    const dup = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "s1", prompt: "Red apple on wooden kitchen table" },
        { id: "s2", prompt: "Green pear on glass dining plate" }
      ],
      itemMarkers: ["[M#1/2]", "[M#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "[M#1/2] Red apple on wooden kitchen table")],
        [OUT_2_ID, makeMuc(OUT_2_ID, "[M#1/2] Green pear on glass dining plate")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(dup.items[0]!.status).toBe("missing");
    expect(dup.items[0]!.matchConfidence).toBe("unmatched");
    expect(dup.items[1]!.status).toBe("missing");
    expect(dup.items[1]!.matchConfidence).toBe("unmatched");
    expect(dup.unexpectedMediaIds).toEqual([OUT_1_ID, OUT_2_ID]);

    // Single output carrying both [M#1/2] and [M#2/2] -> quarantined!
    const conflict = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "s1", prompt: "Red apple on wooden kitchen table" },
        { id: "s2", prompt: "Green pear on glass dining plate" }
      ],
      itemMarkers: ["[M#1/2]", "[M#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, "[M#1/2] [M#2/2] Red apple on wooden kitchen table")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(conflict.items[0]!.status).toBe("missing");
    expect(conflict.items[1]!.status).toBe("missing");
    expect(conflict.unexpectedMediaIds).toEqual([OUT_1_ID]);
  });

  // F6 (Round 3): standalone configureSettings() restores Always when a later setting fails
  it("restores Always confirmation in standalone configureSettings() when a later setting throws (F6)", async () => {
    const tab = createMockTab({ confirmNever: false });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    await expect(
      client.configureSettings({
        mediaType: "image",
        confirmBeforeGenerating: "never",
        allowDisableConfirmation: true,
        modelLabel: "Nonexistent Model 99"
      })
    ).rejects.toMatchObject({ code: "FLOW_MODEL_OPTION_MISSING", phase: "settings" });

    expect(tab.state.confirmNeverClicks).toBe(1);
    expect(tab.state.confirmAlwaysClicks).toBe(1);
    expect(tab.state.confirmNever).toBe(false);
  });

  // F8 (Round 3): item cancelled mid-upload skips remaining upload for cancelled item and excludes it from composeBatchPrompt
  it("skips remaining uploads and excludes an item aborted mid-upload from composeBatchPrompt (F8)", async () => {
    const item1Abort = new AbortController();
    const tab = createMockTab();
    const pastedFiles: string[] = [];
    let composedHtml = "";
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:paste-ref")) {
        const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
        const fn = fnM ? (JSON.parse(fnM[1]!) as string) : "unknown";
        pastedFiles.push(fn);
        const res = await origEval(expr);
        // Abort item 1 right after its first reference finishes uploading, before its second reference starts!
        if (pastedFiles.length === 1) {
          item1Abort.abort(new Error("item 1 aborted mid-upload"));
        }
        return res;
      }
      if (expr.includes("nt:flow-agent:compose-batch")) {
        composedHtml = expr;
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    const res = await client.runBatch({
      mediaType: "image",
      references: [
        { key: "r1a", label: "Ref 1A", filename: "r1a.png", bytes: PNG_BYTES },
        { key: "r1b", label: "Ref 1B", filename: "r1b.png", bytes: new Uint8Array([...PNG_BYTES, 1]) },
        { key: "r2", label: "Ref 2", filename: "r2.png", bytes: new Uint8Array([...PNG_BYTES, 2]) }
      ],
      items: [
        { id: "cancelled", prompt: "Cancelled shot prompt", referenceKeys: ["r1a", "r1b"], signal: item1Abort.signal },
        { id: "kept", prompt: "Frame one", referenceKeys: ["r2"] }
      ],
      download: false,
      strict: false
    });

    // r1b must NOT have been uploaded because item 1 aborted after r1a; r2 still uploads.
    expect(pastedFiles).toHaveLength(2);
    expect(pastedFiles.some((f) => f.includes("r1b"))).toBe(false);
    expect(pastedFiles.some((f) => f.includes("r2"))).toBe(true);
    expect(composedHtml).not.toContain("Cancelled shot prompt");
    expect(composedHtml).toContain("Frame one");
    expect(res.items[0]!.status).toBe("failed");
    expect(res.items[0]!.itemId).toBe("cancelled");
    expect(res.items[1]!.status).toBe("succeeded");
    expect(res.items[1]!.itemId).toBe("kept");
  });

  // F10 (Round 3): unexpected DOM ingredient chips before composeBatchPrompt reject without clearing or submitting
  it("rejects unexpected DOM ingredient chips before composeBatchPrompt without clearing or submitting (F10)", async () => {
    // 1. Text-only batch sees 1 stray ingredient chip in DOM.
    const strayChipTab = createMockTab();
    const origEval1 = strayChipTab.evaluate;
    strayChipTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        return { editorFound: true, isStreaming: false, existingTextLength: 0, ingredientCount: 1 };
      }
      return origEval1(expr);
    });
    const client1 = new FlowAgentClient({ tab: strayChipTab, pollIntervalMs: 10 });
    await expect(
      client1.composeBatchPrompt("image", [{ prompt: "Clean text shot" }], [])
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    expect(strayChipTab.state.resetCalled).toBe(0);
    expect(strayChipTab.state.submitClicks).toBe(0);

    // 2. Referenced batch sees unexpected foreign chip media ID.
    const foreignChipTab = createMockTab();
    const origEval2 = foreignChipTab.evaluate;
    foreignChipTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        return {
          editorFound: true,
          isStreaming: false,
          existingTextLength: 0,
          ingredientCount: 1,
          unexpectedIngredientIds: [REF_2_ID]
        };
      }
      return origEval2(expr);
    });
    const client2 = new FlowAgentClient({ tab: foreignChipTab, pollIntervalMs: 10 });
    await expect(
      client2.composeBatchPrompt(
        "image",
        [{ prompt: "Shot with ref", referenceKeys: ["r1"] }],
        [{ key: "r1", label: "Hero", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "r1.png" }]
      )
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    expect(foreignChipTab.state.submitClicks).toBe(0);
  });

  // F11 (Round 3): spurious stream_end does not end turn early; timeout throws POSTCONDITION_FAILED; settle restarts on trailing stream activity
  it("does not terminate early on empty stream_end, throws POSTCONDITION_FAILED on timeout, and restarts settle on trailing activity (F11)", async () => {
    // 1. Spurious stream_end on read 1 with no items -> keeps waiting through idle reads until delayed burst arrives on read 6!
    let seq1 = 0;
    let reads1 = 0;
    let markers1: string[] = [];
    const recs1: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    const delayedTab = createMockTab();
    const origEval1 = delayedTab.evaluate;
    delayedTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        markers1 = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval1(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        const m = /r\.seq > (\d+)/.exec(expr);
        const since = m ? Number(m[1]) : 0;
        reads1 += 1;
        if (reads1 === 2) {
          seq1 += 1;
          recs1.push({
            seq: seq1,
            kind: "stream_end",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: "",
            ts: Date.now()
          });
        } else if (reads1 === 7) {
          seq1 += 1;
          recs1.push({
            seq: seq1,
            kind: "stream",
            streamId: 2,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers1[0]!} Delayed shot` })], true),
            ts: Date.now()
          });
        }
        return { installed: true, buildLabel: "b1", records: recs1.filter((r) => r.seq > since), activeStreams: 0 };
      }
      if (expr.includes("nt:flow-agent:poll-dom")) {
        return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
      }
      return origEval1(expr);
    });
    const client1 = new FlowAgentClient({ tab: delayedTab, pollIntervalMs: 5 });
    const res1 = await client1.runBatch({
      mediaType: "image",
      items: [{ prompt: "Delayed shot" }],
      download: false,
      timeoutMs: 2_000
    });
    expect(res1.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(reads1).toBeGreaterThanOrEqual(7);

    // 2. Empty stream_end followed by permanent silence -> times out with POSTCONDITION_FAILED (not empty success!).
    const silentTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream_end",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: "",
          ts: Date.now()
        }
      ]
    });
    const client2 = new FlowAgentClient({ tab: silentTab, pollIntervalMs: 5 });
    await expect(
      client2.runBatch({
        mediaType: "image",
        items: [{ prompt: "Silent shot" }],
        download: false,
        timeoutMs: 120
      })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "observe" });

    // 3. Settle restarts when trailing stream activity arrives even after streamDoneSignal was already true!
    let seq3 = 0;
    let reads3 = 0;
    let markers3: string[] = [];
    const recs3: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    const settleTab = createMockTab();
    const origEval3 = settleTab.evaluate;
    settleTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        markers3 = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval3(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        const m = /r\.seq > (\d+)/.exec(expr);
        const since = m ? Number(m[1]) : 0;
        reads3 += 1;
        // reads3 === 1 is beforeObs, reads3 === 2 is start-check, reads3 === 3 is observe poll 1.
        if (reads3 === 3) {
          // Burst 1 emits item 1 with done: true -> enters settle!
          seq3 += 1;
          recs3.push({
            seq: seq3,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers3[0]!} First shot` })], true),
            ts: Date.now()
          });
        } else if (reads3 === 4) {
          // During settle, trailing stream record arrives for item 2 -> must restart observation!
          seq3 += 1;
          recs3.push({
            seq: seq3,
            kind: "stream",
            streamId: 2,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_2_ID, statusCode: 2, prompt: `${markers3[1]!} Second shot` })], false),
            ts: Date.now()
          });
        } else if (reads3 === 5) {
          seq3 += 1;
          recs3.push({
            seq: seq3,
            kind: "stream",
            streamId: 2,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: `${markers3[1]!} Second shot` })], true),
            ts: Date.now()
          });
        }
        return { installed: true, buildLabel: "b1", records: recs3.filter((r) => r.seq > since), activeStreams: 0 };
      }
      if (expr.includes("nt:flow-agent:poll-dom")) {
        return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
      }
      return origEval3(expr);
    });
    const client3 = new FlowAgentClient({ tab: settleTab, pollIntervalMs: 5 });
    const res3 = await client3.runBatch({
      mediaType: "image",
      items: [{ prompt: "First shot" }, { prompt: "Second shot" }],
      download: false,
      timeoutMs: 2_000
    });
    expect(res3.items.map((i) => i.mediaId)).toEqual([OUT_1_ID, OUT_2_ID]);
  });

  // F17 (Round 3): empty/absent projectId rejected in active RPC and ignored in passive as29s generation/upload ingestion
  it("rejects empty or absent projectId in active RPC and ignores passive as29s records without matching projectId (F17)", async () => {
    const makeAs29sCustomProject = (mediaId: string, projectId: string | null, url: string): string => {
      const inner = JSON.stringify([mediaId, projectId, WF_1_ID, null, null, [null, null, null, null, null, null, null, null, null, null, url]]);
      return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "as29s", inner, null, null, null, "generic"]])}\n`;
    };

    for (const badProj of ["", null] as const) {
      const tab: ExtensionTab = {
        evaluate: vi.fn(async () => makeAs29sCustomProject(OUT_1_ID, badProj, "https://lh3.googleusercontent.com/asb/EMPTY_PROJ=s512-rw")),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };
      const client = new FlowAgentClient({ tab });
      await expect(client.fetchMediaUrlByRpc(OUT_1_ID, undefined, PROJECT_ID)).rejects.toMatchObject({
        code: "FLOW_RPC_CHANGED",
        phase: "observe"
      });
    }

    // Passive as29s with empty projectId must be ignored during generation observation (never bound as downloadUrl).
    const passiveTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Passive proj check" })], true),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sCustomProject(OUT_1_ID, "", "https://lh3.googleusercontent.com/asb/FOREIGN_EMPTY=s512-rw"),
          ts: Date.now()
        }
      ]
    });
    const origEval = passiveTab.evaluate;
    passiveTab.evaluate = vi.fn(async (expr: string) => {
      // Return empty response for active RPC fallback so only passive ingestion could supply a URL.
      if (expr.includes("nt:flow-agent:rpc-media")) return "";
      return origEval(expr);
    });
    const passiveClient = new FlowAgentClient({ tab: passiveTab, pollIntervalMs: 10 });
    const passiveRes = await passiveClient.runBatch({
      mediaType: "image",
      items: [{ prompt: "Passive proj check" }],
      download: false,
      strict: false
    });
    expect(passiveRes.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(passiveRes.items[0]!.downloadUrl).toBeNull();
  });

  // F21: observer ring-buffer eviction surfaces droppedThroughSeq and throws FLOW_STREAM_CHANGED preserving partialItems
  it("tracks observer ring-buffer eviction and throws FLOW_STREAM_CHANGED preserving partialItems when records are dropped (F21)", async () => {
    // 1. Real JSDOM observer eviction test (>200 records).
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: `https://flow.google.com/project/${PROJECT_ID}`,
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & typeof globalThis & {
      __ntFlowAgentObserver?: { records: unknown[]; droppedThroughSeq: number; seq: number };
    };
    win.fetch = vi.fn(async () => ({
      status: 200,
      clone: () => ({ text: async () => "ok" })
    })) as unknown as typeof fetch;
    const jsdomTab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: async () => undefined,
      download: async () => PNG_BYTES
    };
    const obsClient = new FlowAgentClient({ tab: jsdomTab });
    await obsClient.installObserver();
    for (let i = 0; i < 210; i += 1) {
      await win.fetch(`https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=as29s&i=${i}`);
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(win.__ntFlowAgentObserver!.droppedThroughSeq).toBeGreaterThan(0);
    expect(win.__ntFlowAgentObserver!.records.length).toBeLessThanOrEqual(200);
    await obsClient.releaseObserver();
    dom.window.close();

    // 2. Eviction observed during observeAndDownloadBatch throws FLOW_STREAM_CHANGED while preserving surviving item 1!
    const evictTab = createMockTab();
    let evictMarkers: string[] = [];
    const origEval = evictTab.evaluate;
    let readObsCalls = 0;
    evictTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        evictMarkers = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval(expr);
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        readObsCalls += 1;
        if (readObsCalls >= 2) {
          return {
            installed: true,
            buildLabel: "b1",
            droppedThroughSeq: 50,
            records: [
              {
                seq: 51,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${evictMarkers[0]!} Surviving shot` })], true),
                ts: Date.now()
              }
            ],
            activeStreams: 0
          };
        }
        return { installed: true, buildLabel: "b1", droppedThroughSeq: 0, records: [], activeStreams: 0 };
      }
      return origEval(expr);
    });
    const evictClient = new FlowAgentClient({ tab: evictTab, pollIntervalMs: 5 });
    try {
      await evictClient.runBatch({
        mediaType: "image",
        items: [{ prompt: "Surviving shot" }, { prompt: "Evicted shot" }],
        download: false,
        strict: false
      });
      expect.unreachable("expected FLOW_STREAM_CHANGED on observer record eviction");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.phase).toBe("observe");
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F22: upload correlation ignores unrelated maseQ (wrong filename or projectId) and verifies settled chip mediaIds
  it("ignores unrelated maseQ records and rejects mismatched settled chip mediaIds during upload (F22)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999999";
    const makeMaseQCustom = (mediaId: string, fileName: string, projectId: string): string => {
      const inner = JSON.stringify([
        [mediaId, projectId, WF_1_ID],
        [WF_1_ID, null, null, [fileName, [1797578737, 0], null, null, mediaId], projectId]
      ]);
      return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "maseQ", inner, null, null, null, "generic"]])}\n`;
    };

    // 1. Unrelated maseQ (different filename) + cross-project maseQ (same filename, wrong projectId) arrive BEFORE our real maseQ.
    let seq = 0;
    const recs: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
    const filterTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:unstage-ref")) return true;
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "r1.png";
          seq += 1;
          recs.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQCustom(REF_2_ID, "unrelated-other.png", PROJECT_ID),
            ts: Date.now()
          });
          seq += 1;
          recs.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQCustom(OUT_3_ID, safeFileName, otherProjectId),
            ts: Date.now()
          });
          seq += 1;
          recs.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQCustom(REF_1_ID, safeFileName, PROJECT_ID),
            ts: Date.now()
          });
          return true;
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: recs.filter((r) => r.seq > since), activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:check-chips")) {
          return { total: 1, settled: 1, settledMediaIds: [REF_1_ID], unreadableSettledCount: 0, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:final-chip-count")) {
          return { total: 1, mediaIds: [REF_1_ID], unreadableCount: 0 };
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const filterClient = new FlowAgentClient({ tab: filterTab, pollIntervalMs: 5 });
    const uploaded = await filterClient.attachReferences(
      [{ key: "r1", filename: "hero.png", bytes: PNG_BYTES }],
      undefined,
      { expectedProjectId: PROJECT_ID }
    );
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.mediaId).toBe(REF_1_ID);
    expect(uploaded[0]!.projectId).toBe(PROJECT_ID);

    // 2. Settled chip exposes foreign mediaId (REF_2_ID instead of REF_1_ID) -> throws POSTCONDITION_FAILED.
    const mismatchChipTab = createMockTab();
    const origEval = mismatchChipTab.evaluate;
    mismatchChipTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:check-chips")) {
        return { total: 1, settled: 1, settledMediaIds: [REF_2_ID], snackbar: null };
      }
      return origEval(expr);
    });
    const mismatchClient = new FlowAgentClient({ tab: mismatchChipTab, pollIntervalMs: 5 });
    await expect(
      mismatchClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }], undefined, { expectedProjectId: PROJECT_ID })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });

    // 3. Same-response ambiguity: single maseQ response containing 2 matching payloads with distinct mediaIds -> FLOW_RPC_CHANGED!
    let ambSeq = 0;
    const ambRecs: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
    const sameRespAmbiguousTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: ambSeq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:unstage-ref")) return true;
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "hero.png";
          const inner1 = JSON.stringify([
            [REF_1_ID, PROJECT_ID, WF_1_ID],
            [WF_1_ID, null, null, [safeFileName, [1797578737, 0], null, null, REF_1_ID], PROJECT_ID]
          ]);
          const inner2 = JSON.stringify([
            [REF_2_ID, PROJECT_ID, WF_1_ID],
            [WF_1_ID, null, null, [safeFileName, [1797578737, 0], null, null, REF_2_ID], PROJECT_ID]
          ]);
          ambSeq += 1;
          ambRecs.push({
            seq: ambSeq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: `)]}'\n\n400\n${JSON.stringify([
              ["wrb.fr", "maseQ", inner1, null, null, null, "generic"],
              ["wrb.fr", "maseQ", inner2, null, null, null, "generic"]
            ])}\n`,
            ts: Date.now()
          });
          return true;
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: ambRecs.filter((r) => r.seq > since), activeStreams: 0 };
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const sameRespClient = new FlowAgentClient({ tab: sameRespAmbiguousTab, pollIntervalMs: 5 });
    await expect(
      sameRespClient.attachReferences([{ key: "r1", filename: "hero.png", bytes: PNG_BYTES }], undefined, {
        expectedProjectId: PROJECT_ID
      })
    ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "upload" });

    // 4. Missing project on standalone attachReferences -> FLOW_NOT_IN_PROJECT (and invalid explicit projectId -> PRECONDITION_FAILED)!
    const noProjTab = createMockTab({ probeOverrides: { pathname: "/home", href: "https://flow.google.com/home" } });
    const noProjClient = new FlowAgentClient({ tab: noProjTab, pollIntervalMs: 5 });
    await expect(noProjClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }])).rejects.toMatchObject({
      code: "FLOW_NOT_IN_PROJECT"
    });
    await expect(
      noProjClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }], undefined, { expectedProjectId: "not-a-uuid" })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "upload" });

    // 5. Unreadable settled chip (settled=1, settledMediaIds=[], unreadableSettledCount=1) -> POSTCONDITION_FAILED!
    const unreadableChipTab = createMockTab();
    const origUnreadableEval = unreadableChipTab.evaluate;
    unreadableChipTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:check-chips")) {
        return { total: 1, settled: 1, settledMediaIds: [], unreadableSettledCount: 1, snackbar: null };
      }
      return origUnreadableEval(expr);
    });
    const unreadableClient = new FlowAgentClient({ tab: unreadableChipTab, pollIntervalMs: 5 });
    await expect(
      unreadableClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }], undefined, { expectedProjectId: PROJECT_ID })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
  });

  // F2 (Round 4): transport AbortError on a later download with neither caller signal aborted preserves completed downloads & remaining mediaIds
  it("preserves completed downloads and remaining mediaIds on a transport-level download AbortError when neither caller signal aborted (F2)", async () => {
    const tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Unique sunset canyon" }),
              makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: "Unique alpine river" }),
              makeMucPuc({ mediaId: OUT_3_ID, statusCode: 3, prompt: "Unique coastal cliff" })
            ],
            true
          ),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/TA_1=s512-rw"),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/TA_2=s512-rw"),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(OUT_3_ID, "https://lh3.googleusercontent.com/asb/TA_3=s512-rw"),
          ts: Date.now()
        }
      ]
    });
    tab.download = vi.fn(async (url: string) => {
      if (url.includes("TA_2")) {
        const transportAbort = new Error("Browser fetch transport aborted");
        transportAbort.name = "AbortError";
        throw transportAbort;
      }
      return PNG_BYTES;
    });

    const batchCtrl = new AbortController();
    const item2Ctrl = new AbortController();
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    try {
      await client.runBatch(
        {
          mediaType: "image",
          items: [
            { id: "i1", prompt: "Unique sunset canyon" },
            { id: "i2", prompt: "Unique alpine river", signal: item2Ctrl.signal },
            { id: "i3", prompt: "Unique coastal cliff" }
          ],
          download: true,
          strict: false
        },
        batchCtrl.signal
      );
      expect.unreachable("expected FlowAgentError preserving partial downloads");
    } catch (err) {
      expect(err).toBeInstanceOf(FlowAgentError);
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("POSTCONDITION_FAILED");
      expect(fe.phase).toBe("download");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems).toHaveLength(3);
      expect(fe.diagnostics.partialItems![0]).toMatchObject({ status: "succeeded", mediaId: OUT_1_ID, bytes: PNG_BYTES });
      expect(fe.diagnostics.partialItems![1]).toMatchObject({ status: "failed", mediaId: OUT_2_ID });
      expect(fe.diagnostics.partialItems![2]).toMatchObject({ status: "failed", mediaId: OUT_3_ID });
    }
  });

  // F3 (Round 4): mixed BrowserChannel frame with valid envelope row + unknown sibling row preserves events and flags drift
  it("classifies mixed BrowserChannel rows independently, preserving valid events while incrementing unrecognizedFrameCount (F3)", () => {
    const validMuc = makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "[NTB#1/1] Valid sibling" });
    const mixedChannel = JSON.stringify([
      [1, [["turn-1", true, [validMuc]]]],
      [2, ["unknown", "bad"]]
    ]);
    const parsed = parseAgentStreamChunk(`${mixedChannel.length}\n${mixedChannel}\n`);
    expect(parsed.done).toBe(true);
    expect(parsed.events).toHaveLength(1);
    expect(parsed.events[0]!.kind === "muc" && parsed.events[0]!.muc.mediaId).toBe(OUT_1_ID);
    expect(parsed.unrecognizedFrameCount).toBe(1);
  });

  // F4 (Round 4): integer-scaled ambiguity threshold handles exact 0.05 (1 - 19/20), below 0.05, and above 0.05 cleanly
  it("evaluates the 0.05 ambiguity margin consistently at, below, and above the exact boundary (F4)", () => {
    const makeMuc = (mediaId: string, prompt: string): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    const words = (n: number): string => Array.from({ length: n }, (_, i) => `tok${i + 1}`).join(" ");

    // Exact 0.05 boundary: 20/20 = 1.0 vs 19/20 = 0.95 (float 1 - 19/20 = 0.050000000000000044) -> AMBIGUOUS!
    const exactBoundary = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "eq", prompt: words(20) }],
      itemMarkers: ["[EQ#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, words(20))],
        [OUT_2_ID, makeMuc(OUT_2_ID, words(19))]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(exactBoundary.items[0]!.status).toBe("missing");

    // Below 0.05 boundary: 21/21 = 1.0 vs 20/21 (~0.9524, diff 0.0476 <= 0.05) -> AMBIGUOUS!
    const belowBoundary = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "lo", prompt: words(21) }],
      itemMarkers: ["[LO#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, words(21))],
        [OUT_2_ID, makeMuc(OUT_2_ID, words(20))]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(belowBoundary.items[0]!.status).toBe("missing");

    // Above 0.05 boundary: 19/19 = 1.0 vs 18/19 (~0.9474, diff 0.0526 > 0.05) -> UNAMBIGUOUS!
    const aboveBoundary = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "hi", prompt: words(19) }],
      itemMarkers: ["[HI#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, words(19))],
        [OUT_2_ID, makeMuc(OUT_2_ID, words(18))]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(aboveBoundary.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(aboveBoundary.items[0]!.matchConfidence).toBe("prompt-similarity");
  });

  // F8 (Round 4): cancel after staging before paste AND cancel during submit-rect recompose before click
  it("skips paste when aborted after staging and recomposes without clicking when an item cancels during submit-rect (F8)", async () => {
    // 1. Abort right after staging -> paste-ref is NOT called and __ntStage is cleaned!
    let eligible = true;
    const pasted: string[] = [];
    const staged: Record<string, string> = {};
    const stageAbortTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        const initM = /window\.__ntStage\[("[^"]+")\] = ""/.exec(expr);
        if (initM) {
          staged[JSON.parse(initM[1]!) as string] = "";
          return true;
        }
        const appendM = /window\.__ntStage\[("[^"]+")\] \+= ("[^"]*")/.exec(expr);
        if (appendM) {
          staged[JSON.parse(appendM[1]!) as string] += JSON.parse(appendM[2]!) as string;
          eligible = false;
          return true;
        }
        if (expr.includes("nt:flow-agent:unstage-ref")) {
          const m = /delete window\.__ntStage\[("[^"]+")\]/.exec(expr);
          if (m) delete staged[JSON.parse(m[1]!) as string];
          return true;
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          pasted.push(expr);
          return true;
        }
        if (expr.includes("nt:flow-agent:final-chip-count")) {
          return { total: 0, mediaIds: [], unreadableCount: 0 };
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const stageClient = new FlowAgentClient({ tab: stageAbortTab, pollIntervalMs: 5 });
    const uploaded = await stageClient.attachReferences([{ key: "r1", bytes: PNG_BYTES }], undefined, {
      expectedProjectId: PROJECT_ID,
      shouldUploadRef: () => eligible
    });
    expect(uploaded).toEqual([]);
    expect(pasted).toHaveLength(0);
    expect(Object.keys(staged)).toHaveLength(0);

    // 2. Abort item 1 DURING nt:flow-agent:submit-rect -> no click for [item1, item2]; recomposes [item2] and clicks once!
    const item1Abort = new AbortController();
    const tab = createMockTab();
    const pastedPlainTexts: string[] = [];
    let submitRectCalls = 0;
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        pastedPlainTexts.push(plainM ? (JSON.parse(plainM[1]!) as string) : "");
      }
      if (expr.includes("nt:flow-agent:submit-rect")) {
        submitRectCalls += 1;
        if (submitRectCalls === 1) {
          item1Abort.abort(new Error("aborted during submit-rect"));
        }
      }
      return origEval(expr);
    });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 10 });
    const res = await client.runBatch({
      mediaType: "image",
      items: [
        { id: "aborted-at-submit", prompt: "Cancelled during submit rect", signal: item1Abort.signal },
        { id: "kept", prompt: "Frame one" }
      ],
      download: false,
      strict: false
    });
    expect(submitRectCalls).toBe(2);
    expect(pastedPlainTexts).toHaveLength(2);
    expect(pastedPlainTexts[0]).toContain("Cancelled during submit rect");
    expect(pastedPlainTexts[1]).not.toContain("Cancelled during submit rect");
    expect(pastedPlainTexts[1]).toContain("Frame one");
    expect(tab.state.submitClicks).toBe(1);
    expect(res.items[0]!.status).toBe("failed");
    expect(res.items[0]!.itemId).toBe("aborted-at-submit");
    expect(res.items[1]!.status).toBe("succeeded");
    expect(res.items[1]!.itemId).toBe("kept");
  });

  // F10 (Round 4): reject duplicate chip multiset [A, A] for [A, B] and unreadable chip [A, unreadable] at upload and compose
  it("enforces exact ingredient chip ID multisets and rejects duplicate or unreadable chips at upload and compose (F10)", async () => {
    const refs2: UploadedFlowReference[] = [
      { key: "r1", label: "Ref1", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "r1.png" },
      { key: "r2", label: "Ref2", mediaId: REF_2_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "r2.png" }
    ];

    // 1. Upload rejects duplicate [REF_1_ID, REF_1_ID] when expected [REF_1_ID, REF_2_ID].
    const dupUploadTab = createMockTab();
    let chipChecks = 0;
    const origDupEval = dupUploadTab.evaluate;
    dupUploadTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:check-chips")) {
        chipChecks += 1;
        if (chipChecks >= 2) {
          return { total: 2, settled: 2, settledMediaIds: [REF_1_ID, REF_1_ID], unreadableSettledCount: 0, snackbar: null };
        }
      }
      return origDupEval(expr);
    });
    const dupUploadClient = new FlowAgentClient({ tab: dupUploadTab, pollIntervalMs: 5 });
    await expect(
      dupUploadClient.attachReferences(
        [
          { key: "r1", filename: "r1.png", bytes: PNG_BYTES },
          { key: "r2", filename: "r2.png", bytes: new Uint8Array([...PNG_BYTES, 1]) }
        ],
        undefined,
        { expectedProjectId: PROJECT_ID }
      )
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });

    // 2. Compose rejects duplicate [REF_1_ID, REF_1_ID] for [REF_1_ID, REF_2_ID].
    const dupComposeTab = createMockTab();
    const origDupCompose = dupComposeTab.evaluate;
    dupComposeTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        return {
          editorFound: true,
          isStreaming: false,
          existingTextLength: 0,
          ingredientCount: 2,
          observedIngredientIds: [REF_1_ID, REF_1_ID],
          unreadableIngredientCount: 0
        };
      }
      return origDupCompose(expr);
    });
    const dupComposeClient = new FlowAgentClient({ tab: dupComposeTab, pollIntervalMs: 5 });
    await expect(
      dupComposeClient.composeBatchPrompt("image", [{ prompt: "Shot", referenceKeys: ["r1", "r2"] }], refs2)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });

    // 3. Compose rejects unreadable chip [REF_1_ID, unreadable] for [REF_1_ID, REF_2_ID].
    const unreadComposeTab = createMockTab();
    const origUnreadCompose = unreadComposeTab.evaluate;
    unreadComposeTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        return {
          editorFound: true,
          isStreaming: false,
          existingTextLength: 0,
          ingredientCount: 2,
          observedIngredientIds: [REF_1_ID],
          unreadableIngredientCount: 1
        };
      }
      return origUnreadCompose(expr);
    });
    const unreadComposeClient = new FlowAgentClient({ tab: unreadComposeTab, pollIntervalMs: 5 });
    await expect(
      unreadComposeClient.composeBatchPrompt("image", [{ prompt: "Shot", referenceKeys: ["r1", "r2"] }], refs2)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
  });

  // F11 (Round 4): valid as29s arriving during settlement restarts settlement so a subsequent Muc event on the next read is consumed
  it("restarts settlement when a valid as29s media lookup arrives so trailing Muc events are not missed (F11)", async () => {
    let seq = 0;
    let reads = 0;
    let markers: string[] = [];
    const recs: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    const tab = createMockTab();
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        markers = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        const m = /r\.seq > (\d+)/.exec(expr);
        const since = m ? Number(m[1]) : 0;
        reads += 1;
        // reads=1 beforeObs, reads=2 start-check, reads=3 observe poll 1 (done=true, item 1 only -> enters settle)
        if (reads === 3) {
          seq += 1;
          recs.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} Shot 1` })], true),
            ts: Date.now()
          });
        } else if (reads === 4) {
          // Settle read: valid as29s arrives -> must count as non-zero activity and restart observation!
          seq += 1;
          recs.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/S1=s512-rw"),
            ts: Date.now()
          });
        } else if (reads === 5) {
          // Follow-up read after settle restart delivers item 2!
          seq += 1;
          recs.push({
            seq,
            kind: "stream",
            streamId: 2,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: `${markers[1]!} Shot 2` })], true),
            ts: Date.now()
          });
        }
        return { installed: true, buildLabel: "b1", records: recs.filter((r) => r.seq > since), activeStreams: 0 };
      }
      if (expr.includes("nt:flow-agent:poll-dom")) {
        return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
      }
      return origEval(expr);
    });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const res = await client.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
      download: false,
      timeoutMs: 2_000
    });
    expect(res.items.map((i) => i.mediaId)).toEqual([OUT_1_ID, OUT_2_ID]);
  });

  // F17 (Round 4): standalone submitAndObserve & fetchMediaUrlByRpc enforce verified projectId even when caller omits projectId
  it("derives and enforces verified projectId on standalone submitAndObserve and fetchMediaUrlByRpc when omitted (F17)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999999";
    const makeAs29sOther = (mediaId: string, url: string): string => {
      const inner = JSON.stringify([mediaId, otherProjectId, WF_1_ID, null, null, [null, null, null, null, null, null, null, null, null, null, url]]);
      return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "as29s", inner, null, null, null, "generic"]])}\n`;
    };

    // 1. Standalone fetchMediaUrlByRpc omitting expectedProjectId without prior probe -> PRECONDITION_FAILED!
    const unprobedTab: ExtensionTab = {
      evaluate: vi.fn(async () => makeAs29sOther(OUT_1_ID, "https://lh3.googleusercontent.com/asb/X=s512-rw")),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const unprobedClient = new FlowAgentClient({ tab: unprobedTab });
    await expect(unprobedClient.fetchMediaUrlByRpc(OUT_1_ID)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      phase: "observe"
    });

    // 2. Standalone submitAndObserve omitting params.projectId derives PROJECT_ID from probe and rejects foreign as29s!
    const subTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "[S#1/1] Standalone shot" })], true),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sOther(OUT_1_ID, "https://lh3.googleusercontent.com/asb/FOREIGN_PROJ=s512-rw"),
          ts: Date.now()
        }
      ]
    });
    const origEval = subTab.evaluate;
    subTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) return null;
      return origEval(expr);
    });
    const subClient = new FlowAgentClient({ tab: subTab, pollIntervalMs: 5 });
    const res = await subClient.submitAndObserve({
      mediaType: "image",
      items: [{ prompt: "Standalone shot" }],
      uploadedRefs: [],
      composed: {
        batchTag: "S",
        html: "<p></p>",
        plainText: "",
        itemMarkers: ["[S#1/1]"],
        expectedMentions: []
      }
    });
    expect(res.items[0]!.mediaId).toBe(OUT_1_ID);
    expect(res.items[0]!.downloadUrl).toBeNull();
  });

  // F18 (Round 4): indeterminate confirmation radio state refuses mutation; restoreSettings({ previousConfirm: null, changedConfirm: true }) returns false
  it("refuses to mutate confirmation when radio state is indeterminate and treats unknown previousConfirm as unresolved in restoreSettings (F18)", async () => {
    const tab = createMockTab({ confirmNever: false });
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:read-popover")) {
        return {
          opened: true,
          confirmButtons: [
            { label: "Always info", checked: false, x: 746, y: 448 },
            { label: "Never info", checked: false, x: 940, y: 448 }
          ],
          defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
          modeOptions: []
        };
      }
      return origEval(expr);
    });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await expect(
      client.configureSettings({
        mediaType: "image",
        confirmBeforeGenerating: "never",
        allowDisableConfirmation: true
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "settings" });
    expect(tab.state.confirmNeverClicks).toBe(0);

    // Unknown previousConfirm with changedConfirm=true MUST return false (unresolved)!
    expect(await client.restoreSettings({ previousConfirm: null, changedConfirm: true })).toBe(false);
  });

  // F20 (Round 4): preserve explicit marker history across reduceMucEvents AND quarantine current+foreign mixed markers
  it("preserves explicit marker history across updates and quarantines current+foreign mixed markers (F20)", () => {
    const makeMuc = (mediaId: string, statusCode: number, status: "pending" | "success", prompt: string): FlowMucEvent => ({
      mediaId,
      statusCode,
      status,
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // 1. Lost marker history: OUT_2_ID first carries [M#1/2], later updates to markerless prompt resembling item 2 -> still quarantined!
    const reduced = reduceMucEvents([
      makeMuc(OUT_1_ID, 3, "success", "[M#1/2] Red apple on wooden table"),
      makeMuc(OUT_2_ID, 2, "pending", "[M#1/2] Red apple on wooden table"),
      makeMuc(OUT_2_ID, 3, "success", "Green pear on glass dining plate")
    ]);
    expect(reduced.get(OUT_2_ID)?.observedMarkers).toEqual(["[M#1/2]"]);
    const lostHistory = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "s1", prompt: "Red apple on wooden table" },
        { id: "s2", prompt: "Green pear on glass dining plate" }
      ],
      itemMarkers: ["[M#1/2]", "[M#2/2]"],
      uploadedRefs: [],
      mucByMediaId: reduced,
      fifeUrlByMediaId: new Map()
    });
    expect(lostHistory.items[0]!.status).toBe("missing");
    expect(lostHistory.items[1]!.status).toBe("missing");
    expect(lostHistory.unexpectedMediaIds).toEqual([OUT_1_ID, OUT_2_ID]);

    // 2. Current + foreign mixed marker: [M#1/2] + [OTHER#2/2] -> quarantined from both Pass 1 and Pass 2!
    const mixedForeign = correlateBatchResponses({
      mediaType: "image",
      items: [
        { id: "s1", prompt: "Red apple on wooden table" },
        { id: "s2", prompt: "Green pear on glass dining plate" }
      ],
      itemMarkers: ["[M#1/2]", "[M#2/2]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, 3, "success", "[M#1/2] [OTHER#2/2] Red apple on wooden table")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(mixedForeign.items[0]!.status).toBe("missing");
    expect(mixedForeign.items[1]!.status).toBe("missing");
    expect(mixedForeign.unexpectedMediaIds).toEqual([OUT_1_ID]);
  });

  // F21 (Round 4): eviction combined with a retained HTTP 503 record still throws FLOW_STREAM_CHANGED preserving partialItems
  it("does not allow a retained HTTP 503 error to mask FLOW_STREAM_CHANGED or discard partialItems after eviction (F21)", async () => {
    const tab = createMockTab();
    let markers: string[] = [];
    let readCalls = 0;
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        markers = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval(expr);
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        readCalls += 1;
        if (readCalls >= 2) {
          return {
            installed: true,
            buildLabel: "b1",
            droppedThroughSeq: 50,
            records: [
              {
                seq: 51,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} Surviving shot` })], false),
                ts: Date.now()
              },
              {
                seq: 52,
                kind: "http_error",
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 503,
                body: "Service Unavailable",
                ts: Date.now()
              }
            ],
            activeStreams: 0
          };
        }
        return { installed: true, buildLabel: "b1", droppedThroughSeq: 0, records: [], activeStreams: 0 };
      }
      return origEval(expr);
    });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    try {
      await client.runBatch({
        mediaType: "image",
        items: [{ prompt: "Surviving shot" }, { prompt: "Evicted shot" }],
        download: false,
        strict: false
      });
      expect.unreachable("expected FLOW_STREAM_CHANGED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.drift).toBe(true);
      expect(fe.phase).toBe("observe");
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F23: observation errors expand diagnostics.partialItems through activeItemIndexMap so cancelled items never absorb sibling mediaIds
  it("expands observation-error partialItems through activeItemIndexMap so cancelled A never receives B's mediaId (F23)", async () => {
    const itemAAbort = new AbortController();
    const tab = createMockTab();
    let markers: string[] = [];
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:paste-ref")) {
        const res = await origEval(expr);
        // Cancel item A right after its reference uploads, leaving only item B active.
        itemAAbort.abort(new Error("A cancelled mid-upload"));
        return res;
      }
      if (expr.includes("nt:flow-agent:compose-batch")) {
        markers = [...new Set(expr.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval(expr);
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        if (tab.state.submitClicks >= 1 && markers.length > 0) {
          // Emit item B's generated output + unrecognized malformed frame -> throws FLOW_STREAM_CHANGED with partialItems!
          const validFrame = makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: `${markers[0]!} Shot B` })],
            true
          );
          const badFrameJson = JSON.stringify([[999, ["unrecognized-envelope"]]]);
          const badFrame = `${badFrameJson.length}\n${badFrameJson}\n`;
          return {
            installed: true,
            buildLabel: "b1",
            records: [
              {
                seq: 100,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: validFrame + badFrame,
                ts: Date.now()
              }
            ],
            activeStreams: 0
          };
        }
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    try {
      await client.runBatch({
        mediaType: "image",
        references: [{ key: "ra", filename: "ra.png", bytes: PNG_BYTES }],
        items: [
          { id: "shot-A", prompt: "Shot A", referenceKeys: ["ra"], signal: itemAAbort.signal },
          { id: "shot-B", prompt: "Shot B" }
        ],
        download: false,
        strict: false
      });
      expect.unreachable("expected FLOW_STREAM_CHANGED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.diagnostics.partialItems).toHaveLength(2);
      expect(fe.diagnostics.partialItems![0]).toMatchObject({ itemIndex: 0, itemId: "shot-A", mediaId: null, status: "failed" });
      expect(fe.diagnostics.partialItems![1]).toMatchObject({ itemIndex: 1, itemId: "shot-B", mediaId: OUT_2_ID, status: "succeeded" });
    }
  });

  // F24: ownership fingerprint prevents recomposition or submission from wiping/submitting a user's live edits
  it("refuses to overwrite or submit composer content modified by a user after composeBatchPrompt (F24)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });
    class FakeDT {
      private map = new Map<string, string>();
      setData(k: string, v: string) {
        this.map.set(k, v);
      }
      getData(k: string) {
        return this.map.get(k) ?? "";
      }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT();
      }
    };
    let execDeleteCalled = 0;
    (doc as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (cmd: string) => {
      if (cmd === "delete") execDeleteCalled += 1;
      return true;
    };
    const pm = doc.querySelector(".ProseMirror")!;
    pm.addEventListener("paste", (ev: Event) => {
      const ce = ev as Event & { clipboardData?: FakeDT };
      pm.innerHTML = ce.clipboardData?.getData("text/html") ?? "";
    });

    const jsdomTab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe({ composerText: pm.textContent ?? "" });
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:read-observer")) return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab: jsdomTab, pollIntervalMs: 5 });
    const firstComposed = await client.composeBatchPrompt("image", [{ prompt: "Shot A" }, { prompt: "Shot B" }], []);
    expect(firstComposed.ownershipFingerprint).toBeDefined();

    // Simulate a user typing their own draft into ProseMirror before cancellation-driven recomposition!
    pm.textContent = "User personally edited this draft";
    await expect(
      client.composeBatchPrompt("image", [{ prompt: "Shot B" }], [], undefined, {
        expectedOwnedFingerprint: firstComposed.ownershipFingerprint
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    expect(execDeleteCalled).toBe(0);
    expect(pm.textContent).toBe("User personally edited this draft");

    // Also verify submitComposedPrompt (via submitAndObserve) refuses to click submit when editor content changed!
    await expect(
      client.submitAndObserve({
        mediaType: "image",
        items: [{ prompt: "Shot A" }],
        uploadedRefs: [],
        composed: firstComposed
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
    expect(jsdomTab.clickAt).not.toHaveBeenCalled();

    dom.window.close();
  });

  // F18 (Round 5): missing Never, missing both controls, both-checked during restore, both-checked after mutation
  it("classifies missing/ambiguous confirmation controls as PRECONDITION_FAILED and requires exclusive radio state on mutation and restore (F18)", async () => {
    // 1. Missing Never control -> PRECONDITION_FAILED (NOT FLOW_DOM_CHANGED), 0 confirm clicks.
    const missingNeverTab = createMockTab({ confirmNever: false });
    const origEval1 = missingNeverTab.evaluate;
    missingNeverTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:read-popover")) {
        return {
          opened: true,
          confirmButtons: [{ label: "Always info", checked: true, x: 746, y: 448 }],
          defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
          modeOptions: []
        };
      }
      return origEval1(expr);
    });
    const client1 = new FlowAgentClient({ tab: missingNeverTab, pollIntervalMs: 5 });
    await expect(
      client1.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never", allowDisableConfirmation: true })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "settings" });
    expect(missingNeverTab.state.confirmNeverClicks).toBe(0);

    // 2. Missing both controls (confirmButtons: []) -> PRECONDITION_FAILED (NOT FLOW_DOM_CHANGED).
    const missingBothTab = createMockTab({ confirmNever: false });
    const origEval2 = missingBothTab.evaluate;
    missingBothTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:read-popover")) {
        return {
          opened: true,
          confirmButtons: [],
          defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
          modeOptions: []
        };
      }
      return origEval2(expr);
    });
    const client2 = new FlowAgentClient({ tab: missingBothTab, pollIntervalMs: 5 });
    await expect(
      client2.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never", allowDisableConfirmation: true })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "settings" });

    // 3. Both Always and Never checked during restoreSettings (confirmOnly) -> returns false (never clears quarantine!).
    const bothRestoreDom = new JSDOM(
      `<!doctype html><html><body>
        <flow-confirm-before-generating-toggles>
          <button role="radio" aria-checked="true">Always info</button>
          <button role="radio" aria-checked="true">Never info</button>
        </flow-confirm-before-generating-toggles>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const rWin = bothRestoreDom.window as unknown as Window & typeof globalThis;
    Object.defineProperty(rWin.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    const bothRestoreTab = createMockTab({ confirmNever: false });
    const origEval3 = bothRestoreTab.evaluate;
    bothRestoreTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:read-popover")) {
        return {
          opened: true,
          confirmButtons: [
            { label: "Always info", checked: true, x: 746, y: 448 },
            { label: "Never info", checked: true, x: 940, y: 448 }
          ],
          defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
          modeOptions: []
        };
      }
      if (expr.includes("nt:flow-agent:verify-confirm")) {
        return rWin.eval(expr);
      }
      return origEval3(expr);
    });
    const client3 = new FlowAgentClient({ tab: bothRestoreTab, pollIntervalMs: 5 });
    expect(await client3.restoreSettings({ previousConfirm: "always", changedConfirm: true, projectId: PROJECT_ID })).toBe(false);

    // 4. Both Always and Never checked AFTER forward mutation -> POSTCONDITION_FAILED (NOT FLOW_DOM_CHANGED)!
    const bothAfterMutTab = createMockTab({ confirmNever: false });
    const origEval4 = bothAfterMutTab.evaluate;
    bothAfterMutTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:verify-confirm")) {
        return rWin.eval(expr);
      }
      return origEval4(expr);
    });
    const client4 = new FlowAgentClient({ tab: bothAfterMutTab, pollIntervalMs: 5 });
    await expect(
      client4.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never", allowDisableConfirmation: true })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "settings" });
    bothRestoreDom.window.close();
  });

  // F20 (Round 5): quarantine success+failure and success+pending duplicate markers; preserve positive replacesMediaId chain
  it("quarantines success+failure and success+pending duplicate markers while allowing verified replacesMediaId chains (F20)", () => {
    const makeMuc = (
      mediaId: string,
      statusCode: number,
      status: "pending" | "success" | "failed",
      prompt: string,
      replacesMediaId: string | null = null
    ): FlowMucEvent => ({
      mediaId,
      statusCode,
      status,
      mediaTypeCode: 1,
      mediaType: "image",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: status === "failed" ? "ERR" : null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId,
      creditCost: 10,
      errorMessage: status === "failed" ? "failed" : null
    });

    // 1. Success + failure duplicate without replacesMediaId -> BOTH quarantined!
    const sucFail = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "s1", prompt: "Sunset lighthouse" }],
      itemMarkers: ["[M#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, 3, "success", "[M#1/1] Sunset lighthouse")],
        [OUT_2_ID, makeMuc(OUT_2_ID, 4, "failed", "[M#1/1] Sunset lighthouse")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(sucFail.items[0]!.status).toBe("missing");
    expect(sucFail.unexpectedMediaIds).toEqual([OUT_1_ID, OUT_2_ID]);

    // 2. Success + pending duplicate without replacesMediaId -> BOTH quarantined!
    const sucPend = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "s1", prompt: "Sunset lighthouse" }],
      itemMarkers: ["[M#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeMuc(OUT_1_ID, 3, "success", "[M#1/1] Sunset lighthouse")],
        [OUT_2_ID, makeMuc(OUT_2_ID, 2, "pending", "[M#1/1] Sunset lighthouse")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(sucPend.items[0]!.status).toBe("missing");
    expect(sucPend.unexpectedMediaIds).toEqual([OUT_1_ID, OUT_2_ID]);

    // 3. Verified replacesMediaId chain -> reduced to OUT_2_ID and matched via exact-marker!
    const reduced = reduceMucEvents([
      makeMuc(OUT_1_ID, 4, "failed", "[M#1/1] Sunset lighthouse"),
      makeMuc(OUT_2_ID, 3, "success", "[M#1/1] Sunset lighthouse", OUT_1_ID)
    ]);
    const replaced = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "s1", prompt: "Sunset lighthouse" }],
      itemMarkers: ["[M#1/1]"],
      uploadedRefs: [],
      mucByMediaId: reduced,
      fifeUrlByMediaId: new Map()
    });
    expect(replaced.items[0]!.mediaId).toBe(OUT_2_ID);
    expect(replaced.items[0]!.matchConfidence).toBe("exact-marker");
    expect(replaced.unexpectedMediaIds).toEqual([]);
  });

  // F22 (Round 5): observer truncation on fetch AND XHR marks truncated=true and attachReferences rejects with FLOW_RPC_CHANGED
  it("flags truncated maseQ responses in both fetch and XHR observers and rejects upload correlation with FLOW_RPC_CHANGED (F22)", async () => {
    const padding = "x".repeat(205_000);
    const makeOversizedBody = (safeFileName: string): string => {
      const inner1 = JSON.stringify([
        [REF_1_ID, PROJECT_ID, WF_1_ID],
        [WF_1_ID, null, null, [safeFileName, [1797578737, 0], null, null, REF_1_ID], PROJECT_ID]
      ]);
      const inner2 = JSON.stringify([
        [REF_2_ID, PROJECT_ID, WF_1_ID],
        [WF_1_ID, null, null, [safeFileName, [1797578737, 0], null, null, REF_2_ID], PROJECT_ID]
      ]);
      return `)]}'\n\n200\n${JSON.stringify([["wrb.fr", "maseQ", inner1, null, null, null, "generic"]])}\n${padding}\n200\n${JSON.stringify([["wrb.fr", "maseQ", inner2, null, null, null, "generic"]])}\n`;
    };

    for (const transport of ["fetch", "xhr"] as const) {
      const dom = new JSDOM("<!doctype html><html><body></body></html>", {
        url: `https://flow.google.com/project/${PROJECT_ID}`,
        runScripts: "outside-only"
      });
      const win = dom.window as unknown as Window & typeof globalThis & {
        __ntFlowAgentObserver?: { records: { truncated?: boolean; kind: string }[] };
      };
      const maseQUrl = `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`;
      const body = makeOversizedBody("hero.png");

      if (transport === "fetch") {
        win.fetch = vi.fn(async () => ({
          status: 200,
          clone: () => ({ text: async () => body })
        })) as unknown as typeof fetch;
      } else {
        win.XMLHttpRequest.prototype.open = function () {};
        win.XMLHttpRequest.prototype.send = function () {
          Object.defineProperty(this, "status", { configurable: true, value: 200 });
          Object.defineProperty(this, "responseText", { configurable: true, value: body });
          this.dispatchEvent(new win.Event("loadend"));
        };
      }

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:paste-ref")) {
            if (transport === "fetch") {
              await win.fetch(maseQUrl);
              await new Promise((r) => setTimeout(r, 15));
            } else {
              const xhr = new win.XMLHttpRequest();
              xhr.open("POST", maseQUrl);
              xhr.send("");
            }
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.attachReferences([{ key: "r1", filename: "hero.png", bytes: PNG_BYTES }], undefined, {
          expectedProjectId: PROJECT_ID
        })
      ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "upload" });
      dom.window.close();
    }
  });

  // F24 (Round 5): reject user edits during 250ms verify delay, during submit-enablement wait, and when editor is cleared before recomposition
  it("rejects user edits during compose verification, during enablement wait, and when editor is cleared before recomposition (F24)", async () => {
    // 1. User replaces text during the 250ms delay before first verify-compose read -> PRECONDITION_FAILED!
    const delayEditTab = createMockTab();
    const orig1 = delayEditTab.evaluate;
    delayEditTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:verify-compose")) {
        return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: 9, normalizedText: "user edit" };
      }
      return orig1(expr);
    });
    const client1 = new FlowAgentClient({ tab: delayEditTab, pollIntervalMs: 5 });
    await expect(client1.composeBatchPrompt("image", [{ prompt: "Requested prompt" }], [])).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      phase: "compose"
    });

    // 2. User edits text while waiting for submit button enablement -> PRECONDITION_FAILED!
    const waitEditTab = createMockTab();
    let verifyReads = 0;
    const orig2 = waitEditTab.evaluate;
    waitEditTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:verify-compose")) {
        verifyReads += 1;
        const base = (await orig2(expr)) as {
          editorFound: boolean;
          chips: unknown[];
          submitDisabled: boolean;
          editorTextLength: number;
          normalizedText: string;
        };
        if (verifyReads === 1) {
          return { ...base, submitDisabled: true };
        }
        return { ...base, submitDisabled: false, normalizedText: "user edited while waiting" };
      }
      return orig2(expr);
    });
    const client2 = new FlowAgentClient({ tab: waitEditTab, pollIntervalMs: 5 });
    await expect(client2.composeBatchPrompt("image", [{ prompt: "Requested prompt" }], [])).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      phase: "compose"
    });
    expect(verifyReads).toBe(2);

    // 3. User clears the editor to empty ("") before cancellation-driven recomposition -> PRECONDITION_FAILED without re-pasting!
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });
    class FakeDT2 {
      private map = new Map<string, string>();
      setData(k: string, v: string) {
        this.map.set(k, v);
      }
      getData(k: string) {
        return this.map.get(k) ?? "";
      }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT2;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT2;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT2 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT2();
      }
    };
    const pm = doc.querySelector(".ProseMirror")!;
    let pasteCount = 0;
    pm.addEventListener("paste", (ev: Event) => {
      pasteCount += 1;
      const ce = ev as Event & { clipboardData?: FakeDT2 };
      pm.innerHTML = ce.clipboardData?.getData("text/html") ?? "";
    });
    const jsdomTab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client3 = new FlowAgentClient({ tab: jsdomTab, pollIntervalMs: 5 });
    const first = await client3.composeBatchPrompt("image", [{ prompt: "Shot A" }, { prompt: "Shot B" }], []);
    expect(pasteCount).toBe(1);

    // User clears editor completely to empty!
    pm.innerHTML = "";
    await expect(
      client3.composeBatchPrompt("image", [{ prompt: "Shot B" }], [], undefined, {
        expectedOwnedFingerprint: first.ownershipFingerprint
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    expect(pasteCount).toBe(1);
    expect(pm.innerHTML).toBe("");
    dom.window.close();
  });

  // F27: project switch before submit click fails with PRECONDITION_FAILED and 0 submit clicks on both submitAndObserve and prepareAndSubmitBatch
  it("aborts with PRECONDITION_FAILED and zero submit clicks if the active project switches before submission (F27)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999999";

    // 1. Standalone submitAndObserve: probe returns otherProjectId while caller requested PROJECT_ID -> 0 clicks!
    const standaloneTab = createMockTab({
      probeOverrides: {
        pathname: `/project/${otherProjectId}`,
        href: `https://flow.google.com/project/${otherProjectId}`
      }
    });
    const standaloneClient = new FlowAgentClient({ tab: standaloneTab, pollIntervalMs: 5 });
    await expect(
      standaloneClient.submitAndObserve({
        mediaType: "image",
        projectId: PROJECT_ID,
        items: [{ prompt: "Standalone shot" }],
        uploadedRefs: [],
        composed: {
          batchTag: "S",
          html: "<p></p>",
          plainText: "",
          itemMarkers: ["[S#1/1]"],
          expectedMentions: []
        }
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "probe" });
    expect(standaloneTab.state.submitClicks).toBe(0);

    // 2. prepareAndSubmitBatch: tab switches to otherProjectId right at submit-rect -> 0 clicks!
    const batchTab = createMockTab();
    const origEval = batchTab.evaluate;
    batchTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:submit-rect")) {
        return {
          x: 0,
          y: 0,
          disabled: true,
          isStreaming: false,
          ownershipMismatch: false,
          projectMismatch: true,
          liveProjectId: otherProjectId
        };
      }
      return origEval(expr);
    });
    const batchClient = new FlowAgentClient({ tab: batchTab, pollIntervalMs: 5 });
    let submittedCbFired = false;
    await expect(
      batchClient.prepareAndSubmitBatch({
        mediaType: "image",
        items: [{ prompt: "Batch shot" }],
        onSubmitted: () => {
          submittedCbFired = true;
        }
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
    expect(batchTab.state.submitClicks).toBe(0);
    expect(submittedCbFired).toBe(false);
  });

  // F28: ordinary terminal observation errors (HTTP 503, stream error event, stall card) without eviction preserve partialItems
  it("preserves correlated partialItems on HTTP 503, stream error events, and stall cards without eviction (F28)", async () => {
    // 1. Succeeded item 1 followed by HTTP 503 record (no eviction) -> FLOW_AGENT_STREAM_ERROR with partialItems!
    const http503Tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "First sunrise cliff" })], false),
          ts: Date.now()
        },
        {
          seq: 0,
          kind: "http_error",
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 503,
          body: "Service Unavailable",
          ts: Date.now()
        }
      ]
    });
    const client503 = new FlowAgentClient({ tab: http503Tab, pollIntervalMs: 5 });
    try {
      await client503.runBatch({
        mediaType: "image",
        items: [{ prompt: "First sunrise cliff" }, { prompt: "Second canyon lake" }],
        download: false
      });
      expect.unreachable("expected FLOW_AGENT_STREAM_ERROR");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_AGENT_STREAM_ERROR");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }

    // 2. Succeeded item 1 followed by stream error event -> FLOW_AGENT_STREAM_ERROR with partialItems!
    const errPuc: unknown[] = new Array(28).fill(null);
    errPuc[0] = "evt-err";
    errPuc[12] = [32, "Quota exceeded"];
    const streamErrTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "First sunrise cliff" }), errPuc],
            false
          ),
          ts: Date.now()
        }
      ]
    });
    const clientErr = new FlowAgentClient({ tab: streamErrTab, pollIntervalMs: 5 });
    try {
      await clientErr.runBatch({
        mediaType: "image",
        items: [{ prompt: "First sunrise cliff" }, { prompt: "Second canyon lake" }],
        download: false
      });
      expect.unreachable("expected FLOW_AGENT_STREAM_ERROR");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_AGENT_STREAM_ERROR");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }

    // 3. Succeeded item 1 followed by blocking stall card -> FLOW_AGENT_STALLED_ON_CARD with partialItems!
    const cardTab = createMockTab({
      stallOnCard: true,
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "First sunrise cliff" })], false),
          ts: Date.now()
        }
      ]
    });
    const clientCard = new FlowAgentClient({ tab: cardTab, pollIntervalMs: 5 });
    try {
      await clientCard.runBatch({
        mediaType: "image",
        items: [{ prompt: "First sunrise cliff" }, { prompt: "Second canyon lake" }],
        download: false
      });
      expect.unreachable("expected FLOW_AGENT_STALLED_ON_CARD");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_AGENT_STALLED_ON_CARD");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F29: exact-marker matching quarantines incompatible mediaType and leaves request eligible for compatible markerless candidate
  it("quarantines exact-marker outputs with incompatible mediaType before Pass 1 and preserves eligibility for compatible alternatives (F29)", () => {
    const makeTypedMuc = (mediaId: string, mediaType: "image" | "video", prompt: string): FlowMucEvent => ({
      mediaId,
      statusCode: 3,
      status: "success",
      mediaTypeCode: mediaType === "video" ? 2 : 1,
      mediaType,
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // 1. Exact-marker video output for image batch with NO compatible alternative -> missing & quarantined!
    const noAlt = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "img-1", prompt: "Neon lighthouse on cliff" }],
      itemMarkers: ["[V#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([[OUT_1_ID, makeTypedMuc(OUT_1_ID, "video", "[V#1/1] Neon lighthouse on cliff")]]),
      fifeUrlByMediaId: new Map()
    });
    expect(noAlt.items[0]!.status).toBe("missing");
    expect(noAlt.unexpectedMediaIds).toEqual([OUT_1_ID]);

    // 2. Exact-marker video output WITH a compatible markerless image alternative -> video quarantined, image matched!
    const withAlt = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "img-1", prompt: "Neon lighthouse on cliff" }],
      itemMarkers: ["[V#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([
        [OUT_1_ID, makeTypedMuc(OUT_1_ID, "video", "[V#1/1] Neon lighthouse on cliff")],
        [OUT_2_ID, makeTypedMuc(OUT_2_ID, "image", "Neon lighthouse on cliff")]
      ]),
      fifeUrlByMediaId: new Map()
    });
    expect(withAlt.items[0]!.mediaId).toBe(OUT_2_ID);
    expect(withAlt.items[0]!.matchConfidence).toBe("prompt-similarity");
    expect(withAlt.unexpectedMediaIds).toEqual([OUT_1_ID]);
  });

  // F30: unnamed items preserve distinct original item-N IDs on leading and middle cancellations in normal results and observation errors
  it("preserves original default itemId indices across leading and middle cancellations for normal results and observation errors (F30)", async () => {
    // 1. Leading cancellation on unnamed items (normal result) -> [item-1 (failed, null), item-2 (succeeded, OUT_1_ID)]
    const leadAbort = new AbortController();
    leadAbort.abort(new Error("lead cancelled"));
    const tab1 = createMockTab();
    const client1 = new FlowAgentClient({ tab: tab1, pollIntervalMs: 5 });
    const res1 = await client1.runBatch({
      mediaType: "image",
      items: [{ prompt: "First unnamed", signal: leadAbort.signal }, { prompt: "Second unnamed" }],
      download: false,
      strict: false
    });
    expect(res1.items.map((i) => i.itemId)).toEqual(["item-1", "item-2"]);
    expect(res1.items[0]).toMatchObject({ itemIndex: 0, itemId: "item-1", status: "failed", mediaId: null });
    expect(res1.items[1]).toMatchObject({ itemIndex: 1, itemId: "item-2", status: "succeeded", mediaId: OUT_1_ID });

    // 2. Middle cancellation on unnamed items + observation drift error -> partialItems preserve [item-1, item-2 (null), item-3]
    const midAbort = new AbortController();
    midAbort.abort(new Error("middle cancelled"));
    let markers: string[] = [];
    const tab2 = createMockTab();
    const origEval2 = tab2.evaluate;
    tab2.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
        markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval2(expr);
      }
      if (expr.includes("nt:flow-agent:read-observer") && tab2.state.submitClicks >= 1 && markers.length >= 2) {
        const m = /r\.seq > (\d+)/.exec(expr);
        const since = m ? Number(m[1]) : 0;
        const validFrame = makeStreamFrame(
          [
            makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} First unnamed` }),
            makeMucPuc({ mediaId: OUT_3_ID, statusCode: 3, prompt: `${markers[1]!} Third unnamed` })
          ],
          true
        );
        const badFrameJson = JSON.stringify([[999, ["unrecognized-envelope"]]]);
        const badFrame = `${badFrameJson.length}\n${badFrameJson}\n`;
        return {
          installed: true,
          buildLabel: "b1",
          records:
            since < 100
              ? [
                  {
                    seq: 100,
                    kind: "stream",
                    streamId: 1,
                    url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                    status: 200,
                    body: validFrame + badFrame,
                    ts: Date.now()
                  }
                ]
              : [],
          activeStreams: 0
        };
      }
      return origEval2(expr);
    });
    const client2 = new FlowAgentClient({ tab: tab2, pollIntervalMs: 5 });
    try {
      await client2.runBatch({
        mediaType: "image",
        items: [
          { prompt: "First unnamed" },
          { prompt: "Middle cancelled", signal: midAbort.signal },
          { prompt: "Third unnamed" }
        ],
        download: false,
        strict: false
      });
      expect.unreachable("expected FLOW_STREAM_CHANGED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("FLOW_STREAM_CHANGED");
      expect(fe.diagnostics.partialItems?.map((i) => i.itemId)).toEqual(["item-1", "item-2", "item-3"]);
      expect(fe.diagnostics.partialItems![0]).toMatchObject({ itemIndex: 0, itemId: "item-1", mediaId: OUT_1_ID });
      expect(fe.diagnostics.partialItems![1]).toMatchObject({ itemIndex: 1, itemId: "item-2", mediaId: null });
      expect(fe.diagnostics.partialItems![2]).toMatchObject({ itemIndex: 2, itemId: "item-3", mediaId: OUT_3_ID });
    }
  });

  // F27 (Round 6): project switch + missing editor/submit selectors throws PRECONDITION_FAILED (never FLOW_DOM_CHANGED), 0 callbacks, 0 clicks
  it("prioritizes expectedProjectId mismatch over missing composer selectors in probeContract and submitComposedPrompt (F27)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999999";
    const missingSelectors = {
      composerRoot: false,
      editor: false,
      addButton: false,
      settingsButton: false,
      submitOrStopButton: false
    };

    // Direct evaluateContractProbe check: wrong project + missing selectors -> PRECONDITION_FAILED!
    try {
      evaluateContractProbe(
        healthyProbe({
          pathname: `/project/${otherProjectId}`,
          href: `https://flow.google.com/project/${otherProjectId}`,
          selectors: missingSelectors
        }),
        { expectedProjectId: PROJECT_ID, allowOwnedComposer: true }
      );
      expect.unreachable("expected PRECONDITION_FAILED");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("PRECONDITION_FAILED");
      expect(fe.drift).toBe(false);
    }

    // End-to-end prepareAndSubmitBatch: tab switches to otherProjectId with missing selectors right before submit probe -> 0 callbacks, 0 clicks!
    const tab = createMockTab();
    let probeCalls = 0;
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:probe")) {
        probeCalls += 1;
        if (probeCalls >= 3) {
          return healthyProbe({
            pathname: `/project/${otherProjectId}`,
            href: `https://flow.google.com/project/${otherProjectId}`,
            selectors: missingSelectors
          });
        }
      }
      return origEval(expr);
    });
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    let submittedFired = false;
    await expect(
      client.prepareAndSubmitBatch({
        mediaType: "image",
        items: [{ prompt: "Project switch + missing selectors" }],
        onSubmitted: () => {
          submittedFired = true;
        }
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", drift: false });
    expect(submittedFired).toBe(false);
    expect(tab.state.submitClicks).toBe(0);
  });

  // F28 (Round 6): aborting shared signal during final active as29s URL lookup rejects with caller's abort reason
  it("propagates shared caller cancellation during final active as29s URL lookup instead of returning a completed turn (F28)", async () => {
    const batchCtrl = new AbortController();
    const cancelReason = new Error("caller aborted during final as29s lookup");
    const tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "Needs RPC URL lookup" })], true),
          ts: Date.now()
        }
      ]
    });
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        batchCtrl.abort(cancelReason);
        throw cancelReason;
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await expect(
      client.runBatch(
        {
          mediaType: "image",
          items: [{ prompt: "Needs RPC URL lookup" }],
          download: false
        },
        batchCtrl.signal
      )
    ).rejects.toBe(cancelReason);
  });

  // F29 (Round 6): reduceMucEvents preserves previous known mediaType across unknown updates and quarantines conflicting known types
  it("preserves prior known mediaType across unknown updates and quarantines conflicting known mediaTypes in reduceMucEvents (F29)", () => {
    const makeEv = (
      mediaId: string,
      statusCode: number,
      status: "pending" | "success",
      mediaTypeCode: number,
      mediaType: "image" | "video" | "unknown",
      prompt: string
    ): FlowMucEvent => ({
      mediaId,
      statusCode,
      status,
      mediaTypeCode,
      mediaType,
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: `wf-${mediaId}`,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt,
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: 10,
      errorMessage: null
    });

    // 1. [video pending, unknown success] retains mediaType="video" -> quarantined in image batch, compatible markerless image wins!
    const reduced1 = reduceMucEvents([
      makeEv(OUT_1_ID, 2, "pending", 2, "video", "[T#1/1] Neon lighthouse on cliff"),
      makeEv(OUT_1_ID, 3, "success", 0, "unknown", "[T#1/1] Neon lighthouse on cliff"),
      makeEv(OUT_2_ID, 3, "success", 1, "image", "Neon lighthouse on cliff")
    ]);
    expect(reduced1.get(OUT_1_ID)?.mediaType).toBe("video");
    const corr1 = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "img-1", prompt: "Neon lighthouse on cliff" }],
      itemMarkers: ["[T#1/1]"],
      uploadedRefs: [],
      mucByMediaId: reduced1,
      fifeUrlByMediaId: new Map()
    });
    expect(corr1.items[0]!.mediaId).toBe(OUT_2_ID);
    expect(corr1.items[0]!.matchConfidence).toBe("prompt-similarity");
    expect(corr1.unexpectedMediaIds).toEqual([OUT_1_ID]);

    // 2. [video pending, image success] for same mediaId -> mediaTypeConflict=true -> quarantined even in image batch!
    const reduced2 = reduceMucEvents([
      makeEv(OUT_1_ID, 2, "pending", 2, "video", "[T#1/1] Neon lighthouse on cliff"),
      makeEv(OUT_1_ID, 3, "success", 1, "image", "[T#1/1] Neon lighthouse on cliff")
    ]);
    expect(reduced2.get(OUT_1_ID)?.mediaTypeConflict).toBe(true);
    const corr2 = correlateBatchResponses({
      mediaType: "image",
      items: [{ id: "img-1", prompt: "Neon lighthouse on cliff" }],
      itemMarkers: ["[T#1/1]"],
      uploadedRefs: [],
      mucByMediaId: reduced2,
      fifeUrlByMediaId: new Map()
    });
    expect(corr2.items[0]!.status).toBe("missing");
    expect(corr2.unexpectedMediaIds).toEqual([OUT_1_ID]);
  });

  // F31: observer loss (installed: false after reload) during main poll OR settlement preserves accumulated Muc partialItems
  it("preserves accumulated partialItems and original error code when observer is lost during polling or settlement (F31)", async () => {
    // 1. Observer lost during MAIN polling after a successful Muc for item 1 -> POSTCONDITION_FAILED (phase="observer") with partialItems!
    let markers1: string[] = [];
    let obsReads1 = 0;
    const pollLossTab = createMockTab();
    const origEval1 = pollLossTab.evaluate;
    pollLossTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
        markers1 = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval1(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        obsReads1 += 1;
        // 1=beforeObs, 2=start-check, 3=main poll 1 (item 1 succeeds, done=false), 4=main poll 2 (page reloaded -> installed:false!)
        if (obsReads1 === 3) {
          return {
            installed: true,
            buildLabel: "b1",
            records: [
              {
                seq: 10,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers1[0]!} Shot 1` })], false),
                ts: Date.now()
              }
            ],
            activeStreams: 0
          };
        }
        if (obsReads1 >= 4) {
          return { installed: false, buildLabel: null, records: [], activeStreams: 0 };
        }
        return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
      }
      return origEval1(expr);
    });
    const client1 = new FlowAgentClient({ tab: pollLossTab, pollIntervalMs: 5 });
    try {
      await client1.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        download: false
      });
      expect.unreachable("expected observer loss error");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("POSTCONDITION_FAILED");
      expect(fe.phase).toBe("observer");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }

    // 2. Observer lost during SETTLEMENT after item 1 completes with done=true (missing URL/item 2 triggers settle) -> partialItems preserved!
    let markers2: string[] = [];
    let obsReads2 = 0;
    const settleLossTab = createMockTab();
    const origEval2 = settleLossTab.evaluate;
    settleLossTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
        markers2 = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval2(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        obsReads2 += 1;
        // 1=beforeObs, 2=start-check, 3=main poll 1 (done=true, item 1 only -> enters settle), 4=settle read (installed:false!)
        if (obsReads2 === 3) {
          return {
            installed: true,
            buildLabel: "b1",
            records: [
              {
                seq: 10,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers2[0]!} Shot 1` })], true),
                ts: Date.now()
              }
            ],
            activeStreams: 0
          };
        }
        if (obsReads2 >= 4) {
          return { installed: false, buildLabel: null, records: [], activeStreams: 0 };
        }
        return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
      }
      return origEval2(expr);
    });
    const client2 = new FlowAgentClient({ tab: settleLossTab, pollIntervalMs: 5 });
    try {
      await client2.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        download: false
      });
      expect.unreachable("expected observer loss error during settlement");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("POSTCONDITION_FAILED");
      expect(fe.phase).toBe("observer");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F32: fetch (with readable stream body) and XHR stream HTTP 503 emit http_error (not stream) -> FLOW_AGENT_STREAM_ERROR
  it("classifies HTTP 503 stream responses as http_error in both fetch and XHR observers and reports FLOW_AGENT_STREAM_ERROR (F32)", async () => {
    const streamUrl = `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`;

    for (const transport of ["fetch", "xhr"] as const) {
      const dom = new JSDOM("<!doctype html><html><body></body></html>", {
        url: `https://flow.google.com/project/${PROJECT_ID}`,
        runScripts: "outside-only"
      });
      const win = dom.window as unknown as Window & typeof globalThis & {
        __ntFlowAgentObserver?: { records: { kind: string; status: number; body: string }[]; activeStreams: number };
      };

      if (transport === "fetch") {
        // Real readable-stream body on a 503 Response (the exact path that previously misclassified as "stream"!).
        const bodyBytes = new TextEncoder().encode("Service Unavailable");
        win.fetch = vi.fn(async () => ({
          status: 503,
          clone: () => ({
            body: {
              getReader: () => {
                let done = false;
                return {
                  read: async () => {
                    if (done) return { value: undefined, done: true };
                    done = true;
                    return { value: bodyBytes, done: false };
                  },
                  releaseLock: () => {}
                };
              }
            },
            text: async () => "Service Unavailable"
          })
        })) as unknown as typeof fetch;
      } else {
        win.XMLHttpRequest.prototype.open = function () {};
        win.XMLHttpRequest.prototype.send = function () {
          Object.defineProperty(this, "status", { configurable: true, value: 503 });
          Object.defineProperty(this, "responseText", { configurable: true, value: "Service Unavailable" });
          // Fire progress first, then loadend — progress MUST NOT emit a "stream" record for status 503!
          this.dispatchEvent(new win.Event("progress"));
          this.dispatchEvent(new win.Event("loadend"));
        };
      }

      const baseMock = createMockTab();
      const origBaseEval = baseMock.evaluate;
      const tab: ExtensionTab = {
        evaluate: vi.fn(async (expr: string) => {
          if (
            expr.includes("nt:flow-agent:install-observer") ||
            expr.includes("nt:flow-agent:read-observer") ||
            expr.includes("nt:flow-agent:release-observer")
          ) {
            return win.eval(expr);
          }
          if (expr.includes("nt:flow-agent:start-check")) {
            return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
          }
          return origBaseEval(expr);
        }),
        clickAt: vi.fn(async (x: number, y: number) => {
          if (x === 1071 && y === 840) {
            if (transport === "fetch") {
              await win.fetch(streamUrl);
              await new Promise((r) => setTimeout(r, 15));
            } else {
              const xhr = new win.XMLHttpRequest();
              xhr.open("POST", streamUrl);
              xhr.send("");
            }
          } else {
            await baseMock.clickAt?.(x, y);
          }
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await client.runBatch({
          mediaType: "image",
          items: [{ prompt: "HTTP 503 stream test" }],
          download: false
        });
        expect.unreachable(`expected FLOW_AGENT_STREAM_ERROR for ${transport} 503`);
      } catch (err) {
        const fe = err as FlowAgentError;
        expect(fe.code).toBe("FLOW_AGENT_STREAM_ERROR");
        expect(fe.phase).toBe("observe");
        expect(fe.message).toContain("HTTP 503");
        expect(fe.diagnostics.submitted).toBe(true);
      }
      dom.window.close();
    }
  });

  // F31 (Round 7): complete successful Muc + partial buffered frame + observer loss preserves POSTCONDITION_FAILED/observer + partialItems
  it("preserves POSTCONDITION_FAILED (phase=observer) and partialItems when observer loss interrupts a partial buffered frame (F31)", async () => {
    let markers: string[] = [];
    let obsReads = 0;
    const tab = createMockTab();
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:compose-batch")) {
        const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
        const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
        markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        return origEval(expr);
      }
      if (expr.includes("nt:flow-agent:start-check")) {
        return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
      }
      if (expr.includes("nt:flow-agent:read-observer")) {
        obsReads += 1;
        if (obsReads === 3) {
          const validFrame = makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} Shot 1` })],
            false
          );
          const partialSecondFrame = makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_2_ID, statusCode: 2, prompt: `${markers[1]!} Shot 2` })],
            false
          ).slice(0, 25);
          return {
            installed: true,
            buildLabel: "b1",
            records: [
              {
                seq: 10,
                kind: "stream",
                streamId: 1,
                url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
                status: 200,
                body: validFrame + partialSecondFrame,
                ts: Date.now()
              }
            ],
            activeStreams: 1
          };
        }
        if (obsReads >= 4) {
          // Tab reloaded mid-frame -> observer lost!
          return { installed: false, buildLabel: null, records: [], activeStreams: 0 };
        }
        return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    try {
      await client.runBatch({
        mediaType: "image",
        items: [{ prompt: "Shot 1" }, { prompt: "Shot 2" }],
        download: false
      });
      expect.unreachable("expected observer loss error");
    } catch (err) {
      const fe = err as FlowAgentError;
      expect(fe.code).toBe("POSTCONDITION_FAILED");
      expect(fe.phase).toBe("observer");
      expect(fe.diagnostics.submitted).toBe(true);
      expect(fe.diagnostics.partialItems?.[0]?.mediaId).toBe(OUT_1_ID);
    }
  });

  // F32 (Round 7): fast fetch/XHR 503 with isStreaming=false and activeStreams=0 transitions into observeSubmittedStream -> FLOW_AGENT_STREAM_ERROR
  it("recognizes fast stream HTTP 503 during submit start-check when isStreaming is false and activeStreams is 0 (F32)", async () => {
    const streamUrl = `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`;

    for (const transport of ["fetch", "xhr"] as const) {
      const dom = new JSDOM("<!doctype html><html><body></body></html>", {
        url: `https://flow.google.com/project/${PROJECT_ID}`,
        runScripts: "outside-only"
      });
      const win = dom.window as unknown as Window & typeof globalThis;

      if (transport === "fetch") {
        const bodyBytes = new TextEncoder().encode("Service Unavailable");
        win.fetch = vi.fn(async () => ({
          status: 503,
          clone: () => ({
            body: {
              getReader: () => {
                let done = false;
                return {
                  read: async () => {
                    if (done) return { value: undefined, done: true };
                    done = true;
                    return { value: bodyBytes, done: false };
                  },
                  releaseLock: () => {}
                };
              }
            },
            text: async () => "Service Unavailable"
          })
        })) as unknown as typeof fetch;
      } else {
        win.XMLHttpRequest.prototype.open = function () {};
        win.XMLHttpRequest.prototype.send = function () {
          Object.defineProperty(this, "status", { configurable: true, value: 503 });
          Object.defineProperty(this, "responseText", { configurable: true, value: "Service Unavailable" });
          this.dispatchEvent(new win.Event("progress"));
          this.dispatchEvent(new win.Event("loadend"));
        };
      }

      const baseMock = createMockTab();
      const origBaseEval = baseMock.evaluate;
      const tab: ExtensionTab = {
        evaluate: vi.fn(async (expr: string) => {
          if (
            expr.includes("nt:flow-agent:install-observer") ||
            expr.includes("nt:flow-agent:read-observer") ||
            expr.includes("nt:flow-agent:release-observer")
          ) {
            return win.eval(expr);
          }
          // Fast 503 finished before UI ever entered streaming mode (isStreaming: false, activeStreams: 0)!
          if (expr.includes("nt:flow-agent:start-check")) {
            return { isStreaming: false, captchaVisible: false, blockingDialog: null, snackbar: null };
          }
          return origBaseEval(expr);
        }),
        clickAt: vi.fn(async (x: number, y: number) => {
          if (x === 1071 && y === 840) {
            if (transport === "fetch") {
              await win.fetch(streamUrl);
              await new Promise((r) => setTimeout(r, 15));
            } else {
              const xhr = new win.XMLHttpRequest();
              xhr.open("POST", streamUrl);
              xhr.send("");
            }
          } else {
            await baseMock.clickAt?.(x, y);
          }
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5, submitStartTimeoutMs: 500 });
      try {
        await client.runBatch({
          mediaType: "image",
          items: [{ prompt: "Fast 503 test" }],
          download: false
        });
        expect.unreachable(`expected FLOW_AGENT_STREAM_ERROR for fast ${transport} 503`);
      } catch (err) {
        const fe = err as FlowAgentError;
        expect(fe.code).toBe("FLOW_AGENT_STREAM_ERROR");
        expect(fe.phase).toBe("observe");
        expect(fe.message).toContain("HTTP 503");
        expect(fe.diagnostics.submitted).toBe(true);
      }
      dom.window.close();
    }
  });

  // F33: reusing a single XHR instance for a stream followed by an unrelated request produces exact records, stream IDs, and activeStreams === 0
  it("scopes XHR observer listeners per send so reusing an XHR for an unrelated request emits no stale records (F33)", async () => {
    const streamUrl = `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`;
    const unrelatedUrl = "https://flow.google.com/api/unrelated-telemetry";
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: `https://flow.google.com/project/${PROJECT_ID}`,
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & typeof globalThis & {
      __ntFlowAgentObserver?: {
        records: { kind: string; streamId?: number; url: string; body: string }[];
        activeStreams: number;
      };
    };

    const responsesByUrl = new Map<string, { status: number; body: string }>([
      [streamUrl, { status: 200, body: makeStreamFrame([], true) }],
      [unrelatedUrl, { status: 200, body: '{"ok":true}' }]
    ]);
    win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
      (this as unknown as { __testUrl: string }).__testUrl = url;
    };
    win.XMLHttpRequest.prototype.send = function () {
      const targetUrl = (this as unknown as { __testUrl: string }).__testUrl;
      const resp = responsesByUrl.get(targetUrl) ?? { status: 200, body: "" };
      Object.defineProperty(this, "status", { configurable: true, value: resp.status });
      Object.defineProperty(this, "responseText", { configurable: true, value: resp.body });
      this.dispatchEvent(new win.Event("progress"));
      this.dispatchEvent(new win.Event("loadend"));
    };

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab });
    await client.installObserver();

    // Reuse ONE XHR instance: first for Flow stream, then for an unrelated URL.
    const xhr = new win.XMLHttpRequest();
    xhr.open("POST", streamUrl);
    xhr.send("req-1");
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(2);
    expect(win.__ntFlowAgentObserver!.records[0]).toMatchObject({ kind: "stream", streamId: 1, url: streamUrl });
    expect(win.__ntFlowAgentObserver!.records[1]).toMatchObject({ kind: "stream_end", streamId: 1, url: streamUrl });

    xhr.open("POST", unrelatedUrl);
    xhr.send("req-2");
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    // Unrelated reuse MUST NOT emit any stale stream/stream_end records!
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(2);

    await client.releaseObserver();
    dom.window.close();
  });

  // L1: live Flow ingredient chips with opaque /asb/<token>=s512-rw img.src (no data-media-id) pass upload + compose multiset verification and still reject swapped/unreadable chips
  it("verifies live opaque FIFE ingredient chip URLs without data-media-id across upload and compose while rejecting swapped or unreadable chips (L1)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar"></div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });
    class FakeDTL1 {
      private map = new Map<string, string>();
      readonly items = { add: () => {} };
      setData(k: string, v: string) {
        this.map.set(k, v);
      }
      getData(k: string) {
        return this.map.get(k) ?? "";
      }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDTL1;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDTL1;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDTL1 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDTL1();
      }
    };

    const bar = doc.querySelector(".ingredient-bar")!;
    const pm = doc.querySelector(".ProseMirror")!;
    pm.addEventListener("paste", (ev: Event) => {
      const ce = ev as Event & { clipboardData?: FakeDTL1 };
      const html = ce.clipboardData?.getData("text/html");
      if (html) {
        pm.innerHTML = html;
        for (const chip of pm.querySelectorAll("span.mention-chip")) {
          chip.setAttribute("contenteditable", "false");
        }
      }
    });

    let seq = 0;
    let pasteNum = 0;
    const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
    const tokens = ["OPAQUE_TOKEN_ALPHA_1", "OPAQUE_TOKEN_BETA_2"];
    const refIds = [REF_1_ID, REF_2_ID];

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:unstage-ref")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
          const idx = pasteNum;
          pasteNum += 1;
          // Live DOM shape: NO data-media-id anywhere, opaque FIFE /asb/<token>=s512-rw URL on img!
          const chip = doc.createElement("flow-ingredient-chip");
          chip.className = "reference-ingredient-chip";
          chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://flow.google.com/asb/${tokens[idx]!}=s512-rw"></button></flow-image-ingredient-chip>`;
          bar.appendChild(chip);

          seq += 1;
          obsRecords.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(refIds[idx]!, safeFileName),
            ts: Date.now()
          });
          return true;
        }
        return win.eval(expr);
      },
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const uploaded = await client.attachReferences(
      [
        { key: "r1", label: "Hero", filename: "hero.png", bytes: PNG_BYTES },
        { key: "r2", label: "Scene", filename: "scene.png", bytes: new Uint8Array([...PNG_BYTES, 1]) }
      ],
      undefined,
      { expectedProjectId: PROJECT_ID }
    );
    expect(uploaded).toHaveLength(2);
    expect(uploaded[0]!.mediaId).toBe(REF_1_ID);
    expect(uploaded[0]!.chipIdentity).toBe("https://flow.google.com/asb/OPAQUE_TOKEN_ALPHA_1");
    expect(uploaded[1]!.mediaId).toBe(REF_2_ID);
    expect(uploaded[1]!.chipIdentity).toBe("https://flow.google.com/asb/OPAQUE_TOKEN_BETA_2");

    // composeBatchPrompt accepts the matching recorded opaque chip identities!
    const composed = await client.composeBatchPrompt(
      "image",
      [{ prompt: "Hero in scene", referenceKeys: ["r1", "r2"] }],
      uploaded
    );
    expect(composed.ownershipFingerprint).toBeDefined();

    // Swapping chip 2's img.src to a foreign opaque FIFE URL before compose MUST be rejected!
    pm.innerHTML = "";
    const imgs = doc.querySelectorAll("flow-ingredient-chip img");
    imgs[1]!.setAttribute("src", "https://flow.google.com/asb/FOREIGN_UNRELATED_TOKEN=s512-rw");
    await expect(
      client.composeBatchPrompt("image", [{ prompt: "Hero in scene", referenceKeys: ["r1", "r2"] }], uploaded)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });

    // Unreadable blob: src on chip 2 MUST also be rejected!
    imgs[1]!.setAttribute("src", "blob:https://flow.google.com/temp-123");
    await expect(
      client.composeBatchPrompt("image", [{ prompt: "Hero in scene", referenceKeys: ["r1", "r2"] }], uploaded)
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });

    dom.window.close();
  });

  // L2: trustedClickCoords detects undelivered CDP clickAt on hidden tab, calls bringToFront, retries, and falls back to DOM .click()
  it("retries via bringToFront and falls back to DOM click when clickAt drops on a hidden tab (L2)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <button type="button" class="agent-settings-button">Settings</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });
    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    let btnClicks = 0;
    settingsBtn.addEventListener("click", () => {
      btnClicks += 1;
    });

    let bringToFrontCalls = 0;
    let clickAtCalls = 0;
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:read-popover")) {
          // Only reports opened after the settings button ACTUALLY received a click!
          return {
            opened: btnClicks > 0,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        return win.eval(expr);
      },
      bringToFront: vi.fn(async () => {
        bringToFrontCalls += 1;
      }),
      clickAt: vi.fn(async () => {
        clickAtCalls += 1;
        // Simulate Chrome dropping ALL CDP mouse events on a hidden/occluded tab!
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await client.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never" });

    // Attempt 1 dropped -> bringToFront called -> Attempt 2 dropped -> DOM .click() fallback opened popover!
    expect(bringToFrontCalls).toBeGreaterThanOrEqual(1);
    expect(clickAtCalls).toBeGreaterThanOrEqual(2);
    expect(btnClicks).toBeGreaterThanOrEqual(2); // opened + closed popover cleanly via fallback click
    dom.window.close();
  });

  // F33, F34, F35: XHR observer handles reentrant reuse inside onload, synchronous origSend throws, and non-text responseType
  it("handles reentrant XHR reuse inside onload, synchronous origSend throws, and non-text responseType in observer (F33, F34, F35)", async () => {
    const streamUrl = `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`;
    const unrelatedUrl = "https://flow.google.com/api/other";
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: `https://flow.google.com/project/${PROJECT_ID}`,
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & typeof globalThis & {
      __ntFlowAgentObserver?: {
        records: { kind: string; status: number; streamId?: number; url: string; body: string }[];
        activeStreams: number;
      };
    };

    let syncThrowNext = false;
    win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
      (this as unknown as { __u: string }).__u = url;
    };
    win.XMLHttpRequest.prototype.send = function () {
      if (syncThrowNext) {
        syncThrowNext = false;
        throw new Error("Simulated synchronous XHR send failure");
      }
      const u = (this as unknown as { __u: string }).__u;
      if (u === streamUrl) {
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(this, "status", { configurable: true, value: 200 });
        Object.defineProperty(this, "responseText", { configurable: true, value: makeStreamFrame([], true) });
        this.dispatchEvent(new win.Event("load"));
        this.dispatchEvent(new win.Event("loadend"));
      } else {
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(this, "status", { configurable: true, value: 200 });
        Object.defineProperty(this, "responseText", { configurable: true, value: "unrelated" });
        this.dispatchEvent(new win.Event("loadend"));
      }
    };

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab });
    await client.installObserver();

    // 1. F33: Reentrant reuse inside `load` (BEFORE `loadend`) flushes stream #1 and emits 0 records for unrelated #2!
    const xhr1 = new win.XMLHttpRequest();
    xhr1.addEventListener("load", () => {
      xhr1.open("POST", unrelatedUrl);
      xhr1.send("second");
    }, { once: true });
    xhr1.open("POST", streamUrl);
    xhr1.send("first");
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(2);
    expect(win.__ntFlowAgentObserver!.records[0]).toMatchObject({ kind: "stream", streamId: 1 });
    expect(win.__ntFlowAgentObserver!.records[1]).toMatchObject({ kind: "stream_end", streamId: 1 });

    // 2. F34: Synchronous origSend throw decrements activeStreams back to 0 cleanly!
    syncThrowNext = true;
    const xhr2 = new win.XMLHttpRequest();
    xhr2.open("POST", streamUrl);
    expect(() => xhr2.send("boom")).toThrow(/Simulated synchronous XHR send failure/);
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);

    // 3. F35: Non-text responseType ("arraybuffer") throwing InvalidStateError on responseText still records HTTP 503 http_error + stream_end!
    await client.releaseObserver();
    win.XMLHttpRequest.prototype.send = function () {
      Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
      Object.defineProperty(this, "status", { configurable: true, value: 503 });
      this.dispatchEvent(new win.Event("progress"));
      this.dispatchEvent(new win.Event("loadend"));
    };
    await client.installObserver();
    const xhr3 = new win.XMLHttpRequest();
    Object.defineProperty(xhr3, "responseType", { configurable: true, value: "arraybuffer" });
    Object.defineProperty(xhr3, "responseText", {
      configurable: true,
      get() {
        throw new Error("InvalidStateError: responseText unavailable for arraybuffer");
      }
    });
    xhr3.open("POST", streamUrl);
    xhr3.send("binary-503");
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(2);
    expect(win.__ntFlowAgentObserver!.records[0]).toMatchObject({ kind: "http_error", status: 503 });
    expect(win.__ntFlowAgentObserver!.records[1]).toMatchObject({ kind: "stream_end", status: 503 });

    await client.releaseObserver();
    dom.window.close();
  });

  // F36: blocking modal after first dropped click, covered submit button without clickAt, and initially delivered click -> exactly 1 activation
  it("refuses synthetic click fallback when a modal or overlay obstructs the target and activates once when initial clickAt succeeds (F36)", async () => {
    const setupDom = () => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="agent-settings-button">Settings</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
      });
      return { dom, win, doc };
    };

    // 1. Modal covering target appears AFTER first dropped clickAt (during bringToFront) -> FLOW_CHALLENGE_DETECTED, 0 synthetic clicks!
    {
      const { dom, win, doc } = setupDom();
      const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
      let topElement: Element = settingsBtn;
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        topElement;
      let btnClicks = 0;
      settingsBtn.addEventListener("click", () => {
        btnClicks += 1;
      });
      let clickAtCalls = 0;
      let bringToFrontCalls = 0;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:close-add-menu")) return false;
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          clickAtCalls += 1;
          // Drop first CDP click on hidden tab.
        }),
        bringToFront: vi.fn(async () => {
          bringToFrontCalls += 1;
          // Unexpected modal pops up covering the button during bringToFront!
          const modal = doc.createElement("div");
          modal.setAttribute("role", "dialog");
          modal.textContent = "Confirm credit spend";
          doc.body.appendChild(modal);
          topElement = modal;
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never" })
      ).rejects.toMatchObject({ code: "FLOW_CHALLENGE_DETECTED", phase: "settings" });
      expect(bringToFrontCalls).toBe(1);
      expect(clickAtCalls).toBe(1);
      expect(btnClicks).toBe(0);
      dom.window.close();
    }

    // 2. Covered submit button on a tab WITHOUT clickAt -> refused with 0 synthetic clicks!
    {
      const { dom, win, doc } = setupDom();
      const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      const overlay = doc.createElement("div");
      overlay.className = "unexpected-opaque-backdrop";
      doc.body.appendChild(overlay);
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        overlay;
      let submitClicks = 0;
      submitBtn.addEventListener("click", () => {
        submitClicks += 1;
      });

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          return win.eval(expr);
        },
        // Intentionally NO clickAt method on this tab.
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.submitAndObserve({
          mediaType: "image",
          projectId: PROJECT_ID,
          items: [{ prompt: "Covered button test" }],
          uploadedRefs: [],
          composed: {
            batchTag: "COV",
            html: "<p>Covered</p>",
            plainText: "Covered",
            itemMarkers: ["[COV#1/1]"],
            expectedMentions: []
          }
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
      expect(submitClicks).toBe(0);
      dom.window.close();
    }

    // 3. Initially delivered clickAt produces EXACTLY 1 activation, 0 bringToFront, 0 synthetic fallback!
    {
      const { dom, win, doc } = setupDom();
      const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        settingsBtn;
      let btnClicks = 0;
      settingsBtn.addEventListener("click", () => {
        btnClicks += 1;
      });
      let bringToFrontCalls = 0;
      let clickAtCalls = 0;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:close-add-menu")) return false;
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:read-popover")) {
            return {
              opened: btnClicks > 0,
              confirmButtons: [
                { label: "Always info", checked: false, x: 746, y: 448 },
                { label: "Never info", checked: true, x: 940, y: 448 }
              ],
              defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
              modeOptions: []
            };
          }
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          clickAtCalls += 1;
          // Simulate genuine CDP delivery on attempt 1!
          settingsBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }),
        bringToFront: vi.fn(async () => {
          bringToFrontCalls += 1;
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await client.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never" });
      // Opened popover (1 click) + closed popover (1 click) = 2 clickAt calls, 2 activations, 0 bringToFront!
      expect(bringToFrontCalls).toBe(0);
      expect(clickAtCalls).toBe(2);
      expect(btnClicks).toBe(2);
      dom.window.close();
    }
  });

  // F37: foreground retry revalidates active-item membership, composer ownership, and project ID during bringToFront
  it("revalidates item cancellation, composer ownership, and project ID during bringToFront retry (F37)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999998";

    const createSubmitDomHarness = (opts: {
      onBringToFront: (doc: Document, win: Window & typeof globalThis) => void;
      deliverOnAttempt?: (attempt: number) => boolean;
    }) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="agent-settings-button">Settings</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
      });
      class FakeDT37 {
        private map = new Map<string, string>();
        setData(k: string, v: string) {
          this.map.set(k, v);
        }
        getData(k: string) {
          return this.map.get(k) ?? "";
        }
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT37;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT37;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT37 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT37();
        }
      };

      const pm = doc.querySelector(".ProseMirror") as HTMLDivElement;
      const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
      (doc as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (cmd: string) => {
        if (cmd === "delete") {
          pm.innerHTML = "";
        }
        return true;
      };
      Object.defineProperty(settingsBtn, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 980, y: 100, width: 40, height: 40, top: 100, left: 980, right: 1020, bottom: 140 })
      });
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (
        x: number
      ) => (x === 1000 ? settingsBtn : submitBtn);

      const pastedPlainTexts: string[] = [];
      let lastMarkers: string[] = [];
      pm.addEventListener("paste", (ev: Event) => {
        const ce = ev as Event & { clipboardData?: FakeDT37 };
        const html = ce.clipboardData?.getData("text/html") ?? "";
        const plain = ce.clipboardData?.getData("text/plain") ?? "";
        pastedPlainTexts.push(plain);
        lastMarkers = [...new Set(plain.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
        pm.innerHTML = html;
      });

      let seq = 0;
      let streaming = false;
      const obsRecords: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
      const submittedSnapshots: string[] = [];
      submitBtn.addEventListener("click", () => {
        submittedSnapshots.push((pm.textContent ?? "").trim());
        streaming = true;
        seq += 1;
        obsRecords.push({
          seq,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({
                mediaId: OUT_1_ID,
                statusCode: 3,
                prompt: `${lastMarkers[0] ?? "[M#1/1]"} Kept shot`
              })
            ],
            true
          ),
          ts: Date.now()
        });
      });

      let submitClickAtCalls = 0;
      let bringToFrontCalls = 0;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return {
              installed: true,
              buildLabel: "b1",
              records: obsRecords.filter((r) => r.seq > since),
              activeStreams: 0
            };
          }
          if (expr.includes("nt:flow-agent:probe")) {
            return healthyProbe({
              pathname: win.location.pathname,
              href: win.location.href,
              composerText: (pm.textContent ?? "").trim()
            });
          }
          if (expr.includes("nt:flow-agent:close-add-menu")) return false;
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 120, expanded: true };
          if (expr.includes("nt:flow-agent:read-popover")) {
            return {
              opened: true,
              confirmButtons: [
                { label: "Always info", checked: false, x: 746, y: 448 },
                { label: "Never info", checked: true, x: 940, y: 448 }
              ],
              defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
              modeOptions: []
            };
          }
          if (expr.includes("nt:flow-agent:start-check")) {
            return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
          }
          if (expr.includes("nt:flow-agent:poll-dom")) {
            return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
          }
          return win.eval(expr);
        },
        clickAt: vi.fn(async (x: number) => {
          if (x === 1000) {
            settingsBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
            return;
          }
          submitClickAtCalls += 1;
          if (opts.deliverOnAttempt?.(submitClickAtCalls)) {
            submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
          }
        }),
        bringToFront: vi.fn(async () => {
          bringToFrontCalls += 1;
          opts.onBringToFront(doc, win);
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      return {
        dom,
        tab,
        pastedPlainTexts,
        submittedSnapshots,
        getStats: () => ({ submitClickAtCalls, bringToFrontCalls })
      };
    };

    // 1. Item 1 cancels during bringToFront after dropped submit click -> recomposes [item2] and delivers 1 click for [item2]!
    {
      const item1Abort = new AbortController();
      const h = createSubmitDomHarness({
        onBringToFront: () => {
          item1Abort.abort(new Error("cancelled during bringToFront"));
        },
        // Attempt 1 (for [item1, item2]) drops; Attempt 2 (for recomposed [item2]) delivers!
        deliverOnAttempt: (attempt) => attempt >= 2
      });
      const client = new FlowAgentClient({ tab: h.tab, pollIntervalMs: 5 });
      const res = await client.runBatch({
        mediaType: "image",
        items: [
          { id: "cancel-during-btf", prompt: "Cancelled shot", signal: item1Abort.signal },
          { id: "kept", prompt: "Kept shot" }
        ],
        download: false,
        strict: false
      });
      expect(h.getStats().bringToFrontCalls).toBe(1);
      expect(h.pastedPlainTexts).toHaveLength(2);
      expect(h.pastedPlainTexts[0]).toContain("Cancelled shot");
      expect(h.pastedPlainTexts[1]).not.toContain("Cancelled shot");
      expect(h.submittedSnapshots).toHaveLength(1);
      expect(h.submittedSnapshots[0]).not.toContain("Cancelled shot");
      expect(h.submittedSnapshots[0]).toContain("Kept shot");
      expect(res.items[0]!.status).toBe("failed");
      expect(res.items[1]!.status).toBe("succeeded");
      h.dom.window.close();
    }

    // 2. User edits composer draft during bringToFront -> PRECONDITION_FAILED, 0 retry clickAt, 0 submit activations!
    {
      const h = createSubmitDomHarness({
        onBringToFront: (doc) => {
          const pm = doc.querySelector(".ProseMirror")!;
          pm.textContent = "User manually edited this draft";
        },
        deliverOnAttempt: () => false
      });
      const client = new FlowAgentClient({ tab: h.tab, pollIntervalMs: 5 });
      await expect(
        client.prepareAndSubmitBatch({
          mediaType: "image",
          items: [{ id: "edit-btf", prompt: "Original prompt" }]
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
      expect(h.getStats().bringToFrontCalls).toBe(1);
      expect(h.getStats().submitClickAtCalls).toBe(1);
      expect(h.submittedSnapshots).toHaveLength(0);
      h.dom.window.close();
    }

    // 3. Tab switches to another project during bringToFront -> PRECONDITION_FAILED, 0 retry clickAt, 0 submit activations!
    {
      const h = createSubmitDomHarness({
        onBringToFront: (_doc, win) => {
          win.history.pushState({}, "", `/project/${otherProjectId}`);
        },
        deliverOnAttempt: () => false
      });
      const client = new FlowAgentClient({ tab: h.tab, pollIntervalMs: 5 });
      await expect(
        client.prepareAndSubmitBatch({
          mediaType: "image",
          items: [{ id: "proj-btf", prompt: "Project switch prompt" }]
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
      expect(h.getStats().bringToFrontCalls).toBe(1);
      expect(h.getStats().submitClickAtCalls).toBe(1);
      expect(h.submittedSnapshots).toHaveLength(0);
      h.dom.window.close();
    }
  });

  // F38: duplicate opaque chip identities across distinct maseQ mediaIds and comparable as29s FIFE URL mismatch are rejected
  it("rejects duplicate opaque chip URLs across distinct maseQ media IDs and comparable as29s FIFE mismatches (F38)", async () => {
    const runUploadDom = async (opts: {
      chipSrcs: string[];
      as29sUrls?: (string | null)[];
    }) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT38 {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT38;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT38;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT38 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT38();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      let pasteNum = 0;
      const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
      const refIds = [REF_1_ID, REF_2_ID];

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const idx = pasteNum;
            pasteNum += 1;
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="${opts.chipSrcs[idx]!}"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            seq += 1;
            obsRecords.push({
              seq,
              kind: "maseQ",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
              status: 200,
              body: makeMaseQBody(refIds[idx]!, safeFileName),
              ts: Date.now()
            });
            const as29sUrl = opts.as29sUrls?.[idx];
            if (as29sUrl) {
              seq += 1;
              obsRecords.push({
                seq,
                kind: "as29s",
                url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
                status: 200,
                body: makeAs29sBody(refIds[idx]!, as29sUrl),
                ts: Date.now()
              });
            }
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        return await client.attachReferences(
          opts.chipSrcs.map((_, i) => ({
            key: `r${i + 1}`,
            label: `Ref ${i + 1}`,
            filename: `ref-${i + 1}.png`,
            bytes: new Uint8Array([...PNG_BYTES, i])
          })),
          undefined,
          { expectedProjectId: PROJECT_ID }
        );
      } finally {
        dom.window.close();
      }
    };

    // 1. Two distinct maseQ uploads (REF_1_ID, REF_2_ID) rendering identical opaque chip URL [X, X] -> POSTCONDITION_FAILED!
    await expect(
      runUploadDom({
        chipSrcs: [
          "https://flow.google.com/asb/DUPLICATE_OPAQUE_TOKEN=s512-rw",
          "https://flow.google.com/asb/DUPLICATE_OPAQUE_TOKEN=w256-h256"
        ]
      })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });

    // 2. Comparable as29s FIFE URL mismatch on same origin -> POSTCONDITION_FAILED!
    await expect(
      runUploadDom({
        chipSrcs: ["https://lh3.googleusercontent.com/asb/WRONG_CHIP_TOKEN=s512-rw"],
        as29sUrls: ["https://lh3.googleusercontent.com/asb/EXPECTED_AS29S_TOKEN=s0"]
      })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });

    // 3. Comparable as29s FIFE URL with matching base token and different FIFE size suffix -> accepted!
    const ok = await runUploadDom({
      chipSrcs: ["https://lh3.googleusercontent.com/asb/MATCHING_AS29S_TOKEN=w256-h256"],
      as29sUrls: ["https://lh3.googleusercontent.com/asb/MATCHING_AS29S_TOKEN=s0"]
    });
    expect(ok).toHaveLength(1);
    expect(ok[0]!.chipIdentity).toBe("https://lh3.googleusercontent.com/asb/MATCHING_AS29S_TOKEN");
  });

  // F41: reject placeholders, unrelated HTTPS origins, and query-dependent URLs while normalizing legitimate FIFE variants
  it("restricts opaque chip extraction to recognized FIFE URL formats and rejects placeholders, foreign origins, and query URLs (F41)", async () => {
    // Direct unit checks on centralized normalizer
    expect(normalizeFlowChipUrl("/placeholder.png")).toBeNull();
    expect(normalizeFlowChipUrl("https://flow.google.com/placeholder.png")).toBeNull();
    expect(normalizeFlowChipUrl("https://lh3.googleusercontent.com/placeholder.png")).toBeNull();
    expect(normalizeFlowChipUrl("https://cdn.example.com/asb/TOKEN_1=s512-rw")).toBeNull();
    expect(normalizeFlowChipUrl("https://lh3.googleusercontent.com/asb/TOKEN_1?v=1")).toBeNull();
    expect(normalizeFlowChipUrl("https://flow.google.com/asb/TOKEN_1?id=2")).toBeNull();
    expect(normalizeFlowChipUrl("https://flow.google.com/asb/TOKEN_1=not_a_fife_param")).toBeNull();
    expect(normalizeFlowChipUrl("https://flow.google.com/asb/TOKEN_1=s512-rw")).toBe(
      "https://flow.google.com/asb/TOKEN_1"
    );
    expect(normalizeFlowChipUrl("https://flow.google.com/asb/TOKEN_1=w256-h256")).toBe(
      "https://flow.google.com/asb/TOKEN_1"
    );
    expect(normalizeFlowChipUrl("https://lh3.googleusercontent.com/asb/TOKEN_2=s0")).toBe(
      "https://lh3.googleusercontent.com/asb/TOKEN_2"
    );
    expect(normalizeFlowChipUrl(`https://flow-content.google/image/${REF_1_ID}?Expires=123&Signature=abc`)).toBe(
      REF_1_ID
    );

    // End-to-end JSDOM compose-batch checks using the injected EXTRACT_FLOW_CHIP_ID_JS
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar">
            <flow-ingredient-chip class="reference-ingredient-chip">
              <flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="/placeholder.png"></button></flow-image-ingredient-chip>
            </flow-ingredient-chip>
          </div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });
    class FakeDT41 {
      private map = new Map<string, string>();
      setData(k: string, v: string) {
        this.map.set(k, v);
      }
      getData(k: string) {
        return this.map.get(k) ?? "";
      }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT41;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT41;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT41 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT41();
      }
    };
    const pm = doc.querySelector(".ProseMirror")!;
    pm.addEventListener("paste", (ev: Event) => {
      const ce = ev as Event & { clipboardData?: FakeDT41 };
      pm.innerHTML = ce.clipboardData?.getData("text/html") ?? "";
      for (const chip of pm.querySelectorAll("span.mention-chip")) {
        chip.setAttribute("contenteditable", "false");
      }
    });
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const img = doc.querySelector("flow-ingredient-chip img")!;

    const badSrcs = [
      "/placeholder.png",
      "https://flow.google.com/placeholder.png",
      "https://cdn.example.com/asb/OPAQUE_TOKEN_1=s512-rw",
      "https://lh3.googleusercontent.com/asb/OPAQUE_TOKEN_1?v=1"
    ];
    for (const badSrc of badSrcs) {
      pm.innerHTML = "";
      img.setAttribute("src", badSrc);
      await expect(
        client.composeBatchPrompt(
          "image",
          [{ prompt: "Reject bad chip", referenceKeys: ["r1"] }],
          [
            {
              key: "r1",
              label: "Ref",
              mediaId: REF_1_ID,
              projectId: PROJECT_ID,
              workflowId: WF_1_ID,
              fileName: "r1.png",
              chipIdentity: "https://flow.google.com/asb/OPAQUE_TOKEN_1"
            }
          ]
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    }

    // Legitimate FIFE size variant (=w256-h256 vs =s512-rw) normalizes identically and succeeds!
    pm.innerHTML = "";
    img.setAttribute("src", "https://flow.google.com/asb/OPAQUE_TOKEN_1=w256-h256");
    const ok = await client.composeBatchPrompt(
      "image",
      [{ prompt: "Accept valid FIFE variant", referenceKeys: ["r1"] }],
      [
        {
          key: "r1",
          label: "Ref",
          mediaId: REF_1_ID,
          projectId: PROJECT_ID,
          workflowId: WF_1_ID,
          fileName: "r1.png",
          chipIdentity: "https://flow.google.com/asb/OPAQUE_TOKEN_1"
        }
      ]
    );
    expect(ok.ownershipFingerprint).toBeDefined();
    dom.window.close();
  });

  // F39: reentrant stream-to-stream and stream-to-RPC XHR reuse inside load ignores stale loadend and preserves async second HTTP 503
  it("preserves async replacement stream and RPC HTTP 503 responses during reentrant XHR reuse inside load (F39)", async () => {
    const streamUrl = `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`;
    const rpcUrl = `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`;
    const dom = new JSDOM("<!doctype html><html><body></body></html>", {
      url: `https://flow.google.com/project/${PROJECT_ID}`,
      runScripts: "outside-only"
    });
    const win = dom.window as unknown as Window & typeof globalThis & {
      __ntFlowAgentObserver?: {
        records: { kind: string; status: number; streamId?: number; url: string; body: string }[];
        activeStreams: number;
      };
    };

    const pendingAsyncCompleters: Array<() => void> = [];
    let sendCount = 0;
    win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
      (this as unknown as { __u: string }).__u = url;
      Object.defineProperty(this, "readyState", { configurable: true, value: 1 });
    };
    win.XMLHttpRequest.prototype.send = function () {
      sendCount += 1;
      const isFirst = sendCount % 2 === 1;
      if (isFirst) {
        // Request #1 completes synchronously: load fires (reopening & sending async #2),
        // then Request #1's trailing loadend fires while Request #2 is STILL pending!
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(this, "status", { configurable: true, value: 200 });
        Object.defineProperty(this, "responseText", { configurable: true, value: makeStreamFrame([], true) });
        this.dispatchEvent(new win.Event("load"));
        this.dispatchEvent(new win.Event("loadend"));
      } else {
        // Request #2 stays pending asynchronously until manually completed with HTTP 503!
        const xhrRef = this;
        pendingAsyncCompleters.push(() => {
          Object.defineProperty(xhrRef, "readyState", { configurable: true, value: 4 });
          Object.defineProperty(xhrRef, "status", { configurable: true, value: 503 });
          Object.defineProperty(xhrRef, "responseText", { configurable: true, value: "Service Unavailable" });
          xhrRef.dispatchEvent(new win.Event("loadend"));
        });
      }
    };

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab });
    await client.installObserver();

    // 1. Stream-to-stream reentrant reuse inside load -> #2 stays activeStreams=1 across #1's stale loadend, then records HTTP 503!
    const xhrStream = new win.XMLHttpRequest();
    xhrStream.addEventListener(
      "load",
      () => {
        xhrStream.open("POST", streamUrl);
        xhrStream.send("second-stream");
      },
      { once: true }
    );
    xhrStream.open("POST", streamUrl);
    xhrStream.send("first-stream");

    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(1);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(2);
    expect(win.__ntFlowAgentObserver!.records[0]).toMatchObject({ kind: "stream", streamId: 1, status: 200 });
    expect(win.__ntFlowAgentObserver!.records[1]).toMatchObject({ kind: "stream_end", streamId: 1, status: 200 });

    // Complete async Request #2 after microtasks have drained -> HTTP 503 preserved & activeStreams returns to 0!
    await Promise.resolve();
    pendingAsyncCompleters.shift()!();
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(4);
    expect(win.__ntFlowAgentObserver!.records[2]).toMatchObject({ kind: "http_error", streamId: 2, status: 503 });
    expect(win.__ntFlowAgentObserver!.records[3]).toMatchObject({ kind: "stream_end", streamId: 2, status: 503 });

    // 2. Stream-to-RPC reentrant reuse inside load -> #1 flushed, #2 RPC ignores stale loadend, then preserves HTTP 503!
    const xhrRpc = new win.XMLHttpRequest();
    xhrRpc.addEventListener(
      "load",
      () => {
        xhrRpc.open("POST", rpcUrl);
        xhrRpc.send("second-rpc");
      },
      { once: true }
    );
    xhrRpc.open("POST", streamUrl);
    xhrRpc.send("first-stream-before-rpc");

    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(6);
    expect(win.__ntFlowAgentObserver!.records[4]).toMatchObject({ kind: "stream", streamId: 3, status: 200 });
    expect(win.__ntFlowAgentObserver!.records[5]).toMatchObject({ kind: "stream_end", streamId: 3, status: 200 });

    await Promise.resolve();
    pendingAsyncCompleters.shift()!();
    expect(win.__ntFlowAgentObserver!.activeStreams).toBe(0);
    expect(win.__ntFlowAgentObserver!.records).toHaveLength(7);
    expect(win.__ntFlowAgentObserver!.records[6]).toMatchObject({ kind: "http_error", url: rpcUrl, status: 503 });

    await client.releaseObserver();
    dom.window.close();
  });

  // F43: missing supplied selector NEVER falls through to elementFromPoint; missing coordinate-only settings control is rejected
  it("rejects missing click targets without falling through to unrelated controls at the same coordinates (F43)", async () => {
    // 1. Submit button removed before click-arm while an unrelated button occupies the same coordinates -> 0 clicks!
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="unrelated-control">Unrelated</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
      });
      const unrelatedBtn = doc.querySelector("button.unrelated-control") as HTMLButtonElement;
      const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      let unrelatedClicks = 0;
      unrelatedBtn.addEventListener("click", () => {
        unrelatedClicks += 1;
      });
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        unrelatedBtn;

      let clickAtCalls = 0;
      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:click-arm")) {
            // Submit button disappears right before click-arm; unrelated button occupies its coordinates!
            submitBtn.remove();
          }
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          clickAtCalls += 1;
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.submitAndObserve({
          mediaType: "image",
          projectId: PROJECT_ID,
          items: [{ prompt: "Missing submit target" }],
          uploadedRefs: [],
          composed: {
            batchTag: "F43",
            html: "<p>Missing</p>",
            plainText: "Missing",
            itemMarkers: ["[F43#1/1]"],
            expectedMentions: []
          }
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "submit" });
      expect(clickAtCalls).toBe(0);
      expect(unrelatedClicks).toBe(0);
      dom.window.close();
    }

    // 2. Coordinate-only confirmation radio removed before click-arm while unrelated button occupies coords -> 0 clicks!
    {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <button type="button" class="agent-settings-button" aria-expanded="true">Settings</button>
          </flow-creative-agent-prompt-box>
          <div class="agent-settings-popover">
            <flow-confirm-before-generating-toggles>
              <button type="button" role="radio" aria-checked="true">Always info</button>
              <button type="button" role="radio" aria-checked="false" class="never-radio">Never info</button>
            </flow-confirm-before-generating-toggles>
            <button type="button" class="unrelated-settings-btn">Unrelated</button>
            <button type="button" class="image-defaults-row">Image defaults Nano Banana 3, 16:9, 1 output</button>
          </div>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 920, y: 428, width: 40, height: 40, top: 428, left: 920, right: 960, bottom: 468 })
      });
      const unrelatedBtn = doc.querySelector("button.unrelated-settings-btn") as HTMLButtonElement;
      const neverRadio = doc.querySelector("button.never-radio") as HTMLButtonElement;
      let unrelatedClicks = 0;
      unrelatedBtn.addEventListener("click", () => {
        unrelatedClicks += 1;
      });
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        unrelatedBtn;

      let clickAtCalls = 0;
      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:close-add-menu")) return false;
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:click-arm")) {
            neverRadio.remove();
          }
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          clickAtCalls += 1;
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.configureSettings({
          mediaType: "image",
          confirmBeforeGenerating: "never",
          allowDisableConfirmation: true
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "settings" });
      expect(clickAtCalls).toBe(0);
      expect(unrelatedClicks).toBe(0);
      dom.window.close();
    }
  });

  // F44: tri-state click delivery stops automatic retry/fallback on unknown delivery (tracker deleted or button replaced/rerendered)
  it("prevents duplicate submit activations when tracker is deleted or button rerenders during dispatch (F44)", async () => {
    const runF44Case = async (mode: "delete-tracker" | "replace-and-deliver" | "replace-and-drop") => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis & { __ntAgentTrustedClick?: unknown };
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
      });

      let currentBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        currentBtn;

      let activations = 0;
      let streaming = false;
      let seq = 0;
      const obsRecords: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
      const wireBtn = (btn: HTMLButtonElement) => {
        btn.addEventListener("click", () => {
          activations += 1;
          streaming = true;
          seq += 1;
          obsRecords.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "[F44#1/1] Shot" })], true),
            ts: Date.now()
          });
        });
      };
      wireBtn(currentBtn);

      let clickAtCalls = 0;
      let bringToFrontCalls = 0;
      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return {
              installed: true,
              buildLabel: "b1",
              records: obsRecords.filter((r) => r.seq > since),
              activeStreams: 0
            };
          }
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          if (expr.includes("nt:flow-agent:start-check")) {
            return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
          }
          if (expr.includes("nt:flow-agent:poll-dom")) {
            return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
          }
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          clickAtCalls += 1;
          if (mode === "delete-tracker") {
            currentBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
            delete win.__ntAgentTrustedClick;
          } else if (mode === "replace-and-deliver" || mode === "replace-and-drop") {
            const replacement = doc.createElement("button");
            replacement.type = "button";
            replacement.className = "generate-icon-button";
            replacement.setAttribute("aria-label", "Start generation");
            replacement.textContent = "Submit";
            wireBtn(replacement);
            currentBtn.replaceWith(replacement);
            currentBtn = replacement;
            if (mode === "replace-and-deliver") {
              currentBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
            }
          }
        }),
        bringToFront: vi.fn(async () => {
          bringToFrontCalls += 1;
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5, submitStartTimeoutMs: 40 });
      try {
        if (mode === "replace-and-drop") {
          await expect(
            client.submitAndObserve({
              mediaType: "image",
              projectId: PROJECT_ID,
              items: [{ prompt: "Shot" }],
              uploadedRefs: [],
              composed: {
                batchTag: "F44",
                html: "<p>Shot</p>",
                plainText: "Shot",
                itemMarkers: ["[F44#1/1]"],
                expectedMentions: []
              }
            })
          ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "submit" });
          expect(activations).toBe(0);
        } else {
          await client.submitAndObserve({
            mediaType: "image",
            projectId: PROJECT_ID,
            items: [{ prompt: "Shot" }],
            uploadedRefs: [],
            composed: {
              batchTag: "F44",
              html: "<p>Shot</p>",
              plainText: "Shot",
              itemMarkers: ["[F44#1/1]"],
              expectedMentions: []
            }
          });
          expect(activations).toBe(1);
        }
        expect(clickAtCalls).toBe(1);
        expect(bringToFrontCalls).toBe(0);
      } finally {
        dom.window.close();
      }
    };

    await runF44Case("delete-tracker");
    await runF44Case("replace-and-deliver");
    await runF44Case("replace-and-drop");
  });

  // F45: cancellation during second click-arm evaluation cleans up armed tracker and recomposes without clicking cancelled turn
  it("aborts retry dispatch and cleans up armed tracker when an item cancels during the second click-arm evaluation (F45)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="agent-settings-button">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis & { __ntAgentTrustedClick?: unknown };
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 120, height: 40, top: 100, left: 100, right: 220, bottom: 140 })
    });
    class FakeDT45 {
      private map = new Map<string, string>();
      setData(k: string, v: string) {
        this.map.set(k, v);
      }
      getData(k: string) {
        return this.map.get(k) ?? "";
      }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT45;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT45;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT45 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT45();
      }
    };

    const pm = doc.querySelector(".ProseMirror") as HTMLDivElement;
    const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    (doc as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (cmd: string) => {
      if (cmd === "delete") pm.innerHTML = "";
      return true;
    };
    Object.defineProperty(settingsBtn, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 980, y: 100, width: 40, height: 40, top: 100, left: 980, right: 1020, bottom: 140 })
    });
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (
      x: number
    ) => (x === 1000 ? settingsBtn : submitBtn);

    let lastMarkers: string[] = [];
    pm.addEventListener("paste", (ev: Event) => {
      const ce = ev as Event & { clipboardData?: FakeDT45 };
      const html = ce.clipboardData?.getData("text/html") ?? "";
      const plain = ce.clipboardData?.getData("text/plain") ?? "";
      lastMarkers = [...new Set(plain.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
      pm.innerHTML = html;
    });

    let seq = 0;
    let streaming = false;
    const obsRecords: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    const submittedSnapshots: string[] = [];
    submitBtn.addEventListener("click", () => {
      submittedSnapshots.push((pm.textContent ?? "").trim());
      streaming = true;
      seq += 1;
      obsRecords.push({
        seq,
        kind: "stream",
        streamId: 1,
        url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
        status: 200,
        body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${lastMarkers[0] ?? "[M#1/1]"} Kept shot` })], true),
        ts: Date.now()
      });
    });

    const item1Abort = new AbortController();
    let submitArmCount = 0;
    let submitClickAtCalls = 0;
    let cleanupCalls = 0;
    let trackerAfterCleanup: unknown = "unset";

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return {
            installed: true,
            buildLabel: "b1",
            records: obsRecords.filter((r) => r.seq > since),
            activeStreams: 0
          };
        }
        if (expr.includes("nt:flow-agent:probe")) {
          return healthyProbe({ composerText: (pm.textContent ?? "").trim() });
        }
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 120, expanded: true };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        const result = win.eval(expr);
        if (
          expr.includes("nt:flow-agent:click-arm") &&
          expr.includes(`resolveSafeTarget(${JSON.stringify(FLOW_AGENT_CONTRACT.submitButtonSelector)}`)
        ) {
          submitArmCount += 1;
          if (submitArmCount === 2) {
            // Item 1 cancels DURING the second click-arm evaluation (after bringToFront)!
            item1Abort.abort(new Error("cancelled during second click-arm"));
          }
        }
        if (expr.includes("nt:flow-agent:click-cleanup")) {
          cleanupCalls += 1;
          trackerAfterCleanup = win.__ntAgentTrustedClick;
        }
        return result;
      },
      clickAt: vi.fn(async (x: number) => {
        if (x === 1000) {
          settingsBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
          return;
        }
        submitClickAtCalls += 1;
        // Attempt 1 (for [item1, item2]) drops; Attempt 2 (for recomposed [item2]) delivers!
        if (submitClickAtCalls >= 2) {
          submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }
      }),
      bringToFront: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const res = await client.runBatch({
      mediaType: "image",
      items: [
        { id: "cancel-arm", prompt: "Cancelled during click-arm", signal: item1Abort.signal },
        { id: "kept", prompt: "Kept shot" }
      ],
      download: false,
      strict: false
    });

    expect(submitArmCount).toBe(3);
    expect(cleanupCalls).toBe(1);
    expect(trackerAfterCleanup).toBeUndefined();
    expect(submitClickAtCalls).toBe(2);
    expect(submittedSnapshots).toHaveLength(1);
    expect(submittedSnapshots[0]).not.toContain("Cancelled during click-arm");
    expect(submittedSnapshots[0]).toContain("Kept shot");
    expect(res.items[0]!.status).toBe("failed");
    expect(res.items[1]!.status).toBe("succeeded");
    dom.window.close();
  });

  // F46: visible textless role="dialog" and blocking-language mat-dialog-container with flow-radio-group block submission
  it("blocks visible textless modals and blocking-keyword mat-dialog-containers even if they contain flow-radio-group (F46)", async () => {
    const runDialogCase = async (modalHtml: string, expectedSnippet: string) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
          ${modalHtml}
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 120, height: 60, top: 400, left: 500, right: 620, bottom: 460 })
      });
      const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        submitBtn;
      let submitClicks = 0;
      submitBtn.addEventListener("click", () => {
        submitClicks += 1;
      });

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          // Skip dialog-guard once to verify BOTH dialog-guard AND click-arm block the modal!
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.submitAndObserve({
          mediaType: "image",
          projectId: PROJECT_ID,
          items: [{ prompt: "Blocked by dialog" }],
          uploadedRefs: [],
          composed: {
            batchTag: "F46",
            html: "<p>Blocked</p>",
            plainText: "Blocked",
            itemMarkers: ["[F46#1/1]"],
            expectedMentions: []
          }
        })
      ).rejects.toMatchObject({
        code: "FLOW_CHALLENGE_DETECTED",
        phase: "submit",
        message: expect.stringContaining(expectedSnippet)
      });
      expect(submitClicks).toBe(0);
      dom.window.close();
    };

    // 1. Visible role="dialog" with aria-modal="true" and aria-label="Confirm" but EMPTY text!
    await runDialogCase(`<div role="dialog" aria-modal="true" aria-label="Confirm"></div>`, "Confirm");

    // 2. mat-dialog-container containing flow-radio-group AND blocking language ("Terms of Service")!
    await runDialogCase(
      `<mat-dialog-container><flow-radio-group></flow-radio-group>Agree to Terms of Service</mat-dialog-container>`,
      "Terms of Service"
    );
  });

  // F47: same-origin as29s UUID FIFE mismatch, query-bearing mismatch, and as29s-before-maseQ arrival are all caught
  it("rejects same-origin as29s UUID and query mismatches and correlates as29s arriving before maseQ (F47)", async () => {
    const runF47Case = async (opts: { chipSrc: string; as29sUrl: string; as29sBeforeMaseQ?: boolean }) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT47 {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT47;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT47;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT47 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT47();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="${opts.chipSrc}"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            const pushAs29s = () => {
              seq += 1;
              obsRecords.push({
                seq,
                kind: "as29s",
                url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
                status: 200,
                body: makeAs29sBody(REF_1_ID, opts.as29sUrl),
                ts: Date.now()
              });
            };
            const pushMaseQ = () => {
              seq += 1;
              obsRecords.push({
                seq,
                kind: "maseQ",
                url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
                status: 200,
                body: makeMaseQBody(REF_1_ID, safeFileName),
                ts: Date.now()
              });
            };
            if (opts.as29sBeforeMaseQ) {
              pushAs29s();
              pushMaseQ();
            } else {
              pushMaseQ();
              pushAs29s();
            }
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        dom.window.close();
      }
    };

    // 1. Same-origin UUID FIFE URL mismatch against opaque chip
    await runF47Case({
      chipSrc: "https://lh3.googleusercontent.com/asb/WRONG_OPAQUE=s512-rw",
      as29sUrl: `https://lh3.googleusercontent.com/asb/${REF_1_ID}=s0`
    });

    // 2. Same-origin query-bearing FIFE URL mismatch against opaque chip
    await runF47Case({
      chipSrc: "https://lh3.googleusercontent.com/asb/WRONG_OPAQUE=s512-rw",
      as29sUrl: "https://lh3.googleusercontent.com/asb/OTHER_TOKEN?v=1"
    });

    // 3. as29s arriving BEFORE maseQ with mismatched same-origin FIFE URL
    await runF47Case({
      chipSrc: "https://lh3.googleusercontent.com/asb/WRONG_OPAQUE=s512-rw",
      as29sUrl: "https://lh3.googleusercontent.com/asb/EXPECTED_TOKEN=s0",
      as29sBeforeMaseQ: true
    });
  });

  // F48: switching projects during bringToFront while restoring confirmation produces 0 settings activations on the replacement project
  it("aborts confirmation restoration with zero settings activations when project switches during bringToFront (F48)", async () => {
    const otherProjectId = "99999999-9999-4999-8999-999999999997";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <button type="button" class="agent-settings-button" aria-expanded="true">Settings</button>
        </flow-creative-agent-prompt-box>
        <div class="agent-settings-popover">
          <flow-confirm-before-generating-toggles>
            <button type="button" role="radio" aria-checked="false" class="always-radio">Always info</button>
            <button type="button" role="radio" aria-checked="true" class="never-radio">Never info</button>
          </flow-confirm-before-generating-toggles>
        </div>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 726, y: 428, width: 40, height: 40, top: 428, left: 726, right: 766, bottom: 468 })
    });
    const alwaysRadio = doc.querySelector("button.always-radio") as HTMLButtonElement;
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      alwaysRadio;

    let alwaysClicks = 0;
    alwaysRadio.addEventListener("click", () => {
      alwaysClicks += 1;
    });
    let clickAtCalls = 0;
    let bringToFrontCalls = 0;
    let loadingOverlayAnimationEnds = 0;
    let loadingOverlayOnB: HTMLElement | null = null;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) {
          return healthyProbe({ pathname: win.location.pathname, href: win.location.href });
        }
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => {
        clickAtCalls += 1;
        // Attempt 1 drops on hidden tab.
      }),
      bringToFront: vi.fn(async () => {
        bringToFrontCalls += 1;
        // Tab switches to another project with a fading loading overlay during bringToFront (F48)!
        win.history.pushState({}, "", `/project/${otherProjectId}`);
        const lp = doc.createElement("flow-loading-page");
        lp.className = "loading-page-fade-out";
        lp.addEventListener("animationend", () => {
          loadingOverlayAnimationEnds += 1;
        });
        doc.body.appendChild(lp);
        loadingOverlayOnB = lp;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const restored = await client.restoreSettings(
      { previousConfirm: "always", changedConfirm: true },
      { expectedProjectId: PROJECT_ID }
    );

    expect(restored).toBe(false);
    expect(bringToFrontCalls).toBe(1);
    expect(clickAtCalls).toBe(1);
    expect(alwaysClicks).toBe(0);
    // Project B's fading loading overlay MUST NOT receive animationend or pointerEvents mutation (F48)!
    expect(loadingOverlayOnB).not.toBeNull();
    expect(loadingOverlayAnimationEnds).toBe(0);
    expect(loadingOverlayOnB!.style.pointerEvents).toBe("");
    dom.window.close();
  });

  // F49: reject non-default HTTPS ports (:8443) and embedded credentials (user:pass@) in BOTH host and browser chip normalizers
  it("rejects non-default HTTPS ports and embedded credentials in host and browser chip normalizers (F49)", async () => {
    const rejectedUrls = [
      "https://flow.google.com:8443/asb/OPAQUE_TOKEN_1=s0",
      "https://lh3.googleusercontent.com:8443/asb/OPAQUE_TOKEN_1=s0",
      "https://user:pass@flow.google.com/asb/OPAQUE_TOKEN_1=s0",
      "https://user@lh3.googleusercontent.com/asb/OPAQUE_TOKEN_1=s0",
      `https://flow-content.google:8443/image/${REF_1_ID}`
    ];

    for (const url of rejectedUrls) {
      expect(normalizeFlowChipUrl(url)).toBeNull();
    }

    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar">
            <flow-ingredient-chip class="reference-ingredient-chip">
              <flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src=""></button></flow-image-ingredient-chip>
            </flow-ingredient-chip>
          </div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    const img = doc.querySelector("flow-ingredient-chip img")!;
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });

    for (const url of rejectedUrls) {
      img.setAttribute("src", url);
      await expect(
        client.composeBatchPrompt(
          "image",
          [{ prompt: "Reject bad origin", referenceKeys: ["r1"] }],
          [
            {
              key: "r1",
              label: "Ref",
              mediaId: REF_1_ID,
              projectId: PROJECT_ID,
              workflowId: WF_1_ID,
              fileName: "r1.png",
              chipIdentity: "https://flow.google.com/asb/OPAQUE_TOKEN_1"
            }
          ]
        )
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "compose" });
    }
    dom.window.close();
  });

  // F44 (Round 10): replacement button receiving click WITHOUT starting a stream returns unknown -> POSTCONDITION_FAILED with submitted:true, 1 click, 0 retries
  it("classifies clicks on a replaced submit button as unknown and fails with POSTCONDITION_FAILED (submitted:true) when no stream starts (F44)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });

    let currentBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      currentBtn;

    let replacementClicks = 0;
    let clickAtCalls = 0;
    let bringToFrontCalls = 0;
    let syntheticEvalCalls = 0;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:click-synthetic")) syntheticEvalCalls += 1;
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: false, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => {
        clickAtCalls += 1;
        // Rerender replaces the armed submit button; replacement receives the click but starts NO stream.
        const replacement = doc.createElement("button");
        replacement.type = "button";
        replacement.className = "generate-icon-button";
        replacement.setAttribute("aria-label", "Start generation");
        replacement.textContent = "Submit";
        replacement.addEventListener("click", () => {
          replacementClicks += 1;
        });
        currentBtn.replaceWith(replacement);
        currentBtn = replacement;
        currentBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
      }),
      bringToFront: vi.fn(async () => {
        bringToFrontCalls += 1;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5, submitStartTimeoutMs: 40 });
    await expect(
      client.submitAndObserve({
        mediaType: "image",
        projectId: PROJECT_ID,
        items: [{ prompt: "Replaced without stream" }],
        uploadedRefs: [],
        composed: {
          batchTag: "F44N",
          html: "<p>Shot</p>",
          plainText: "Shot",
          itemMarkers: ["[F44N#1/1]"],
          expectedMentions: []
        }
      })
    ).rejects.toMatchObject({
      code: "POSTCONDITION_FAILED",
      phase: "submit",
      diagnostics: expect.objectContaining({ submitted: true })
    });
    expect(replacementClicks).toBe(1);
    expect(clickAtCalls).toBe(1);
    expect(bringToFrontCalls).toBe(0);
    expect(syntheticEvalCalls).toBe(0);
    dom.window.close();
  });

  // F46 (Round 10): native <dialog open>, generic flow-radio-group mat-dialog-container, and aria-labelledby blocking dialog all block submit and receive 0 close-button activations
  it("blocks native open dialogs, generic flow-radio-group dialogs, and aria-labelledby blocking dialogs with zero close-button activations (F46)", async () => {
    const cases: Array<{ name: string; modalHtml: string; expectedText: string }> = [
      {
        name: "native-dialog-open",
        modalHtml: `<dialog open style="display:block">Consent<button type="button" aria-label="Close" class="dlg-close">X</button></dialog>`,
        expectedText: "Consent"
      },
      {
        name: "generic-radio-group-mat-dialog",
        modalHtml: `<mat-dialog-container>Choose language<flow-radio-group></flow-radio-group><button type="button" aria-label="Close" class="dlg-close">X</button></mat-dialog-container>`,
        expectedText: "Choose language"
      },
      {
        name: "aria-labelledby-consent-mat-dialog",
        modalHtml: `<div id="consent-title">Consent</div><mat-dialog-container aria-labelledby="consent-title"><flow-radio-group></flow-radio-group><button type="button" aria-label="Close" class="dlg-close">X</button></mat-dialog-container>`,
        expectedText: "Consent"
      }
    ];

    for (const tc of cases) {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
          ${tc.modalHtml}
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 120, height: 60, top: 400, left: 500, right: 620, bottom: 460 })
      });
      const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
      const closeBtn = doc.querySelector("button.dlg-close") as HTMLButtonElement;
      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
        submitBtn;
      let submitClicks = 0;
      let closeClicks = 0;
      submitBtn.addEventListener("click", () => {
        submitClicks += 1;
      });
      closeBtn.addEventListener("click", () => {
        closeClicks += 1;
      });

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
          if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
          return win.eval(expr);
        },
        clickAt: vi.fn(async () => {
          submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      // 1. Submit click guard blocks the modal!
      await expect(
        client.submitAndObserve({
          mediaType: "image",
          projectId: PROJECT_ID,
          items: [{ prompt: `Blocked (${tc.name})` }],
          uploadedRefs: [],
          composed: {
            batchTag: "F46B",
            html: "<p>Blocked</p>",
            plainText: "Blocked",
            itemMarkers: ["[F46B#1/1]"],
            expectedMentions: []
          }
        })
      ).rejects.toMatchObject({
        code: "FLOW_CHALLENGE_DETECTED",
        phase: "submit",
        message: expect.stringContaining(tc.expectedText)
      });
      expect(submitClicks).toBe(0);

      // 2. restoreSettings cleanup MUST NOT click the Close button on any of these dialogs!
      const restored = await client.restoreSettings({
        previousConfirm: "always",
        changedConfirm: true,
        projectId: PROJECT_ID
      });
      expect(restored).toBe(false);
      expect(closeClicks).toBe(0);
      dom.window.close();
    }
  });

  // F47 (Round 10): plural as29s parser handles 2nd payload in batched response AND preserves contradictory records in both orders across separate polls
  it("parses all payloads in batched as29s responses and rejects contradictory records in both arrival orders across separate polls (F47)", async () => {
    const otherMediaId = "cccccccc-0000-4000-8000-000000000099";
    const makeMultiAs29sBody = (entries: Array<{ mediaId: string; url: string }>): string => {
      const frames = entries.map(({ mediaId, url }) => {
        const inner = JSON.stringify([
          mediaId,
          PROJECT_ID,
          WF_1_ID,
          null,
          null,
          [null, null, null, null, null, null, null, null, null, null, url]
        ]);
        return ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, inner, null, null, null, "generic"];
      });
      const serialized = JSON.stringify(frames);
      return `)]}'\n\n${serialized.length}\n${serialized}\n`;
    };

    // Unit check: plural parser extracts both payloads!
    const multiParsed = parseBatchExecuteMediaResponses(
      makeMultiAs29sBody([
        { mediaId: otherMediaId, url: "https://lh3.googleusercontent.com/asb/OTHER_ASSET=s0" },
        { mediaId: REF_1_ID, url: "https://lh3.googleusercontent.com/asb/SECOND_PAYLOAD=s0" }
      ])
    );
    expect(multiParsed).toHaveLength(2);
    expect(multiParsed[1]).toMatchObject({
      mediaId: REF_1_ID,
      fifeUrl: "https://lh3.googleusercontent.com/asb/SECOND_PAYLOAD=s0"
    });

    const runMultiPollF47 = async (opts: {
      chipSrc: string;
      poll1As29sBody: string;
      poll2As29sBody?: string;
    }) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT47B {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT47B;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT47B;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT47B }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT47B();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      let readObsCalls = 0;
      const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
      let chipBtn: HTMLButtonElement | null = null;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            readObsCalls += 1;
            if (opts.poll2As29sBody && readObsCalls === 3) {
              // Second polling tick delivers a contradictory as29s record BEFORE chip finishes settling!
              seq += 1;
              obsRecords.push({
                seq,
                kind: "as29s",
                url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
                status: 200,
                body: opts.poll2As29sBody,
                ts: Date.now()
              });
              if (chipBtn) {
                chipBtn.setAttribute("aria-busy", "false");
              }
            }
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            const initialBusy = opts.poll2As29sBody ? "true" : "false";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="${initialBusy}"><img class="chip-image" src="${opts.chipSrc}"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);
            chipBtn = chip.querySelector("button.chip-container");

            seq += 1;
            obsRecords.push({
              seq,
              kind: "maseQ",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
              status: 200,
              body: makeMaseQBody(REF_1_ID, safeFileName),
              ts: Date.now()
            });
            seq += 1;
            obsRecords.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: opts.poll1As29sBody,
              ts: Date.now()
            });
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        dom.window.close();
      }
    };

    // 1. Matching REF_1_ID is in the SECOND payload of a batched as29s response and contradicts chip!
    await runMultiPollF47({
      chipSrc: "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw",
      poll1As29sBody: makeMultiAs29sBody([
        { mediaId: otherMediaId, url: "https://lh3.googleusercontent.com/asb/UNRELATED=s0" },
        { mediaId: REF_1_ID, url: "https://lh3.googleusercontent.com/asb/CONTRADICTORY_SECOND=s0" }
      ])
    });

    // 2. Contradictory records across separate observer polls: [matching on poll 1, contradictory on poll 2] -> REJECTED!
    await runMultiPollF47({
      chipSrc: "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw",
      poll1As29sBody: makeAs29sBody(REF_1_ID, "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0"),
      poll2As29sBody: makeAs29sBody(REF_1_ID, "https://lh3.googleusercontent.com/asb/LATER_CONTRADICTION=s0")
    });

    // 3. Contradictory records across separate observer polls: [contradictory on poll 1, matching on poll 2] -> REJECTED!
    await runMultiPollF47({
      chipSrc: "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw",
      poll1As29sBody: makeAs29sBody(REF_1_ID, "https://lh3.googleusercontent.com/asb/EARLIER_CONTRADICTION=s0"),
      poll2As29sBody: makeAs29sBody(REF_1_ID, "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0")
    });
  });

  // F48 (Round 10): public configureSettings persists projectId; restoreSettings(change) with omitted options after navigating to B performs 0 settings/close activations on B
  it("binds FlowSettingsChangeRecord to its originating projectId so restoreSettings(change) without options never mutates another project (F48)", async () => {
    const projectB = "99999999-9999-4999-8999-999999999996";
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <button type="button" class="agent-settings-button" aria-expanded="true">Settings</button>
        </flow-creative-agent-prompt-box>
        <div class="agent-settings-popover">
          <flow-confirm-before-generating-toggles>
            <button type="button" role="radio" aria-checked="true" class="always-radio">Always info</button>
            <button type="button" role="radio" aria-checked="false" class="never-radio">Never info</button>
          </flow-confirm-before-generating-toggles>
          <button type="button" class="image-defaults-row">Image defaults Nano Banana 3, 16:9, 1 output</button>
        </div>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });

    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    const alwaysRadio = doc.querySelector("button.always-radio") as HTMLButtonElement;
    const neverRadio = doc.querySelector("button.never-radio") as HTMLButtonElement;
    Object.defineProperty(settingsBtn, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 980, y: 100, width: 40, height: 40, top: 100, left: 980, right: 1020, bottom: 140 })
    });
    Object.defineProperty(alwaysRadio, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 726, y: 428, width: 40, height: 40, top: 428, left: 726, right: 766, bottom: 468 })
    });
    Object.defineProperty(neverRadio, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 920, y: 428, width: 40, height: 40, top: 428, left: 920, right: 960, bottom: 468 })
    });
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (
      x: number
    ) => {
      if (x === 1000) return settingsBtn;
      if (x === 746) return alwaysRadio;
      if (x === 940) return neverRadio;
      return null;
    };

    let settingsClicksOnB = 0;
    let dialogCloseClicksOnB = 0;
    neverRadio.addEventListener("click", () => {
      alwaysRadio.setAttribute("aria-checked", "false");
      neverRadio.setAttribute("aria-checked", "true");
    });
    alwaysRadio.addEventListener("click", () => {
      if (win.location.pathname.includes(projectB)) {
        settingsClicksOnB += 1;
      }
      alwaysRadio.setAttribute("aria-checked", "true");
      neverRadio.setAttribute("aria-checked", "false");
    });
    const popoverEl = doc.querySelector(".agent-settings-popover") as HTMLElement;
    settingsBtn.addEventListener("click", () => {
      if (win.location.pathname.includes(projectB)) {
        settingsClicksOnB += 1;
      }
      popoverEl.style.display = popoverEl.style.display === "none" ? "" : "none";
      settingsBtn.setAttribute("aria-expanded", popoverEl.style.display === "none" ? "false" : "true");
    });

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) {
          return healthyProbe({ pathname: win.location.pathname, href: win.location.href });
        }
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        return win.eval(expr);
      },
      clickAt: vi.fn(async (x: number) => {
        const hit = (doc as unknown as { elementFromPoint: (cx: number, cy: number) => Element | null }).elementFromPoint(
          x,
          448
        );
        if (hit) {
          hit.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    // 1. Configure on project A -> records projectId === PROJECT_ID in FlowSettingsChangeRecord!
    const change = await client.configureSettings({
      mediaType: "image",
      confirmBeforeGenerating: "never",
      allowDisableConfirmation: true
    });
    expect(change).toEqual({
      previousConfirm: "always",
      changedConfirm: true,
      projectId: PROJECT_ID
    });

    // 2. Navigate tab to project B, which has an open Image defaults dialog with a Close button!
    win.history.pushState({}, "", `/project/${projectB}`);
    const dlgOnB = doc.createElement("mat-dialog-container");
    dlgOnB.innerHTML = `Image defaults<flow-radio-group><button type="button" role="radio">x1</button></flow-radio-group><button type="button" class="aspect-ratio-menu-trigger" aria-label="Aspect ratio: 16:9"></button><button type="button" aria-label="Close" class="b-close">Close</button>`;
    doc.body.appendChild(dlgOnB);
    const bCloseBtn = dlgOnB.querySelector("button.b-close") as HTMLButtonElement;
    bCloseBtn.addEventListener("click", () => {
      dialogCloseClicksOnB += 1;
    });

    // 3. Public restoreSettings(change) with OMITTED options MUST fail safely with 0 activations on B!
    expect(await client.restoreSettings(change)).toBe(false);
    expect(settingsClicksOnB).toBe(0);
    expect(dialogCloseClicksOnB).toBe(0);

    // 4. Conflicting explicit expectedProjectId AND unbound change record both return false with 0 mutations!
    expect(await client.restoreSettings(change, { expectedProjectId: projectB })).toBe(false);
    expect(await client.restoreSettings({ previousConfirm: "always", changedConfirm: true })).toBe(false);
    expect(settingsClicksOnB).toBe(0);
    expect(dialogCloseClicksOnB).toBe(0);
    dom.window.close();
  });

  // F50: window-level capture handler calling stopPropagation() while leaving target connected produces EXACTLY 1 activation
  it("prevents duplicate activation when a window capture handler handles the click and calls stopPropagation() (F50)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });
    const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      submitBtn;

    let seq = 0;
    let streaming = false;
    let windowHandlerActivations = 0;
    const obsRecords: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];

    // Page registers a window-level capture handler BEFORE click-arm that handles the click,
    // stops propagation (preventing document-level capture), and leaves the button connected!
    win.addEventListener(
      "click",
      (ev: Event) => {
        if (ev.target === submitBtn) {
          windowHandlerActivations += 1;
          streaming = true;
          seq += 1;
          obsRecords.push({
            seq,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame([makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: "[F50#1/1] Shot" })], true),
            ts: Date.now()
          });
          ev.stopPropagation();
        }
      },
      true
    );

    let clickAtCalls = 0;
    let bringToFrontCalls = 0;
    let syntheticCalls = 0;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:click-synthetic")) syntheticCalls += 1;
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return {
            installed: true,
            buildLabel: "b1",
            records: obsRecords.filter((r) => r.seq > since),
            activeStreams: 0
          };
        }
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: streaming, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => {
        clickAtCalls += 1;
        submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
      }),
      bringToFront: vi.fn(async () => {
        bringToFrontCalls += 1;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await client.submitAndObserve({
      mediaType: "image",
      projectId: PROJECT_ID,
      items: [{ prompt: "Shot" }],
      uploadedRefs: [],
      composed: {
        batchTag: "F50",
        html: "<p>Shot</p>",
        plainText: "Shot",
        itemMarkers: ["[F50#1/1]"],
        expectedMentions: []
      }
    });

    expect(windowHandlerActivations).toBe(1);
    expect(clickAtCalls).toBe(1);
    expect(bringToFrontCalls).toBe(0);
    expect(syntheticCalls).toBe(0);
    dom.window.close();
  });

  // F51: deleting window.__ntAgentTrustedClick tears down capture listeners without leaking on subsequent unrelated clicks
  it("tears down window capture listeners without leaking when window.__ntAgentTrustedClick is deleted (F51)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          <button type="button" class="unrelated-btn">Other</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis & { __ntAgentTrustedClick?: { el?: unknown; deliveredToTarget?: boolean } };
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });
    const submitBtn = doc.querySelector("button.generate-icon-button") as HTMLButtonElement;
    const unrelatedBtn = doc.querySelector("button.unrelated-btn") as HTMLButtonElement;
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      submitBtn;

    // Wrap window.addEventListener so we can count exact invocations of the capture click listener!
    let registeredClickListenerInvocations = 0;
    let removedClickListeners = 0;
    const origAdd = win.addEventListener.bind(win);
    const origRemove = win.removeEventListener.bind(win);
    const wrappedMap = new Map<EventListenerOrEventListenerObject, EventListener>();
    win.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type === "click" && typeof listener === "function") {
        const wrapped: EventListener = (ev) => {
          registeredClickListenerInvocations += 1;
          listener(ev);
        };
        wrappedMap.set(listener, wrapped);
        return origAdd(type, wrapped, opts);
      }
      return origAdd(type, listener, opts);
    }) as typeof win.addEventListener;
    win.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
      if (type === "click" && typeof listener === "function") {
        removedClickListeners += 1;
        const wrapped = wrappedMap.get(listener) ?? listener;
        return origRemove(type, wrapped, opts);
      }
      return origRemove(type, listener, opts);
    }) as typeof win.removeEventListener;

    let savedTrackerRef: { el?: unknown; deliveredToTarget?: boolean } | undefined;
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq: 0, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          return { installed: true, buildLabel: "b1", records: [], activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: false, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => {
        // Save reference to tracker object, then delete window.__ntAgentTrustedClick!
        savedTrackerRef = win.__ntAgentTrustedClick;
        delete win.__ntAgentTrustedClick;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5, submitStartTimeoutMs: 30 });
    await expect(
      client.submitAndObserve({
        mediaType: "image",
        projectId: PROJECT_ID,
        items: [{ prompt: "Deleted tracker leak test" }],
        uploadedRefs: [],
        composed: {
          batchTag: "F51",
          html: "<p>Leak</p>",
          plainText: "Leak",
          itemMarkers: ["[F51#1/1]"],
          expectedMentions: []
        }
      })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "submit" });

    expect(savedTrackerRef).toBeDefined();
    // First unrelated click triggers immediate self-teardown (AbortController abort + removeEventListener + el=null).
    unrelatedBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(removedClickListeners).toBeGreaterThanOrEqual(1);
    expect(savedTrackerRef!.el).toBeNull();
    expect(savedTrackerRef!.deliveredToTarget).toBe(false);

    // Subsequent unrelated clicks MUST NOT invoke the torn-down listener at all!
    const countAfterTeardown = registeredClickListenerInvocations;
    unrelatedBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
    submitBtn.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(registeredClickListenerInvocations).toBe(countAfterTeardown);
    expect(savedTrackerRef!.deliveredToTarget).toBe(false);
    dom.window.close();
  });

  // F46 (Round 11): free-text "Reset image defaults?" mat-dialog-container without settings controls is NOT exempted and gets 0 close/settings clicks
  it("refuses to exempt or close a free-text 'Reset image defaults?' confirmation dialog during restoreSettings (F46)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <button type="button" class="agent-settings-button" aria-expanded="true">Settings</button>
        </flow-creative-agent-prompt-box>
        <div class="agent-settings-popover">
          <flow-confirm-before-generating-toggles>
            <button type="button" role="radio" aria-checked="false" class="always-radio">Always info</button>
            <button type="button" role="radio" aria-checked="true" class="never-radio">Never info</button>
          </flow-confirm-before-generating-toggles>
        </div>
        <mat-dialog-container>
          Reset image defaults? This will discard your changes.
          <button type="button" aria-label="Close" class="reset-close">Close</button>
        </mat-dialog-container>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 120, height: 60, top: 400, left: 500, right: 620, bottom: 460 })
    });
    const closeBtn = doc.querySelector("button.reset-close") as HTMLButtonElement;
    const alwaysRadio = doc.querySelector("button.always-radio") as HTMLButtonElement;
    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      alwaysRadio;

    let closeClicks = 0;
    let settingsActivations = 0;
    closeBtn.addEventListener("click", () => {
      closeClicks += 1;
    });
    alwaysRadio.addEventListener("click", () => {
      settingsActivations += 1;
    });
    settingsBtn.addEventListener("click", () => {
      settingsActivations += 1;
    });

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        return win.eval(expr);
      },
      clickAt: vi.fn(async () => {
        settingsActivations += 1;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const restored = await client.restoreSettings({
      previousConfirm: "always",
      changedConfirm: true,
      projectId: PROJECT_ID
    });

    expect(restored).toBe(false);
    expect(closeClicks).toBe(0);
    expect(settingsActivations).toBe(0);
    dom.window.close();
  });

  // F47 (Round 11): isolated per-entry as29s parsing preserves contradictory siblings alongside malformed siblings, AND collects ALL HTTPS URLs inside a single payload
  it("isolates malformed as29s siblings in both orders and checks every HTTPS URL inside a single as29s payload (F47)", async () => {
    const wrapFrames = (frames: unknown[]): string => {
      const serialized = JSON.stringify(frames);
      return `)]}'\n\n${serialized.length}\n${serialized}\n`;
    };
    const makeValidAs29sFrame = (mediaId: string, urls: string[]) => {
      const inner = JSON.stringify([mediaId, PROJECT_ID, WF_1_ID, null, null, urls]);
      return ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, inner, null, null, null, "generic"];
    };
    const malformedJsonFrame = ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, "{not-valid-json", null, null, null, "generic"];
    const malformedShapeFrame = [
      "wrb.fr",
      FLOW_AGENT_CONTRACT.mediaRpcId,
      JSON.stringify(["not-a-uuid", "bad-proj"]),
      null,
      null,
      null,
      "generic"
    ];

    const runF47Body = async (as29sBody: string) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT47C {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT47C;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT47C;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT47C }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT47C();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            seq += 1;
            obsRecords.push({
              seq,
              kind: "maseQ",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
              status: 200,
              body: makeMaseQBody(REF_1_ID, safeFileName),
              ts: Date.now()
            });
            seq += 1;
            obsRecords.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: as29sBody,
              ts: Date.now()
            });
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        dom.window.close();
      }
    };

    const matchingUrl = "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0";
    const contradictoryUrl = "https://lh3.googleusercontent.com/asb/CONTRADICTORY_TOKEN=s0";
    const contradictoryFrame = makeValidAs29sFrame(REF_1_ID, [contradictoryUrl]);
    const matchingFrame = makeValidAs29sFrame(REF_1_ID, [matchingUrl]);

    // 1. Contradictory + malformed inner JSON in both orders
    await runF47Body(wrapFrames([contradictoryFrame, malformedJsonFrame]));
    await runF47Body(wrapFrames([malformedJsonFrame, contradictoryFrame]));

    // 2. Contradictory + malformed payload shape in both orders
    await runF47Body(wrapFrames([contradictoryFrame, malformedShapeFrame]));
    await runF47Body(wrapFrames([malformedShapeFrame, contradictoryFrame]));

    // 3. Matching + malformed sibling still rejects because malformed entry prevents safe correlation
    await runF47Body(wrapFrames([matchingFrame, malformedJsonFrame]));

    // 4. Single as29s payload containing BOTH matchingUrl and contradictoryUrl in both orders
    await runF47Body(wrapFrames([makeValidAs29sFrame(REF_1_ID, [matchingUrl, contradictoryUrl])]));
    await runF47Body(wrapFrames([makeValidAs29sFrame(REF_1_ID, [contradictoryUrl, matchingUrl])]));
  });

  // F47 (Round 12): truncated as29s records, malformed outer frames in both orders, object-nested URLs, and uppercase HTTPS:// URLs
  it("rejects truncated as29s responses, malformed outer frames in both orders, object-nested URLs, and uppercase HTTPS URLs (F47)", async () => {
    const wrapLine = (frames: unknown[]): string => {
      const serialized = JSON.stringify(frames);
      return `${serialized.length}\n${serialized}\n`;
    };
    const makePayloadFrame = (mediaId: string, meta: unknown) => [
      "wrb.fr",
      FLOW_AGENT_CONTRACT.mediaRpcId,
      JSON.stringify([mediaId, PROJECT_ID, WF_1_ID, null, null, meta]),
      null,
      null,
      null,
      "generic"
    ];

    const runUploadCase = async (opts: { as29sBody: string; truncated?: boolean }) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT47D {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT47D;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT47D;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT47D }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT47D();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      const obsRecords: {
        seq: number;
        kind: string;
        url: string;
        status: number;
        body: string;
        ts: number;
        truncated?: boolean;
      }[] = [];

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            seq += 1;
            obsRecords.push({
              seq,
              kind: "maseQ",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
              status: 200,
              body: makeMaseQBody(REF_1_ID, safeFileName),
              ts: Date.now()
            });
            seq += 1;
            obsRecords.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: opts.as29sBody,
              ts: Date.now(),
              ...(opts.truncated ? { truncated: true } : {})
            });
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        dom.window.close();
      }
    };

    const matchingUrl = "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0";
    const contradictoryUrl = "https://lh3.googleusercontent.com/asb/OTHER_TOKEN=s0";
    const upperContradictoryUrl = "HTTPS://lh3.googleusercontent.com/asb/UPPER_OTHER=s0";
    const validMatchingLine = wrapLine([makePayloadFrame(REF_1_ID, [matchingUrl])]);
    const validContradictoryLine = wrapLine([makePayloadFrame(REF_1_ID, [contradictoryUrl])]);
    const malformedOuterLine = `99\n[["wrb.fr","as29s","truncated-outer\n`;

    // 1. Truncated as29s record (truncated: true) rejects opaque-chip settlement even if prefix looks valid
    await runUploadCase({ as29sBody: `)]}'\n\n${validMatchingLine}`, truncated: true });

    // 2. Malformed outer frames alongside valid frames in BOTH orders
    await runUploadCase({ as29sBody: `)]}'\n\n${malformedOuterLine}${validMatchingLine}` });
    await runUploadCase({ as29sBody: `)]}'\n\n${validMatchingLine}${malformedOuterLine}` });
    await runUploadCase({ as29sBody: `)]}'\n\n${malformedOuterLine}${validContradictoryLine}` });
    await runUploadCase({ as29sBody: `)]}'\n\n${validContradictoryLine}${malformedOuterLine}` });

    // 3. Object-nested contradictory URLs in BOTH orders within a single payload
    await runUploadCase({
      as29sBody: `)]}'\n\n${wrapLine([makePayloadFrame(REF_1_ID, [matchingUrl, { url: contradictoryUrl }])])}`
    });
    await runUploadCase({
      as29sBody: `)]}'\n\n${wrapLine([makePayloadFrame(REF_1_ID, [{ url: contradictoryUrl }, matchingUrl])])}`
    });

    // 4. Uppercase HTTPS:// contradictory URLs in BOTH orders within a single payload
    await runUploadCase({
      as29sBody: `)]}'\n\n${wrapLine([makePayloadFrame(REF_1_ID, [matchingUrl, upperContradictoryUrl])])}`
    });
    await runUploadCase({
      as29sBody: `)]}'\n\n${wrapLine([makePayloadFrame(REF_1_ID, [upperContradictoryUrl, matchingUrl])])}`
    });
  });

  // F52: mixed batchexecute URLs (maseQ,as29s and as29s,maseQ, including %2C encoded commas) observe and correlate both RPCs independently
  it("observes and correlates mixed maseQ+as29s batchexecute responses in both RPC orders including %2C separators (F52)", async () => {
    const rpcQueryVariants = [
      `rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId},${FLOW_AGENT_CONTRACT.mediaRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId},${FLOW_AGENT_CONTRACT.uploadRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}%2C${FLOW_AGENT_CONTRACT.mediaRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}%2C${FLOW_AGENT_CONTRACT.uploadRpcId}`
    ];

    for (const rpcQuery of rpcQueryVariants) {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT52 {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT52;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT52;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT52 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT52();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let nextMixedBody = "";
      // Mock XHR so the REAL injected installObserver classify() captures the mixed batchexecute URL!
      win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
        (this as unknown as { __u: string }).__u = url;
      };
      win.XMLHttpRequest.prototype.send = function () {
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(this, "status", { configurable: true, value: 200 });
        Object.defineProperty(this, "responseText", { configurable: true, value: nextMixedBody });
        this.dispatchEvent(new win.Event("loadend"));
      };

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            const maseQInner = JSON.stringify([
              [REF_1_ID, PROJECT_ID, WF_1_ID, 2],
              [null, null, null, [safeFileName, "image/png"]]
            ]);
            const as29sInner = JSON.stringify([
              REF_1_ID,
              PROJECT_ID,
              WF_1_ID,
              null,
              null,
              [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/CONTRADICTORY_MIXED=s0"]
            ]);
            const frames = JSON.stringify([
              ["wrb.fr", FLOW_AGENT_CONTRACT.uploadRpcId, maseQInner, null, null, null, "generic"],
              ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, as29sInner, null, null, null, "generic"]
            ]);
            nextMixedBody = `)]}'\n\n${frames.length}\n${frames}\n`;

            const xhr = new win.XMLHttpRequest();
            xhr.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?${rpcQuery}`);
            xhr.send("mixed");
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        await client.releaseObserver();
        dom.window.close();
      }
    }
  });

  // F53: re-drain observer after check-chips, wait for in-flight as29s requests, and run final correlation drain before attachReferences returns
  it("re-drains observer after check-chips, waits for in-flight as29s requests, and rejects late contradictions on final drain (F53)", async () => {
    const runF53Case = async (mode: "during-check-chips" | "in-flight-after-check" | "late-at-final-drain") => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT53 {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT53;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT53;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT53 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT53();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let seq = 0;
      let activeMediaRequests = 0;
      let postCheckDrainReads = 0;
      let chipChecked = false;
      const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
      const pushContradictoryAs29s = () => {
        seq += 1;
        obsRecords.push({
          seq,
          kind: "as29s",
          url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
          status: 200,
          body: makeAs29sBody(REF_1_ID, "https://lh3.googleusercontent.com/asb/LATE_CONTRADICTION=s0"),
          ts: Date.now()
        });
      };

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
          if (expr.includes("nt:flow-agent:release-observer")) return true;
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:read-observer")) {
            if (mode === "in-flight-after-check" && chipChecked) {
              postCheckDrainReads += 1;
              if (postCheckDrainReads === 2) {
                // In-flight as29s completes on the second post-check drain!
                activeMediaRequests = 0;
                pushContradictoryAs29s();
              }
            }
            const m = /r\.seq > (\d+)/.exec(expr);
            const since = m ? Number(m[1]) : 0;
            return {
              installed: true,
              buildLabel: "b1",
              records: obsRecords.filter((r) => r.seq > since),
              activeStreams: 0,
              activeMediaRequests
            };
          }
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            seq += 1;
            obsRecords.push({
              seq,
              kind: "maseQ",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
              status: 200,
              body: makeMaseQBody(REF_1_ID, safeFileName),
              ts: Date.now()
            });
            if (mode === "in-flight-after-check") {
              activeMediaRequests = 1;
            }
            return true;
          }
          if (expr.includes("nt:flow-agent:check-chips")) {
            chipChecked = true;
            if (mode === "during-check-chips") {
              // Contradictory as29s arrives DURING check-chips while chip is already settled!
              pushContradictoryAs29s();
            }
          }
          if (expr.includes("nt:flow-agent:final-chip-count") && mode === "late-at-final-drain") {
            // Contradictory as29s arrives AFTER upload settled, right during final-chip-count!
            pushContradictoryAs29s();
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        await expect(
          client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          )
        ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
      } finally {
        dom.window.close();
      }
    };

    await runF53Case("during-check-chips");
    await runF53Case("in-flight-after-check");
    await runF53Case("late-at-final-drain");
  });

  // F54: legitimate matching uppercase HTTPS:// URLs normalize cleanly on host, in browser, and during upload correlation
  it("accepts and normalizes legitimate matching uppercase HTTPS:// FIFE URLs across host, browser, and upload correlation (F54)", async () => {
    expect(normalizeFlowChipUrl("HTTPS://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0")).toBe(
      "https://lh3.googleusercontent.com/asb/CHIP_TOKEN"
    );
    expect(normalizeFlowChipUrl("HtTpS://flow.google.com/asb/OPAQUE_TOKEN=s512-rw")).toBe(
      "https://flow.google.com/asb/OPAQUE_TOKEN"
    );

    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar"></div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    class FakeDT54 {
      readonly items = { add: () => {} };
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT54;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT54;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT54 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT54();
      }
    };
    const bar = doc.querySelector(".ingredient-bar")!;
    let seq = 0;
    const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:unstage-ref")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return { installed: true, buildLabel: "b1", records: obsRecords.filter((r) => r.seq > since), activeStreams: 0 };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
          const chip = doc.createElement("flow-ingredient-chip");
          chip.className = "reference-ingredient-chip";
          chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="HTTPS://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
          bar.appendChild(chip);

          seq += 1;
          obsRecords.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(REF_1_ID, safeFileName),
            ts: Date.now()
          });
          seq += 1;
          obsRecords.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: makeAs29sBody(REF_1_ID, "HTTPS://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0"),
            ts: Date.now()
          });
          return true;
        }
        return win.eval(expr);
      },
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const uploaded = await client.attachReferences(
      [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
      undefined,
      { expectedProjectId: PROJECT_ID }
    );
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.chipIdentity).toBe("https://lh3.googleusercontent.com/asb/CHIP_TOKEN");
    dom.window.close();
  });

  // F55: injected window.fetch observer captures string, URL instance, and Request inputs for mixed batchexecute RPC lists
  it("observes fetch() called with string, URL instance, and Request inputs for mixed batchexecute RPC lists (F55)", async () => {
    const mixedUrl = `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}%2C${FLOW_AGENT_CONTRACT.uploadRpcId}`;
    const inputKinds: Array<"string" | "url" | "request"> = ["string", "url", "request"];

    for (const inputKind of inputKinds) {
      const dom = new JSDOM("<!doctype html><html><body></body></html>", {
        url: `https://flow.google.com/project/${PROJECT_ID}`,
        runScripts: "outside-only"
      });
      const win = dom.window as unknown as Window & typeof globalThis & {
        __ntFlowAgentObserver?: {
          records: { kind: string; url: string; body: string }[];
          activeMediaRequests: number;
        };
      };
      const payloadBody = `)]}'\n\n2\n[]\n`;
      win.fetch = (async () => ({
        status: 200,
        clone: () => ({
          text: async () => payloadBody
        })
      })) as unknown as typeof win.fetch;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => win.eval(expr),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };
      const client = new FlowAgentClient({ tab });
      await client.installObserver();

      const arg =
        inputKind === "string"
          ? mixedUrl
          : inputKind === "url"
            ? new win.URL(mixedUrl)
            : { url: mixedUrl };
      await win.fetch(arg as unknown as RequestInfo);
      // Allow clone.text() promise microtasks to flush.
      await Promise.resolve();
      await Promise.resolve();

      expect(win.__ntFlowAgentObserver!.activeMediaRequests).toBe(0);
      expect(win.__ntFlowAgentObserver!.records).toHaveLength(1);
      expect(win.__ntFlowAgentObserver!.records[0]).toMatchObject({
        kind: "maseQ",
        url: mixedUrl,
        body: payloadBody
      });

      await client.releaseObserver();
      dom.window.close();
    }
  });

  // F56: empty, framing-only, and unreadable XHR as29s responses reject opaque-chip settlement while valid unrelated-asset as29s responses remain allowed
  it("rejects empty, framing-only, and unreadable XHR as29s responses while permitting valid as29s responses for other media IDs (F56)", async () => {
    const otherMediaId = "dddddddd-0000-4000-8000-000000000056";

    const runF56Case = async (
      mode: "empty-body" | "framing-only" | "unreadable-xhr" | "valid-other-media"
    ) => {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT56 {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT56;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT56;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT56 }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT56();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let nextMaseQBody = "";
      let nextAs29sBody = "";

      win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
        (this as unknown as { __u: string }).__u = url;
      };
      win.XMLHttpRequest.prototype.send = function () {
        const u = (this as unknown as { __u: string }).__u;
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        Object.defineProperty(this, "status", { configurable: true, value: 200 });
        if (u.includes(FLOW_AGENT_CONTRACT.uploadRpcId)) {
          Object.defineProperty(this, "responseText", { configurable: true, value: nextMaseQBody });
        } else if (mode === "unreadable-xhr") {
          Object.defineProperty(this, "responseType", { configurable: true, value: "arraybuffer" });
          Object.defineProperty(this, "responseText", {
            configurable: true,
            get() {
              throw new Error("InvalidStateError: arraybuffer");
            }
          });
        } else {
          Object.defineProperty(this, "responseText", { configurable: true, value: nextAs29sBody });
        }
        this.dispatchEvent(new win.Event("loadend"));
      };

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            nextMaseQBody = makeMaseQBody(REF_1_ID, safeFileName);
            const xhr1 = new win.XMLHttpRequest();
            xhr1.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`);
            xhr1.send("maseQ");

            nextAs29sBody =
              mode === "empty-body"
                ? ""
                : mode === "framing-only"
                  ? `)]}'\n\n12\n[["di",1]]\n`
                  : mode === "valid-other-media"
                    ? makeAs29sBody(otherMediaId, "https://lh3.googleusercontent.com/asb/OTHER_VALID=s0")
                    : "";
            const xhr2 = new win.XMLHttpRequest();
            xhr2.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`);
            xhr2.send("as29s");
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        if (mode === "valid-other-media") {
          const uploaded = await client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          );
          expect(uploaded).toHaveLength(1);
          expect(uploaded[0]!.chipIdentity).toBe("https://lh3.googleusercontent.com/asb/CHIP_TOKEN");
        } else {
          await expect(
            client.attachReferences(
              [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
              undefined,
              { expectedProjectId: PROJECT_ID }
            )
          ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
        }
      } finally {
        await client.releaseObserver();
        dom.window.close();
      }
    };

    await runF56Case("empty-body");
    await runF56Case("framing-only");
    await runF56Case("unreadable-xhr");
    await runF56Case("valid-other-media");
  });

  // F53 (Round 14): 2-reference upload rejects with FLOW_RPC_CHANGED when a contradictory as29s for ref A is evicted before ref B's initial observer read
  it("detects observer eviction between sequential reference uploads before advancing cursor (F53)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar"></div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    class FakeDT53Evict {
      readonly items = { add: () => {} };
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT53Evict;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDT53Evict;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT53Evict }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDT53Evict();
      }
    };

    const bar = doc.querySelector(".ingredient-bar")!;
    let seq = 0;
    let droppedThroughSeq = 0;
    let refASettled = false;
    let readsAfterRefASettled = 0;
    let pasteCount = 0;
    const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:unstage-ref")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          if (refASettled) {
            readsAfterRefASettled += 1;
            // Read #1 after check-chips is ref A's post-settlement drain (still clean).
            // Read #2 is ref B's INITIAL readObserverSince -> a contradictory as29s at seq=2 was evicted,
            // AND a surviving unrelated record with seq > droppedThroughSeq is returned so that omitting
            // the initial-read eviction check would advance observerCursor past droppedThroughSeq (F58)!
            if (readsAfterRefASettled === 2) {
              droppedThroughSeq = seq + 1;
              seq += 5;
              obsRecords.push({
                seq,
                kind: "as29s",
                url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
                status: 200,
                body: makeAs29sBody("ffffffff-0000-4000-8000-000000000058", "https://lh3.googleusercontent.com/asb/SURVIVING=s0"),
                ts: Date.now()
              });
            }
          }
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return {
            installed: true,
            buildLabel: "b1",
            records: obsRecords.filter((r) => r.seq > since),
            activeStreams: 0,
            activeMediaRequests: 0,
            activeUploadRequests: 0,
            droppedThroughSeq
          };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          pasteCount += 1;
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
          const chip = doc.createElement("flow-ingredient-chip");
          chip.className = "reference-ingredient-chip";
          chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/REF_A_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
          bar.appendChild(chip);

          seq += 1;
          obsRecords.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(REF_1_ID, safeFileName),
            ts: Date.now()
          });
          return true;
        }
        if (expr.includes("nt:flow-agent:check-chips")) {
          refASettled = true;
        }
        return win.eval(expr);
      },
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    try {
      await expect(
        client.attachReferences(
          [
            { key: "r1", label: "Ref A", filename: "ref-a.png", bytes: PNG_BYTES },
            { key: "r2", label: "Ref B", filename: "ref-b.png", bytes: new Uint8Array([...PNG_BYTES, 1]) }
          ],
          undefined,
          { expectedProjectId: PROJECT_ID }
        )
      ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "upload" });
      // Ref B MUST never be pasted because eviction threw on Ref B's initial observer read (F58)!
      expect(pasteCount).toBe(1);
    } finally {
      dom.window.close();
    }
  });

  // F56 (Round 14): fetch and XHR HTTP 503 as29s responses (empty and unreadable bodies) block opaque-chip settlement while valid unrelated-media still succeeds
  it("rejects opaque-chip settlement on fetch and XHR HTTP 503 as29s responses with empty or unreadable bodies (F56)", async () => {
    const otherMediaId = "eeeeeeee-0000-4000-8000-000000000056";
    const modes: Array<
      "xhr-503-empty" | "xhr-503-unreadable" | "fetch-503-empty" | "fetch-503-unreadable" | "valid-other-media"
    > = ["xhr-503-empty", "xhr-503-unreadable", "fetch-503-empty", "fetch-503-unreadable", "valid-other-media"];

    for (const mode of modes) {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-creative-agent-prompt-box>
            <div class="ingredient-bar"></div>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      class FakeDT56Http {
        readonly items = { add: () => {} };
      }
      (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT56Http;
      (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
        clipboardData: FakeDT56Http;
        constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT56Http }) {
          super(type, init);
          this.clipboardData = init?.clipboardData ?? new FakeDT56Http();
        }
      };

      const bar = doc.querySelector(".ingredient-bar")!;
      let nextMaseQBody = "";

      win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
        (this as unknown as { __u: string }).__u = url;
      };
      win.XMLHttpRequest.prototype.send = function () {
        const u = (this as unknown as { __u: string }).__u;
        Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
        if (u.includes(FLOW_AGENT_CONTRACT.uploadRpcId)) {
          Object.defineProperty(this, "status", { configurable: true, value: 200 });
          Object.defineProperty(this, "responseText", { configurable: true, value: nextMaseQBody });
        } else if (mode === "xhr-503-empty") {
          Object.defineProperty(this, "status", { configurable: true, value: 503 });
          Object.defineProperty(this, "responseText", { configurable: true, value: "" });
        } else if (mode === "xhr-503-unreadable") {
          Object.defineProperty(this, "status", { configurable: true, value: 503 });
          Object.defineProperty(this, "responseType", { configurable: true, value: "arraybuffer" });
          Object.defineProperty(this, "responseText", {
            configurable: true,
            get() {
              throw new Error("InvalidStateError: arraybuffer");
            }
          });
        } else if (mode === "valid-other-media") {
          Object.defineProperty(this, "status", { configurable: true, value: 200 });
          Object.defineProperty(this, "responseText", {
            configurable: true,
            value: makeAs29sBody(otherMediaId, "https://lh3.googleusercontent.com/asb/OTHER_VALID=s0")
          });
        }
        this.dispatchEvent(new win.Event("loadend"));
      };

      win.fetch = (async () => ({
        status: 503,
        clone: () => ({
          text: async () => {
            if (mode === "fetch-503-unreadable") {
              throw new Error("Body stream unreadable");
            }
            return "";
          }
        })
      })) as unknown as typeof win.fetch;

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => {
          if (expr.includes("nt:flow-agent:unstage-ref")) return true;
          if (expr.includes("nt:flow-agent:paste-ref")) {
            const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
            const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref.png";
            const chip = doc.createElement("flow-ingredient-chip");
            chip.className = "reference-ingredient-chip";
            chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
            bar.appendChild(chip);

            nextMaseQBody = makeMaseQBody(REF_1_ID, safeFileName);
            const xhr1 = new win.XMLHttpRequest();
            xhr1.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`);
            xhr1.send("maseQ");

            const as29sUrl = `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`;
            if (mode === "fetch-503-empty" || mode === "fetch-503-unreadable") {
              await win.fetch(as29sUrl);
              await Promise.resolve();
              await Promise.resolve();
            } else {
              const xhr2 = new win.XMLHttpRequest();
              xhr2.open("POST", as29sUrl);
              xhr2.send("as29s");
            }
            return true;
          }
          return win.eval(expr);
        },
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      try {
        if (mode === "valid-other-media") {
          const uploaded = await client.attachReferences(
            [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
            undefined,
            { expectedProjectId: PROJECT_ID }
          );
          expect(uploaded).toHaveLength(1);
          expect(uploaded[0]!.chipIdentity).toBe("https://lh3.googleusercontent.com/asb/CHIP_TOKEN");
        } else {
          await expect(
            client.attachReferences(
              [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
              undefined,
              { expectedProjectId: PROJECT_ID }
            )
          ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "upload" });
        }
      } finally {
        await client.releaseObserver();
        dom.window.close();
      }
    }
  });

  // F57: late competing maseQ in mixed maseQ+as29s batches (both RPC orders + %2C) during check-chips AND during final drain triggers FLOW_RPC_CHANGED
  it("detects late competing maseQ uploads in mixed maseQ+as29s batches arriving during check-chips and final drain (F57)", async () => {
    const rpcQueryVariants = [
      `rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId},${FLOW_AGENT_CONTRACT.mediaRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId},${FLOW_AGENT_CONTRACT.uploadRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}%2C${FLOW_AGENT_CONTRACT.mediaRpcId}`,
      `rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}%2C${FLOW_AGENT_CONTRACT.uploadRpcId}`
    ];
    const arrivalWindows: Array<"during-check-chips" | "during-final-drain"> = [
      "during-check-chips",
      "during-final-drain"
    ];

    for (const arrivalWindow of arrivalWindows) {
      for (const rpcQuery of rpcQueryVariants) {
        const dom = new JSDOM(
          `<!doctype html><html><body>
            <flow-creative-agent-prompt-box>
              <div class="ingredient-bar"></div>
              <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            </flow-creative-agent-prompt-box>
          </body></html>`,
          { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
        );
        const win = dom.window as unknown as Window & typeof globalThis;
        const doc = win.document;
        class FakeDT57 {
          readonly items = { add: () => {} };
        }
        (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT57;
        (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
          clipboardData: FakeDT57;
          constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT57 }) {
            super(type, init);
            this.clipboardData = init?.clipboardData ?? new FakeDT57();
          }
        };

        const bar = doc.querySelector(".ingredient-bar")!;
        let nextXhrBody = "";
        let capturedFileName = "ref-1.png";

        win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
          (this as unknown as { __u: string }).__u = url;
        };
        win.XMLHttpRequest.prototype.send = function () {
          Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
          Object.defineProperty(this, "status", { configurable: true, value: 200 });
          Object.defineProperty(this, "responseText", { configurable: true, value: nextXhrBody });
          this.dispatchEvent(new win.Event("loadend"));
        };

        const fireCompetingMixedResponse = () => {
          const competingMaseQInner = JSON.stringify([
            [REF_2_ID, PROJECT_ID, WF_1_ID, 2],
            [null, null, null, [capturedFileName, "image/png"]]
          ]);
          const matchingAs29sInner = JSON.stringify([
            REF_1_ID,
            PROJECT_ID,
            WF_1_ID,
            null,
            null,
            [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0"]
          ]);
          const frames = JSON.stringify([
            ["wrb.fr", FLOW_AGENT_CONTRACT.uploadRpcId, competingMaseQInner, null, null, null, "generic"],
            ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, matchingAs29sInner, null, null, null, "generic"]
          ]);
          nextXhrBody = `)]}'\n\n${frames.length}\n${frames}\n`;
          const xhr = new win.XMLHttpRequest();
          xhr.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?${rpcQuery}`);
          xhr.send("late-mixed-competing");
        };

        const tab: ExtensionTab = {
          evaluate: async (expr: string) => {
            if (expr.includes("nt:flow-agent:unstage-ref")) return true;
            if (expr.includes("nt:flow-agent:paste-ref")) {
              const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
              capturedFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref-1.png";
              const chip = doc.createElement("flow-ingredient-chip");
              chip.className = "reference-ingredient-chip";
              chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
              bar.appendChild(chip);

              nextXhrBody = makeMaseQBody(REF_1_ID, capturedFileName);
              const xhr1 = new win.XMLHttpRequest();
              xhr1.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`);
              xhr1.send("first-maseQ");
              return true;
            }
            if (arrivalWindow === "during-check-chips" && expr.includes("nt:flow-agent:check-chips")) {
              fireCompetingMixedResponse();
            }
            if (arrivalWindow === "during-final-drain" && expr.includes("nt:flow-agent:final-chip-count")) {
              fireCompetingMixedResponse();
            }
            return win.eval(expr);
          },
          navigate: vi.fn(async () => undefined),
          download: vi.fn(async () => PNG_BYTES)
        };

        const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
        try {
          await expect(
            client.attachReferences(
              [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
              undefined,
              { expectedProjectId: PROJECT_ID }
            )
          ).rejects.toMatchObject({ code: "FLOW_RPC_CHANGED", phase: "upload" });
        } finally {
          await client.releaseObserver();
          dom.window.close();
        }
      }
    }
  });

  // F57 (Round 15): activeUploadRequests tracks delayed in-flight mixed maseQ,as29s fetch/XHR requests across BOTH UUID and opaque chips
  it("tracks in-flight activeUploadRequests and throws FLOW_RPC_CHANGED for delayed mixed maseQ,as29s timeouts, competing uploads, HTTP 503, and truncation on both UUID and opaque chips (F57)", async () => {
    const chipModes: Array<"uuid" | "opaque"> = ["uuid", "opaque"];
    const delayedOutcomes: Array<"timeout" | "competing-upload" | "http-503" | "truncated"> = [
      "timeout",
      "competing-upload",
      "http-503",
      "truncated"
    ];

    for (const chipMode of chipModes) {
      for (const outcome of delayedOutcomes) {
        const dom = new JSDOM(
          `<!doctype html><html><body>
            <flow-creative-agent-prompt-box>
              <div class="ingredient-bar"></div>
              <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            </flow-creative-agent-prompt-box>
          </body></html>`,
          { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
        );
        const win = dom.window as unknown as Window & typeof globalThis;
        const doc = win.document;
        class FakeDT57Delay {
          readonly items = { add: () => {} };
        }
        (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDT57Delay;
        (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
          clipboardData: FakeDT57Delay;
          constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDT57Delay }) {
            super(type, init);
            this.clipboardData = init?.clipboardData ?? new FakeDT57Delay();
          }
        };

        const bar = doc.querySelector(".ingredient-bar")!;
        let capturedFileName = "ref-1.png";
        let pendingResolveFetch: ((resp: unknown) => void) | null = null;
        let firstMaseQBody = "";
        let drainPollsAfterFinal = 0;

        win.XMLHttpRequest.prototype.open = function (_method: string, url: string) {
          (this as unknown as { __u: string }).__u = url;
        };
        win.XMLHttpRequest.prototype.send = function () {
          Object.defineProperty(this, "readyState", { configurable: true, value: 4 });
          Object.defineProperty(this, "status", { configurable: true, value: 200 });
          Object.defineProperty(this, "responseText", { configurable: true, value: firstMaseQBody });
          this.dispatchEvent(new win.Event("loadend"));
        };

        win.fetch = (() =>
          new Promise((resolve) => {
            pendingResolveFetch = resolve;
          })) as unknown as typeof win.fetch;

        const startDelayedMixedFetch = () => {
          const mixedUrl = `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}%2C${FLOW_AGENT_CONTRACT.mediaRpcId}`;
          void win.fetch(mixedUrl);
        };

        const completeDelayedMixedFetch = () => {
          if (!pendingResolveFetch) return;
          const resolve = pendingResolveFetch;
          pendingResolveFetch = null;
          if (outcome === "http-503") {
            resolve({
              status: 503,
              clone: () => ({ text: async () => "Service Unavailable" })
            });
            return;
          }
          if (outcome === "truncated") {
            const hugePadding = "x".repeat(210_000);
            resolve({
              status: 200,
              clone: () => ({ text: async () => `)]}'\n\n${hugePadding}` })
            });
            return;
          }
          const competingMaseQInner = JSON.stringify([
            [REF_2_ID, PROJECT_ID, WF_1_ID, 2],
            [null, null, null, [capturedFileName, "image/png"]]
          ]);
          const matchingAs29sInner = JSON.stringify([
            REF_1_ID,
            PROJECT_ID,
            WF_1_ID,
            null,
            null,
            [null, null, null, null, null, null, null, null, null, null, "https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s0"]
          ]);
          const frames = JSON.stringify([
            ["wrb.fr", FLOW_AGENT_CONTRACT.uploadRpcId, competingMaseQInner, null, null, null, "generic"],
            ["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, matchingAs29sInner, null, null, null, "generic"]
          ]);
          resolve({
            status: 200,
            clone: () => ({ text: async () => `)]}'\n\n${frames.length}\n${frames}\n` })
          });
        };

        const tab: ExtensionTab = {
          evaluate: async (expr: string) => {
            if (expr.includes("nt:flow-agent:unstage-ref")) return true;
            if (expr.includes("nt:flow-agent:paste-ref")) {
              const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
              capturedFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref-1.png";
              const chip = doc.createElement("flow-ingredient-chip");
              chip.className = "reference-ingredient-chip";
              if (chipMode === "uuid") {
                chip.setAttribute("data-media-id", REF_1_ID);
                chip.innerHTML = `<flow-image-ingredient-chip data-media-id="${REF_1_ID}"><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://flow-content.google/image/${REF_1_ID}"></button></flow-image-ingredient-chip>`;
              } else {
                chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://lh3.googleusercontent.com/asb/CHIP_TOKEN=s512-rw"></button></flow-image-ingredient-chip>`;
              }
              bar.appendChild(chip);

              firstMaseQBody = makeMaseQBody(REF_1_ID, capturedFileName);
              const xhr1 = new win.XMLHttpRequest();
              xhr1.open("POST", `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`);
              xhr1.send("first-maseQ");
              return true;
            }
            if (expr.includes("nt:flow-agent:final-chip-count")) {
              // Start an in-flight delayed mixed maseQ,as29s fetch right before final drain!
              startDelayedMixedFetch();
            }
            if (expr.includes("nt:flow-agent:read-observer") && pendingResolveFetch && outcome !== "timeout") {
              drainPollsAfterFinal += 1;
              if (drainPollsAfterFinal === 2) {
                completeDelayedMixedFetch();
                for (let m = 0; m < 6; m += 1) {
                  await Promise.resolve();
                }
              }
            }
            return win.eval(expr);
          },
          navigate: vi.fn(async () => undefined),
          download: vi.fn(async () => PNG_BYTES)
        };

        const expectedMessageRe =
          outcome === "timeout"
            ? /Timed out waiting for in-flight Flow upload RPC/
            : outcome === "competing-upload"
              ? /Ambiguous maseQ upload responses/
              : outcome === "http-503"
                ? /HTTP 503/
                : /truncated/i;
        const client = new FlowAgentClient({
          tab,
          pollIntervalMs: 5,
          uploadTimeoutMs: outcome === "timeout" ? 120 : 1_000
        });
        try {
          await expect(
            client.attachReferences(
              [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
              undefined,
              { expectedProjectId: PROJECT_ID }
            )
          ).rejects.toMatchObject({
            code: "FLOW_RPC_CHANGED",
            phase: "upload",
            message: expect.stringMatching(expectedMessageRe)
          });
        } finally {
          await client.releaseObserver();
          dom.window.close();
        }
      }
    }
  });

  // L5 bonus: configureSettings closes .agent-settings-popover reliably before throwing on allowDisableConfirmation: false
  // even when the settings trigger is covered by the popover's overlay backdrop, so subsequent probeContract sees no blocking dialog
  it("closes .agent-settings-popover before throwing on allowDisableConfirmation=false even when backdrop obstructs settings trigger (L5)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
          <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 980, y: 820, width: 40, height: 40, top: 820, left: 980, right: 1020, bottom: 860 })
    });

    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    let backdropEl: HTMLDivElement | null = null;
    let popoverEl: HTMLDivElement | null = null;
    let popoverOpen = false;

    const togglePopover = () => {
      if (!popoverOpen) {
        popoverOpen = true;
        settingsBtn.setAttribute("aria-expanded", "true");
        backdropEl = doc.createElement("div");
        backdropEl.className = "cdk-overlay-backdrop";
        popoverEl = doc.createElement("div");
        popoverEl.className = "agent-settings-popover";
        popoverEl.setAttribute("role", "dialog");
        popoverEl.innerHTML = `
          <flow-confirm-before-generating-toggles>
            <button type="button" role="radio" aria-checked="true">Always info</button>
            <button type="button" role="radio" aria-checked="false">Never info</button>
          </flow-confirm-before-generating-toggles>
          <button type="button" class="image-defaults-row">Image defaults Nano Banana 3, 16:9, 1 output</button>
        `;
        doc.body.appendChild(backdropEl);
        doc.body.appendChild(popoverEl);
      } else {
        popoverOpen = false;
        settingsBtn.setAttribute("aria-expanded", "false");
        backdropEl?.remove();
        backdropEl = null;
        popoverEl?.remove();
        popoverEl = null;
      }
    };
    settingsBtn.addEventListener("click", togglePopover);

    // When the popover is open, elementFromPoint hits the popover's CDK backdrop rather than settingsBtn!
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      popoverOpen && backdropEl ? backdropEl : settingsBtn;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      clickAt: vi.fn(async () => {
        const hit = (doc as unknown as { elementFromPoint: (cx: number, cy: number) => Element | null }).elementFromPoint(
          1000,
          840
        );
        if (hit) {
          hit.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await expect(
      client.configureSettings({
        mediaType: "image",
        confirmBeforeGenerating: "never",
        allowDisableConfirmation: false
      })
    ).rejects.toMatchObject({
      code: "FLOW_CHALLENGE_DETECTED",
      phase: "settings",
      message: expect.stringMatching(/Confirm before generating/i)
    });

    // Popover MUST be closed after configureSettings rejects, so a subsequent probeContract resolves cleanly!
    expect(popoverOpen).toBe(false);
    expect(doc.querySelector(".agent-settings-popover")).toBeNull();
    const probe = await client.probeContract();
    expect(probe.projectId).toBe(PROJECT_ID);
    dom.window.close();
  });

  // F59: closeSettingsPopover verifies disappearance after fallback btn.click() and fails with POSTCONDITION_FAILED when ignored
  it("fails with POSTCONDITION_FAILED when the settings popover ignores fallback close click on normal exit (F59)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
          <button type="button" class="agent-settings-button" aria-expanded="true">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
        <div class="cdk-overlay-backdrop"></div>
        <div class="agent-settings-popover" role="dialog">
          <flow-confirm-before-generating-toggles>
            <button type="button" role="radio" aria-checked="false">Always info</button>
            <button type="button" role="radio" aria-checked="true">Never info</button>
          </flow-confirm-before-generating-toggles>
          <button type="button" class="image-defaults-row">Image defaults Nano Banana 3, 16:9, 1 output</button>
        </div>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 980, y: 820, width: 40, height: 40, top: 820, left: 980, right: 1020, bottom: 860 })
    });
    const backdropEl = doc.querySelector(".cdk-overlay-backdrop") as HTMLDivElement;
    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    let fallbackClicks = 0;
    settingsBtn.addEventListener("click", () => {
      // Deliberately ignore the fallback click so .agent-settings-popover remains visible!
      fallbackClicks += 1;
    });
    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () =>
      backdropEl;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      clickAt: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await expect(
      client.configureSettings({ mediaType: "image", confirmBeforeGenerating: "never" })
    ).rejects.toMatchObject({
      code: "POSTCONDITION_FAILED",
      phase: "settings",
      message: expect.stringMatching(/remained visible/i)
    });
    expect(fallbackClicks).toBe(1);
    dom.window.close();
  });

  // F60: centralized finally closes .agent-settings-popover on confirm verification failure and defaults-dialog-open failure without masking original error
  it("closes .agent-settings-popover in finally on confirm verification failure and defaults-dialog-open failure while retaining original errors (F60)", async () => {
    for (const mode of ["confirm-verify-fail", "defaults-dlg-open-fail"] as const) {
      const dom = new JSDOM(
        `<!doctype html><html><body>
          <flow-header-user-icon></flow-header-user-icon>
          <flow-creative-agent-prompt-box>
            <div class="ProseMirror" role="textbox" contenteditable="true"></div>
            <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
            <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
            <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
          </flow-creative-agent-prompt-box>
        </body></html>`,
        { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
      );
      const win = dom.window as unknown as Window & typeof globalThis;
      const doc = win.document;
      Object.defineProperty(win.HTMLElement.prototype, "innerText", {
        configurable: true,
        get(this: HTMLElement) {
          return this.textContent ?? "";
        }
      });
      const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
      Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
      });
      Object.defineProperty(settingsBtn, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 980, y: 820, width: 40, height: 40, top: 820, left: 980, right: 1020, bottom: 860 })
      });

      let popoverEl: HTMLDivElement | null = null;
      let neverRadio: HTMLButtonElement | null = null;
      let defaultsRowBtn: HTMLButtonElement | null = null;
      let popoverOpen = false;
      const popoverTransitions: ("open" | "close")[] = [];

      settingsBtn.addEventListener("click", () => {
        if (!popoverOpen) {
          popoverOpen = true;
          popoverTransitions.push("open");
          settingsBtn.setAttribute("aria-expanded", "true");
          popoverEl = doc.createElement("div");
          popoverEl.className = "agent-settings-popover";
          popoverEl.setAttribute("role", "dialog");
          popoverEl.innerHTML = `
            <flow-confirm-before-generating-toggles>
              <button type="button" role="radio" aria-checked="${mode === "confirm-verify-fail" ? "true" : "false"}" class="always-radio">Always info</button>
              <button type="button" role="radio" aria-checked="${mode === "confirm-verify-fail" ? "false" : "true"}" class="never-radio">Never info</button>
            </flow-confirm-before-generating-toggles>
            <button type="button" class="image-defaults-row">Image defaults Nano Banana 3, 16:9, ${mode === "defaults-dlg-open-fail" ? "2 outputs" : "1 output"}</button>
          `;
          doc.body.appendChild(popoverEl);
          neverRadio = popoverEl.querySelector("button.never-radio") as HTMLButtonElement;
          defaultsRowBtn = popoverEl.querySelector("button.image-defaults-row") as HTMLButtonElement;
          Object.defineProperty(neverRadio, "getBoundingClientRect", {
            configurable: true,
            value: () => ({ x: 920, y: 428, width: 40, height: 40, top: 428, left: 920, right: 960, bottom: 468 })
          });
          Object.defineProperty(defaultsRowBtn, "getBoundingClientRect", {
            configurable: true,
            value: () => ({ x: 823, y: 505, width: 40, height: 40, top: 505, left: 823, right: 863, bottom: 545 })
          });
          // In confirm-verify-fail: neverRadio click does NOT toggle aria-checked -> verify-confirm fails!
          // In defaults-dlg-open-fail: defaultsRowBtn click does NOT open mat-dialog-container -> !dlg.opened!
        } else {
          popoverOpen = false;
          popoverTransitions.push("close");
          settingsBtn.setAttribute("aria-expanded", "false");
          popoverEl?.remove();
          popoverEl = null;
        }
      });

      (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (
        x: number
      ) => {
        if (x === 1000) return settingsBtn;
        if (x === 940 && neverRadio) return neverRadio;
        if (x === 843 && defaultsRowBtn) return defaultsRowBtn;
        return null;
      };

      const tab: ExtensionTab = {
        evaluate: async (expr: string) => win.eval(expr),
        clickAt: vi.fn(async (x: number, y: number) => {
          const hit = (doc as unknown as { elementFromPoint: (cx: number, cy: number) => Element | null }).elementFromPoint(
            x,
            y
          );
          if (hit) {
            hit.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
          }
        }),
        navigate: vi.fn(async () => undefined),
        download: vi.fn(async () => PNG_BYTES)
      };

      const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
      await expect(
        client.configureSettings({
          mediaType: "image",
          confirmBeforeGenerating: "never",
          allowDisableConfirmation: true
        })
      ).rejects.toMatchObject(
        mode === "confirm-verify-fail"
          ? { code: "POSTCONDITION_FAILED", phase: "settings", message: expect.stringMatching(/Confirm before generating/i) }
          : { code: "FLOW_DOM_CHANGED", phase: "settings", message: expect.stringMatching(/did not open Flow Settings dialog/i) }
      );

      // Centralized finally MUST have closed .agent-settings-popover while preserving the original error!
      expect(popoverOpen).toBe(false);
      expect(popoverTransitions).toEqual(
        mode === "confirm-verify-fail" ? ["open", "close", "open", "close"] : ["open", "close"]
      );
      expect(doc.querySelector(".agent-settings-popover")).toBeNull();
      const probe = await client.probeContract();
      expect(probe.projectId).toBe(PROJECT_ID);
      dom.window.close();
    }
  });

  // L8 + L7: persistent BrowserChannel (activeStreams === 1) completes promptly once all items reach terminal state
  // even with additive unknown Puc tags and trailing as29s settlement, without spinning for batchTimeoutMs
  it("completes promptly on a persistent BrowserChannel (activeStreams=1) with additive unknown Puc tags and settle URL lookup (L7, L8)", async () => {
    let seq = 0;
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    let readCount = 0;
    let markers: string[] = [];
    let lastPasted = "";

    const unknownPuc: unknown[] = new Array(28).fill(null);
    unknownPuc[0] = "evt-thought-meta";
    unknownPuc[16] = ["additive-thought-metadata"];

    const persistentTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Image defaults Nano Banana 3, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          lastPasted = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return { editorFound: true, chips: [], submitDisabled: false, editorTextLength: lastPasted.length || 100, normalizedText: lastPasted };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          readCount += 1;
          if (readCount === 3) {
            // Live Flow persistent BrowserChannel handshake + both succeeded items + additive unknown Puc tag,
            // with as29s for OUT_1_ID now and OUT_2_ID arriving during settle while activeStreams stays 1!
            const handshake = JSON.stringify([[1, ["c", "2Mvy1qixEntH_RzlVHO3rg", "", 8, 15, 30000]]]);
            const handshakeFrame = `${handshake.length}\n${handshake}\n`;
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body:
                handshakeFrame +
                makeStreamFrame(
                  [
                    unknownPuc,
                    makeMucPuc({ mediaId: OUT_1_ID, statusCode: 3, prompt: `${markers[0]!} Shot one` }),
                    makeMucPuc({ mediaId: OUT_2_ID, statusCode: 3, prompt: `${markers[1]!} Shot two` })
                  ],
                  false
                ),
              ts: Date.now()
            });
            seq += 1;
            records.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/PERSIST1=s512-rw"),
              ts: Date.now()
            });
          } else if (readCount === 4) {
            // Trailing as29s arrives during settle while BrowserChannel stays open (activeStreams: 1).
            seq += 1;
            records.push({
              seq,
              kind: "as29s",
              url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
              status: 200,
              body: makeAs29sBody(OUT_2_ID, "https://lh3.googleusercontent.com/asb/PERSIST2=s512-rw"),
              ts: Date.now()
            });
          }
          // Persistent long-polling BrowserChannel NEVER drops activeStreams to 0!
          return {
            installed: true,
            buildLabel: "b1",
            records: records.filter((r) => r.seq > since),
            activeStreams: 1
          };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        return true;
      }),
      clickAt: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({
      tab: persistentTab,
      pollIntervalMs: 5,
      defaultBatchTimeoutMs: 2_000
    });
    const res = await client.runBatch({
      mediaType: "image",
      items: [{ prompt: "Shot one" }, { prompt: "Shot two" }],
      download: true,
      strict: true
    });
    expect(res.items.map((i) => i.mediaId)).toEqual([OUT_1_ID, OUT_2_ID]);
    expect(res.items.every((i) => i.status === "succeeded" && i.bytes?.length === PNG_BYTES.length)).toBe(true);
    expect(res.warnings.some((w) => /additive unknown Flow stream Puc event tag/i.test(w))).toBe(true);
  });

  // L9: prior-turn chat history <flow-image-ingredient-chip> outside composerRoot must NOT pollute composer chip counts
  it("scopes ingredient chip queries strictly inside flow-creative-agent-prompt-box ignoring chat history chips (L9)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <div class="chat-history">
          <flow-ingredient-chip class="reference-ingredient-chip">
            <flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://flow.google.com/asb/PRIOR_TURN_CHIP_1=s512-rw"></button></flow-image-ingredient-chip>
          </flow-ingredient-chip>
          <flow-ingredient-chip class="reference-ingredient-chip">
            <flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://flow.google.com/asb/PRIOR_TURN_CHIP_2=s512-rw"></button></flow-image-ingredient-chip>
          </flow-ingredient-chip>
        </div>
        <flow-creative-agent-prompt-box>
          <div class="ingredient-bar"></div>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
          <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 40, height: 40, top: 100, left: 100, right: 140, bottom: 140 })
    });
    class FakeDTL9 {
      items = { add: (_f: File) => undefined };
      private data = new Map<string, string>();
      setData(t: string, v: string) { this.data.set(t, v); }
      getData(t: string) { return this.data.get(t) ?? ""; }
    }
    (win as unknown as { DataTransfer: unknown }).DataTransfer = FakeDTL9;
    (win as unknown as { ClipboardEvent: unknown }).ClipboardEvent = class extends win.Event {
      clipboardData: FakeDTL9;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean; clipboardData?: FakeDTL9 }) {
        super(type, init);
        this.clipboardData = init?.clipboardData ?? new FakeDTL9();
      }
    };

    const bar = doc.querySelector("flow-creative-agent-prompt-box .ingredient-bar")!;
    const pm = doc.querySelector("flow-creative-agent-prompt-box .ProseMirror")!;
    pm.addEventListener("paste", (ev: Event) => {
      const ce = ev as Event & { clipboardData?: FakeDTL9 };
      const html = ce.clipboardData?.getData("text/html");
      if (html) {
        pm.innerHTML = html;
        for (const chip of pm.querySelectorAll("span.mention-chip")) {
          chip.setAttribute("contenteditable", "false");
        }
      }
    });

    let seq = 0;
    const obsRecords: { seq: number; kind: string; url: string; status: number; body: string; ts: number }[] = [];
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => {
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          return {
            installed: true,
            buildLabel: "b1",
            records: obsRecords.filter((r) => r.seq > since),
            activeStreams: 0,
            activeMediaRequests: 0,
            activeUploadRequests: 0
          };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "ref-1.png";
          const chip = doc.createElement("flow-ingredient-chip");
          chip.className = "reference-ingredient-chip";
          chip.innerHTML = `<flow-image-ingredient-chip><button class="chip-container" aria-busy="false"><img class="chip-image" src="https://flow.google.com/asb/NEW_TURN_CHIP_1=s512-rw"></button></flow-image-ingredient-chip>`;
          bar.appendChild(chip);
          seq += 1;
          obsRecords.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(REF_1_ID, safeFileName),
            ts: Date.now()
          });
          seq += 1;
          obsRecords.push({
            seq,
            kind: "as29s",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.mediaRpcId}`,
            status: 200,
            body: makeAs29sBody(REF_1_ID, "https://flow.google.com/asb/NEW_TURN_CHIP_1=s512-rw"),
            ts: Date.now()
          });
          return true;
        }
        return win.eval(expr);
      },
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    // Even though 2 prior-turn chips sit in .chat-history, probeContract sees ingredientCount === 0!
    const probe = await client.probeContract({ requireCleanComposer: true });
    expect(probe.ingredientCount).toBe(0);
    expect(probe.composerDirty).toBe(false);

    const uploaded = await client.attachReferences(
      [{ key: "r1", label: "Ref 1", filename: "ref-1.png", bytes: PNG_BYTES }],
      undefined,
      { expectedProjectId: PROJECT_ID }
    );
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.mediaId).toBe(REF_1_ID);

    const composed = await client.composeBatchPrompt(
      "image",
      [{ prompt: "Turn 2 scene", referenceKeys: ["r1"] }],
      uploaded
    );
    expect(composed.expectedMentions).toHaveLength(1);
    dom.window.close();
  });

  // L10 + L11: prepareAndSubmitBatch navigates idle clean /project/<id>/chat/<uuid> to /project/<id>
  // before installObserver and tolerates transient Stop->Start submitOrStopButton flicker
  it("navigates idle existing chat thread to fresh project URL before installing observer and settles transient submit button flicker (L10, L11)", async () => {
    const events: string[] = [];
    let currentHref = `https://flow.google.com/project/${PROJECT_ID}/chat/11111111-1111-4111-8111-111111111111`;
    let currentPath = `/project/${PROJECT_ID}/chat/11111111-1111-4111-8111-111111111111`;
    let probeAttempts = 0;

    const baseTab = createMockTab();
    const origEval = baseTab.evaluate;
    const tab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) {
          probeAttempts += 1;
          events.push(`probe:${probeAttempts}:${currentPath}`);
          // Attempt 1: simulate L11 transient missing submitOrStopButton right after prior turn.
          if (probeAttempts === 1) {
            return healthyProbe({
              href: currentHref,
              pathname: currentPath,
              selectors: {
                composerRoot: true,
                editor: true,
                addButton: true,
                settingsButton: true,
                submitOrStopButton: false
              }
            });
          }
          return healthyProbe({ href: currentHref, pathname: currentPath });
        }
        if (expr.includes("nt:flow-agent:install-observer")) {
          events.push(`install-observer:${currentPath}`);
        }
        return origEval(expr);
      }),
      clickAt: baseTab.clickAt,
      navigate: vi.fn(async (url: string) => {
        events.push(`navigate:${url}`);
        currentHref = url;
        currentPath = new URL(url).pathname;
      }),
      download: baseTab.download
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    const prepared = await client.prepareAndSubmitBatch({
      mediaType: "image",
      items: [{ prompt: "Fresh turn shot" }],
      expectedProjectId: PROJECT_ID,
      download: false
    });
    expect(prepared.projectId).toBe(PROJECT_ID);
    expect(tab.navigate).toHaveBeenCalledWith(`https://flow.google.com/project/${PROJECT_ID}/chat/new`, undefined);
    // Navigation MUST occur BEFORE installObserver so the new BrowserChannel XHR is captured!
    const navIdx = events.findIndex((e) => e.startsWith("navigate:"));
    const obsIdx = events.findIndex((e) => e.startsWith("install-observer:"));
    expect(navIdx).toBeGreaterThan(-1);
    expect(obsIdx).toBeGreaterThan(navIdx);
    expect(events[obsIdx]).toBe(`install-observer:/project/${PROJECT_ID}/chat/new`);

    // Safety check: active streaming chat thread MUST NOT navigate away!
    const streamingTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:probe")) {
          return healthyProbe({
            href: `https://flow.google.com/project/${PROJECT_ID}/chat/22222222-2222-4222-8222-222222222222`,
            pathname: `/project/${PROJECT_ID}/chat/22222222-2222-4222-8222-222222222222`,
            isStreaming: true
          });
        }
        return true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const streamingClient = new FlowAgentClient({ tab: streamingTab, pollIntervalMs: 5 });
    await expect(
      streamingClient.prepareAndSubmitBatch({
        mediaType: "image",
        items: [{ prompt: "Should not interrupt active stream" }]
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED", phase: "probe" });
    expect(streamingTab.navigate).not.toHaveBeenCalled();
  });

  // L12: Video defaults dialog selects aspect ratio radio buttons ("crop_9_16 9:16") and exact model label
  it("selects radio-based aspect ratio and exact model label in Video defaults dialog without aspectTrigger dropdown (L12)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
          <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    const settingsBtn = doc.querySelector("button.agent-settings-button") as HTMLButtonElement;
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 500, y: 400, width: 40, height: 40, top: 400, left: 500, right: 540, bottom: 440 })
    });

    const selectedModel = { value: "Omni 1.2 Flash" };
    const selectedRatio = { value: "16:9" };
    const clickedLabels: string[] = [];
    const hitMap = new Map<number, HTMLElement>([[1000, settingsBtn]]);
    Object.defineProperty(settingsBtn, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 980, y: 820, width: 40, height: 40, top: 820, left: 980, right: 1020, bottom: 860 })
    });

    let popoverEl: HTMLDivElement | null = null;
    let dlgEl: HTMLElement | null = null;

    settingsBtn.addEventListener("click", () => {
      if (popoverEl) {
        popoverEl.remove();
        popoverEl = null;
        settingsBtn.setAttribute("aria-expanded", "false");
        return;
      }
      settingsBtn.setAttribute("aria-expanded", "true");
      popoverEl = doc.createElement("div");
      popoverEl.className = "agent-settings-popover";
      popoverEl.setAttribute("role", "dialog");
      popoverEl.innerHTML = `
        <flow-confirm-before-generating-toggles>
          <button type="button" role="radio" aria-checked="false">Always info</button>
          <button type="button" role="radio" aria-checked="true">Never info</button>
        </flow-confirm-before-generating-toggles>
        <button type="button" class="video-defaults-row">Video defaults Omni 1.2 Flash, 16:9, 2 outputs</button>
      `;
      doc.body.appendChild(popoverEl);
      const vRow = popoverEl.querySelector("button.video-defaults-row") as HTMLButtonElement;
      Object.defineProperty(vRow, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ x: 823, y: 505, width: 40, height: 40, top: 505, left: 823, right: 863, bottom: 545 })
      });
      hitMap.set(843, vRow);
      vRow.addEventListener("click", () => {
        popoverEl?.remove();
        popoverEl = null;
        settingsBtn.setAttribute("aria-expanded", "false");
        dlgEl = doc.createElement("mat-dialog-container");
        // Put "[Lower Priority]" FIRST to prove exact match prefers "Veo 3.1 - Lite"!
        dlgEl.innerHTML = `
          <flow-radio-group>
            <button type="button" role="radio" aria-checked="false" class="m-low">Veo 3.1 - Lite [Lower Priority]</button>
            <button type="button" role="radio" aria-checked="false" class="m-veo">Veo 3.1 - Lite</button>
            <button type="button" role="radio" aria-checked="true" class="m-omni">Omni 1.2 Flash</button>
          </flow-radio-group>
          <flow-radio-group>
            <button type="button" role="radio" aria-checked="true" class="r-169">crop_16_9 16:9</button>
            <button type="button" role="radio" aria-checked="false" class="r-916">crop_9_16 9:16</button>
          </flow-radio-group>
          <flow-radio-group>
            <button type="button" role="radio" aria-checked="false" class="o-x1">x1</button>
            <button type="button" role="radio" aria-checked="true" class="o-x2">x2</button>
          </flow-radio-group>
          <button type="button" aria-label="Close" class="dlg-close">Close</button>
        `;
        doc.body.appendChild(dlgEl);
        const wireBtn = (sel: string, x: number, onClick: () => void) => {
          const b = dlgEl!.querySelector(sel) as HTMLButtonElement;
          Object.defineProperty(b, "getBoundingClientRect", {
            configurable: true,
            value: () => ({ x: x - 20, y: 400, width: 40, height: 40, top: 400, left: x - 20, right: x + 20, bottom: 440 })
          });
          hitMap.set(x, b);
          b.addEventListener("click", () => {
            clickedLabels.push((b.textContent ?? "").trim());
            onClick();
          });
        };
        wireBtn(".m-low", 610, () => {
          selectedModel.value = "Veo 3.1 - Lite [Lower Priority]";
        });
        wireBtn(".m-veo", 650, () => {
          selectedModel.value = "Veo 3.1 - Lite";
          dlgEl!.querySelector(".m-omni")!.setAttribute("aria-checked", "false");
          dlgEl!.querySelector(".m-veo")!.setAttribute("aria-checked", "true");
        });
        wireBtn(".r-916", 710, () => {
          selectedRatio.value = "9:16";
          dlgEl!.querySelector(".r-169")!.setAttribute("aria-checked", "false");
          dlgEl!.querySelector(".r-916")!.setAttribute("aria-checked", "true");
        });
        wireBtn(".o-x1", 594, () => {
          dlgEl!.querySelector(".o-x2")!.setAttribute("aria-checked", "false");
          dlgEl!.querySelector(".o-x1")!.setAttribute("aria-checked", "true");
        });
        wireBtn(".dlg-close", 884, () => {
          dlgEl?.remove();
          dlgEl = null;
        });
      });
    });

    (doc as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = (x: number) =>
      hitMap.get(x) ?? null;

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      clickAt: vi.fn(async (x: number, y: number) => {
        const hit = (doc as unknown as { elementFromPoint: (cx: number, cy: number) => Element | null }).elementFromPoint(x, y);
        if (hit) {
          hit.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
        }
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => MP4_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await client.configureSettings({
      mediaType: "video",
      modelLabel: "Veo 3.1 - Lite",
      aspectRatio: "9:16",
      outputCount: 1,
      confirmBeforeGenerating: "never"
    });
    expect(selectedModel.value).toBe("Veo 3.1 - Lite");
    expect(selectedRatio.value).toBe("9:16");
    expect(clickedLabels).toContain("Veo 3.1 - Lite");
    expect(clickedLabels).toContain("crop_9_16 9:16");
    expect(clickedLabels).not.toContain("Veo 3.1 - Lite [Lower Priority]");
    dom.window.close();
  });

  // L13 + video start/end frame & baseMediaId correlation:
  // scheduled (status 6) videos poll fetchMediaUrlByRpc until as29s URL arrives, and timeout if URL never arrives
  it("completes scheduled video items via async as29s polling, correlates baseMediaId/start+end frames, and times out when unresolved (L13)", async () => {
    // 1. Scheduled video resolves via fetchMediaUrlByRpc poll #2 with baseMediaId + start/end frame mentions
    let seq = 0;
    let rpcPolls = 0;
    let submitted = false;
    let markers: string[] = [];
    let pastedHtml = "";
    let pastedPlain = "";
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];

    const videoTab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Video defaults Omni 1.2 Flash, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "frame.png";
          const refId = safeFileName.includes("start") ? REF_1_ID : REF_2_ID;
          seq += 1;
          records.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(refId, safeFileName),
            ts: Date.now()
          });
          return true;
        }
        if (expr.includes("nt:flow-agent:check-chips")) {
          const uploadedIds = records.filter((r) => r.kind === "maseQ").map((r) => (r.body.includes(REF_1_ID) ? REF_1_ID : REF_2_ID));
          return { total: uploadedIds.length, settled: uploadedIds.length, settledMediaIds: uploadedIds, unreadableSettledCount: 0, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:final-chip-count")) {
          return { total: 2, mediaIds: [REF_1_ID, REF_2_ID], unreadableCount: 0 };
        }
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const htmlM = /dt\.setData\("text\/html", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          pastedHtml = htmlM ? (JSON.parse(htmlM[1]!) as string) : "";
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          pastedPlain = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return {
            editorFound: true,
            chips: [
              { mediaId: REF_1_ID, mentionId: REF_1_ID, text: "start-frame-1", contentEditable: "false", isInvalid: false },
              { mediaId: REF_2_ID, mentionId: REF_2_ID, text: "end-frame-2", contentEditable: "false", isInvalid: false }
            ],
            submitDisabled: false,
            editorTextLength: pastedPlain.length,
            normalizedText: pastedPlain
          };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          if (submitted && markers.length > 0 && !records.some((r) => r.kind === "stream")) {
            // Emit video Muc with statusCode 6 ("scheduled"), baseMediaId=REF_1_ID, referenceMediaIds=[REF_2_ID]!
            const muc = makeMucPuc({
              mediaId: OUT_1_ID,
              statusCode: 6,
              mediaTypeCode: 2,
              prompt: `${markers[0]!} Dolly zoom across neon street`,
              referenceMediaIds: [REF_2_ID]
            });
            (muc[19] as unknown[])[9] = REF_1_ID;
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: makeStreamFrame([muc], true),
              ts: Date.now()
            });
          }
          return {
            installed: true,
            buildLabel: "b1",
            records: records.filter((r) => r.seq > since),
            activeStreams: 1,
            activeMediaRequests: 0,
            activeUploadRequests: 0
          };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        if (expr.includes("nt:flow-agent:fetch-as29s")) {
          rpcPolls += 1;
          if (rpcPolls < 2) {
            return null; // Video still rendering on poll 1!
          }
          return makeAs29sBody(OUT_1_ID, "https://lh3.googleusercontent.com/asb/VID_SCHEDULED_1=s512-rw");
        }
        return true;
      }),
      clickAt: vi.fn(async (x: number) => {
        if (x === 1071) {
          submitted = true;
        }
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => MP4_BYTES)
    };

    const client = new FlowAgentClient({ tab: videoTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 2_000 });
    const res = await client.runBatch({
      mediaType: "video",
      references: [
        { key: "start-frame-1", label: "start-frame-1", filename: "start-frame-1.png", bytes: PNG_BYTES },
        { key: "end-frame-2", label: "end-frame-2", filename: "end-frame-2.png", bytes: PNG_BYTES }
      ],
      items: [
        {
          prompt: "Dolly zoom across neon street",
          startFrameKey: "start-frame-1",
          endFrameKey: "end-frame-2"
        }
      ],
      download: true,
      strict: true
    });
    expect(pastedHtml).toContain("as the starting frame and");
    expect(pastedHtml).toContain("as the ending frame.");
    expect(rpcPolls).toBe(2);
    expect(res.items[0]).toMatchObject({
      status: "succeeded",
      mediaId: OUT_1_ID,
      referenceMismatch: false,
      downloadUrl: "https://lh3.googleusercontent.com/asb/VID_SCHEDULED_1=mm,22,15"
    });
    expect(res.items[0]!.bytes).toEqual(MP4_BYTES);

    // 2. Scheduled video whose as29s URL never arrives MUST time out with POSTCONDITION_FAILED!
    const stuckTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Stuck video" })],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origStuckEval = stuckTab.evaluate;
    stuckTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) return null;
      return origStuckEval(expr);
    });
    const stuckClient = new FlowAgentClient({ tab: stuckTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 120 });
    await expect(
      stuckClient.runBatch({ mediaType: "video", items: [{ prompt: "Stuck video" }], download: false })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "observe" });
  });

  // F63: gallery thumbnail img[data-media-id] alone MUST NOT complete a scheduled video; requires verified as29s RPC URL
  it("does not complete a scheduled video from a DOM gallery thumbnail without a verified as29s RPC URL (F63)", async () => {
    let rpcCalls = 0;
    const thumbOnlyTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Thumb only video" })],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origEval = thumbOnlyTab.evaluate;
    thumbOnlyTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:poll-dom")) {
        return {
          isStreaming: false,
          captchaVisible: false,
          unexpectedCards: [],
          // Gallery thumbnail exists for OUT_1_ID, NOT a verified as29s video URL!
          galleryMediaUrls: { [OUT_1_ID]: "https://lh3.googleusercontent.com/asb/THUMBNAIL_ONLY=s512-rw" }
        };
      }
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        rpcCalls += 1;
        return null;
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab: thumbOnlyTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 120 });
    await expect(
      client.runBatch({ mediaType: "video", items: [{ prompt: "Thumb only video" }], download: false })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "observe" });
    expect(rpcCalls).toBeGreaterThanOrEqual(1);
  });

  describe("when Flow reports a failure only on the result tile", () => {
    const REGION =
      "Creating from uploaded videos (editing or extending) isn't available in your region.";
    const REFUND =
      "You will be refunded for this generation. It may take several minutes for your refund to appear.";
    const tile = `<flow-error-tile><div class="error-tile"><mat-icon>warning</mat-icon><div class="error-title">Failed</div>
      <div class="error-subtitle"><span class="cdk-visually-hidden"><span class="error-message-text"> ${REGION}
      </span></span><span class="disclaimer-message">${REFUND} <a href="#">Track refunds</a></span></div></div></flow-error-tile>`;

    /** Run the real page script against a chat whose turn holds `tiles`. */
    const runWithTiles = (options: { tiles: number; videos?: number; otherTurn?: boolean }) => {
      const outputs = [OUT_1_ID, OUT_2_ID].slice(0, options.videos ?? 1);
      const tab = createMockTab({
        customStreamRecords: () => [
          {
            seq: 0,
            kind: "stream",
            streamId: 1,
            url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
            status: 200,
            body: makeStreamFrame(
              outputs.map((mediaId, i) =>
                makeMucPuc({ mediaId, statusCode: 6, mediaTypeCode: 2, prompt: `Edited clip ${i + 1}` })
              ),
              true
            ),
            ts: Date.now()
          }
        ]
      });
      const origEval = tab.evaluate;
      tab.evaluate = vi.fn(async (expr: string) => {
        if (expr.includes("nt:flow-agent:poll-dom")) {
          const marker = options.otherTurn ? "[NTB_OTHER#1/1]" : /\[NTB_[^\]"]+\]/.exec(expr)![0];
          const page = new JSDOM(
            `<flow-chat-feed><section class="feed-section"><p>${marker}</p>${tile.repeat(options.tiles)}</section></flow-chat-feed>`,
            { runScripts: "outside-only" }
          );
          return page.window.eval(expr);
        }
        if (expr.includes("nt:flow-agent:fetch-as29s")) {
          return null;
        }
        return origEval(expr);
      });
      const client = new FlowAgentClient({ tab, pollIntervalMs: 5, defaultBatchTimeoutMs: 200 });
      return client.runBatch({
        mediaType: "video",
        items: outputs.map((_, i) => ({ prompt: `Edited clip ${i + 1}` })),
        download: false
      });
    };

    it("fails the item at once with Flow's own message and refund note", async () => {
      const result = await runWithTiles({ tiles: 1 });
      expect(result.items[0]).toMatchObject({
        status: "failed",
        errorMessage: `Google Flow generation failed: ${REGION} ${REFUND}`
      });
    });

    it("keeps waiting while the tile belongs to another turn or covers only some items", async () => {
      await expect(runWithTiles({ tiles: 1, otherTurn: true })).rejects.toMatchObject({ code: "POSTCONDITION_FAILED" });
      await expect(runWithTiles({ tiles: 1, videos: 2 })).rejects.toMatchObject({ code: "POSTCONDITION_FAILED" });
    });
  });

  // F65: scheduled RPC polling strictly bounds stalled fetch-as29s calls to remaining deadline and escalates mismatched projectId
  it("bounds stalled scheduled-video RPC lookups to batch timeout and escalates mismatched projectId immediately (F65)", async () => {
    // 1. Stalled fetch-as29s never resolves -> bounded by timeoutMs, throws POSTCONDITION_FAILED, does not start second lookup after deadline!
    let stalledRpcCalls = 0;
    let firstRpcStartedAt = 0;
    const stalledTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [
              makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "First video" }),
              makeMucPuc({ mediaId: OUT_2_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Second video" })
            ],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origStalledEval = stalledTab.evaluate;
    stalledTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        stalledRpcCalls += 1;
        if (stalledRpcCalls === 1) {
          firstRpcStartedAt = Date.now();
        }
        return new Promise(() => {
          // Never resolves — simulates hung fetch-as29s RPC!
        });
      }
      return origStalledEval(expr);
    });

    const stalledClient = new FlowAgentClient({ tab: stalledTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 150 });
    await expect(
      stalledClient.runBatch({
        mediaType: "video",
        items: [{ prompt: "First video" }, { prompt: "Second video" }],
        download: false
      })
    ).rejects.toMatchObject({ code: "POSTCONDITION_FAILED", phase: "observe" });
    // Should finish close to timeoutMs (not hang) and NOT start a lookup for OUT_2_ID after deadline expired!
    expect(firstRpcStartedAt).toBeGreaterThan(0);
    expect(Date.now() - firstRpcStartedAt).toBeLessThan(1_000);
    expect(stalledRpcCalls).toBe(1);

    // 2. Mismatched projectId returned by fetchMediaUrlByRpc escalates immediately as FLOW_RPC_CHANGED!
    const spoofedTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Spoofed video" })],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origSpoofEval = spoofedTab.evaluate;
    spoofedTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        const inner = JSON.stringify([
          OUT_1_ID,
          "99999999-9999-4999-8999-999999999999",
          WF_1_ID,
          null,
          null,
          ["https://lh3.googleusercontent.com/asb/SPOOFED=s512-rw"]
        ]);
        const payload = JSON.stringify([["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, inner, null, null, null, "generic"]]);
        return `)]}'\n\n${payload.length}\n${payload}\n`;
      }
      return origSpoofEval(expr);
    });

    const spoofClient = new FlowAgentClient({ tab: spoofedTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 1_000 });
    await expect(
      spoofClient.runBatch({ mediaType: "video", items: [{ prompt: "Spoofed video" }], download: false })
    ).rejects.toMatchObject({
      code: "FLOW_RPC_CHANGED",
      phase: "observe",
      message: expect.stringMatching(/mismatched projectId/i)
    });
  });

  // F66: resetComposer scopes button.add-menu-trigger.add-menu-trigger-active strictly inside composerRoot
  it("scopes add-menu-trigger close inside flow-creative-agent-prompt-box during resetComposer (F66)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="unrelated-toolbar">
          <button type="button" class="add-menu-trigger add-menu-trigger-active external-trigger">External</button>
        </div>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger add-menu-trigger-active owned-trigger" aria-label="Add ingredients to the prompt box">Add</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      { url: `https://flow.google.com/project/${PROJECT_ID}`, runScripts: "outside-only" }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 40, height: 40, top: 100, left: 100, right: 140, bottom: 140 })
    });
    const externalBtn = doc.querySelector("button.external-trigger") as HTMLButtonElement;
    const ownedBtn = doc.querySelector("button.owned-trigger") as HTMLButtonElement;
    let externalClicks = 0;
    let ownedClicks = 0;
    externalBtn.addEventListener("click", () => {
      externalClicks += 1;
    });
    ownedBtn.addEventListener("click", () => {
      ownedClicks += 1;
      ownedBtn.classList.remove("add-menu-trigger-active");
    });

    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => PNG_BYTES)
    };
    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await client.resetComposer();
    expect(externalClicks).toBe(0);
    expect(ownedClicks).toBe(1);
    dom.window.close();
  });

  // F62 (client probe): visible editor with hidden Start/Stop button on existing chat route fails probe and NEVER navigates
  it("refuses to navigate away from an existing chat route when Start/Stop button is hidden in the DOM (F62)", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body>
        <flow-header-user-icon></flow-header-user-icon>
        <flow-creative-agent-prompt-box>
          <div class="ProseMirror" role="textbox" contenteditable="true"></div>
          <button type="button" class="add-menu-trigger" aria-label="Add ingredients to the prompt box">Add</button>
          <button type="button" class="agent-settings-button" aria-expanded="false">Settings</button>
          <button type="button" class="generate-icon-button" aria-label="Start generation" style="display:none">Submit</button>
        </flow-creative-agent-prompt-box>
      </body></html>`,
      {
        url: `https://flow.google.com/project/${PROJECT_ID}/chat/dddddddd-dddd-4ddd-8ddd-dddddddddddd`,
        runScripts: "outside-only"
      }
    );
    const win = dom.window as unknown as Window & typeof globalThis;
    const doc = win.document;
    Object.defineProperty(win.HTMLElement.prototype, "innerText", {
      configurable: true,
      get(this: HTMLElement) {
        return this.textContent ?? "";
      }
    });
    Object.defineProperty(win.HTMLElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 100, y: 100, width: 40, height: 40, top: 100, left: 100, right: 140, bottom: 140 })
    });
    const hiddenSubmit = doc.querySelector("button.generate-icon-button") as HTMLElement;
    Object.defineProperty(hiddenSubmit, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 })
    });

    const navigate = vi.fn(async () => undefined);
    const tab: ExtensionTab = {
      evaluate: async (expr: string) => win.eval(expr),
      navigate,
      download: vi.fn(async () => PNG_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5 });
    await expect(
      client.prepareAndSubmitBatch({
        mediaType: "image",
        items: [{ prompt: "Should fail probe without navigating" }]
      })
    ).rejects.toMatchObject({
      code: "FLOW_DOM_CHANGED",
      phase: "probe",
      diagnostics: expect.objectContaining({
        missingSelectors: ["submitOrStopButton"]
      })
    });
    expect(navigate).not.toHaveBeenCalled();
    dom.window.close();
  });

  // F63 (direct correlateBatchResponses): scheduled video with thumbnail-only fifeUrlByMediaId and omitted verifiedRpcUrlByMediaId stays failed
  it("does not mark a scheduled video succeeded in correlateBatchResponses when verifiedRpcUrlByMediaId is omitted (F63)", () => {
    const muc: FlowMucEvent = {
      mediaId: OUT_1_ID,
      statusCode: 6,
      status: "scheduled",
      mediaTypeCode: 2,
      mediaType: "video",
      aspectRatio: "16:9",
      collectionId: null,
      errorCode: null,
      workflowId: WF_1_ID,
      baseMediaId: null,
      referenceMediaIds: [],
      prompt: "[NTB_F63#1/1] Scheduled clip",
      modelUsageKey: null,
      replacesMediaId: null,
      creditCost: null,
      errorMessage: null
    };
    const res = correlateBatchResponses({
      mediaType: "video",
      items: [{ id: "vid-1", prompt: "Scheduled clip" }],
      itemMarkers: ["[NTB_F63#1/1]"],
      uploadedRefs: [],
      mucByMediaId: new Map([[OUT_1_ID, muc]]),
      fifeUrlByMediaId: new Map([[OUT_1_ID, "https://lh3.googleusercontent.com/asb/THUMB_ONLY=s512-rw"]])
    });
    expect(res.items[0]).toMatchObject({
      status: "failed",
      mediaId: OUT_1_ID,
      downloadUrl: null
    });
  });

  // F65 (caller abort during stalled RPC): aborting before deadline propagates caller's abort reason immediately (never masked as POSTCONDITION_FAILED)
  it("propagates caller AbortSignal immediately when a scheduled-video RPC lookup stalls before deadline (F65)", async () => {
    const abortCtrl = new AbortController();
    const abortReason = new Error("caller cancelled mid-rpc");
    abortReason.name = "AbortError";

    const stalledTab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Cancel me" })],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origEval = stalledTab.evaluate;
    let abortScheduledAt = 0;
    stalledTab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        abortScheduledAt = Date.now();
        setTimeout(() => abortCtrl.abort(abortReason), 25);
        return new Promise(() => {
          // Ignores AbortSignal and timeoutMs completely!
        });
      }
      return origEval(expr);
    });

    const client = new FlowAgentClient({ tab: stalledTab, pollIntervalMs: 5, defaultBatchTimeoutMs: 5_000 });
    await expect(
      client.runBatch(
        { mediaType: "video", items: [{ prompt: "Cancel me" }], download: false },
        abortCtrl.signal
      )
    ).rejects.toThrow("caller cancelled mid-rpc");
    expect(abortScheduledAt).toBeGreaterThan(0);
    expect(Date.now() - abortScheduledAt).toBeLessThan(1_000);
  });

  // L15: video as29s selection ignores /image/ poster thumbnails and keeps polling until /video/ MP4 URL arrives
  it("selects /video/ URL over /image/ poster thumbnails in as29s polling and ignores /video/ for image batches (L15)", async () => {
    const posterUrl = `https://storage.googleapis.com/ai-sandbox-videofx/image/${OUT_1_ID}?Expires=123`;
    const videoUrl = `https://flow-content.google/video/${OUT_1_ID}?Expires=456&Signature=abc`;
    const asbUrl = "https://lh3.googleusercontent.com/asb/TOKEN123=s512-rw";

    expect(selectFlowMediaUrlForType([posterUrl], "video")).toBeNull();
    expect(selectFlowMediaUrlForType([posterUrl, videoUrl], "video")).toBe(videoUrl);
    expect(selectFlowMediaUrlForType([asbUrl], "video")).toBe(asbUrl);
    expect(selectFlowMediaUrlForType(["https://storage.googleapis.com/ai-sandbox-videofx/image/poster.mp4"], "video")).toBeNull();
    expect(selectFlowMediaUrlForType(["https://storage.googleapis.com/bucket/audio/clip"], "video")).toBeNull();
    expect(selectFlowMediaUrlForType(["https://storage.googleapis.com/bucket/video"], "video")).toBeNull();
    expect(selectFlowMediaUrlForType([videoUrl], "image")).toBeNull();
    expect(selectFlowMediaUrlForType([videoUrl, posterUrl], "image")).toBe(posterUrl);
    expect(selectFlowMediaUrlForType(["https://storage.googleapis.com/bucket/audio/clip"], "image")).toBeNull();
    expect(selectFlowMediaUrlForType(["https://storage.googleapis.com/bucket/image"], "image")).toBeNull();

    let rpcPoll = 0;
    const downloadedUrls: string[] = [];
    const tab = createMockTab({
      customStreamRecords: () => [
        {
          seq: 0,
          kind: "stream",
          streamId: 1,
          url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
          status: 200,
          body: makeStreamFrame(
            [makeMucPuc({ mediaId: OUT_1_ID, statusCode: 6, mediaTypeCode: 2, prompt: "Neon skateboarder" })],
            true
          ),
          ts: Date.now()
        }
      ]
    });
    const origEval = tab.evaluate;
    tab.evaluate = vi.fn(async (expr: string) => {
      if (expr.includes("nt:flow-agent:fetch-as29s")) {
        rpcPoll += 1;
        // Poll 1: Flow returns ONLY the /image/ JPEG poster while video is rendering -> must keep polling!
        // Poll 2: Flow returns [posterUrl, videoUrl] -> index 0 is still JPEG poster, index 1 is real MP4 video!
        const urls = rpcPoll === 1 ? [posterUrl] : [posterUrl, videoUrl];
        const inner = JSON.stringify([OUT_1_ID, PROJECT_ID, WF_1_ID, null, null, urls]);
        const payload = JSON.stringify([["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, inner, null, null, null, "generic"]]);
        return `)]}'\n\n${payload.length}\n${payload}\n`;
      }
      return origEval(expr);
    });
    tab.download = vi.fn(async (url: string) => {
      downloadedUrls.push(url);
      return MP4_BYTES;
    });

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5, defaultBatchTimeoutMs: 2_000 });
    const res = await client.runBatch({
      mediaType: "video",
      items: [{ prompt: "Neon skateboarder" }],
      download: true,
      strict: true
    });
    expect(rpcPoll).toBe(2);
    expect(downloadedUrls).toEqual([videoUrl]);
    expect(res.items[0]).toMatchObject({
      status: "succeeded",
      mediaId: OUT_1_ID,
      downloadUrl: videoUrl
    });
    expect(res.items[0]!.bytes).toEqual(MP4_BYTES);
  });

  // L16: video Muc extracts end-frame UUIDs from explicit protobuf frame slots [9, 11, 12, 16] while preserving strict F4 bidirectional check
  it("extracts video start/end frame UUIDs from explicit Muc frame slots while ignoring prompt/identifier slots (L16)", () => {
    const rawMuc = new Array(20).fill(null);
    rawMuc[0] = OUT_1_ID;
    rawMuc[1] = 6; // scheduled
    rawMuc[2] = 2; // video
    rawMuc[5] = PROJECT_ID; // collectionId — must NOT leak into frameMediaIds
    rawMuc[8] = WF_1_ID; // workflowId — must NOT leak into frameMediaIds
    rawMuc[9] = REF_1_ID; // baseMediaId (start frame)
    rawMuc[10] = [];
    rawMuc[11] = REF_2_ID; // end frame in explicit slot [11]
    rawMuc[13] = `[NTB_L16#1/1] Push in from start to end mentioning ${OUT_2_ID} in prompt text`;

    const parsed = parseMucEvent(rawMuc);
    expect(parsed.baseMediaId).toBe(REF_1_ID);
    expect(parsed.frameMediaIds).toEqual([REF_1_ID, REF_2_ID]);
    // Prompt UUID OUT_2_ID, collectionId PROJECT_ID, workflowId WF_1_ID, and mediaId OUT_1_ID are NOT in frameMediaIds!
    expect(parsed.frameMediaIds).not.toContain(OUT_2_ID);
    expect(parsed.frameMediaIds).not.toContain(PROJECT_ID);
    expect(parsed.frameMediaIds).not.toContain(WF_1_ID);
    expect(parsed.frameMediaIds).not.toContain(OUT_1_ID);

    // Subsequent partial update with ONLY start frame [REF_1_ID] preserves full union [REF_1_ID, REF_2_ID] across reduceMucEvents (L16a)!
    const partialFollowUp = new Array(20).fill(null);
    partialFollowUp[0] = OUT_1_ID;
    partialFollowUp[1] = 3; // success
    partialFollowUp[2] = 2;
    partialFollowUp[9] = REF_1_ID;
    const reduced = reduceMucEvents([parsed, parseMucEvent(partialFollowUp)]);
    const merged = reduced.get(OUT_1_ID)!;
    expect(merged.baseMediaId).toBe(REF_1_ID);
    expect(merged.frameMediaIds).toEqual([REF_1_ID, REF_2_ID]);

    // Slot [9] duplicating workflowId/collectionId/mediaId or non-UUID is rejected from baseMediaId (L16b)!
    const dupBaseRaw = new Array(20).fill(null);
    dupBaseRaw[0] = OUT_1_ID;
    dupBaseRaw[1] = 6;
    dupBaseRaw[2] = 2;
    dupBaseRaw[8] = WF_1_ID;
    dupBaseRaw[9] = WF_1_ID;
    const dupBaseParsed = parseMucEvent(dupBaseRaw);
    expect(dupBaseParsed.baseMediaId).toBeNull();
    expect(dupBaseParsed.frameMediaIds).toBeUndefined();

    const nonUuidBaseRaw = [...dupBaseRaw];
    nonUuidBaseRaw[9] = "not-a-uuid";
    expect(parseMucEvent(nonUuidBaseRaw).baseMediaId).toBeNull();

    const uploadedRefs: UploadedFlowReference[] = [
      { key: "start-frame-1", label: "start-frame-1", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "start.png" },
      { key: "end-frame-2", label: "end-frame-2", mediaId: REF_2_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "end.png" }
    ];
    const okCorr = correlateBatchResponses({
      mediaType: "video",
      items: [{ id: "v1", prompt: "Push in from start to end", startFrameKey: "start-frame-1", endFrameKey: "end-frame-2" }],
      itemMarkers: ["[NTB_L16#1/1]"],
      uploadedRefs,
      mucByMediaId: reduced,
      fifeUrlByMediaId: new Map([[OUT_1_ID, `https://flow-content.google/video/${OUT_1_ID}?Expires=1`]]),
      verifiedRpcUrlByMediaId: new Map([[OUT_1_ID, `https://flow-content.google/video/${OUT_1_ID}?Expires=1`]])
    });
    expect(okCorr.items[0]!.referenceMismatch).toBe(false);
    expect(okCorr.items[0]!.observedReferenceMediaIds).toEqual([REF_1_ID, REF_2_ID]);

    // Strict F4 bidirectional check still catches an unexpected extra UUID in slot [12]!
    const extraRaw = [...rawMuc];
    extraRaw[12] = [OUT_3_ID];
    const extraReduced = reduceMucEvents([parseMucEvent(extraRaw)]);
    const mismatchCorr = correlateBatchResponses({
      mediaType: "video",
      items: [{ id: "v1", prompt: "Push in from start to end", startFrameKey: "start-frame-1", endFrameKey: "end-frame-2" }],
      itemMarkers: ["[NTB_L16#1/1]"],
      uploadedRefs,
      mucByMediaId: extraReduced,
      fifeUrlByMediaId: new Map([[OUT_1_ID, `https://flow-content.google/video/${OUT_1_ID}?Expires=1`]]),
      verifiedRpcUrlByMediaId: new Map([[OUT_1_ID, `https://flow-content.google/video/${OUT_1_ID}?Expires=1`]])
    });
    expect(mismatchCorr.items[0]!.referenceMismatch).toBe(true);
  });

  // L16b: i2v / i2v_fl video turns emit empty Muc.referenceMediaIds [] and report authoritative start/end frames in as29s payload[5][6][1][1]
  it("extracts authoritative start/end frame UUIDs from as29s payload[5][6][1][1] for frames-to-video correlation (L16b)", async () => {
    const makeVideoAs29sWithFrames = (
      mediaId: string,
      urls: string[],
      frameTuples: unknown[]
    ): string => {
      const p5 = new Array(7).fill(null);
      p5[0] = urls;
      p5[6] = [null, [null, frameTuples]];
      const inner = JSON.stringify([mediaId, PROJECT_ID, WF_1_ID, null, null, p5]);
      const payload = JSON.stringify([["wrb.fr", FLOW_AGENT_CONTRACT.mediaRpcId, inner, null, null, null, "generic"]]);
      return `)]}'\n\n${payload.length}\n${payload}\n`;
    };

    const videoUrl = `https://flow-content.google/video/${OUT_1_ID}?Expires=999`;
    // 1. Parser extracts [1=start, 2=end] UUIDs while excluding roleCode != 1|2, mediaId, projectId, workflowId, and non-UUIDs
    const rawAs29s = makeVideoAs29sWithFrames(
      OUT_1_ID,
      [`https://storage.googleapis.com/ai-sandbox-videofx/image/${OUT_1_ID}?Expires=1`, videoUrl],
      [
        [null, 1, REF_1_ID],
        [null, 2, REF_2_ID],
        [null, 1, PROJECT_ID], // excluded projectId
        [null, 2, OUT_1_ID], // excluded mediaId
        [null, 9, OUT_3_ID], // ignored non-frame roleCode
        [null, 1, "not-a-uuid"]
      ]
    );
    const parsedEntries = parseBatchExecuteMediaResponses(rawAs29s);
    expect(parsedEntries[0]!.inputMediaIds).toEqual([REF_1_ID, REF_2_ID]);

    // 2. End-to-end i2v_fl runBatch with Muc.referenceMediaIds=[] and as29s payload[5][6][1][1] -> 0 referenceMismatch!
    let seq = 0;
    let submitted = false;
    let markers: string[] = [];
    let pastedPlain = "";
    const records: { seq: number; kind: string; streamId?: number; url: string; status: number; body: string; ts: number }[] = [];
    const tab: ExtensionTab = {
      evaluate: vi.fn(async (expr: string): Promise<unknown> => {
        if (expr.includes("nt:flow-agent:probe")) return healthyProbe();
        if (expr.includes("nt:flow-agent:install-observer")) return { installed: true, seq, buildLabel: "b1" };
        if (expr.includes("nt:flow-agent:release-observer")) return true;
        if (expr.includes("nt:flow-agent:dialog-guard")) return { captchaVisible: false, blockingDialog: null };
        if (expr.includes("nt:flow-agent:close-add-menu")) return false;
        if (expr.includes("nt:flow-agent:settings-btn")) return { x: 1000, y: 840, expanded: false };
        if (expr.includes("nt:flow-agent:read-popover")) {
          return {
            opened: true,
            confirmButtons: [
              { label: "Always info", checked: false, x: 746, y: 448 },
              { label: "Never info", checked: true, x: 940, y: 448 }
            ],
            defaultsRow: { text: "Video defaults Omni 1.2 Flash, 16:9, 1 output", x: 843, y: 525 },
            modeOptions: []
          };
        }
        if (expr.includes("nt:flow-agent:paste-ref")) {
          const fnM = /new File\(\[data\], ("[^"]+")/.exec(expr);
          const safeFileName = fnM ? (JSON.parse(fnM[1]!) as string) : "frame.png";
          const refId = safeFileName.includes("start") ? REF_1_ID : REF_2_ID;
          seq += 1;
          records.push({
            seq,
            kind: "maseQ",
            url: `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${FLOW_AGENT_CONTRACT.uploadRpcId}`,
            status: 200,
            body: makeMaseQBody(refId, safeFileName),
            ts: Date.now()
          });
          return true;
        }
        if (expr.includes("nt:flow-agent:check-chips")) {
          const ids = records.filter((r) => r.kind === "maseQ").map((r) => (r.body.includes(REF_1_ID) ? REF_1_ID : REF_2_ID));
          return { total: ids.length, settled: ids.length, settledMediaIds: ids, unreadableSettledCount: 0, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:final-chip-count")) {
          return { total: 2, mediaIds: [REF_1_ID, REF_2_ID], unreadableCount: 0 };
        }
        if (expr.includes("nt:flow-agent:compose-batch")) {
          const plainM = /dt\.setData\("text\/plain", ("(?:\\.|[^"\\])*")\)/.exec(expr);
          const plainText = plainM ? (JSON.parse(plainM[1]!) as string) : expr;
          pastedPlain = plainText.replace(/\s+/g, " ").trim();
          markers = [...new Set(plainText.match(/\[NTB_[A-Z0-9]+#\d+\/\d+\]/g) ?? [])];
          return { editorFound: true };
        }
        if (expr.includes("nt:flow-agent:verify-compose")) {
          return {
            editorFound: true,
            chips: [
              { mediaId: REF_1_ID, mentionId: REF_1_ID, text: "start-frame-1", contentEditable: "false", isInvalid: false },
              { mediaId: REF_2_ID, mentionId: REF_2_ID, text: "end-frame-2", contentEditable: "false", isInvalid: false }
            ],
            submitDisabled: false,
            editorTextLength: pastedPlain.length,
            normalizedText: pastedPlain
          };
        }
        if (expr.includes("nt:flow-agent:submit-rect")) return { x: 1071, y: 840, disabled: false };
        if (expr.includes("nt:flow-agent:start-check")) {
          return { isStreaming: true, captchaVisible: false, blockingDialog: null, snackbar: null };
        }
        if (expr.includes("nt:flow-agent:read-observer")) {
          const m = /r\.seq > (\d+)/.exec(expr);
          const since = m ? Number(m[1]) : 0;
          if (submitted && markers.length > 0 && !records.some((r) => r.kind === "stream")) {
            // Live Flow i2v_fl emits EMPTY referenceMediaIds [] and baseMediaId null on Muc!
            seq += 1;
            records.push({
              seq,
              kind: "stream",
              streamId: 1,
              url: `https://flow.google.com${FLOW_AGENT_CONTRACT.streamChannelPath}`,
              status: 200,
              body: makeStreamFrame(
                [
                  makeMucPuc({
                    mediaId: OUT_1_ID,
                    statusCode: 6,
                    mediaTypeCode: 2,
                    prompt: `${markers[0]!} Morph from start to end`,
                    referenceMediaIds: []
                  })
                ],
                true
              ),
              ts: Date.now()
            });
          }
          return {
            installed: true,
            buildLabel: "b1",
            records: records.filter((r) => r.seq > since),
            activeStreams: 1,
            activeMediaRequests: 0,
            activeUploadRequests: 0
          };
        }
        if (expr.includes("nt:flow-agent:poll-dom")) {
          return { isStreaming: false, captchaVisible: false, unexpectedCards: [], galleryMediaUrls: {} };
        }
        if (expr.includes("nt:flow-agent:fetch-as29s")) {
          return rawAs29s;
        }
        return true;
      }),
      clickAt: vi.fn(async (x: number) => {
        if (x === 1071) submitted = true;
      }),
      navigate: vi.fn(async () => undefined),
      download: vi.fn(async () => MP4_BYTES)
    };

    const client = new FlowAgentClient({ tab, pollIntervalMs: 5, defaultBatchTimeoutMs: 2_000 });
    const res = await client.runBatch({
      mediaType: "video",
      references: [
        { key: "start-frame-1", label: "start-frame-1", filename: "start-frame-1.png", bytes: PNG_BYTES },
        { key: "end-frame-2", label: "end-frame-2", filename: "end-frame-2.png", bytes: PNG_BYTES }
      ],
      items: [
        {
          prompt: "Morph from start to end",
          startFrameKey: "start-frame-1",
          endFrameKey: "end-frame-2"
        }
      ],
      download: true,
      strict: true
    });
    expect(res.items[0]).toMatchObject({
      status: "succeeded",
      mediaId: OUT_1_ID,
      referenceMismatch: false,
      observedReferenceMediaIds: [REF_1_ID, REF_2_ID],
      downloadUrl: videoUrl
    });

    // 3. Strict F4 check: if as29s payload[5][6][1][1] drops endFrame (only [start]), referenceMismatch is STILL true!
    const missingEndCorr = correlateBatchResponses({
      mediaType: "video",
      items: [{ id: "v1", prompt: "Morph", startFrameKey: "start-frame-1", endFrameKey: "end-frame-2" }],
      itemMarkers: ["[NTB_L16B#1/1]"],
      uploadedRefs: [
        { key: "start-frame-1", label: "start-frame-1", mediaId: REF_1_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "start.png" },
        { key: "end-frame-2", label: "end-frame-2", mediaId: REF_2_ID, projectId: PROJECT_ID, workflowId: WF_1_ID, fileName: "end.png" }
      ],
      mucByMediaId: new Map([
        [
          OUT_1_ID,
          {
            mediaId: OUT_1_ID,
            statusCode: 6,
            status: "scheduled",
            mediaTypeCode: 2,
            mediaType: "video",
            aspectRatio: "16:9",
            collectionId: null,
            errorCode: null,
            workflowId: WF_1_ID,
            baseMediaId: null,
            referenceMediaIds: [],
            prompt: "[NTB_L16B#1/1] Morph",
            modelUsageKey: null,
            replacesMediaId: null,
            creditCost: null,
            errorMessage: null
          }
        ]
      ]),
      fifeUrlByMediaId: new Map([[OUT_1_ID, videoUrl]]),
      verifiedRpcUrlByMediaId: new Map([[OUT_1_ID, videoUrl]]),
      rpcInputMediaIdsByMediaId: new Map([[OUT_1_ID, [REF_1_ID]]])
    });
    expect(missingEndCorr.items[0]!.referenceMismatch).toBe(true);
  });
});

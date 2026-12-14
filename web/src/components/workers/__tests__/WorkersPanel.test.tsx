import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import WorkersPanel from "../WorkersPanel";
import { useWorkers, useWorkerHealth } from "../../../hooks/useWorkers";
import type {
  WorkerInstance,
  WorkerProfile,
  WorkerHealth
} from "../../../hooks/useWorkers";

jest.mock("../../../hooks/useWorkers", () => ({
  useWorkers: jest.fn(),
  // Default: workers report healthy so existing lifecycle tests behave as
  // before (Attach enabled for a `running` worker). Individual tests override.
  useWorkerHealth: jest.fn(() => ({ data: { healthy: true } }))
}));

const mockUseWorkers = useWorkers as jest.MockedFunction<typeof useWorkers>;
const mockUseWorkerHealth = useWorkerHealth as jest.MockedFunction<
  typeof useWorkerHealth
>;

/** Build a minimal UseQueryResult-shaped value carrying just the probe data. */
const healthResult = (health: WorkerHealth | undefined) =>
  ({ data: health }) as ReturnType<typeof useWorkerHealth>;

const makeProfile = (overrides: Partial<WorkerProfile> = {}): WorkerProfile => ({
  id: "p-1",
  name: "hf-a40",
  target: "runpod",
  image: "ghcr.io/nodetool/worker:0.7.3",
  spec: {},
  token_policy: "generate",
  idle_timeout_minutes: 15,
  max_lifetime_minutes: null,
  created_at: "2026-06-08T00:00:00Z",
  updated_at: "2026-06-08T00:00:00Z",
  ...overrides
});

const makeInstance = (
  overrides: Partial<WorkerInstance> = {}
): WorkerInstance => ({
  id: "i-1",
  profile_name: "hf-a40",
  target: "runpod",
  provider_ref: "pod-abc",
  ws_url: "wss://pod-abc-7777.proxy.runpod.net",
  token: "tok",
  status: "running",
  attached_to: null,
  created_at: "2026-06-08T00:00:00Z",
  last_activity_at: "2026-06-08T00:00:00Z",
  estimated_cost_usd: 0.5,
  ...overrides
});

const makeHookValue = (
  overrides: Partial<ReturnType<typeof useWorkers>> = {}
): ReturnType<typeof useWorkers> => ({
  profiles: [makeProfile()],
  instances: [makeInstance()],
  activeWorker: null,
  // The panel only consumes loading flags off the query objects.
  profilesQuery: { isLoading: false } as ReturnType<
    typeof useWorkers
  >["profilesQuery"],
  instancesQuery: { isLoading: false } as ReturnType<
    typeof useWorkers
  >["instancesQuery"],
  apiKeyStatus: { runpod: true, vast: true, verda: true },
  comfyPresets: [],
  gpuAvailability: [],
  startComfyPreset: jest.fn(async () => makeInstance()),
  createProfile: jest.fn(async () => makeProfile()),
  deleteProfile: jest.fn(async () => undefined),
  provision: jest.fn(async () => makeInstance()),
  stop: jest.fn(async () => makeInstance({ status: "stopped" })),
  resume: jest.fn(async () => makeInstance({ status: "running" })),
  terminate: jest.fn(async () => makeInstance({ status: "terminated" })),
  stopAll: jest.fn(async () => undefined),
  attach: jest.fn(async () => ({ wsUrl: "wss://x", token: "t" })),
  detach: jest.fn(async () => undefined),
  reconcile: jest.fn(async () => ({
    orphans: [],
    liveCount: 0,
    estimatedCostUsd: 0
  })),
  ...overrides
});

const renderPanel = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <WorkersPanel />
    </ThemeProvider>
  );

describe("WorkersPanel", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseWorkerHealth.mockReturnValue(healthResult({ healthy: true }));
  });

  describe("one-click models", () => {
    const preset = {
      id: "minimax-h3",
      label: "MiniMax H3",
      profileName: "ComfyUI MiniMax H3",
      gpus: ["NVIDIA RTX PRO 4500 Blackwell", "NVIDIA GeForce RTX 5090"],
      hourlyUsd: { min: 0.72, max: 1.19 },
      maxLifetimeMinutes: 120
    };

    it("starts a model with one click", async () => {
      const startComfyPreset = jest.fn(async () => makeInstance());
      mockUseWorkers.mockReturnValue(
        makeHookValue({ instances: [], comfyPresets: [preset], startComfyPreset })
      );
      renderPanel();
      expect(screen.getByText(/Quick start: ComfyUI on RunPod/)).toBeInTheDocument();
      expect(screen.getByText(/ready ComfyUI server/i)).toBeInTheDocument();
      expect(screen.getByText("$0.72–$1.19/hr")).toBeInTheDocument();
      expect(screen.getByText("NVIDIA RTX PRO 4500 Blackwell")).toBeInTheDocument();
      expect(screen.getByText("NVIDIA GeForce RTX 5090")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /MiniMax H3/ }));
      expect(startComfyPreset).toHaveBeenCalledWith("minimax-h3");
    });

    it("shows the RunPod stock of each preset GPU", () => {
      mockUseWorkers.mockReturnValue(
        makeHookValue({
          instances: [],
          comfyPresets: [preset],
          gpuAvailability: [
            {
              id: "NVIDIA RTX PRO 4500 Blackwell",
              displayName: "RTX PRO 4500",
              secure: "Low",
              community: "High"
            },
            {
              id: "NVIDIA GeForce RTX 5090",
              displayName: "RTX 5090",
              secure: null,
              community: null
            }
          ]
        })
      );
      renderPanel();
      expect(screen.getByText("RTX PRO 4500")).toBeInTheDocument();
      expect(screen.getByText("High stock")).toBeInTheDocument();
      expect(screen.getByText("RTX 5090")).toBeInTheDocument();
      expect(screen.getByText("Out of stock")).toBeInTheDocument();
    });

    it("refuses a second pod while the model runs", () => {
      mockUseWorkers.mockReturnValue(
        makeHookValue({
          instances: [makeInstance({ profile_name: preset.profileName })],
          comfyPresets: [preset]
        })
      );
      renderPanel();
      expect(screen.getByRole("button", { name: /MiniMax H3/ })).toBeDisabled();
    });

    it("offers the URL and no attach on a ready ComfyUI pod", () => {
      mockUseWorkerHealth.mockReturnValue(
        healthResult({ healthy: true, comfyEndpoint: "https://p-8188.proxy" })
      );
      mockUseWorkers.mockReturnValue(makeHookValue());
      renderPanel();
      expect(
        screen.queryByRole("button", { name: /attach/i })
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /copy/i })
      ).toBeInTheDocument();
    });
  });

  it("renders an instance row with status, cost, and an actions menu", () => {
    mockUseWorkers.mockReturnValue(makeHookValue());
    renderPanel();

    expect(screen.getByText("hf-a40")).toBeInTheDocument();
    // A healthy `running` worker is presented as "ready" (probe answered).
    expect(screen.getByText(/ready/i)).toBeInTheDocument();
    // The row and the header both show the hourly rate.
    expect(screen.getAllByText("$0.50/hr")).toHaveLength(2);
    expect(screen.getByText(/\$[\d.,]+ · [\d:]+/)).toBeInTheDocument();
    expect(screen.getByText("pod-abc")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /more actions/i })
    ).toBeInTheDocument();
  });

  it("shows a booting state and disables Attach until the worker is healthy", () => {
    mockUseWorkerHealth.mockReturnValue(healthResult({ healthy: false }));
    mockUseWorkers.mockReturnValue(makeHookValue());
    renderPanel();

    // The running-but-not-answering worker reads as booting, not ready.
    // ("Booting…" appears on both the status chip and the Attach button.)
    expect(screen.getAllByText(/booting/i).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/worker is still loading/i)
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /attach worker i-1/i })
    ).toBeDisabled();
  });

  it("enables Attach once the worker reports healthy", () => {
    mockUseWorkerHealth.mockReturnValue(healthResult({ healthy: true }));
    mockUseWorkers.mockReturnValue(makeHookValue());
    renderPanel();

    expect(screen.getByText(/ready/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /attach worker i-1/i })
    ).toBeEnabled();
  });

  it("Stop button calls stop with the instance id", async () => {
    const value = makeHookValue();
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: /more actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^stop$/i }));

    expect(value.stop).toHaveBeenCalledWith("i-1");
  });

  it("Terminate button confirms then calls terminate", async () => {
    const value = makeHookValue();
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: /more actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^terminate$/i }));

    expect(value.terminate).not.toHaveBeenCalled();
    expect(screen.getByText("Terminate worker?")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^terminate$/i }));

    await waitFor(() => {
      expect(value.terminate).toHaveBeenCalledWith("i-1");
    });
  });

  it("Terminate does nothing when the confirm is cancelled", async () => {
    const value = makeHookValue();
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: /more actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^terminate$/i }));
    await userEvent.click(screen.getByRole("button", { name: /^cancel$/i }));

    expect(value.terminate).not.toHaveBeenCalled();
  });

  it("a paused (stopped) worker shows Resume, which calls resume", async () => {
    const value = makeHookValue({
      instances: [makeInstance({ status: "stopped" })]
    });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    // Paused rows are shown (so they can be resumed) and offer Resume, not Stop.
    await userEvent.click(screen.getByRole("button", { name: /more actions/i }));
    expect(
      screen.queryByRole("menuitem", { name: /^stop$/i })
    ).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(
      screen.getByRole("button", { name: /resume worker i-1/i })
    );

    expect(value.resume).toHaveBeenCalledWith("i-1");
  });

  it("hides terminated workers", () => {
    mockUseWorkers.mockReturnValue(
      makeHookValue({ instances: [makeInstance({ status: "terminated" })] })
    );
    renderPanel();

    expect(screen.getByText(/no workers running/i)).toBeInTheDocument();
  });

  it("provision dialog calls provision with the chosen profile", async () => {
    const value = makeHookValue({ instances: [] });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /start worker/i })
    );

    // Dialog opens; the profile select defaults to the only profile.
    await userEvent.click(
      screen.getByRole("button", { name: /^start$/i })
    );

    await waitFor(() => {
      expect(value.provision).toHaveBeenCalledWith("hf-a40");
    });
  });

  it("offers worker setup when there are no profiles yet", async () => {
    mockUseWorkers.mockReturnValue(
      makeHookValue({ profiles: [], instances: [] })
    );
    renderPanel();

    expect(screen.getByText(/run graphs on a rented gpu/i)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /^set up a worker$/i })
    );
    // The setup form opens directly, not an empty profile picker.
    expect(
      screen.getByRole("button", { name: /^create and start$/i })
    ).toBeInTheDocument();
  });

  it("Start worker opens the setup form when there are no profiles", async () => {
    mockUseWorkers.mockReturnValue(
      makeHookValue({ profiles: [], instances: [] })
    );
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /^start worker$/i })
    );
    expect(
      screen.getByRole("button", { name: /^create and start$/i })
    ).toBeInTheDocument();
  });

  it("asks for the provider key before starting a worker without one", async () => {
    mockUseWorkers.mockReturnValue(
      makeHookValue({
        instances: [],
        apiKeyStatus: { runpod: false, vast: true, verda: true }
      })
    );
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /^start worker$/i })
    );
    expect(screen.getByText(/add your runpod api key/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^start$/i })).toBeDisabled();
  });

  it("attaches a worker it started once the worker answers", async () => {
    // A health probe the test can flip, re-rendering the rows that read it.
    let healthy = false;
    const listeners = new Set<() => void>();
    mockUseWorkerHealth.mockImplementation(() => {
      const [, rerender] = React.useReducer((n: number) => n + 1, 0);
      React.useEffect(() => {
        listeners.add(rerender);
        return () => {
          listeners.delete(rerender);
        };
      }, []);
      return healthResult({ healthy });
    });
    const value = makeHookValue({
      instances: [makeInstance({ status: "running" })]
    });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /^start worker$/i })
    );
    await userEvent.click(screen.getByRole("button", { name: /^start$/i }));
    await waitFor(() => expect(value.provision).toHaveBeenCalledWith("hf-a40"));

    // Still booting: nothing to attach to yet.
    expect(screen.getByText(/attaches when it is ready/i)).toBeInTheDocument();
    expect(value.attach).not.toHaveBeenCalled();

    act(() => {
      healthy = true;
      listeners.forEach((notify) => notify());
    });

    await waitFor(() => expect(value.attach).toHaveBeenCalledWith("i-1"));
    expect(value.attach).toHaveBeenCalledTimes(1);
  });

  it("does not attach on its own when the user started nothing", () => {
    const value = makeHookValue();
    mockUseWorkers.mockReturnValue(value);
    renderPanel();
    expect(value.attach).not.toHaveBeenCalled();
  });

  it("shows an empty hint when no workers are live", () => {
    mockUseWorkers.mockReturnValue(makeHookValue({ instances: [] }));
    renderPanel();

    expect(screen.getByText(/no workers running/i)).toBeInTheDocument();
  });

  it("Attach button calls attach with the instance id", async () => {
    const value = makeHookValue();
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /attach worker i-1/i })
    );

    expect(value.attach).toHaveBeenCalledWith("i-1");
  });

  it("shows a Detach button for the attached worker and calls detach", async () => {
    const value = makeHookValue({
      instances: [makeInstance({ status: "attached", attached_to: "local" })],
      activeWorker: makeInstance({ status: "attached", attached_to: "local" })
    });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    // The attached worker exposes Detach, not Attach.
    expect(
      screen.queryByRole("button", { name: /attach worker i-1/i })
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /detach worker i-1/i })
    );

    expect(value.detach).toHaveBeenCalledTimes(1);
  });

  it("surfaces an error banner when an action rejects, then clears it", async () => {
    const failingStop = jest.fn(async () => {
      throw new Error("boom: pod already gone");
    });
    const value = makeHookValue({ stop: failingStop });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: /more actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^stop$/i }));

    await waitFor(() => {
      expect(screen.getByText(/boom: pod already gone/i)).toBeInTheDocument();
    });

    // Dismiss clears the banner.
    await userEvent.click(screen.getByRole("button", { name: /close/i }));
    await waitFor(() => {
      expect(
        screen.queryByText(/boom: pod already gone/i)
      ).not.toBeInTheDocument();
    });
  });

  it("shows total estimated live cost in the header", () => {
    mockUseWorkers.mockReturnValue(
      makeHookValue({
        instances: [
          makeInstance({ id: "i-1", estimated_cost_usd: 0.5 }),
          makeInstance({ id: "i-2", estimated_cost_usd: 0.25 })
        ]
      })
    );
    renderPanel();

    expect(screen.getByText(/\$0\.75\/hr/)).toBeInTheDocument();
  });

  it("Reconcile and Stop all sit inside the header overflow menu and trigger actions", async () => {
    const reconcile = jest.fn(async () => ({
      orphans: [
        {
          providerRef: "pod-x",
          target: "runpod" as const,
          status: "running" as const
        }
      ],
      liveCount: 2,
      estimatedCostUsd: 1.23
    }));
    const stopAll = jest.fn(async () => undefined);
    const value = makeHookValue({ reconcile, stopAll });
    mockUseWorkers.mockReturnValue(value);
    renderPanel();

    // Everyday header omits direct Reconcile / Stop all buttons.
    expect(
      screen.queryByRole("button", { name: /^reconcile$/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^stop all$/i })
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: /more worker actions/i })
    );
    await userEvent.click(screen.getByRole("menuitem", { name: /reconcile/i }));

    expect(reconcile).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.getByText(/1 orphaned worker/i)).toBeInTheDocument();
    });

    await userEvent.click(
      screen.getByRole("button", { name: /more worker actions/i })
    );
    await userEvent.click(screen.getByRole("menuitem", { name: /stop all/i }));
    expect(stopAll).toHaveBeenCalledTimes(1);
  });

  it("opens the Manage Profiles dialog from the header", async () => {
    mockUseWorkers.mockReturnValue(makeHookValue());
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: /manage profiles/i })
    );

    expect(
      screen.getByRole("button", { name: /^create profile$/i })
    ).toBeInTheDocument();
  });
});

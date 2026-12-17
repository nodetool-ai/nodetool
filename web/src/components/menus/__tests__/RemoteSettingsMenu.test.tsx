import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  useQuery
} from "@tanstack/react-query";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";
import RemoteSettingsMenuComponent from "../RemoteSettingsMenu";
import useRemoteSettingsStore from "../../../stores/RemoteSettingStore";
import {
  useNotificationStore,
  type NotificationStore
} from "../../../stores/NotificationStore";
import { stub } from "../../../test-utils/doubles";

// jest hoists `jest.mock` above the imports, so a factory may only reach
// out-of-scope names that begin with `mock`.
const mockIsFunction = <T,>(
  value: T
): value is Extract<T, (...args: never[]) => unknown> =>
  typeof value === "function";

jest.mock("../../../stores/RemoteSettingStore");
jest.mock("../../../stores/NotificationStore");
jest.mock("../../common/ExternalLink", () => {
  return function MockExternalLink({
    href,
    children,
    tooltipText
  }: React.ComponentProps<"a"> & { tooltipText?: string }) {
    return (
      <a href={href} title={tooltipText}>
        {children}
      </a>
    );
  };
});
jest.mock("../settingsMenuStyles", () => ({
  __esModule: true,
  getSharedSettingsStyles: () => ({}),
  settingsStyles: () => ({})
}));

// Mock MUI components to avoid theme complexity
jest.mock("@mui/material", () => ({
  ...jest.requireActual("@mui/material"),
  Button: ({ children, onClick, ...props }: React.ComponentProps<"button">) => (
    <button onClick={onClick} {...props}>{children}</button>
  ),
  TextField: ({
    label,
    value,
    onChange,
    children,
    helperText,
    ...props
  }: React.ComponentProps<"input"> & {
    label?: string;
    helperText?: React.ReactNode;
  }) => (
    <div data-testid="TextField">
      {label && <span className="textfield-label">{label}</span>}
      <input {...props} value={value || ""} onChange={onChange} />
      {helperText && <p>{helperText}</p>}
      {children}
    </div>
  ),
  Typography: ({ children, ...props }: React.ComponentProps<"span">) => (
    <span {...props}>{children}</span>
  ),
  Select: ({ children, ...props }: React.ComponentProps<"select">) => (
    <select {...props} data-testid="Select">{children}</select>
  ),
  MenuItem: ({ children, ...props }: React.ComponentProps<"option">) => (
    <option {...props}>{children}</option>
  ),
  FormControl: ({ children, ...props }: React.ComponentProps<"div">) => (
    <div {...props}>{children}</div>
  ),
  InputLabel: ({ children, ...props }: React.ComponentProps<"label">) => (
    <label {...props}>{children}</label>
  )
}));

const mockUseRemoteSettingsStore = useRemoteSettingsStore as jest.MockedFunction<
  typeof useRemoteSettingsStore
>;
const mockUseNotificationStore = useNotificationStore as jest.MockedFunction<
  typeof useNotificationStore
>;

const mockRemoteSettingsStore = {
  fetchSettings: jest.fn(),
  updateSettings: jest.fn(),
  getSettingValue: jest.fn(),
  setSettingValue: jest.fn()
};

const mockNotificationStore = stub<NotificationStore>({
  addNotification: jest.fn()
});

const theme = mockTheme;
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false },
    mutations: { retry: false }
  }
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <ThemeProvider theme={theme}>{children}</ThemeProvider>
  </QueryClientProvider>
);

describe("RemoteSettingsMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.clear();

    // Mock useRemoteSettingsStore to handle both selector and non-selector calls
    mockUseRemoteSettingsStore.mockImplementation((selector?) => {
      if (mockIsFunction(selector)) {
        // Handle selector calls
        const storeState = {
          ...mockRemoteSettingsStore,
          settings: [],
          settingsByGroup: new Map(),
          isLoading: false,
          error: null
        };
        return selector(storeState);
      }
      // Handle non-selector calls (backward compatibility)
      return mockRemoteSettingsStore as any;
    });

    mockUseNotificationStore.mockImplementation(<T,>(selector?: (state: NotificationStore) => T) => {
      if (mockIsFunction(selector)) {
        return selector(mockNotificationStore);
      }
      return mockNotificationStore as any;
    });

    mockRemoteSettingsStore.fetchSettings.mockResolvedValue([]);
  });

  describe("Filtering Secrets", () => {
    it("should not display secret settings", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "API_KEY",
          group: "API Services",
          description: "API key for external service",
          is_secret: true,
          value: "********",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Request timeout in seconds",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        // Non-secret setting should be visible (label is sentence-cased)
        expect(screen.getByText("Timeout")).toBeInTheDocument();
        expect(screen.getByText("Request timeout in seconds")).toBeInTheDocument();

        // Secret setting should NOT be visible
        expect(screen.queryByText("API_KEY")).not.toBeInTheDocument();
        expect(
          screen.queryByText("API key for external service")
        ).not.toBeInTheDocument();
      });
    });

    it("should not include secret settings in update", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "API_KEY",
          group: "API Services",
          description: "API key",
          is_secret: true,
          value: "********",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Timeout",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);
      mockRemoteSettingsStore.updateSettings.mockResolvedValue(undefined);
      const user = userEvent.setup();

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        expect(screen.getByDisplayValue("30")).toBeInTheDocument();
      });

      // Update the non-secret setting
      const timeoutInput = screen.getByDisplayValue("30");
      await user.clear(timeoutInput);
      await user.type(timeoutInput, "60");

      // Save settings
      const saveButton = screen.getByRole("button", { name: /save changes/i });
      await user.click(saveButton);

      await waitFor(() => {
        // Should only update non-secret settings
        expect(mockRemoteSettingsStore.updateSettings).toHaveBeenCalledWith(
          {
            TIMEOUT: "60"
          },
          expect.anything()
        );

        // Secret settings should NOT be included in the settings object
        expect(mockRemoteSettingsStore.updateSettings).not.toHaveBeenCalledWith(
          expect.objectContaining({
            API_KEY: expect.anything()
          }),
          expect.anything()
        );
      });
    });

    it("should filter secrets from sidebar sections", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "API_KEY",
          group: "Secrets",
          description: "API key",
          is_secret: true,
          value: "********",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "DB_HOST",
          group: "Database",
          description: "Database host",
          is_secret: false,
          value: "localhost",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // Non-secret setting renders; the save bar stays hidden without edits.
      await waitFor(() => {
        expect(screen.getByDisplayValue("localhost")).toBeInTheDocument();
      });
      expect(
        screen.queryByRole("button", { name: /save changes/i })
      ).not.toBeInTheDocument();
    });

    it("should remove empty groups after filtering secrets", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "API_KEY",
          group: "Secrets",
          description: "API key",
          is_secret: true,
          value: "********",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        // Should show "No settings available" since all settings are secrets
        expect(screen.getByText("No settings available")).toBeInTheDocument();
      });
    });
  });

  describe("Non-Secret Settings Display", () => {
    it("should display settings component without errors", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Request timeout",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // Component should render without throwing
      await waitFor(() => {
        expect(screen.getByDisplayValue("30")).toBeInTheDocument();
      });
    });
  });

  describe("Update Functionality", () => {
    it("should call updateSettings without throwing errors", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Timeout",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);
      mockRemoteSettingsStore.updateSettings.mockResolvedValue(undefined);
      const user = userEvent.setup();

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // The save bar only appears once a field is edited.
      const input = await screen.findByDisplayValue("30");
      expect(
        screen.queryByRole("button", { name: /save changes/i })
      ).not.toBeInTheDocument();

      await user.clear(input);
      await user.type(input, "60");

      const saveButton = await screen.findByRole("button", { name: /save changes/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(mockRemoteSettingsStore.updateSettings).toHaveBeenCalledWith(
          { TIMEOUT: "60" },
          expect.anything()
        );
      });
    });

    it("refetches warm model lists when only a provider URL setting is saved", async () => {
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue([
        {
          package_name: "nodetool",
          env_var: "LLAMA_CPP_URL",
          group: "LlamaCpp",
          description: "Base URL for the llama.cpp server",
          is_secret: false,
          value: "http://127.0.0.1:9999",
          enum: null
        }
      ]);
      mockRemoteSettingsStore.updateSettings.mockResolvedValue(undefined);
      // The picker's model query: fresh for five minutes, no focus refetch.
      const fetchModels = jest
        .fn<Promise<string[]>, []>()
        .mockResolvedValueOnce([])
        .mockResolvedValue(["qwen3-8b"]);
      const ModelProbe = () => {
        const { data } = useQuery({
          queryKey: ["language-models", "llama_cpp"],
          queryFn: fetchModels,
          staleTime: 5 * 60 * 1000,
          refetchOnWindowFocus: false
        });
        return <output aria-label="models">{(data ?? []).join(",")}</output>;
      };
      const user = userEvent.setup();

      render(
        <>
          <ModelProbe />
          <RemoteSettingsMenuComponent />
        </>,
        { wrapper }
      );
      await waitFor(() => expect(fetchModels).toHaveBeenCalledTimes(1));

      const input = await screen.findByDisplayValue("http://127.0.0.1:9999");
      await user.clear(input);
      await user.type(input, "http://127.0.0.1:8080");
      await user.click(
        await screen.findByRole("button", { name: /save changes/i })
      );

      await waitFor(() => {
        expect(mockRemoteSettingsStore.updateSettings).toHaveBeenCalledWith(
          { LLAMA_CPP_URL: "http://127.0.0.1:8080" },
          {}
        );
      });
      expect(await screen.findByLabelText("models")).toHaveTextContent(
        "qwen3-8b"
      );
      expect(fetchModels).toHaveBeenCalledTimes(2);
    });

    it("hides the save bar until there are unsaved edits", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Timeout",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);
      const user = userEvent.setup();

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // No edits yet — sticky save bar is hidden.
      await waitFor(() => {
        expect(screen.getByDisplayValue("30")).toBeInTheDocument();
      });
      expect(
        screen.queryByRole("button", { name: /save changes/i })
      ).not.toBeInTheDocument();

      // Edit a field — the bar appears.
      const input = screen.getByDisplayValue("30");
      await user.clear(input);
      await user.type(input, "45");
      expect(
        await screen.findByRole("button", { name: /save changes/i })
      ).toBeInTheDocument();
    });

    it("discards unsaved edits back to the saved value", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "TIMEOUT",
          group: "Configuration",
          description: "Timeout",
          is_secret: false,
          value: "30",
          enum: null
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);
      const user = userEvent.setup();

      render(<RemoteSettingsMenuComponent />, { wrapper });

      const input = await screen.findByDisplayValue("30");
      await user.clear(input);
      await user.type(input, "45");
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Discard" }));

      expect(screen.getByDisplayValue("30")).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /save changes/i })
      ).not.toBeInTheDocument();
      expect(mockRemoteSettingsStore.updateSettings).not.toHaveBeenCalled();
    });
  });

  describe("Edge Cases", () => {
    it("should render component with mixed settings", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "SETTING1",
          group: "Group1",
          description: "Setting 1",
          is_secret: false,
          value: "value1",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "SECRET1",
          group: "Group1",
          description: "Secret 1",
          is_secret: true,
          value: "********",
          enum: null
        }
      ];

      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // Non-secret setting renders (secret filtered out)
      await waitFor(() => {
        expect(screen.getByDisplayValue("value1")).toBeInTheDocument();
      });
    });

    it("should render component with empty settings", async () => {
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue([]);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      // Component should render "No settings available" message
      await waitFor(() => {
        expect(screen.getByText("No settings available")).toBeInTheDocument();
      });
    });
  });

  describe("OAuth flows removed", () => {
    // Phase 1 moved the OpenAI / HuggingFace OAuth connect flows to the API
    // Keys tab. The Integrations panel must never render those affordances.
    it("renders no OAuth connect affordances", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "VLLM_BASE_URL",
          group: "vLLM",
          description: "vLLM endpoint",
          is_secret: false,
          value: "http://localhost:8000",
          enum: null
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        expect(screen.getByDisplayValue("http://localhost:8000")).toBeInTheDocument();
      });

      // No OAuth sign-in / authentication sections belong here anymore.
      expect(screen.queryByText(/sign in with/i)).not.toBeInTheDocument();
      expect(
        screen.queryByText(/openai authentication/i)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/huggingface authentication/i)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /disconnect/i })
      ).not.toBeInTheDocument();
    });
  });

  describe("Meta-section grouping", () => {
    // Registry groups map onto stable meta-section headings; the panel must
    // render those headings (not raw backend group names) and keep its order.
    it("groups registry settings under their meta-section headings", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "VLLM_BASE_URL",
          group: "vLLM",
          description: "vLLM endpoint",
          is_secret: false,
          value: "http://localhost:8000",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "KIE_API_KEY",
          group: "KIE",
          description: "Kie.ai key",
          is_secret: false,
          value: "kie-value",
          enum: null
        },
        {
          package_name: "nodetool",
          env_var: "NODE_SUPABASE_URL",
          group: "NodeSupabase",
          description: "Supabase URL",
          is_secret: false,
          value: "https://supabase.co",
          enum: null
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        expect(screen.getByDisplayValue("http://localhost:8000")).toBeInTheDocument();
      });

      // Meta-section headings render in the fixed order (the raw group names
      // "vLLM", "KIE", "NodeSupabase" must not appear as section headings).
      expect(screen.getByText("Local model servers")).toBeInTheDocument();
      expect(screen.getByText("Provider options")).toBeInTheDocument();
      expect(screen.getByText("Data & storage")).toBeInTheDocument();
    });

    it("renders unmapped registry groups under the catch-all Other section", async () => {
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "SOMETHING_NEW",
          group: "SomethingNew",
          description: "A future registry group",
          is_secret: false,
          value: "value",
          enum: null
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(<RemoteSettingsMenuComponent />, { wrapper });

      await waitFor(() => {
        expect(screen.getByText("Other")).toBeInTheDocument();
      });
    });

    it("leads Library search with status and folds technical model overrides behind Advanced model settings", async () => {
      const user = userEvent.setup();
      const mockSettings = [
        {
          package_name: "nodetool",
          env_var: "NODETOOL_SEARCH_SEMANTIC",
          group: "Library Search",
          description: "Enable semantic indexing",
          is_secret: false,
          value: "",
          enum: ["on", "off"]
        },
        {
          package_name: "nodetool",
          env_var: "NODETOOL_SEARCH_EMBEDDING_PROVIDER",
          group: "Library Search",
          description: "Choose the provider used for semantic indexing",
          is_secret: false,
          value: "",
          enum: ["local", "openai"]
        }
      ];
      mockRemoteSettingsStore.fetchSettings.mockResolvedValue(mockSettings);

      render(
        <RemoteSettingsMenuComponent
          only={["search-provider", "library-search"]}
        />,
        { wrapper }
      );

      expect(await screen.findByText("Library search")).toBeInTheDocument();
      expect(screen.getByText("Web search")).toBeInTheDocument();
      expect(screen.getByText("Semantic search")).toBeInTheDocument();
      // Raw technical embedding provider override stays folded until expanded.
      expect(screen.queryByText("Embedding provider")).not.toBeInTheDocument();
      await user.click(
        screen.getByRole("button", { name: /Advanced model settings/i })
      );
      expect(screen.getByText("Embedding provider")).toBeInTheDocument();
      // Unset enum fields render an explicit automatic default option rather than blank.
      expect(
        screen.getAllByRole("option", { name: "Default (automatic)" }).length
      ).toBeGreaterThanOrEqual(2);
      // Unconfigured web search uses a calm status chip with no raw cross mark.
      expect(screen.getByText("Not configured")).toBeInTheDocument();
      expect(screen.queryByText(/✗/)).not.toBeInTheDocument();
    });
  });
});

// Providers: chat with the TypeScript provider classes in a QuickJS guest,
// with no server (design sections 7.9 and 8.8, D19 to D22). This first slice
// has listProviders, listModels and chat. embed and generate fail with
// Unsupported.
#pragma once

#include "nodetool/core/result.h"
#include "nodetool/providers/secret_source.h"

#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <stop_token>
#include <string>
#include <string_view>
#include <vector>

struct sockaddr;

namespace nodetool {

enum class Capability : std::uint8_t { Chat, Embeddings, Image, Audio, Video, Model3D };

// Immutable value.
struct ProviderGrants {
    std::vector<std::string> providerIds; // empty: none
    bool providerChat = false;            // includes tool calls
    bool providerEmbeddings = false;
    bool providerImage = false, providerAudio = false;
    bool providerVideo = false, provider3D = false;
};

// Immutable values, safe to hand to another thread.
struct ModelInfo {
    std::string providerId, id, name;
    std::vector<Capability> capabilities;
};
struct ProviderInfo {
    std::string id, name;
    std::vector<Capability> capabilities;
    bool configured = false;
    std::string unavailableReason;
    std::string keyName;  // the secret name, such as OPENAI_API_KEY
};
struct ToolCallChunk { std::string id, name, argsJson; };
struct ChatMessage {
    enum class Role : std::uint8_t { System, User, Assistant, Tool } role = Role::User;
    std::string text;
    std::vector<ToolCallChunk> toolCalls; // assistant turns that called tools
    std::string toolCallId;               // tool results
};
struct ToolSpec { std::string name, description, inputSchemaJson; };
// The guest ran a tool of an agent turn. `resultJson` is the result as JSON.
struct ToolResultChunk {
    std::string id, name, resultJson;
    bool isError = false;
};
// A tool of an agent turn waits for the person. Answer with
// ProviderHost::answerApproval(turnId, id, ...).
struct ApprovalRequestChunk {
    std::uint64_t turnId = 0;
    std::string id, name, argsJson;
};
// The model called a tool that the caller runs (TurnRequest::hostTools). The
// turn waits. Answer with ProviderHost::answerHostTool(turnId, id, ...).
struct HostToolCallChunk {
    std::uint64_t turnId = 0;
    std::string id, name, argsJson;
};
struct ChatChunk {
    enum class Kind : std::uint8_t { Text, Thinking, ToolCall, ToolResult, ApprovalRequest, HostToolCall } kind = Kind::Text;
    std::string text;
    ToolCallChunk toolCall;
    ToolResultChunk toolResult;   // Kind::ToolResult, agent turns only
    ApprovalRequestChunk approval; // Kind::ApprovalRequest, agent turns only
    HostToolCallChunk hostCall;    // Kind::HostToolCall, agent turns only
};
struct ChatEnd {
    std::uint64_t inputTokens = 0, outputTokens = 0;
    std::optional<double> costUsd;
    // Agent turns: the messages the turn added after the history, starting
    // with the user message. The caller stores them.
    std::vector<ChatMessage> added;
};
struct ChatRequest {
    std::string providerId, model;
    std::vector<ChatMessage> messages;
    std::vector<ToolSpec> tools;
    std::optional<std::uint32_t> maxTokens;
    Priority priority = Priority::Interactive;
};

// Tools the provider guest runs itself in an agent turn (design D24).
enum class GuestTool : std::uint8_t {
    CodeAct, // execute_code: JavaScript in a separate QuickJS runtime
    WebFetch // web_fetch: a GET through Provider net under the safeFetch rule
};

// One agent turn: the chat loop runs in the provider guest and runs the
// tools. History stays with the caller.
struct TurnRequest {
    std::string providerId, model;
    std::string system;                // empty: none
    std::vector<ChatMessage> history;  // earlier messages, no system message
    std::string userInput;
    std::vector<GuestTool> tools;
    // Each call of these tools, direct or from a CodeAct action, waits for
    // answerApproval. The CodeAct action clock stops while it waits.
    std::vector<GuestTool> needsApproval;
    // Tools the caller runs. The model calls them directly, not from a
    // CodeAct action. Each call arrives as a HostToolCall chunk and waits
    // for answerHostTool. A name of a guest tool is ignored.
    std::vector<ToolSpec> hostTools;
    std::uint32_t maxIterations = 25;
    // Wall clock of one CodeAct action. The server default is 600 s.
    std::uint32_t codeActTimeoutMs = 60'000;
    Priority priority = Priority::Interactive;
};

namespace detail { struct ChatState; }

// A running chat turn. One owning thread. The destructor cancels it.
class [[nodiscard]] ChatStream {
public:
    explicit ChatStream(std::shared_ptr<detail::ChatState> state);
    ChatStream(const ChatStream&) = delete;
    ChatStream& operator=(const ChatStream&) = delete;
    ChatStream(ChatStream&&) noexcept;
    ChatStream& operator=(ChatStream&&) noexcept;
    ~ChatStream();
    // Worker threads only. Waits for the next chunks. An empty span: the end,
    // whose result is in `end()`. Chunks stay valid until the next call.
    Result<std::span<const ChatChunk>> next(std::stop_token stop = {});
    // After next returned an empty span: the end of the turn.
    Result<ChatEnd> end() const;
    // Receiver's thread. `chunks` runs once per batch, `end` runs once.
    Task then(std::shared_ptr<Receiver> on,
              std::function<void(std::span<const ChatChunk>)> chunks,
              std::function<void(Result<ChatEnd>)> end) &&;
    // Any thread. The turn ends with Cancelled.
    void cancel();
private:
    // Shared with the guest thread that produces the chunks.
    std::shared_ptr<detail::ChatState> m_state;
    std::vector<ChatChunk> m_batch;
};

struct EmbeddingRequest { std::string providerId, model; std::vector<std::string> inputs; };
struct Embeddings { std::vector<std::vector<float>> vectors; };

// Thread-safe.
class Providers {
public:
    virtual ~Providers() = default;
    virtual Op<std::vector<ProviderInfo>> listProviders() = 0;
    virtual Op<std::vector<ModelInfo>> listModels(Capability capability) = 0;
    virtual ChatStream chat(ChatRequest request) = 0;
    virtual Op<Embeddings> embed(EmbeddingRequest request) = 0;
};

// Where a URL outside every provider's origins may go. The default is the
// safeFetch policy. Tests replace it to reach a loopback server.
struct ProviderPublicPolicy {
    const char* protocols = "https";
    bool (*urlAllowed)(const std::string& url) = nullptr;
    bool (*addressAllowed)(const sockaddr* address) = nullptr;
};

// Probes for tests and benches. Immutable value.
struct ProviderGuestStats {
    double startMs = 0;              // bundle evaluation, from source
    std::uint64_t heapBytes = 0;     // QuickJS malloc_size
    std::uint64_t netRequests = 0, netRefused = 0, socketsClosed = 0, netPausedCount = 0;
};

// Value. `secrets` null: no keys. Host::secrets() gives the source of the
// keychain or of a fake (nodetool_host_secrets).
struct ProviderOptions {
    std::filesystem::path guestBundle;
    std::map<std::string, std::string> baseUrls; // provider id -> user-set origin
    std::shared_ptr<SecretSource> secrets;       // shared with the embedder
    ProviderPublicPolicy publicPolicy;
    bool trackGuestHeap = false;                 // tests: keep a list of live guest blocks
};

// The standalone Providers. Its guest starts in the background; a first call
// waits for it.
class ProviderHost : public Providers {
public:
    // Runs one agent turn in the guest. The stream carries text, tool calls,
    // tool results and approval requests. Cancel also stops a running CodeAct
    // action and ends a wait for an approval.
    virtual ChatStream runTurn(TurnRequest request) = 0;
    // Any thread. Answers an approval request of a running turn. A denied
    // call gives the model an error result. An unknown or answered id is
    // ignored. Fails only when the guest is not running.
    virtual Result<void> answerApproval(std::uint64_t turnId, std::string approvalId, bool approved) = 0;
    // Any thread. Gives the result of a host tool call of a running turn to
    // the model. `resultJson` is the result as JSON. With `isError` the model
    // gets an error result. An unknown or answered id is ignored. Fails only
    // when the guest is not running.
    virtual Result<void> answerHostTool(std::uint64_t turnId, std::string callId, std::string resultJson,
                                        bool isError) = 0;
    // Checks the stored key of `keyName`, such as OPENAI_API_KEY, with its
    // vendor: one models list through Provider net, with the key in the auth
    // header only. Unauthorized: the vendor refused the key. Offline: no
    // answer. NotFound: no granted provider uses the name or no key is stored.
    virtual Op<void> checkKey(std::string keyName) = 0;
    // Thread-safe probes.
    virtual ProviderGuestStats stats() = 0;
    // Tests: whether any live guest heap block holds `needle`. Needs trackGuestHeap.
    virtual Result<bool> guestHeapContains(std::string needle) = 0;
};

namespace providers {
Result<std::unique_ptr<ProviderHost>> open(ProviderOptions options, ProviderGrants grants);
}

} // namespace nodetool

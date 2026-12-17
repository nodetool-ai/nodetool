#pragma once

#include "nodetool/mcp/commands.h"
#include "nodetool/mcp/server.h"

#include <chrono>
#include <cstddef>
#include <functional>
#include <memory>
#include <string>
#include <variant>

// The main tool of an app's MCP server: execute_code. The client's model
// writes JavaScript, and the code calls the app's commands as async methods
// of guest objects, such as `await timeline.get_state()`. Each call runs in a
// fresh QuickJS context (gr_js of native/graph-runner) on a worker thread of
// its own. Each command runs on the owner thread, where the app's command
// table lives, and the guest awaits its reply. Beside it, an app lists a few
// direct tools for what code text cannot carry: binary content and long
// waits. Qt-free.
namespace nodetool::mcp {

namespace detail {
struct CodeShared;
class CodeWorker;
}  // namespace detail

// Runs execute_code calls, one at a time.
//
// Owner thread: the thread that constructs it, such as the app's UI thread.
// run(), busy() and the destructor run there, and so do the dispatch and
// each `done`. The QuickJS engine of a call is created, used and destroyed
// on the worker thread, which the runner owns and its destructor joins. Data
// crosses between the two threads only through detail::CodeShared: its mutex
// guards the job, the replies and the flags, and a condition variable wakes
// the worker. The worker hands commands and results to the owner thread
// through Post.
class CodeRunner {
public:
    using Task = std::function<void()>;
    // Runs a task later on the owner thread. Thread-safe. It may drop the
    // task when the owner thread ends.
    using Post = std::function<void(Task)>;
    // A command's reply: any JSON value. An object with `ok: false` or an
    // `error` text is a refusal, and the guest's call throws its message.
    // Call it at most once, on any thread.
    using Reply = std::function<void(Json reply)>;
    // Runs one command on the owner thread with an arguments object, against
    // the target the call bound at its start, and replies now or later. A
    // thrown exception is a refusal.
    using Dispatch = std::function<void(const Command& command, Json arguments, const Json& target, Reply reply)>;
    // A CallToolResult object.
    using Done = std::function<void(Json result)>;

    // Starts the worker thread. Throws std::runtime_error when it cannot.
    CodeRunner(CommandCatalog catalog, CodeSurface surface, Dispatch dispatch, Post post, CodeLimits limits = {});
    // Stops a running call at its next interrupt check, and joins the worker.
    // A command reply or a result that arrives later does nothing.
    ~CodeRunner();
    CodeRunner(const CodeRunner&) = delete;
    CodeRunner& operator=(const CodeRunner&) = delete;
    CodeRunner(CodeRunner&&) = delete;
    CodeRunner& operator=(CodeRunner&&) = delete;

    // Starts a call bound to `target`, such as {project, timeline_id}, which
    // each dispatch gets and the result repeats. False: a call runs already,
    // nothing starts and `done` is not called. True: `done` gets the result
    // later on the owner thread, unless the runner is destroyed first.
    bool run(std::string code, Json target, Done done);
    // Stops the running call at its next interrupt check, such as from the
    // app's Stop button. Its result says `reason`. Owner thread.
    void cancel(std::string reason);
    bool busy() const;
    const CommandCatalog& catalog() const;
    const CodeSurface& surface() const;
    const CodeLimits& limits() const;

private:
    // Shared by the runner, the worker thread, each posted task and each
    // reply: a task or a reply can outlive the runner on the owner thread's
    // queue or in the app's command table, and then finds `closed` set.
    std::shared_ptr<detail::CodeShared> m_shared;
    // Owns the worker thread. Destroyed first, in the destructor's body.
    std::unique_ptr<detail::CodeWorker> m_worker;
};

// The tools and the resource of an app's MCP sessions: execute_code, the
// app's direct tools and <scheme>://commands. Owner thread only, the
// runner's. It borrows the catalog and the runner, which must outlive it.
class CodeTools : public ToolProvider {
public:
    // Runs one direct tool on the owner thread and answers through `done`.
    using DirectCall = std::function<void(const std::string& name, Json arguments, CallDone done)>;
    // The app's side of one execute_code call, on the owner thread.
    struct Hooks {
        // Binds the call at its start: the target, such as {project,
        // timeline_id}, from the call's optional `project` and `timeline_id`
        // arguments or the focused timeline. The app opens its undo macro
        // here. A text refuses the call with that message.
        std::function<std::variant<Json, std::string>(const Json& arguments)> begin;
        // Ends a call that begin bound, once, before its result goes out.
        std::function<void(const Json& target)> end;
    };

    // `directTools` holds the MCP tool objects of the direct tools.
    // `runner` and `direct` null: each call answers an error result with
    // `offline`, as the relay does while no app runs.
    CodeTools(const CommandCatalog& catalog, CodeSurface surface, CodeLimits limits, CodeRunner* runner, Json directTools,
              DirectCall direct, std::string offline = {}, Hooks hooks = {});

    void listTools(ToolsDone done) override;
    void callTool(const std::string& name, Json arguments, CallDone done) override;
    Json resources() const override;
    Json readResource(const std::string& uri) const override;
    // {tools, resources, contents: {uri: contents}} for writeToolsCache.
    Json cache();

private:
    bool isDirect(const std::string& name) const;

    const CommandCatalog& m_catalog;
    CodeSurface m_surface;
    CodeLimits m_limits;
    CodeRunner* m_runner;
    Json m_directTools;
    DirectCall m_direct;
    std::string m_offline;
    Hooks m_hooks;
};

}  // namespace nodetool::mcp

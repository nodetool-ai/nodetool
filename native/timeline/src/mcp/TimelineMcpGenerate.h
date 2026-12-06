#pragma once

#include "nodetool/mcp/code.h"

#include <QObject>
#include <QString>
#include <QVariantMap>

#include <functional>
#include <memory>
#include <string>

namespace nt::mcp {

// The paid generation tools of the timeline's MCP server, each its own direct
// MCP tool with openWorldHint true, so a client's approval of execute_code
// never covers money. Names and argument shapes follow the provider tools of
// the Node MCP (packages/websocket/src/mcp-agent-tools.ts and the provider
// tool specs it promotes): generate_image, generate_video, edit_video,
// generate_music, generate_speech, only where the timeline's own generation
// path (the command table and the sidecar) can run it. Each takes optional
// placement arguments, and `background: true` answers at once with a
// generation_id and the hint to call await_generation.
//
// UI thread only. Replies of the timeline commands and of the generation
// reads arrive on the UI thread; replies after destruction are dropped.
class TimelineMcpGenerate : public QObject {
    Q_OBJECT
public:
    // What the generation tools borrow from the app. Value.
    struct Services {
        // Runs one ui_timeline_* command against the bound timeline, paid
        // commands included (execute_code's catalog leaves them out). UI thread.
        std::function<void(const QString& tool, const QVariantMap& args, std::function<void(QVariantMap reply)> reply)> runTimelineTool;
        // Reads one generation record, as generations.get in execute_code. UI thread.
        std::function<void(const std::string& generationId, std::function<void(nodetool::mcp::Json record)> done)> readGeneration;
    };

    explicit TimelineMcpGenerate(Services services, QObject* parent = nullptr);
    ~TimelineMcpGenerate() override;

    // The MCP tool objects, annotations included.
    static nodetool::mcp::Json directTools();
    // True for a name of directTools().
    static bool handles(const std::string& name);

    // Runs one tool for the target {project, project_name, timeline_id} and
    // answers a CallToolResult whose last block carries
    // {generation_id, target, asset_id?, clip_id?, take_id?}.
    void callDirect(const std::string& name, nodetool::mcp::Json arguments, const nodetool::mcp::Json& target,
                    nodetool::mcp::ToolProvider::CallDone done);

private:
    Services m_services;
    struct State;
    std::unique_ptr<State> m_state;
};

}  // namespace nt::mcp

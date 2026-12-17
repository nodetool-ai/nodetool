#pragma once

#include "mcp/TimelineMcpHost.h"

#include "nodetool/mcp/server.h"

#include <QHash>
#include <QObject>
#include <QString>
#include <QVariantMap>

#include <functional>

class AssistantSession;
class PlaybackClock;

namespace nt::aiassist {
class AssistantCommands;
}
namespace nt::chat {
class TimelineChatHost;
}

namespace nt::mcp {

// Runs the ui_timeline_* commands of the MCP server on the objects that run
// them for the chat panel, as main.cpp's hostToolRequested does:
// AssistantCommands, then the chat host's seek and marker tools, then
// AssistantSession. A deferred result arrives later through
// AssistantCommands::toolCompleted or AssistantSession::hostToolCompleted,
// matched by its call id ("mcp-<n>"). A missing timeline_id becomes the open
// timeline's.
//
// UI thread only. Borrows the four objects, which must outlive it. A reply
// that still waits when it is destroyed is dropped.
class TimelineMcpRoutes : public QObject {
    Q_OBJECT
public:
    TimelineMcpRoutes(nt::aiassist::AssistantCommands& commands, nt::chat::TimelineChatHost& chatHost, AssistantSession& session,
                      PlaybackClock& clock, QObject* parent = nullptr);
    ~TimelineMcpRoutes() override;
    TimelineMcpRoutes(const TimelineMcpRoutes&) = delete;
    TimelineMcpRoutes& operator=(const TimelineMcpRoutes&) = delete;
    TimelineMcpRoutes(TimelineMcpRoutes&&) = delete;
    TimelineMcpRoutes& operator=(TimelineMcpRoutes&&) = delete;

    void run(const QString& tool, QVariantMap args, std::function<void(QVariantMap)> reply);
    // run() as a TimelineMcpHost::Dispatch. It refuses after this object is gone.
    TimelineMcpHost::Dispatch dispatch();
    // TimelineMcpStore::Services::captureFrame through ui_timeline_capture_frame.
    void captureFrame(double atMs, std::function<void(nodetool::mcp::Json)> done);

private:
    void complete(const QString& callId, const QVariantMap& result);

    nt::aiassist::AssistantCommands& m_commands;
    nt::chat::TimelineChatHost& m_chatHost;
    AssistantSession& m_session;
    PlaybackClock& m_clock;
    // The replies of deferred commands by call id.
    QHash<QString, std::function<void(QVariantMap)>> m_pending;
    quint64 m_nextCall = 0;
};

}  // namespace nt::mcp

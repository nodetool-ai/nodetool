#include "mcp/TimelineMcpRoutes.h"

#include "aiassist/AssistantCommands.h"
#include "aiassist/AssistantSession.h"
#include "chat/TimelineChatHost.h"
#include "mcp/TimelineMcpJson.h"
#include "playback/PlaybackClock.h"

#include <QJsonObject>
#include <QPointer>

#include <utility>

namespace nt::mcp {

TimelineMcpRoutes::TimelineMcpRoutes(nt::aiassist::AssistantCommands& commands, nt::chat::TimelineChatHost& chatHost,
                                     AssistantSession& session, PlaybackClock& clock, QObject* parent)
    : QObject(parent), m_commands(commands), m_chatHost(chatHost), m_session(session), m_clock(clock) {
    connect(&m_commands, &nt::aiassist::AssistantCommands::toolCompleted, this, &TimelineMcpRoutes::complete);
    connect(&m_session, &AssistantSession::hostToolCompleted, this,
            [this](const QString& callId, const QJsonObject& result) { complete(callId, result.toVariantMap()); });
}

TimelineMcpRoutes::~TimelineMcpRoutes() = default;

TimelineMcpHost::Dispatch TimelineMcpRoutes::dispatch() {
    return [self = QPointer(this)](const QString& tool, const QVariantMap& args, std::function<void(QVariantMap)> reply) {
        if (!self) {
            reply({{QStringLiteral("ok"), false}, {QStringLiteral("error"), QStringLiteral("NodeTool Timeline is closing.")}});
            return;
        }
        self->run(tool, args, std::move(reply));
    };
}

void TimelineMcpRoutes::run(const QString& tool, QVariantMap args, std::function<void(QVariantMap)> reply) {
    if (args.value(QStringLiteral("timeline_id")).toString().isEmpty()) {
        args.insert(QStringLiteral("timeline_id"), m_chatHost.context().value(QStringLiteral("timeline_id")));
    }
    if (tool == u"ui_timeline_list_commands" && !args.contains(QStringLiteral("compact")) &&
        args.value(QStringLiteral("filter")).toString().trimmed().isEmpty()) {
        args.insert(QStringLiteral("compact"), true);
    }
    const QString callId = QStringLiteral("mcp-%1").arg(++m_nextCall);
    if (nt::aiassist::AssistantCommands::handles(tool)) {
        auto result = m_commands.execute(tool, args, callId);
        if (result.value(QStringLiteral("deferred")).toBool()) {
            m_pending.insert(callId, std::move(reply));
            return;
        }
        reply(result);
        return;
    }
    if (tool == u"ui_timeline_seek" || tool == u"ui_timeline_add_marker" || tool == u"ui_timeline_delete_marker") {
        reply(m_chatHost.execute(tool, args));
        return;
    }
    m_session.setProperty("selectedClipIds", m_chatHost.selection());
    m_session.setProperty("playheadMs", m_clock.currentTimeMs());
    const auto result = m_session.executeHostTool(tool, QJsonObject::fromVariantMap(args), callId);
    if (result.value(QStringLiteral("deferred")).toBool()) {
        m_pending.insert(callId, std::move(reply));
        return;
    }
    reply(result.toVariantMap());
}

void TimelineMcpRoutes::complete(const QString& callId, const QVariantMap& result) {
    // The chat panel's own calls have other ids.
    auto reply = m_pending.take(callId);
    if (reply) reply(result);
}

void TimelineMcpRoutes::captureFrame(double atMs, std::function<void(nodetool::mcp::Json)> done) {
    run(QStringLiteral("ui_timeline_capture_frame"), {{QStringLiteral("atMs"), atMs}},
        [done = std::move(done)](const QVariantMap& result) { done(mcpJson(result)); });
}

}  // namespace nt::mcp

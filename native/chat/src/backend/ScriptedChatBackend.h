#pragma once
#include "backend/ChatBackend.h"
#include <QHash>
#include <QJsonArray>
#include <QObject>
#include <QTimer>
#include <deque>
#include <vector>
namespace nt::chat {
// A local backend that plays replies from a script, one token per tick, and
// keeps threads and history in memory. It runs on the GUI thread.
//
// Script JSON: {"turns": [{"match": "tool", "steps": [...]}, ...]}.
// A step is {"text": "..."}, {"tool_call": {"name", "args", "result"}} or
// {"error": "..."}. A prompt takes the first turn whose match it contains
// (case-insensitive). Other prompts take the turns without a match in order.
class ScriptedChatBackend : public QObject, public ChatBackend {
  Q_OBJECT
public:
  explicit ScriptedChatBackend(QObject *parent = nullptr);
  // Replaces the script. Returns an error message, or empty on success.
  QString loadScript(const QByteArray &json);
  static QByteArray defaultScript();
  // Time between streamed events.
  void setTickInterval(int milliseconds) { m_timer.setInterval(milliseconds); }
  // The thread the backend starts with.
  QString initialThreadId() const { return m_initialThread; }
  // Stored history of a thread, oldest first.
  QJsonArray history(const QString &threadId) const;

  void open(Events events) override;
  void close() override;
  void call(const QString &procedure, const QJsonObject &input,
            Reply reply) override;
  bool send(const QJsonObject &command) override;

private:
  struct Step {
    QString text, error, tool;
    QJsonObject args, result;
  };
  struct Turn {
    QString match;
    std::vector<Step> steps;
  };
  struct Thread {
    QJsonObject row;
    QJsonArray history;
    std::deque<QJsonObject> pending;
    QString partial;
  };
  void startTurn(const QJsonObject &message);
  void stopTurn(const QString &threadId);
  const Turn &pickTurn(const QString &prompt);
  void tick();
  void deliver(const QString &threadId, QJsonObject event);
  Thread &thread(const QString &id);
  std::vector<Turn> m_turns;
  Turn m_fallback;
  std::size_t m_nextTurn = 0;
  QHash<QString, Thread> m_threads;
  QString m_initialThread;
  Events m_events;
  quint64 m_generation = 0;
  QTimer m_timer;
};
} // namespace nt::chat

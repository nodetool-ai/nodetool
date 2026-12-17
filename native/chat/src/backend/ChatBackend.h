#pragma once
#include <QJsonObject>
#include <QJsonValue>
#include <QString>
#include <functional>
namespace nt::chat {
// An in-process replacement for the NodeTool server behind ChatClient. The
// session keeps speaking the server's shapes: tRPC-style calls (threads.*,
// messages.*) and WebSocket commands (chat_message, stop) go in, wire events
// (chunk, message, tool_call_update, error, generation_stopped) come out.
//
// Thread affinity: every member is called on the thread that owns the
// ChatClient (the GUI thread), and the backend delivers replies and events on
// that same thread. Delivery is always deferred, never from inside call() or
// send(), because the session updates its own state after those return.
// A backend that works on other threads, such as one that runs a Host
// provider operation, owns a receiver on this thread and posts results back
// to it before calling Reply or Events.
class ChatBackend {
public:
  using Reply = std::function<void(QJsonValue result, QString error)>;
  using Events = std::function<void(const QJsonObject &event)>;
  virtual ~ChatBackend() = default;
  // Starts delivery. Events stays valid until close().
  virtual void open(Events events) = 0;
  // Stops delivery and cancels running turns. No callback runs after it.
  virtual void close() = 0;
  virtual void call(const QString &procedure, const QJsonObject &input,
                    Reply reply) = 0;
  // A command envelope {command, data} or a typed frame {type, ...}.
  // False when the backend refuses it.
  virtual bool send(const QJsonObject &command) = 0;
};
} // namespace nt::chat

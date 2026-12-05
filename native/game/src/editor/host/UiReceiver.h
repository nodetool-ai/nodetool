#pragma once
#include <QObject>
#include <QThread>
#include <deque>
#include <functional>
#include <mutex>
#include <nodetool/core/result.h>

namespace nodetool::game {

// The UI-thread end of UiReceiver. Functions cross threads through a queue
// under a std::mutex, and the Qt event only says "drain". TSan sees the
// mutex, but not Qt's event queue lock, so no handed-off data travels in the
// Qt event itself.
//
// Thread affinity: lives on the callback thread. enqueue is thread-safe.
class UiReceiverAnchor final : public QObject {
  Q_OBJECT
public:
  void enqueue(std::function<void()> fn) {
    {
      std::lock_guard lock(mutex_);
      if (closed_) {
        return;
      }
      queue_.push_back(std::move(fn));
    }
    QMetaObject::invokeMethod(this, "drain", Qt::QueuedConnection);
  }
  // Drops every queued function and refuses new ones. Thread-safe.
  void close() {
    std::deque<std::function<void()>> dropped;
    std::lock_guard lock(mutex_);
    closed_ = true;
    dropped.swap(queue_);
  }
  // Callback thread only. Deletes the anchor now, or after the running
  // drain returns when a drained function destroyed the owning UiReceiver.
  void destroy() {
    close();
    if (draining_) {
      deleteAfterDrain_ = true;
    } else {
      delete this;
    }
  }
  Q_INVOKABLE void drain() {
    draining_ = true;
    for (;;) {
      std::function<void()> fn;
      {
        std::lock_guard lock(mutex_);
        if (queue_.empty()) {
          break;
        }
        fn = std::move(queue_.front());
        queue_.pop_front();
      }
      fn();
      // fn may have destroyed the UiReceiver. destroy() then closed the
      // queue and left the deletion to this frame.
      if (deleteAfterDrain_) {
        delete this;
        return;
      }
    }
    draining_ = false;
  }

private:
  std::mutex mutex_;
  std::deque<std::function<void()>> queue_;
  bool closed_ = false;
  // Callback thread only.
  bool draining_ = false;
  bool deleteAfterDrain_ = false;
};

// Runs posted functions on the thread that constructed it, through the Qt
// event loop. This is the smallest stand-in for nodetool::qt::Receiver, which
// native/game cannot reach yet (nodetool_qt_bridge is not in this tree). Swap
// it for that class when the game editor links nodetool_qt_bridge (step A4a).
//
// Thread affinity: constructed and owned on the callback thread. post is
// thread-safe. Functions still queued when the anchor dies are dropped.
class UiReceiver final : public nodetool::Receiver {
public:
  UiReceiver() : anchor_(new UiReceiverAnchor) {}
  ~UiReceiver() override {
    // The last reference can drop on a lane worker while it posts. Delete the
    // anchor on its own thread then.
    // A function the anchor runs can drop it too: destroy() defers the
    // deletion to the end of that drain.
    if (anchor_->thread() == QThread::currentThread()) {
      anchor_->destroy();
    } else {
      anchor_->close();
      anchor_->deleteLater();
    }
  }
  UiReceiver(const UiReceiver &) = delete;
  UiReceiver &operator=(const UiReceiver &) = delete;

  void post(std::function<void()> fn) override { anchor_->enqueue(std::move(fn)); }

private:
  // Owned. Not parented, so its destruction follows this object.
  UiReceiverAnchor *anchor_;
};

} // namespace nodetool::game

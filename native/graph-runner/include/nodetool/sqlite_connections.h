// The SQLite connections one guest holds open, so that another thread can
// stop a running statement with sqlite3_interrupt.
#pragma once

#include <mutex>
#include <set>

namespace gr {

// Thread-safe: mutex_ guards open_. The sqlite capability adds a connection
// after it opens and removes it before it closes, on the guest thread. Any
// thread may call interruptAll. A connection cannot close during the call,
// because close waits for the mutex.
class SqliteConnections {
public:
  void add(void* db);
  void remove(void* db);
  // sqlite3_interrupt on every open connection. A statement that starts
  // after the last running statement ended is not interrupted.
  void interruptAll() noexcept;

private:
  std::mutex mutex_;
  std::set<void*> open_;
};

}  // namespace gr

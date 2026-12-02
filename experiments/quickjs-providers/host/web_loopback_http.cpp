#include "web_loopback_http.h"
#include "qjs_util.h"

#include <arpa/inet.h>
#include <cctype>
#include <cerrno>
#include <condition_variable>
#include <cstring>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <netinet/in.h>
#include <poll.h>
#include <string>
#include <string_view>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <unordered_map>
#include <utility>
#include <vector>

namespace exp_qjs {

struct LoopbackHttpReply {
  std::mutex mutex;
  std::condition_variable cv;
  bool done = false;
  int status = 500;
  std::string body = "{}";

  void complete(int st, std::string b) {
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (done) return;
      done = true;
      status = st;
      body = std::move(b);
    }
    cv.notify_one();
  }
};

namespace {

JSClassID g_httpServerClassId = 0;
JSClassID g_httpHostBoxClassId = 0;
JSClassID g_replyBoxClassId = 0;

class UniqueFd {
public:
  UniqueFd() = default;
  explicit UniqueFd(int fd) noexcept : fd_(fd) {}
  ~UniqueFd() { reset(); }
  UniqueFd(const UniqueFd&) = delete;
  UniqueFd& operator=(const UniqueFd&) = delete;
  UniqueFd(UniqueFd&& o) noexcept : fd_(o.fd_) { o.fd_ = -1; }
  UniqueFd& operator=(UniqueFd&& o) noexcept {
    if (this != &o) {
      reset();
      fd_ = o.fd_;
      o.fd_ = -1;
    }
    return *this;
  }
  void reset(int next = -1) noexcept {
    if (fd_ >= 0) ::close(fd_);
    fd_ = next;
  }
  int get() const noexcept { return fd_; }
  bool valid() const noexcept { return fd_ >= 0; }

private:
  int fd_ = -1;
};

std::string toLowerAscii(std::string_view sv) {
  std::string out(sv.size(), '\0');
  for (size_t i = 0; i < sv.size(); ++i) {
    out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(sv[i])));
  }
  return out;
}

std::string trimAscii(std::string_view sv) {
  size_t s = 0;
  while (s < sv.size() && (sv[s] == ' ' || sv[s] == '\t' || sv[s] == '\r' || sv[s] == '\n')) ++s;
  size_t e = sv.size();
  while (e > s && (sv[e - 1] == ' ' || sv[e - 1] == '\t' || sv[e - 1] == '\r' || sv[e - 1] == '\n')) --e;
  return std::string(sv.substr(s, e - s));
}

bool readHttpRequest(int fd, LoopbackHttpRequest& out) {
  std::string raw;
  raw.reserve(4096);
  char buf[4096];
  size_t headerEnd = std::string::npos;

  // Read headers until \r\n\r\n.
  while (headerEnd == std::string::npos) {
    pollfd pfd{fd, POLLIN, 0};
    if (::poll(&pfd, 1, 5000) <= 0) return false;
    ssize_t n = ::recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) return false;
    raw.append(buf, static_cast<size_t>(n));
    if (raw.size() > 64 * 1024) return false;
    headerEnd = raw.find("\r\n\r\n");
  }

  std::string_view head(raw.data(), headerEnd);
  size_t firstEol = head.find("\r\n");
  std::string_view reqLine = (firstEol == std::string_view::npos) ? head : head.substr(0, firstEol);
  size_t sp1 = reqLine.find(' ');
  size_t sp2 = (sp1 == std::string_view::npos) ? std::string_view::npos : reqLine.find(' ', sp1 + 1);
  if (sp1 == std::string_view::npos || sp2 == std::string_view::npos) return false;
  out.method = std::string(reqLine.substr(0, sp1));
  out.url = std::string(reqLine.substr(sp1 + 1, sp2 - sp1 - 1));

  size_t contentLength = 0;
  if (firstEol != std::string_view::npos) {
    size_t pos = firstEol + 2;
    while (pos < head.size()) {
      size_t eol = head.find("\r\n", pos);
      if (eol == std::string_view::npos) eol = head.size();
      std::string_view line = head.substr(pos, eol - pos);
      size_t colon = line.find(':');
      if (colon != std::string_view::npos) {
        std::string key = toLowerAscii(trimAscii(line.substr(0, colon)));
        std::string val = trimAscii(line.substr(colon + 1));
        if (key == "content-length") {
          try {
            contentLength = std::stoull(val);
          } catch (...) {
            return false;
          }
        }
        out.headers.emplace_back(std::move(key), std::move(val));
      }
      pos = eol + 2;
    }
  }

  if (contentLength > 16 * 1024 * 1024) return false;
  out.body = raw.substr(headerEnd + 4);
  while (out.body.size() < contentLength) {
    pollfd pfd{fd, POLLIN, 0};
    if (::poll(&pfd, 1, 5000) <= 0) return false;
    ssize_t n = ::recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) return false;
    out.body.append(buf, static_cast<size_t>(n));
  }
  if (out.body.size() > contentLength) out.body.resize(contentLength);
  return true;
}

void writeAll(int fd, std::string_view data) {
  size_t sent = 0;
  while (sent < data.size()) {
    ssize_t n = ::send(fd, data.data() + sent, data.size() - sent, 0);
    if (n > 0) {
      sent += static_cast<size_t>(n);
    } else if (errno == EINTR) {
      continue;
    } else {
      break;
    }
  }
}

struct ReplyBox {
  std::shared_ptr<LoopbackHttpReply> reply;
};

void replyBoxFinalizer(JSRuntime*, JSValue val) {
  auto* raw = static_cast<ReplyBox*>(JS_GetOpaque(val, g_replyBoxClassId));
  std::unique_ptr<ReplyBox> owned(raw);
}

void settleReplyFromJsValue(JSContext* ctx, const std::shared_ptr<LoopbackHttpReply>& reply,
                            JSValueConst val) {
  int status = 200;
  std::string body = "{}";
  if (JS_IsObject(val)) {
    ScopedValue s(ctx, JS_GetPropertyStr(ctx, val, "status"));
    if (!JS_IsUndefined(s.get())) {
      int32_t code = 200;
      JS_ToInt32(ctx, &code, s.get());
      status = code;
    }
    ScopedValue b(ctx, JS_GetPropertyStr(ctx, val, "body"));
    if (JS_IsString(b.get())) {
      body = jsToString(ctx, b.get());
    } else if (!JS_IsUndefined(b.get())) {
      ScopedValue json(ctx, JS_JSONStringify(ctx, b.get(), JS_UNDEFINED, JS_UNDEFINED));
      if (!JS_IsException(json.get()) && !JS_IsUndefined(json.get())) {
        body = jsToString(ctx, json.get());
      } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
      }
    }
  }
  reply->complete(status, std::move(body));
}

JSValue onHandlerResolved(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                          int, JSValueConst* data) {
  auto* box = static_cast<ReplyBox*>(JS_GetOpaque(data[0], g_replyBoxClassId));
  if (box && box->reply) {
    settleReplyFromJsValue(ctx, box->reply, argc >= 1 ? argv[0] : JS_UNDEFINED);
  }
  return JS_UNDEFINED;
}

JSValue onHandlerRejected(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                          int, JSValueConst* data) {
  auto* box = static_cast<ReplyBox*>(JS_GetOpaque(data[0], g_replyBoxClassId));
  if (box && box->reply) {
    std::string err = argc >= 1 ? jsToString(ctx, argv[0]) : "Handler rejected";
    box->reply->complete(500, "{\"error\":\"" + err + "\"}");
  }
  return JS_UNDEFINED;
}

struct ServerInstance {
  uint64_t id = 0;
  uint16_t port = 0;
  UniqueFd listenFd;
  UniqueFd wakeReadFd;
  UniqueFd wakeWriteFd;
  JSValue handlerFn = JS_UNDEFINED;

  std::mutex stateMutex;
  bool stopping = false;
  std::shared_ptr<LoopbackHttpReply> inflightReply;
  std::thread thread;

  void stopAndJoin() {
    std::shared_ptr<LoopbackHttpReply> activeReply;
    {
      std::lock_guard<std::mutex> lock(stateMutex);
      stopping = true;
      activeReply = inflightReply;
    }
    if (activeReply) activeReply->complete(503, "{\"error\":\"Server closed\"}");
    if (wakeWriteFd.valid()) {
      uint8_t b = 1;
      [[maybe_unused]] ssize_t ignored = ::write(wakeWriteFd.get(), &b, 1);
    }
    if (thread.joinable()) thread.join();
    listenFd.reset();
  }
};

}  // namespace

struct LoopbackHttpHost::Impl {
  RequestCallback onRequest;
  uint64_t nextId = 1;
  std::unordered_map<uint64_t, std::unique_ptr<ServerInstance>> servers;

  struct HostBox {
    Impl* impl = nullptr;  // Non-owning; HostApp outlives JSContext.
  };

  struct ServerHandleBox {
    Impl* impl = nullptr;  // Non-owning; checked against servers map.
    uint64_t serverId = 0;
    uint16_t port = 0;
  };

  explicit Impl(RequestCallback cb) : onRequest(std::move(cb)) {}

  ~Impl() { shutdownAll(); }

  void shutdownAll() {
    for (auto& [_, srv] : servers) srv->stopAndJoin();
  }

  void closeServer(JSContext* ctx, uint64_t id) {
    auto it = servers.find(id);
    if (it == servers.end()) return;
    it->second->stopAndJoin();
    JS_FreeValue(ctx, it->second->handlerFn);
    it->second->handlerFn = JS_UNDEFINED;
    servers.erase(it);
  }

  void clearAll(JSRuntime* rt) {
    for (auto& [_, srv] : servers) {
      srv->stopAndJoin();
      JS_FreeValueRT(rt, srv->handlerFn);
      srv->handlerFn = JS_UNDEFINED;
    }
    servers.clear();
  }

  JSValue serveFromJs(JSContext* ctx, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
      return JS_ThrowTypeError(ctx, "serveLoopbackJson requires a handler function");
    }

    UniqueFd lfd(::socket(AF_INET, SOCK_STREAM, 0));
    if (!lfd.valid()) return JS_ThrowInternalError(ctx, "socket() failed");
    int reuse = 1;
    ::setsockopt(lfd.get(), SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));

    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;
    if (::bind(lfd.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
      return JS_ThrowInternalError(ctx, "bind(127.0.0.1:0) failed");
    }
    if (::listen(lfd.get(), 16) != 0) {
      return JS_ThrowInternalError(ctx, "listen() failed");
    }
    socklen_t len = sizeof(addr);
    if (::getsockname(lfd.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
      return JS_ThrowInternalError(ctx, "getsockname() failed");
    }
    uint16_t port = ntohs(addr.sin_port);

    int wp[2] = {-1, -1};
    if (::pipe(wp) != 0) return JS_ThrowInternalError(ctx, "pipe() failed");

    auto srv = std::make_unique<ServerInstance>();
    srv->id = nextId++;
    srv->port = port;
    srv->listenFd = std::move(lfd);
    srv->wakeReadFd.reset(wp[0]);
    srv->wakeWriteFd.reset(wp[1]);
    srv->handlerFn = JS_DupValue(ctx, argv[0]);

    ServerInstance* rawSrv = srv.get();
    srv->thread = std::thread([this, rawSrv]() {
      for (;;) {
        pollfd pfds[2] = {
            pollfd{rawSrv->wakeReadFd.get(), POLLIN, 0},
            pollfd{rawSrv->listenFd.get(), POLLIN, 0},
        };
        int rc = ::poll(pfds, 2, 250);
        {
          std::lock_guard<std::mutex> lock(rawSrv->stateMutex);
          if (rawSrv->stopping) break;
        }
        if (rc <= 0 || !(pfds[1].revents & POLLIN)) continue;

        UniqueFd client(::accept(rawSrv->listenFd.get(), nullptr, nullptr));
        if (!client.valid()) continue;

        LoopbackHttpRequest req;
        req.serverId = rawSrv->id;
        if (!readHttpRequest(client.get(), req)) continue;

        auto reply = std::make_shared<LoopbackHttpReply>();
        {
          std::lock_guard<std::mutex> lock(rawSrv->stateMutex);
          if (rawSrv->stopping) break;
          rawSrv->inflightReply = reply;
        }
        req.reply = reply;
        onRequest(std::move(req));

        {
          std::unique_lock<std::mutex> lock(reply->mutex);
          reply->cv.wait_for(lock, std::chrono::seconds(30), [&] { return reply->done; });
        }
        {
          std::lock_guard<std::mutex> lock(rawSrv->stateMutex);
          rawSrv->inflightReply.reset();
        }

        std::string resp =
            "HTTP/1.1 " + std::to_string(reply->status) + " OK\r\n"
            "Content-Type: application/json\r\n"
            "Content-Length: " + std::to_string(reply->body.size()) + "\r\n"
            "Connection: close\r\n\r\n" +
            reply->body;
        writeAll(client.get(), resp);
      }
    });

    uint64_t id = srv->id;
    servers.emplace(id, std::move(srv));

    ScopedValue proto(ctx, JS_GetClassProto(ctx, g_httpServerClassId));
    JSValue obj = JS_NewObjectProtoClass(ctx, proto.get(), g_httpServerClassId);
    auto hbox = std::make_unique<ServerHandleBox>();
    hbox->impl = this;
    hbox->serverId = id;
    hbox->port = port;
    JS_SetOpaque(obj, hbox.release());
    return obj;
  }

  void handleIncoming(JSContext* ctx, LoopbackHttpRequest req) {
    auto it = servers.find(req.serverId);
    if (it == servers.end()) {
      req.reply->complete(503, "{\"error\":\"Server closed\"}");
      return;
    }

    ScopedValue reqObj(ctx, JS_NewObject(ctx));
    JS_SetPropertyStr(ctx, reqObj.get(), "method",
                      JS_NewStringLen(ctx, req.method.data(), req.method.size()));
    JS_SetPropertyStr(ctx, reqObj.get(), "url",
                      JS_NewStringLen(ctx, req.url.data(), req.url.size()));
    JS_SetPropertyStr(ctx, reqObj.get(), "body",
                      JS_NewStringLen(ctx, req.body.data(), req.body.size()));

    ScopedValue hdrs(ctx, JS_NewObject(ctx));
    for (const auto& [k, v] : req.headers) {
      JS_SetPropertyStr(ctx, hdrs.get(), k.c_str(), JS_NewStringLen(ctx, v.data(), v.size()));
    }
    JS_SetPropertyStr(ctx, reqObj.get(), "headers", hdrs.release());

    JSValue arg = reqObj.get();
    ScopedValue res(ctx, JS_Call(ctx, it->second->handlerFn, JS_UNDEFINED, 1, &arg));
    if (JS_IsException(res.get())) {
      ScopedValue ex(ctx, JS_GetException(ctx));
      req.reply->complete(500, "{\"error\":\"" + jsToString(ctx, ex.get()) + "\"}");
      return;
    }

    ScopedValue thenFn(ctx, JS_GetPropertyStr(ctx, res.get(), "then"));
    if (JS_IsFunction(ctx, thenFn.get())) {
      ScopedValue rBoxObj(ctx, JS_NewObjectClass(ctx, g_replyBoxClassId));
      auto rbox = std::make_unique<ReplyBox>();
      rbox->reply = req.reply;
      JS_SetOpaque(rBoxObj.get(), rbox.release());
      JSValue rv = rBoxObj.get();
      ScopedValue onOk(ctx, JS_NewCFunctionData(ctx, onHandlerResolved, 1, 0, 1, &rv));
      ScopedValue onErr(ctx, JS_NewCFunctionData(ctx, onHandlerRejected, 1, 0, 1, &rv));
      JSValue args[2] = {onOk.get(), onErr.get()};
      ScopedValue chained(ctx, JS_Call(ctx, thenFn.get(), res.get(), 2, args));
    } else {
      settleReplyFromJsValue(ctx, req.reply, res.get());
    }
  }

  static void hostBoxFinalizer(JSRuntime*, JSValue val) {
    auto* raw = static_cast<HostBox*>(JS_GetOpaque(val, g_httpHostBoxClassId));
    std::unique_ptr<HostBox> owned(raw);
  }
  static void serverHandleFinalizer(JSRuntime*, JSValue val) {
    auto* raw = static_cast<ServerHandleBox*>(JS_GetOpaque(val, g_httpServerClassId));
    std::unique_ptr<ServerHandleBox> owned(raw);
  }

  static JSValue jsServe(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv,
                         int, JSValueConst* data) {
    auto* box = static_cast<HostBox*>(JS_GetOpaque(data[0], g_httpHostBoxClassId));
    if (!box || !box->impl) return JS_ThrowInternalError(ctx, "LoopbackHttpHost unavailable");
    return box->impl->serveFromJs(ctx, argc, argv);
  }

  static JSValue serverGetPort(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ServerHandleBox*>(JS_GetOpaque2(ctx, self, g_httpServerClassId));
    return box ? JS_NewUint32(ctx, box->port) : JS_EXCEPTION;
  }

  static JSValue serverClose(JSContext* ctx, JSValueConst self, int, JSValueConst*) {
    auto* box = static_cast<ServerHandleBox*>(JS_GetOpaque2(ctx, self, g_httpServerClassId));
    if (!box) return JS_EXCEPTION;
    if (box->impl) box->impl->closeServer(ctx, box->serverId);
    return JS_UNDEFINED;
  }
};

LoopbackHttpHost::LoopbackHttpHost(RequestCallback onRequest)
    : impl_(std::make_unique<Impl>(std::move(onRequest))) {}

LoopbackHttpHost::~LoopbackHttpHost() { shutdown(); }

void LoopbackHttpHost::install(JSContext* ctx) {
  JSRuntime* rt = JS_GetRuntime(ctx);
  if (g_httpServerClassId == 0) JS_NewClassID(rt, &g_httpServerClassId);
  if (g_httpHostBoxClassId == 0) JS_NewClassID(rt, &g_httpHostBoxClassId);
  if (g_replyBoxClassId == 0) JS_NewClassID(rt, &g_replyBoxClassId);

  JSClassDef sDef{};
  sDef.class_name = "LoopbackJsonServer";
  sDef.finalizer = &Impl::serverHandleFinalizer;
  JS_NewClass(rt, g_httpServerClassId, &sDef);

  JSClassDef hbDef{};
  hbDef.class_name = "LoopbackHttpHostBox";
  hbDef.finalizer = &Impl::hostBoxFinalizer;
  JS_NewClass(rt, g_httpHostBoxClassId, &hbDef);

  JSClassDef rbDef{};
  rbDef.class_name = "LoopbackReplyBox";
  rbDef.finalizer = replyBoxFinalizer;
  JS_NewClass(rt, g_replyBoxClassId, &rbDef);

  ScopedValue sProto(ctx, JS_NewObject(ctx));
  defineGetter(ctx, sProto.get(), "port", &Impl::serverGetPort);
  JS_SetPropertyStr(ctx, sProto.get(), "close",
                    JS_NewCFunction(ctx, &Impl::serverClose, "close", 0));
  JS_SetClassProto(ctx, g_httpServerClassId, sProto.release());

  ScopedValue boxObj(ctx, JS_NewObjectClass(ctx, g_httpHostBoxClassId));
  auto box = std::make_unique<Impl::HostBox>();
  box->impl = impl_.get();
  JS_SetOpaque(boxObj.get(), box.release());
  JSValue boxVal = boxObj.get();

  ScopedValue hh(ctx, JS_NewObject(ctx));
  JS_SetPropertyStr(ctx, hh.get(), "serveLoopbackJson",
                    JS_NewCFunctionData(ctx, &Impl::jsServe, 1, 0, 1, &boxVal));

  ScopedValue global(ctx, JS_GetGlobalObject(ctx));
  JS_SetPropertyStr(ctx, global.get(), "__hostHttp", hh.release());
}

void LoopbackHttpHost::handleRequest(JSContext* ctx, LoopbackHttpRequest req) {
  impl_->handleIncoming(ctx, std::move(req));
}

bool LoopbackHttpHost::hasActiveServers() const {
  return !impl_->servers.empty();
}

void LoopbackHttpHost::shutdown() {
  if (impl_) impl_->shutdownAll();
}

void LoopbackHttpHost::clearAll(JSRuntime* rt) {
  impl_->clearAll(rt);
}

}  // namespace exp_qjs

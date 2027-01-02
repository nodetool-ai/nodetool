#include "nodetool/python_bridge.h"

#include "host/context.h"
#include "host/context_async.h"
#include "kernel/async_jobs.h"
#include "nodetool/graph_runner.h"
#include "nodetool/jobs/admission.h"
#include "python_executor.h"
#include "python_framing.h"
#include "python_transport.h"

#include <nlohmann/json.hpp>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <mutex>
#include <optional>
#include <stop_token>
#include <string>
#include <thread>
#include <vector>

#ifndef _WIN32
#include <cerrno>
#include <signal.h>
#include <sys/wait.h>
#endif

namespace {

using Json = nlohmann::json;
namespace fs = std::filesystem;

int gFailures = 0;

void check(bool cond, const char* expr, int line) {
  if (!cond) {
    std::fprintf(stderr, "FAIL [line %d]: %s\n", line, expr);
    ++gFailures;
  }
}

#define CHECK(expr) check((expr), #expr, __LINE__)

// Synchronously invokes a registered binaryAsyncOperation on a HostOptions.
struct OpCallOutcome {
  bool ok = false;
  std::string text;
  std::vector<gr::host::ContextBlob> blobs;
};

OpCallOutcome callOpWithRun(gr::HostOptions& host,
                            const std::string& opName,
                            const Json& reqJson,
                            gr::host::RunIdentity runIdentity,
                            std::vector<gr::host::ContextBlob> blobs = {},
                            std::stop_token stop = {}) {
  const auto it = host.context.binaryAsyncOperations.find(opName);
  if (it == host.context.binaryAsyncOperations.end()) {
    return {false, "op not registered: " + opName, {}};
  }

  struct TestWake final : nodetool::jobs::WakeTarget {
    std::mutex mu;
    std::condition_variable cv;
    bool woken = false;
    void wake() override {
      {
        std::lock_guard lock(mu);
        woken = true;
      }
      cv.notify_all();
    }
  } wake;

  auto mailbox = std::make_shared<nodetool::jobs::RunMailbox>(wake);
  nodetool::jobs::InlineExecutor inlineExec;
  auto relay = inlineExec.stopRelay();
  auto tracker = std::make_shared<nodetool::jobs::RunnerTracker>();

  auto cbPtr = std::make_shared<const gr::host::ContextOptions::BinaryAsyncCallback>(it->second);
  gr::host::ContextPayload payload{reqJson.dump(), std::move(blobs)};

  auto job = gr::host::makeContextJob(opName, std::move(payload), cbPtr, relay,
                                      std::move(runIdentity),
                                      std::uint64_t{64} << 20U);

  std::stop_source runStopSource;
  std::stop_callback forwardStop(stop, [&runStopSource] { runStopSource.request_stop(); });

  nodetool::jobs::SubmittedJob submitted(1, std::move(job), mailbox, runStopSource.get_token(),
                                         tracker->acquire(1));
  inlineExec.submit(std::move(submitted));

  const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
  std::optional<nodetool::jobs::JobResult> result;
  for (;;) {
    result = mailbox->take();
    if (result.has_value()) break;
    std::unique_lock lock(wake.mu);
    if (!wake.cv.wait_until(lock, deadline, [&] { return wake.woken; })) {
      lock.unlock();
      runStopSource.request_stop();
      (void)mailbox->close();
      return {false, "callOp timed out waiting for " + opName, {}};
    }
    wake.woken = false;
  }

  (void)mailbox->close();
  OpCallOutcome out;
  if (result->outcome.kind == nodetool::jobs::JobOutcome::Kind::Value) {
    auto* resp = static_cast<gr::host::ContextResponse*>(result->outcome.payload.get());
    out.ok = true;
    out.text = resp ? resp->text : std::string();
    if (resp) out.blobs = std::move(resp->blobs);
  } else if (result->outcome.kind == nodetool::jobs::JobOutcome::Kind::Stopped) {
    out.ok = false;
    out.text = "Run cancelled";
  } else {
    out.ok = false;
    out.text = result->outcome.error;
  }
  return out;
}

OpCallOutcome callOp(gr::HostOptions& host,
                     const std::string& opName,
                     const Json& reqJson,
                     std::vector<gr::host::ContextBlob> blobs = {},
                     std::stop_token stop = {}) {
  return callOpWithRun(host, opName, reqJson, gr::host::newRunIdentity("test-job"),
                       std::move(blobs), stop);
}

class ScopedEnvVar {
public:
  ScopedEnvVar(const char* name, std::optional<std::string> value) : name_(name) {
    if (const char* prev = std::getenv(name)) {
      prev_ = std::string(prev);
    }
    apply(value);
  }
  ~ScopedEnvVar() { apply(prev_); }
  ScopedEnvVar(const ScopedEnvVar&) = delete;
  ScopedEnvVar& operator=(const ScopedEnvVar&) = delete;

private:
  void apply(const std::optional<std::string>& v) {
#if defined(_WIN32)
    if (v.has_value()) {
      (void)::_putenv_s(name_.c_str(), v->c_str());
    } else {
      (void)::_putenv_s(name_.c_str(), "");
    }
#else
    if (v.has_value()) {
      (void)::setenv(name_.c_str(), v->c_str(), 1);
    } else {
      (void)::unsetenv(name_.c_str());
    }
#endif
  }

  std::string name_;
  std::optional<std::string> prev_;
};

fs::path makeTempDir(const std::string& tag) {
  const fs::path base = fs::temp_directory_path() /
                        ("nodetool-pybridge-test-" + tag + "-" +
                         std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
  fs::create_directories(base);
  return base;
}

void writeFileBytes(const fs::path& p, const std::vector<std::uint8_t>& bytes) {
  fs::create_directories(p.parent_path());
  std::ofstream out(p, std::ios::binary);
  out.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
}

std::vector<std::uint8_t> readFileBytes(const fs::path& p) {
  std::ifstream in(p, std::ios::binary);
  return std::vector<std::uint8_t>((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
}

// ---------------------------------------------------------------------------
// Test 1: Framing edge cases (straddling, multi-frame, oversize error)
// ---------------------------------------------------------------------------
void testFramingEdgeCases() {
  const std::vector<std::uint8_t> p1 = {0x81, 0xa1, 'a', 1};
  const std::vector<std::uint8_t> p2 = {0x81, 0xa1, 'b', 2, 3, 4};
  const std::vector<std::uint8_t> f1 = gr::python::encodeBridgeFrame(p1);
  const std::vector<std::uint8_t> f2 = gr::python::encodeBridgeFrame(p2);

  // 1a. Byte-by-byte straddling across header and payload boundaries.
  gr::python::FrameDecoder decoder(1024);
  std::vector<std::vector<std::uint8_t>> decoded;
  auto onFrame = [&](std::span<const std::uint8_t> frame) {
    decoded.emplace_back(frame.begin(), frame.end());
  };
  for (std::size_t i = 0; i < f1.size(); ++i) {
    decoder.push(std::span<const std::uint8_t>(f1.data() + i, 1), onFrame);
  }
  CHECK(decoded.size() == 1);
  CHECK(decoded[0] == p1);

  // 1b. Multiple frames in a single chunk plus trailing partial frame.
  decoded.clear();
  std::vector<std::uint8_t> combined;
  combined.insert(combined.end(), f1.begin(), f1.end());
  combined.insert(combined.end(), f2.begin(), f2.end());
  combined.insert(combined.end(), f1.begin(), f1.begin() + 3);  // partial 3-byte header
  decoder.push(combined, onFrame);
  CHECK(decoded.size() == 2);
  CHECK(decoded[0] == p1);
  CHECK(decoded[1] == p2);
  CHECK(decoder.bufferedBytes() == 3);
  decoder.push(std::span<const std::uint8_t>(f1.data() + 3, f1.size() - 3), onFrame);
  CHECK(decoded.size() == 3);
  CHECK(decoded[2] == p1);
  CHECK(decoder.bufferedBytes() == 0);

  // 1c. Valid frame followed by oversize length prefix in the same chunk:
  // valid frame must be delivered BEFORE FrameSizeError is thrown.
  decoded.clear();
  std::vector<std::uint8_t> mixed = f1;
  // Append declared length 4096 (> maxFrameSize=1024)
  mixed.push_back(0x00);
  mixed.push_back(0x00);
  mixed.push_back(0x10);
  mixed.push_back(0x00);
  bool caughtOversize = false;
  try {
    decoder.push(mixed, onFrame);
  } catch (const gr::python::FrameSizeError& err) {
    caughtOversize = true;
    CHECK(err.length() == 4096);
    CHECK(err.maxFrameSize() == 1024);
  }
  CHECK(caughtOversize);
  CHECK(decoded.size() == 1);
  CHECK(decoded[0] == p1);

  decoder.reset();
  CHECK(decoder.bufferedBytes() == 0);

  // 1d. encodeBridgeFrame rejects oversize payload.
  bool encodeThrew = false;
  try {
    (void)gr::python::encodeBridgeFrame(p2, 4);
  } catch (const gr::python::FrameSizeError&) {
    encodeThrew = true;
  }
  CHECK(encodeThrew);

  // 1e. splitCommandLine handles quotes and escapes.
  const auto tokens = gr::python::splitCommandLine("python3 \"/tmp/my worker.py\" --flag 'a b'");
  CHECK(tokens.size() == 4);
  if (tokens.size() == 4) {
    CHECK(tokens[0] == "python3");
    CHECK(tokens[1] == "/tmp/my worker.py");
    CHECK(tokens[2] == "--flag");
    CHECK(tokens[3] == "a b");
  }
}

// ---------------------------------------------------------------------------
// Test 2: Missing runtime error prefix
// ---------------------------------------------------------------------------
void testMissingRuntimeError() {
  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = "/nonexistent/nodetool/python-worker-does-not-exist";
  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));

  const auto res = callOp(host, "python:connect", Json::object());
  CHECK(!res.ok);
  CHECK(res.text.starts_with("MISSING_RUNTIME:python:"));
  if (shutdown) shutdown();
}

// ---------------------------------------------------------------------------
// Test 3: End-to-end stdio mock worker protocol v4/v5 + PythonNodeExecutor
// ---------------------------------------------------------------------------
void testEndToEndStdioBridge() {
  const std::string pythonExe = GR_PYTHON3_EXECUTABLE;
  const std::string mockScript = GR_MOCK_PYTHON_WORKER_SCRIPT;
  CHECK(!pythonExe.empty());
  CHECK(fs::exists(mockScript));

  const fs::path tmpDir = makeTempDir("e2e");
  const fs::path workspaceDir = tmpDir / "workspace";
  const fs::path readRootDir = tmpDir / "read-root";
  const fs::path assetDir = tmpDir / "assets";
  const fs::path pkgAssetsDir = tmpDir / "pkg-assets";
  const fs::path outsideDir = tmpDir / "outside";
  fs::create_directories(workspaceDir);
  fs::create_directories(readRootDir);
  fs::create_directories(assetDir);
  fs::create_directories(pkgAssetsDir);
  fs::create_directories(outsideDir);

  // Seed input media files across all supported sources.
  const std::vector<std::uint8_t> wsBytes = {0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80};
  const std::vector<std::uint8_t> assetBytes = {0xAA, 0xBB, 0xCC, 0xDD, 0xEE};
  const std::vector<std::uint8_t> pkgBytes = {'P', 'K', 'G', '!', 0x01, 0x02};
  const std::vector<std::uint8_t> outsideBytes = {'N', 'O', 'P', 'E'};
  const std::vector<std::uint8_t> readRootBytes = {0x99, 0x88, 0x77, 0x66};
  writeFileBytes(workspaceDir / "input.png", wsBytes);
  writeFileBytes(readRootDir / "leased.png", readRootBytes);
  writeFileBytes(assetDir / "abc12345678901234567890123456789.png", assetBytes);
  writeFileBytes(pkgAssetsDir / "nodetool-base" / "sample.wav", pkgBytes);
  writeFileBytes(outsideDir / "secret.png", outsideBytes);

  gr::HostOptions host;
  host.workspaceDir = workspaceDir.string();
  host.readRoots = {readRootDir.string()};
  host.assetDir = assetDir.string();
  host.packageAssetsDir = pkgAssetsDir.string();
  host.assetLocalPath = [leasedPath = (readRootDir / "leased.png").string()](
                            std::string uri, std::function<void(std::string)> done) {
    if (uri == "asset://leased-asset-id") {
      done(leasedPath);
    } else {
      done({});
    }
  };
  host.secrets = {
      {"API_KEY", "sk-test-1234"},
      {"HF_TOKEN", "hf_secret_9999"},
      {"CUSTOM_SETTING", "custom-val"},
      {"UNRELATED_SECRET", "must-not-leak"},
  };

  gr::PythonBridgeOptions opts;
  opts.command = pythonExe;
  opts.args = {mockScript};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);
  opts.executeTimeout = std::chrono::seconds(15);

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));

  // Verify all 9 frozen host ops are registered.
  for (const char* op : {"python:connect", "python:job_start", "python:job_end", "python:execute",
                         "python:stream_open", "python:stream_next", "python:stream_close",
                         "python:evict", "python:close"}) {
    CHECK(host.context.binaryAsyncOperations.contains(op));
  }

  // 3a. python:connect (handshake + discover + worker.status)
  {
    const auto conn = callOp(host, "python:connect", Json::object());
    CHECK(conn.ok);
    const Json parsed = Json::parse(conn.text);
    CHECK(parsed.value("connected", false));
    CHECK(parsed.value("protocolVersion", 0) == 5);
    CHECK(parsed["nodes"].is_array() && parsed["nodes"].size() >= 7);
  }

  // 3b. python:job_start
  {
    const auto r = callOp(host, "python:job_start",
                          Json{{"jobId", "job-42"}, {"workflowId", "wf-7"}, {"userId", "user-1"}});
    CHECK(r.ok);
    CHECK(Json::parse(r.text).value("ok", false));
  }

  // 3c. python:execute with media-ref inputs (file://, asset://, package://, data:, inline __blob__,
  //     and confined outside path refusal) + secrets + v4 identity
  {
    const std::vector<std::uint8_t> inlineBlob = {0x55, 0x66, 0x77};
    const Json req{
        {"nodeType", "test.echo_node"},
        {"nodeId", "node-1"},
        {"jobId", "job-42"},
        {"workflowId", "wf-7"},
        {"userId", "user-1"},
        {"requiresVramGb", 1.5},
        {"requiredSettings", Json::array({"API_KEY"})},
        {"outputTypes", Json::object()},
        {"inputs",
         {
             {"text", "hello"},
             {"ws_img", {{"type", "image"}, {"uri", "file://" + (workspaceDir / "input.png").string()}}},
             {"asset_img", {{"type", "image"}, {"uri", "asset://abc12345678901234567890123456789"}}},
             {"leased_img", {{"type", "image"}, {"uri", "asset://leased-asset-id"}}},
             {"img_list", Json::array({
                 {{"type", "image"}, {"uri", "file://" + (workspaceDir / "input.png").string()}},
                 {{"type", "image"}, {"uri", "asset://leased-asset-id"}},
             })},
             {"pkg_audio", {{"type", "audio"}, {"uri", "package://nodetool-base/sample.wav"}}},
             {"data_img", {{"type", "image"}, {"uri", "data:image/png;base64,AQIDBA=="}}},
             {"inline_img", {{"type", "image"}, {"uri", ""}, {"data", {{"__blob__", 0}}}}},
             {"outside_img", {{"type", "image"}, {"uri", "file://" + (outsideDir / "secret.png").string()}}},
             {"_secrets", {{"SHOULD_BE_STRIPPED", "yes"}}},
             {"__internal", "stripped"},
         }},
    };
    const auto res = callOp(host, "python:execute", req, {inlineBlob});
    CHECK(res.ok);
    const Json parsed = Json::parse(res.text);
    const Json& outputs = parsed["outputs"];
    CHECK(outputs["fields"]["text"] == "hello");
    CHECK(!outputs["fields"].contains("_secrets"));
    CHECK(!outputs["fields"].contains("__internal"));
    // Outside path must NOT be loaded as a blob (confinement enforced).
    CHECK(!outputs["blob_sizes"].contains("outside_img"));
    // Confined sources loaded directly in C++:
    CHECK(outputs["blob_sizes"]["ws_img"] == static_cast<int>(wsBytes.size()));
    CHECK(outputs["blob_sizes"]["asset_img"] == static_cast<int>(assetBytes.size()));
    CHECK(outputs["blob_sizes"]["leased_img"] == static_cast<int>(readRootBytes.size()));
    CHECK(outputs["blob_sizes"]["img_list"] == Json::array({static_cast<int>(wsBytes.size()),
                                                            static_cast<int>(readRootBytes.size())}));
    CHECK(outputs["blob_sizes"]["pkg_audio"] == static_cast<int>(pkgBytes.size()));
    CHECK(outputs["blob_sizes"]["data_img"] == 4);
    CHECK(outputs["blob_sizes"]["inline_img"] == 3);
    // Secret injection: API_KEY injected, UNRELATED_SECRET NOT injected.
    CHECK(outputs["secrets"]["API_KEY"] == "sk-test-1234");
    CHECK(!outputs["secrets"].contains("UNRELATED_SECRET"));
    CHECK(!outputs["secrets"].contains("HF_TOKEN"));
    // v4 identity propagated:
    CHECK(outputs["identity"]["node_id"] == "node-1");
    CHECK(outputs["identity"]["job_id"] == "job-42");
    CHECK(outputs["identity"]["workflow_id"] == "wf-7");
    CHECK(outputs["identity"]["user_id"] == "user-1");
    CHECK(outputs["identity"]["requires_vram_gb"] == 1.5);
  }

  // 3d. Implicit HF_TOKEN secret injection for huggingface.* namespace
  {
    const Json req{
        {"nodeType", "huggingface.gated_node"},
        {"requiredSettings", Json::array({"CUSTOM_SETTING"})},
        {"outputTypes", Json::object()},
        {"inputs", Json::object()},
    };
    const auto res = callOp(host, "python:execute", req);
    CHECK(res.ok);
    const Json parsed = Json::parse(res.text);
    CHECK(parsed["outputs"]["secrets_seen"]["HF_TOKEN"] == "hf_secret_9999");
    CHECK(parsed["outputs"]["secrets_seen"]["CUSTOM_SETTING"] == "custom-val");
    CHECK(!parsed["outputs"]["secrets_seen"].contains("API_KEY"));
  }

  // 3e. Chunked blob transfer (blob.start/blob.chunk/blob.end + SHA-256) and
  //     output asset materialization into HostOptions::assetDir with format="webp"
  {
    const Json req{
        {"nodeType", "test.image_invert"},
        {"nodeId", "node-inv"},
        {"requiredSettings", Json::array()},
        {"outputTypes", {{"image", "ImageRef"}}},
        {"inputs", {{"image", {{"type", "image"}, {"uri", "file://" + (workspaceDir / "input.png").string()}}}}},
    };
    const auto res = callOp(host, "python:execute", req);
    CHECK(res.ok);
    const Json parsed = Json::parse(res.text);
    const Json& img = parsed["outputs"]["image"];
    CHECK(img["type"] == "image");
    CHECK(img["format"] == "webp");
    CHECK(img["width"] == 4);
    CHECK(img["height"] == 4);
    const std::string id = img.value("asset_id", std::string());
    CHECK(id.size() == 32);
    CHECK(img["uri"] == "asset://" + id);
    const fs::path expectedFile = assetDir / (id + ".webp");
    CHECK(fs::exists(expectedFile));
    const auto written = readFileBytes(expectedFile);
    CHECK(written.size() == wsBytes.size());
    for (std::size_t i = 0; i < wsBytes.size() && i < written.size(); ++i) {
      CHECK(written[i] == static_cast<std::uint8_t>(wsBytes[i] ^ 0xFFU));
    }
  }

  // 3f. Nested blob://<key> ref reattachment & __proto__/constructor/prototype stripping
  {
    const Json req{
        {"nodeType", "test.nested_blobs"},
        {"requiredSettings", Json::array()},
        {"outputTypes", {{"items", "list"}}},
        {"inputs", Json::object()},
    };
    const auto res = callOp(host, "python:execute", req);
    CHECK(res.ok);
    const Json parsed = Json::parse(res.text);
    const Json& outputs = parsed["outputs"];
    CHECK(!outputs.contains("__proto__"));
    CHECK(!outputs.contains("constructor"));
    CHECK(!outputs.contains("prototype"));
    CHECK(outputs["items"].is_array() && outputs["items"].size() == 2);
    const Json& item0 = outputs["items"][0];
    const Json& item1 = outputs["items"][1];
    const std::string id0 = item0.value("asset_id", std::string());
    const std::string id1 = item1.value("asset_id", std::string());
    CHECK(id0.size() == 32 && item0["uri"] == "asset://" + id0);
    CHECK(id1.size() == 32 && item1["uri"] == "asset://" + id1);
    CHECK(item0["label"] == "first");
    CHECK(item1["label"] == "second");
    CHECK(readFileBytes(assetDir / (id0 + ".png")) == std::vector<std::uint8_t>({'P', 'N', 'G', '_', 'B', 'Y', 'T', 'E', 'S', '_', '0'}));
    CHECK(readFileBytes(assetDir / (id1 + ".wav")) == std::vector<std::uint8_t>({'W', 'A', 'V', '_', 'B', 'Y', 'T', 'E', 'S', '_', '1'}));
  }

  // 3g. Live streaming mode="execute" delivering progress, log_update, binary_update, result, done
  {
    const Json openReq{
        {"nodeType", "test.progress_and_updates"},
        {"nodeId", "node-prog"},
        {"workflowId", "wf-7"},
        {"mode", "execute"},
        {"requiredSettings", Json::array()},
        {"outputTypes", {{"text", "str"}}},
        {"inputs", Json::object()},
    };
    const auto opened = callOp(host, "python:stream_open", openReq);
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());
    CHECK(!streamId.empty());

    int progressCount = 0;
    bool sawLog = false;
    bool sawBinary = false;
    bool sawResult = false;
    bool sawDone = false;
    for (int iter = 0; iter < 20; ++iter) {
      const auto next = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
      CHECK(next.ok);
      const Json item = Json::parse(next.text);
      const std::string kind = item.value("kind", std::string());
      if (kind == "event") {
        const Json& ev = item["event"];
        const std::string evType = ev.value("type", std::string());
        if (evType == "node_progress") {
          ++progressCount;
          CHECK(ev["node_id"] == "node-prog");
        } else if (evType == "log_update") {
          sawLog = true;
          CHECK(ev["content"] == "step one");
          CHECK(ev["severity"] == "info");
        } else if (evType == "binary_update") {
          sawBinary = true;
          CHECK(ev["output_name"] == "preview");
          CHECK(ev["binary"].is_object() && ev["binary"]["__blob__"] == 0);
          CHECK(next.blobs.size() == 1 && next.blobs[0] == std::vector<std::uint8_t>({1, 2, 3, 4}));
        }
      } else if (kind == "result") {
        sawResult = true;
        CHECK(item["outputs"]["text"] == "finished");
      } else if (kind == "done") {
        sawDone = true;
        break;
      }
    }
    CHECK(progressCount == 2);
    CHECK(sawLog);
    CHECK(sawBinary);
    CHECK(sawResult);
    CHECK(sawDone);
  }

  // 3h. Live streaming mode="stream" multi-chunk execute.stream
  {
    const Json openReq{
        {"nodeType", "test.stream_node"},
        {"nodeId", "node-stream"},
        {"mode", "stream"},
        {"requiredSettings", Json::array()},
        {"outputTypes", {{"chunk", "str"}}},
        {"inputs", {{"count", 3}}},
    };
    const auto opened = callOp(host, "python:stream_open", openReq);
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());
    CHECK(!streamId.empty());

    std::vector<std::string> chunks;
    int progressEvents = 0;
    bool sawDone = false;
    for (int iter = 0; iter < 30; ++iter) {
      const auto next = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
      CHECK(next.ok);
      const Json item = Json::parse(next.text);
      const std::string kind = item.value("kind", std::string());
      if (kind == "event") {
        ++progressEvents;
      } else if (kind == "chunk") {
        chunks.push_back(item["outputs"]["chunk"].get<std::string>());
      } else if (kind == "done") {
        sawDone = true;
        break;
      }
    }
    CHECK(chunks == std::vector<std::string>({"part-0", "part-1", "part-2"}));
    CHECK(progressEvents >= 3);
    CHECK(sawDone);
  }

  // 3i. std::stop_token cancellation on python:stream_next sends cancel frame to worker
  {
    const Json openReq{
        {"nodeType", "test.cancellable_node"},
        {"nodeId", "node-cancel"},
        {"mode", "execute"},
        {"requiredSettings", Json::array()},
        {"outputTypes", Json::object()},
        {"inputs", Json::object()},
    };
    const auto opened = callOp(host, "python:stream_open", openReq);
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());

    // Pull one progress event to confirm execution is actively running.
    const auto first = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
    CHECK(first.ok);
    CHECK(Json::parse(first.text)["kind"] == "event");

    // Cancel via std::stop_token while pulling next.
    std::stop_source cancelSource;
    std::jthread canceller([&cancelSource] {
      std::this_thread::sleep_for(std::chrono::milliseconds(15));
      cancelSource.request_stop();
    });
    OpCallOutcome cancelledOutcome;
    for (int i = 0; i < 20; ++i) {
      cancelledOutcome = callOp(host, "python:stream_next", Json{{"streamId", streamId}}, {}, cancelSource.get_token());
      if (!cancelledOutcome.ok) break;
    }
    CHECK(!cancelledOutcome.ok);
    // Give mock worker a brief moment to process the cancel frame.
    std::this_thread::sleep_for(std::chrono::milliseconds(80));
  }

  // 3j. models.evict
  {
    const auto ev = callOp(host, "python:evict", Json{{"job_id", "job-42"}, {"target_vram_gb", 4.0}});
    CHECK(ev.ok);
    const Json parsed = Json::parse(ev.text);
    CHECK(parsed["evicted"].is_array() && parsed["evicted"].size() == 2);
    CHECK(parsed["freed_vram_gb"] == 4.5);
  }

  // 3k. python:job_end
  {
    const auto r = callOp(host, "python:job_end",
                          Json{{"jobId", "job-42"}, {"workflowId", "wf-7"}, {"userId", "user-1"}, {"reason", "completed"}});
    CHECK(r.ok);
    CHECK(Json::parse(r.text).value("ok", false));
  }

  // 3l. Verify worker actually observed job.start, job.end, cancel, and models.evict
  {
    const auto st = callOp(host, "python:execute",
                           Json{{"nodeType", "test.inspect_state"},
                                {"requiredSettings", Json::array()},
                                {"outputTypes", Json::object()},
                                {"inputs", Json::object()}});
    CHECK(st.ok);
    const Json state = Json::parse(st.text)["outputs"]["state"];
    CHECK(state["job_starts"].size() == 1);
    CHECK(state["job_starts"][0]["job_id"] == "job-42");
    CHECK(state["job_ends"].size() == 1);
    CHECK(state["job_ends"][0]["job_id"] == "job-42");
    CHECK(state["job_ends"][0]["reason"] == "completed");
    CHECK(state["cancelled_ids"].size() >= 1);
    CHECK(state["evicted_requests"].size() == 1);
    CHECK(state["evicted_requests"][0]["job_id"] == "job-42");
  }

  // 3m. python:close cleanly terminates worker
  {
    const auto cl = callOp(host, "python:close", Json::object());
    CHECK(cl.ok);
    CHECK(Json::parse(cl.text).value("ok", false));
  }

  if (shutdown) shutdown();
  std::error_code ec;
  fs::remove_all(tmpDir, ec);
}

// ---------------------------------------------------------------------------
// Test 4: Inline output blob fallback when assetDir is empty
// ---------------------------------------------------------------------------
void testInlineBlobFallbackWithoutAssetDir() {
  gr::python::ExecutorHostConfig cfg;
  // assetDir intentionally empty!
  gr::python::PythonNodeExecutor exec(cfg);

  const std::vector<std::uint8_t> rawBytes = {0xDE, 0xAD, 0xBE, 0xEF};
  const auto mat = exec.materializeOutputs(
      Json{{"image", {{"type", "image"}, {"format", "png"}}}},
      {{"image", rawBytes}},
      {{"image", "ImageRef"}});

  CHECK(mat.blobs.size() == 1);
  CHECK(mat.blobs[0] == rawBytes);
  CHECK(mat.outputs["image"]["type"] == "image");
  CHECK(mat.outputs["image"]["data"]["__blob__"] == 0);
}

// ---------------------------------------------------------------------------
// Test 5: Inactivity-reset timeout (heartbeat survives, silent times out)
// ---------------------------------------------------------------------------
void testInactivityTimeout() {
  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = GR_PYTHON3_EXECUTABLE;
  opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);
  opts.executeTimeout = std::chrono::milliseconds(180);

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));
  const auto conn = callOp(host, "python:connect", Json::object());
  CHECK(conn.ok);

  // Heartbeat node runs ~240ms (> 180ms) while sending progress every 60ms -> must SUCCEED.
  {
    const auto res = callOp(host, "python:execute",
                            Json{{"nodeType", "test.inactivity_node"},
                                 {"requiredSettings", Json::array()},
                                 {"outputTypes", Json::object()},
                                 {"inputs", {{"behavior", "heartbeat"}}}});
    CHECK(res.ok);
    const Json parsed = Json::parse(res.text);
    CHECK(parsed["outputs"]["ok"] == true);
    CHECK(parsed["events"].size() == 4);
  }

  // Silent node sends nothing for > 180ms -> must TIME OUT and send cancel.
  {
    const auto res = callOp(host, "python:execute",
                            Json{{"nodeType", "test.inactivity_node"},
                                 {"requiredSettings", Json::array()},
                                 {"outputTypes", Json::object()},
                                 {"inputs", {{"behavior", "silent"}}}});
    CHECK(!res.ok);
    CHECK(res.text.find("timed out") != std::string::npos);
  }

  const auto cl = callOp(host, "python:close", Json::object());
  CHECK(cl.ok);
  if (shutdown) shutdown();
}

// ---------------------------------------------------------------------------
// Test 6: Full GraphRunner E2E (QuickJS guest <-> C++ bridge <-> mock worker)
// ---------------------------------------------------------------------------
struct RunnerRunOutcome {
  std::string status;
  std::vector<Json> messages;
  Json summaryOutputs = Json::object();
};

RunnerRunOutcome runGraph(gr::GraphRunner& runner,
                          const std::string& jobId,
                          const std::string& workflowId,
                          const Json& graph,
                          const Json& params = Json::object()) {
  std::mutex mu;
  std::condition_variable cv;
  bool done = false;
  RunnerRunOutcome out;
  runner.submit(jobId, workflowId, graph.dump(), params.dump(),
                [&](const std::string& raw, bool last) {
                  const Json msg = Json::parse(raw, nullptr, false);
                  std::lock_guard lock(mu);
                  if (msg.is_object()) {
                    out.messages.push_back(msg);
                    if (msg.value("type", std::string()) == "job_update") {
                      const std::string st = msg.value("status", std::string());
                      if (out.status.empty() && (st == "completed" || st == "failed" || st == "cancelled")) {
                        out.status = st;
                      }
                      if (msg.contains("result") && msg["result"].is_object() &&
                          msg["result"].contains("outputs") && msg["result"]["outputs"].is_object()) {
                        out.summaryOutputs = msg["result"]["outputs"];
                      }
                    }
                  }
                  if (last) {
                    done = true;
                    cv.notify_all();
                  }
                });
  std::unique_lock lock(mu);
  cv.wait_for(lock, std::chrono::seconds(30), [&] { return done; });
  return out;
}

void testGraphRunnerE2E(const std::string& guestBundlePath) {
  if (guestBundlePath.empty()) {
    std::fprintf(stderr, "WARN: skipping GraphRunner E2E test (no guest bundle path passed)\n");
    return;
  }
  CHECK(fs::exists(guestBundlePath));

  const fs::path tmpDir = makeTempDir("gr-e2e");
  const fs::path workspaceDir = tmpDir / "workspace";
  const fs::path assetDir = tmpDir / "assets";
  fs::create_directories(workspaceDir);
  fs::create_directories(assetDir);

  const std::string seedAssetId = "11112222333344445555666677778888";
  const std::vector<std::uint8_t> seedBytes = {0x11, 0x22, 0x33, 0x44, 0x55, 0x66};
  writeFileBytes(assetDir / (seedAssetId + ".png"), seedBytes);

  // 6A & 6B: Shared GraphRunner with real Python bridge pointing at mock_python_worker.py
  {
    gr::HostOptions host;
    host.workspaceDir = workspaceDir.string();
    host.assetDir = assetDir.string();
    host.spareContext = false;
    host.secrets = {{"HF_TOKEN", "hf_e2e_secret_42"}};

    gr::PythonBridgeOptions pyOpts;
    pyOpts.command = GR_PYTHON3_EXECUTABLE;
    pyOpts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    pyOpts.startupTimeout = std::chrono::seconds(10);
    pyOpts.statusTimeout = std::chrono::seconds(10);
    pyOpts.executeTimeout = std::chrono::seconds(15);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, pyOpts, &shutdown));

    gr::GraphRunner runner(guestBundlePath, host);
    CHECK(runner.waitUntilLoaded(30000));
    if (!runner.ready()) {
      std::fprintf(stderr, "GraphRunner loadError: %s\n", runner.loadError().c_str());
    }

    // Test A: Mixed TS + Python + asset:// MediaRef + HF_TOKEN + live progress/log + materialized asset://
    {
      const Json graph{
          {"nodes",
           Json::array({
               {{"id", "prompt_in"},
                {"type", "nodetool.input.StringInput"},
                {"properties", {{"name", "prompt"}, {"value", "hello-e2e"}}}},
               {{"id", "py_img"},
                {"type", "huggingface.echo_image"},
                {"properties", {{"image", {{"type", "image"}, {"uri", "asset://" + seedAssetId}}}}}},
               {{"id", "out_img"},
                {"type", "nodetool.output.Output"},
                {"properties", {{"name", "processed_image"}}}},
               {{"id", "out_summary"},
                {"type", "nodetool.output.Output"},
                {"properties", {{"name", "summary"}}}},
           })},
          {"edges",
           Json::array({
               {{"id", "e1"}, {"source", "prompt_in"}, {"sourceHandle", "output"}, {"target", "py_img"}, {"targetHandle", "prompt"}},
               {{"id", "e2"}, {"source", "py_img"}, {"sourceHandle", "image"}, {"target", "out_img"}, {"targetHandle", "value"}},
               {{"id", "e3"}, {"source", "py_img"}, {"sourceHandle", "summary"}, {"target", "out_summary"}, {"targetHandle", "value"}},
           })},
      };

      const auto res = runGraph(runner, "e2e-job-a", "e2e-wf-a", graph);
      CHECK(res.status == "completed");

      int progressSeen = 0;
      bool logSeen = false;
      for (const auto& msg : res.messages) {
        const std::string t = msg.value("type", std::string());
        if (t == "node_progress" && msg.value("node_id", std::string()) == "py_img") {
          ++progressSeen;
        } else if (t == "log_update" && msg.value("node_id", std::string()) == "py_img") {
          if (msg.value("content", std::string()).find("processing 6 bytes for prompt=hello-e2e") != std::string::npos) {
            logSeen = true;
          }
        }
      }
      CHECK(progressSeen >= 2);
      CHECK(logSeen);

      CHECK(res.summaryOutputs.contains("summary"));
      CHECK(res.summaryOutputs["summary"].is_array() && res.summaryOutputs["summary"].size() == 1);
      if (res.summaryOutputs["summary"].is_array() && !res.summaryOutputs["summary"].empty()) {
        CHECK(res.summaryOutputs["summary"][0] == "prompt=hello-e2e|bytes=6|hf=hf_e2e_secret_42");
      }
      CHECK(res.summaryOutputs.contains("processed_image"));
      CHECK(res.summaryOutputs["processed_image"].is_array() && res.summaryOutputs["processed_image"].size() == 1);
      if (res.summaryOutputs["processed_image"].is_array() && !res.summaryOutputs["processed_image"].empty()) {
        const Json& outImg = res.summaryOutputs["processed_image"][0];
        CHECK(outImg.is_object());
        const std::string outAssetId = outImg.is_object() ? outImg.value("asset_id", std::string()) : std::string();
        CHECK(outAssetId.size() == 32);
        CHECK(outImg.is_object() && outImg.value("uri", std::string()) == "asset://" + outAssetId);
        const fs::path outPath = assetDir / (outAssetId + ".png");
        CHECK(fs::exists(outPath));
        const auto written = readFileBytes(outPath);
        CHECK(written.size() == seedBytes.size());
        for (std::size_t i = 0; i < seedBytes.size() && i < written.size(); ++i) {
          CHECK(written[i] == static_cast<std::uint8_t>(seedBytes[i] ^ 0x5AU));
        }
      }
    }

    // Test B: Streaming Python node (is_streaming_output: true -> genProcess)
    {
      const Json graph{
          {"nodes",
           Json::array({
               {{"id", "py_stream"},
                {"type", "test.stream_node"},
                {"properties", {{"count", 3}}}},
               {{"id", "out_chunks"},
                {"type", "nodetool.output.Output"},
                {"properties", {{"name", "chunks"}}}},
           })},
          {"edges",
           Json::array({
               {{"id", "e1"}, {"source", "py_stream"}, {"sourceHandle", "chunk"}, {"target", "out_chunks"}, {"targetHandle", "value"}},
           })},
      };

      const auto res = runGraph(runner, "e2e-job-b", "e2e-wf-b", graph);
      CHECK(res.status == "completed");

      std::vector<std::string> streamedChunks;
      int streamProgress = 0;
      for (const auto& msg : res.messages) {
        const std::string t = msg.value("type", std::string());
        if (t == "output_update" && msg.value("output_name", std::string()) == "chunks" &&
            msg.contains("value") && msg["value"].is_string()) {
          streamedChunks.push_back(msg["value"].get<std::string>());
        } else if (t == "node_progress" && msg.value("node_id", std::string()) == "py_stream") {
          ++streamProgress;
        }
      }
      CHECK(streamedChunks == std::vector<std::string>({"part-0", "part-1", "part-2"}));
      CHECK(streamProgress >= 3);
    }

    // Test B2 (ASTRA-PY-5): Cancelling a running Python graph still delivers
    // python:stream_close (cancel) and python:job_end (reason=cancelled).
    {
      const Json cancelGraph{
          {"nodes",
           Json::array({
               {{"id", "py_cancel"}, {"type", "test.cancellable_node"}},
               {{"id", "out_cancel"}, {"type", "nodetool.output.Output"}, {"properties", {{"name", "text"}}}},
           })},
          {"edges",
           Json::array({
               {{"id", "e1"}, {"source", "py_cancel"}, {"sourceHandle", "text"}, {"target", "out_cancel"}, {"targetHandle", "value"}},
           })},
      };

      std::mutex mu;
      std::condition_variable cv;
      bool sawProgress = false;
      bool finished = false;
      std::string finalStatus;
      runner.submit("e2e-job-cancel", "e2e-wf-cancel", cancelGraph.dump(), "{}",
                    [&](const std::string& raw, bool last) {
                      const Json msg = Json::parse(raw, nullptr, false);
                      std::lock_guard lock(mu);
                      if (msg.is_object()) {
                        const std::string t = msg.value("type", std::string());
                        if (t == "node_progress" && msg.value("node_id", std::string()) == "py_cancel") {
                          sawProgress = true;
                          cv.notify_all();
                        } else if (t == "job_update") {
                          const std::string st = msg.value("status", std::string());
                          if (finalStatus.empty() && (st == "completed" || st == "failed" || st == "cancelled")) {
                            finalStatus = st;
                          }
                        }
                      }
                      if (last) {
                        finished = true;
                        cv.notify_all();
                      }
                    });

      {
        std::unique_lock lock(mu);
        CHECK(cv.wait_for(lock, std::chrono::seconds(10), [&] { return sawProgress || finished; }));
      }
      CHECK(runner.cancel("e2e-job-cancel"));
      {
        std::unique_lock lock(mu);
        CHECK(cv.wait_for(lock, std::chrono::seconds(10), [&] { return finished; }));
      }
      CHECK(finalStatus == "cancelled");

      // Inspect worker state to confirm job.end and cancel reached the worker.
      std::this_thread::sleep_for(std::chrono::milliseconds(80));
      const Json inspectGraph{
          {"nodes",
           Json::array({
               {{"id", "py_inspect"}, {"type", "test.inspect_state"}},
               {{"id", "out_state"}, {"type", "nodetool.output.Output"}, {"properties", {{"name", "state"}}}},
           })},
          {"edges",
           Json::array({
               {{"id", "e1"}, {"source", "py_inspect"}, {"sourceHandle", "state"}, {"target", "out_state"}, {"targetHandle", "value"}},
           })},
      };
      const auto inspectRes = runGraph(runner, "e2e-job-inspect", "e2e-wf-inspect", inspectGraph);
      CHECK(inspectRes.status == "completed");
      CHECK(inspectRes.summaryOutputs.contains("state") && inspectRes.summaryOutputs["state"].is_array() &&
            !inspectRes.summaryOutputs["state"].empty());
      if (inspectRes.summaryOutputs.contains("state") && inspectRes.summaryOutputs["state"].is_array() &&
          !inspectRes.summaryOutputs["state"].empty()) {
        const Json& st = inspectRes.summaryOutputs["state"][0];
        bool sawCancelledJobEnd = false;
        if (st.contains("job_ends") && st["job_ends"].is_array()) {
          for (const auto& entry : st["job_ends"]) {
            if (entry.value("job_id", std::string()) == "e2e-job-cancel") {
              sawCancelledJobEnd = true;
            }
          }
        }
        CHECK(sawCancelledJobEnd);
        CHECK(st.contains("cancelled_ids") && st["cancelled_ids"].is_array() && !st["cancelled_ids"].empty());
      }
    }

    if (shutdown) shutdown();
  }

  // Test C: Pure-TS workflow NEVER spawns Python worker
  {
    gr::HostOptions host;
    host.workspaceDir = workspaceDir.string();
    host.assetDir = assetDir.string();
    host.spareContext = false;

    gr::PythonBridgeOptions pyOpts;
    // Deliberately invalid binary: any attempt to spawn Python would fail the run.
    pyOpts.command = "/nonexistent/must-never-be-spawned-for-pure-ts";

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, pyOpts, &shutdown));

    gr::GraphRunner runner(guestBundlePath, host);
    CHECK(runner.waitUntilLoaded(30000));

    const Json graph{
        {"nodes",
         Json::array({
             {{"id", "s_in"},
              {"type", "nodetool.input.StringInput"},
              {"properties", {{"name", "msg"}, {"value", "pure-ts-ok"}}}},
             {{"id", "s_out"},
              {"type", "nodetool.output.Output"},
              {"properties", {{"name", "result"}}}},
         })},
        {"edges",
         Json::array({
             {{"id", "e1"}, {"source", "s_in"}, {"sourceHandle", "output"}, {"target", "s_out"}, {"targetHandle", "value"}},
         })},
    };

    const auto res = runGraph(runner, "e2e-job-c", "e2e-wf-c", graph);
    CHECK(res.status == "completed");
    CHECK(res.summaryOutputs.contains("result") && res.summaryOutputs["result"].is_array() &&
          res.summaryOutputs["result"].size() == 1 && res.summaryOutputs["result"][0] == "pure-ts-ok");
    if (shutdown) shutdown();
  }

  std::error_code ec;
  fs::remove_all(tmpDir, ec);
}

// ---------------------------------------------------------------------------
// Test 7: Windows command-line argument quoting (ASTRA-PY-20)
// ---------------------------------------------------------------------------
void testWindowsArgQuoting() {
  CHECK(gr::python::quoteWindowsCommandLineArg("plain") == "plain");
  CHECK(gr::python::quoteWindowsCommandLineArg("") == "\"\"");
  CHECK(gr::python::quoteWindowsCommandLineArg("C:\\Program Files\\NodeTool\\") ==
        "\"C:\\Program Files\\NodeTool\\\\\"");
  CHECK(gr::python::quoteWindowsCommandLineArg("say \"hi\"\\") == "\"say \\\"hi\\\"\\\\\"");
  CHECK(gr::python::quoteWindowsCommandLineArg("a\\\"b") == "\"a\\\\\\\"b\"");
  CHECK(gr::python::quoteWindowsCommandLineArg("café path") == "\"café path\"");
}

// ---------------------------------------------------------------------------
// Test 8: ContextCallRules cleanup ops during cancellation (ASTRA-PY-5)
// ---------------------------------------------------------------------------
void testContextCallRulesCleanupOps() {
  CHECK(gr::host::ContextCallRules::isCleanup("provider:test:close"));
  CHECK(gr::host::ContextCallRules::isCleanup("python:stream_close"));
  CHECK(gr::host::ContextCallRules::isCleanup("python:job_end"));
  CHECK(!gr::host::ContextCallRules::isCleanup("python:execute"));
  CHECK(!gr::host::ContextCallRules::isCleanup("python:stream_open"));
  CHECK(!gr::host::ContextCallRules::isCleanup("python:job_start"));

  gr::host::ContextOptions opts;
  opts.cancelled = [] { return true; };
  opts.maxCalls = 0;
  gr::host::ContextCallRules rules(opts);

  // Cleanup ops must pass admit() and checkResponse() even when cancelled & over call limit.
  bool streamCloseOk = true;
  bool jobEndOk = true;
  try {
    rules.admit("python:stream_close");
    rules.checkResponse("python:stream_close", 16);
  } catch (const std::exception&) {
    streamCloseOk = false;
  }
  try {
    rules.admit("python:job_end");
    rules.checkResponse("python:job_end", 16);
  } catch (const std::exception&) {
    jobEndOk = false;
  }
  CHECK(streamCloseOk);
  CHECK(jobEndOk);

  // Non-cleanup op must still be rejected during cancellation.
  bool executeRejected = false;
  try {
    rules.admit("python:execute");
  } catch (const std::exception&) {
    executeRejected = true;
  }
  CHECK(executeRejected);

  // Orphaned run-scoped stream retires automatically when its RunIdentity expires.
  gr::HostOptions host;
  gr::PythonBridgeOptions pyOpts;
  pyOpts.command = GR_PYTHON3_EXECUTABLE;
  pyOpts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
  pyOpts.startupTimeout = std::chrono::seconds(10);
  pyOpts.statusTimeout = std::chrono::seconds(10);
  pyOpts.executeTimeout = std::chrono::seconds(15);
  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, pyOpts, &shutdown));
  CHECK(callOp(host, "python:connect", Json::object()).ok);

  {
    auto ledger = std::make_shared<nodetool::jobs::AdmissionLedger>();
    auto runnerAcc = ledger->openRunner();
    auto runId = gr::host::newRunIdentity("orphan-job", runnerAcc->openRun());
    const auto opened = callOpWithRun(
        host, "python:stream_open",
        Json{{"nodeType", "test.block_until_cancelled"},
             {"mode", "execute"},
             {"jobId", "orphan-job"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", {{"delay_s", 5.0}}}},
        runId);
    CHECK(opened.ok);
    // Drop runId without calling python:stream_close!
  }
  // Watchdog polls expired RunIdentity streams within 250ms and cancels them on worker.
  std::this_thread::sleep_for(std::chrono::milliseconds(450));
  const auto inspected = callOp(
      host, "python:execute",
      Json{{"nodeType", "test.inspect_state"},
           {"requiredSettings", Json::array()},
           {"outputTypes", Json::object()},
           {"inputs", Json::object()}});
  CHECK(inspected.ok);
  const Json st = Json::parse(inspected.text)["outputs"]["state"];
  CHECK(st["cancelled_ids"].size() >= 1);
  if (shutdown) shutdown();
}

// ---------------------------------------------------------------------------
// Test 9: Concurrent shutdown & connect/watchdog race (ASTRA-PY-4)
// ---------------------------------------------------------------------------
void testConcurrentShutdownAndWatchdogRace() {
  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = GR_PYTHON3_EXECUTABLE;
  opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--discover-delay-ms=100"};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));

  std::atomic<bool> go{false};
  std::vector<std::jthread> threads;
  OpCallOutcome racingConnect;
  threads.emplace_back([&]() {
    while (!go.load(std::memory_order_acquire)) std::this_thread::yield();
    racingConnect = callOp(host, "python:connect", Json::object());
  });
  for (int i = 0; i < 6; ++i) {
    threads.emplace_back([&, i]() {
      while (!go.load(std::memory_order_acquire)) std::this_thread::yield();
      if (i % 2 == 0) std::this_thread::sleep_for(std::chrono::milliseconds(15));
      shutdown();
    });
  }
  go.store(true, std::memory_order_release);
  threads.clear();

  // Subsequent connect after shutdown must be rejected without reviving transport.
  const auto after = callOp(host, "python:connect", Json::object());
  CHECK(!after.ok);
  CHECK(after.text.find("closed") != std::string::npos);
}

// ---------------------------------------------------------------------------
// Test 10: Blocked stdin write & descendant pipe holder teardown (ASTRA-PY-1, 2)
// ---------------------------------------------------------------------------
void testBlockedStdinWriteAndDescendantShutdown() {
  // 10A (ASTRA-PY-1): Worker stops reading stdin; huge write blocks until shutdown().
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--hang-stdin"};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);
    opts.executeTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    // 2 MiB payload exceeds OS pipe buffer so writeAllStdin blocks waiting for POLLOUT.
    const std::string bigText(std::size_t{2} * 1024U * 1024U, 'A');
    OpCallOutcome blockedOutcome;
    std::jthread writer([&]() {
      blockedOutcome = callOp(
          host, "python:execute",
          Json{{"nodeType", "test.echo_node"},
               {"requiredSettings", Json::array()},
               {"outputTypes", Json::object()},
               {"inputs", {{"text", bigText}}}});
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(120));

    const auto t0 = std::chrono::steady_clock::now();
    shutdown();
    writer.join();
    const auto elapsed = std::chrono::steady_clock::now() - t0;

    CHECK(!blockedOutcome.ok);
    CHECK(elapsed < std::chrono::seconds(4));
  }

  // 10B (ASTRA-PY-2): Worker spawns a 30s descendant inheriting stdout/stderr;
  // shutdown must terminate process group / interrupt readers promptly.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--spawn-pipe-holder"};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto t0 = std::chrono::steady_clock::now();
    CHECK(callOp(host, "python:close", Json::object()).ok);
    shutdown();
    const auto elapsed = std::chrono::steady_clock::now() - t0;
    CHECK(elapsed < std::chrono::seconds(4));
  }
}

// ---------------------------------------------------------------------------
// Test 11: Write failure triggers disconnect for other pending calls & child
//          is reaped on unexpected exit (ASTRA-PY-8, ASTRA-PY-17)
// ---------------------------------------------------------------------------
void testWriteFailureDisconnectAndReaping() {
  // 11A (ASTRA-PY-8): Worker closes stdin while keeping stdout open; failed
  // write must notify disconnect and fail another pending infinite-timeout call.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);
    opts.executeTimeout = std::chrono::milliseconds(0);  // disabled timeout!

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    OpCallOutcome otherPending;
    std::jthread waiter([&]() {
      otherPending = callOp(
          host, "python:execute",
          Json{{"nodeType", "test.block_until_cancelled"},
               {"requiredSettings", Json::array()},
               {"outputTypes", Json::object()},
               {"inputs", {{"delay_s", 10.0}}}});
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(80));

    // Close worker's stdin (stdout stays open for 5s!).
    std::jthread trigger([&]() {
      (void)callOp(host, "python:execute",
                   Json{{"nodeType", "test.crash_worker"},
                        {"requiredSettings", Json::array()},
                        {"outputTypes", Json::object()},
                        {"inputs", {{"action", "close_stdin_only"}}}});
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(100));

    // Trigger a write onto the broken stdin pipe (EPIPE).
    const auto t0 = std::chrono::steady_clock::now();
    const auto failedWrite = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", {{"text", "ping"}}}});
    CHECK(!failedWrite.ok);

    waiter.join();
    trigger.join();
    const auto elapsed = std::chrono::steady_clock::now() - t0;
    CHECK(!otherPending.ok);
    CHECK(elapsed < std::chrono::seconds(2));
    shutdown();
  }

  // 11B (ASTRA-PY-17): Unexpected worker exit is reaped without waiting for
  // reconnect or bridge shutdown.
#ifndef _WIN32
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto echo = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(echo.ok);
    const pid_t workerPid = static_cast<pid_t>(Json::parse(echo.text)["outputs"].value("pid", 0));
    CHECK(workerPid > 0);

    // Crash the worker abruptly; do NOT call python:close or shutdown() yet.
    const auto crashed = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.crash_worker"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", {{"action", "exit"}}}});
    CHECK(!crashed.ok);

    // Maintenance thread must reap `workerPid` promptly (waitpid returns ECHILD).
    bool reapedByBridge = false;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (std::chrono::steady_clock::now() < deadline) {
      int status = 0;
      const pid_t r = ::waitpid(workerPid, &status, WNOHANG);
      if (r < 0 && errno == ECHILD) {
        reapedByBridge = true;
        break;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(20));
    }
    CHECK(reapedByBridge);
    shutdown();
  }
#endif
}

// ---------------------------------------------------------------------------
// Test 12: Stream queue capacity enforcement for items & bytes (ASTRA-PY-6)
// ---------------------------------------------------------------------------
void testStreamQueueBounding() {
  // 12A: Chunk burst exceeding maxStreamQueueItems overflows with error & cancels worker.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);
    opts.maxStreamQueueItems = 4;

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto opened = callOp(
        host, "python:stream_open",
        Json{{"nodeType", "test.burst_stream"},
             {"mode", "stream"},
             {"requiredSettings", Json::array()},
             {"outputTypes", {{"chunk", "str"}}},
             {"inputs", {{"count", 30}, {"payload_bytes", 32}}}});
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());

    // Give worker time to burst all 30 chunks before guest pulls.
    std::this_thread::sleep_for(std::chrono::milliseconds(120));

    const auto next = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
    CHECK(!next.ok);
    CHECK(next.text.find("exceeded queue capacity") != std::string::npos);
    shutdown();
  }

  // 12B: Chunk burst exceeding maxStreamQueueBytes overflows with error.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);
    opts.maxStreamQueueItems = 64;
    opts.maxStreamQueueBytes = 400;

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto opened = callOp(
        host, "python:stream_open",
        Json{{"nodeType", "test.burst_stream"},
             {"mode", "stream"},
             {"requiredSettings", Json::array()},
             {"outputTypes", {{"chunk", "str"}}},
             {"inputs", {{"count", 5}, {"payload_bytes", 256}}}});
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());

    std::this_thread::sleep_for(std::chrono::milliseconds(120));
    const auto next = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
    CHECK(!next.ok);
    CHECK(next.text.find("exceeded queue capacity") != std::string::npos);
    shutdown();
  }

  // 12C: Disposable progress events are evicted/dropped so chunks still succeed.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);
    opts.maxStreamQueueItems = 3;

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto opened = callOp(
        host, "python:stream_open",
        Json{{"nodeType", "test.burst_stream"},
             {"mode", "stream"},
             {"requiredSettings", Json::array()},
             {"outputTypes", {{"chunk", "str"}}},
             {"inputs", {{"count", 2}, {"payload_bytes", 8}, {"event_count", 10}}}});
    CHECK(opened.ok);
    const std::string streamId = Json::parse(opened.text).value("streamId", std::string());

    std::this_thread::sleep_for(std::chrono::milliseconds(120));
    int chunks = 0;
    int events = 0;
    bool sawDone = false;
    for (int i = 0; i < 10; ++i) {
      const auto next = callOp(host, "python:stream_next", Json{{"streamId", streamId}});
      CHECK(next.ok);
      const Json item = Json::parse(next.text);
      const std::string kind = item.value("kind", std::string());
      if (kind == "chunk") ++chunks;
      else if (kind == "event") ++events;
      else if (kind == "done") {
        sawDone = true;
        break;
      }
    }
    CHECK(chunks == 2);
    CHECK(events <= 1);  // At most 1 event could fit alongside 2 chunks in cap=3.
    CHECK(sawDone);
    shutdown();
  }
}

// ---------------------------------------------------------------------------
// Test 13: Chunked blob missing/empty/mismatched SHA-256 rejection (ASTRA-PY-22)
// ---------------------------------------------------------------------------
void testChunkedBlobDigestValidation() {
  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = GR_PYTHON3_EXECUTABLE;
  opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));
  CHECK(callOp(host, "python:connect", Json::object()).ok);

  for (const char* mode : {"missing", "empty", "non_string", "mismatch"}) {
    const auto res = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.bad_blob_digest"},
             {"requiredSettings", Json::array()},
             {"outputTypes", {{"image", "ImageRef"}}},
             {"inputs", {{"mode", mode}}}});
    CHECK(!res.ok);
    CHECK(res.text.find("SHA-256") != std::string::npos || res.text.find("sha256") != std::string::npos);
  }
  shutdown();
}

// ---------------------------------------------------------------------------
// Test 14: Failed / downgraded worker.status capability gating (ASTRA-PY-21)
// ---------------------------------------------------------------------------
void testStatusNegotiationDowngrade() {
  // 14A: discover=v5, worker.status fails -> statusVersion=0, no chunked-v1, no job.start/end.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--status-mode=fail"};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    const auto conn = callOp(host, "python:connect", Json::object());
    CHECK(conn.ok);
    const Json connJson = Json::parse(conn.text);
    CHECK(connJson.value("protocolVersion", -1) == 0);
    CHECK(connJson.value("discoverProtocolVersion", -1) == 5);
    CHECK(connJson.value("supportsJobLifecycle", true) == false);

    CHECK(callOp(host, "python:job_start", Json{{"jobId", "j-disabled"}}).ok);
    const auto echo = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(echo.ok);
    CHECK(Json::parse(echo.text)["outputs"]["blob_transfer"].is_null());

    const auto inspect = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.inspect_state"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(inspect.ok);
    CHECK(Json::parse(inspect.text)["outputs"]["state"]["job_starts"].empty());
    shutdown();
  }

  // 14B: discover=v5, worker.status=v4 -> statusVersion=4, no chunked-v1, job.start enabled.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--status-mode=v4"};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    const auto conn = callOp(host, "python:connect", Json::object());
    CHECK(conn.ok);
    const Json connJson = Json::parse(conn.text);
    CHECK(connJson.value("protocolVersion", -1) == 4);
    CHECK(connJson.value("discoverProtocolVersion", -1) == 5);
    CHECK(connJson.value("supportsJobLifecycle", false) == true);

    CHECK(callOp(host, "python:job_start", Json{{"jobId", "j-v4"}}).ok);
    const auto echo = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(echo.ok);
    CHECK(Json::parse(echo.text)["outputs"]["blob_transfer"].is_null());

    const auto inspect = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.inspect_state"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(inspect.ok);
    CHECK(Json::parse(inspect.text)["outputs"]["state"]["job_starts"].size() == 1);
    shutdown();
  }
}

// ---------------------------------------------------------------------------
// Test 15: Concurrent connect discovery & changed args reconnect (ASTRA-PY-13, 14)
// ---------------------------------------------------------------------------
void testConcurrentConnectAndChangedArgs() {
  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = GR_PYTHON3_EXECUTABLE;
  opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--discover-delay-ms=200", "--tag=worker-A"};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));

  // 15A (ASTRA-PY-13): Concurrent callers must all receive complete metadata.
  std::array<OpCallOutcome, 4> outcomes;
  {
    std::vector<std::jthread> callers;
    for (std::size_t i = 0; i < outcomes.size(); ++i) {
      callers.emplace_back([&, i]() {
        if (i > 0) std::this_thread::sleep_for(std::chrono::milliseconds(30 * static_cast<int>(i)));
        outcomes[i] = callOp(host, "python:connect", Json::object());
      });
    }
  }
  for (const auto& outcome : outcomes) {
    CHECK(outcome.ok);
    const Json parsed = Json::parse(outcome.text);
    CHECK(parsed.value("connected", false));
    CHECK(parsed.value("protocolVersion", 0) == 5);
    CHECK(parsed["nodes"].is_array() && parsed["nodes"].size() >= 10);
  }

  // Verify tag A.
  {
    const auto echoA = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(echoA.ok);
    CHECK(Json::parse(echoA.text)["outputs"]["worker_tag"] == "worker-A");
  }

  // 15B (ASTRA-PY-14): Same command with different args triggers reconnect to worker-B.
  {
    const auto connB = callOp(
        host, "python:connect",
        Json{{"command", GR_PYTHON3_EXECUTABLE},
             {"args", Json::array({GR_MOCK_PYTHON_WORKER_SCRIPT, "--tag=worker-B"})}});
    CHECK(connB.ok);
    const auto echoB = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.echo_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(echoB.ok);
    CHECK(Json::parse(echoB.text)["outputs"]["worker_tag"] == "worker-B");
  }
  shutdown();
}

// ---------------------------------------------------------------------------
// Test 16: Cancel ordering & sync RPC stop-token cancellation (ASTRA-PY-15, 16)
// ---------------------------------------------------------------------------
void testCancelOrderingAndSyncRpcCancel() {
  // 16A (ASTRA-PY-15): Tight cancel race must never deliver cancel before execute.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    for (int i = 0; i < 20; ++i) {
      std::stop_source ss;
      std::jthread canceller([&ss, i]() {
        if (i % 3 != 0) std::this_thread::sleep_for(std::chrono::microseconds(100 * (i % 5)));
        ss.request_stop();
      });
      const auto res = callOp(
          host, "python:execute",
          Json{{"nodeType", "test.block_until_cancelled"},
               {"requiredSettings", Json::array()},
               {"outputTypes", Json::object()},
               {"inputs", {{"delay_s", 2.0}}}},
          {}, ss.get_token());
      CHECK(!res.ok);
    }

    std::this_thread::sleep_for(std::chrono::milliseconds(80));
    const auto inspect = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.inspect_state"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(inspect.ok);
    const Json state = Json::parse(inspect.text)["outputs"]["state"];
    CHECK(state["cancel_before_execute"].empty());
    shutdown();
  }

  // 16B (ASTRA-PY-16): Synchronous RPC with statusTimeout=0 (infinite wait)
  // wakes up promptly when stop_token is cancelled.
  {
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT, "--discover-delay-ms=2000"};
    opts.startupTimeout = std::chrono::seconds(10);
    opts.statusTimeout = std::chrono::milliseconds(0);  // infinite wait

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));

    std::stop_source ss;
    std::jthread canceller([&ss]() {
      std::this_thread::sleep_for(std::chrono::milliseconds(150));
      ss.request_stop();
    });
    const auto t0 = std::chrono::steady_clock::now();
    const auto conn = callOp(host, "python:connect", Json::object(), {}, ss.get_token());
    const auto elapsed = std::chrono::steady_clock::now() - t0;
    CHECK(!conn.ok);
    CHECK(elapsed < std::chrono::milliseconds(1500));
    shutdown();
  }
}

// ---------------------------------------------------------------------------
// Test 17: Environment timeout and max-result-blob settings (ASTRA-PY-23)
// ---------------------------------------------------------------------------
void testEnvTimeoutsAndResultBlobLimits() {
  // 17A: NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS=140 causes silent execution to time out.
  {
    ScopedEnvVar envExec("NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS", std::string("140"));
    ScopedEnvVar envStatus("NODETOOL_PYTHON_STATUS_TIMEOUT_MS", std::string("5000"));
    ScopedEnvVar envBlob("NODETOOL_PYTHON_MAX_RESULT_BLOB_BYTES", std::string("10"));

    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);
    // Leave statusTimeout, executeTimeout, maxResultBlobBytes unset so env applies.

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    // Silent execution > 140ms must time out.
    const auto timedOut = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.inactivity_node"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", {{"behavior", "silent"}}}});
    CHECK(!timedOut.ok);
    CHECK(timedOut.text.find("timed out") != std::string::npos);

    // Chunked blob larger than NODETOOL_PYTHON_MAX_RESULT_BLOB_BYTES (10) must be rejected.
    const auto blobTooBig = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.bad_blob_digest"},
             {"requiredSettings", Json::array()},
             {"outputTypes", {{"image", "ImageRef"}}},
             {"inputs", {{"mode", "oversized"}, {"size", 64}}}});
    CHECK(!blobTooBig.ok);
    CHECK(blobTooBig.text.find("invalid blob size") != std::string::npos);
    shutdown();
  }

  // 17B: NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS=0 disables inactivity timeout.
  {
    ScopedEnvVar envExec("NODETOOL_PYTHON_EXECUTE_TIMEOUT_MS", std::string("0"));
    gr::HostOptions host;
    gr::PythonBridgeOptions opts;
    opts.command = GR_PYTHON3_EXECUTABLE;
    opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
    opts.startupTimeout = std::chrono::seconds(10);

    std::function<void()> shutdown;
    CHECK(gr::installPythonBridge(host, opts, &shutdown));
    CHECK(callOp(host, "python:connect", Json::object()).ok);

    const auto ok = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.block_until_cancelled"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", {{"delay_s", 0.25}}}});
    CHECK(ok.ok);
    CHECK(Json::parse(ok.text)["outputs"]["text"] == "done");
    shutdown();
  }
}

// ---------------------------------------------------------------------------
// Test 18: Structured worker traceback propagation (ASTRA-PY-29)
// ---------------------------------------------------------------------------
void testWorkerTracebackPropagation() {
  std::mutex errMu;
  std::vector<gr::PythonWorkerError> observedErrors;

  gr::HostOptions host;
  gr::PythonBridgeOptions opts;
  opts.command = GR_PYTHON3_EXECUTABLE;
  opts.args = {GR_MOCK_PYTHON_WORKER_SCRIPT};
  opts.startupTimeout = std::chrono::seconds(10);
  opts.statusTimeout = std::chrono::seconds(10);
  opts.onWorkerError = [&](const gr::PythonWorkerError& err) {
    std::lock_guard lock(errMu);
    observedErrors.push_back(err);
  };

  std::function<void()> shutdown;
  CHECK(gr::installPythonBridge(host, opts, &shutdown));
  CHECK(callOp(host, "python:connect", Json::object()).ok);

  // Execute error with traceback.
  {
    const auto res = callOp(
        host, "python:execute",
        Json{{"nodeType", "test.traceback_error"},
             {"nodeId", "tb-node-1"},
             {"requiredSettings", Json::array()},
             {"outputTypes", Json::object()},
             {"inputs", Json::object()}});
    CHECK(!res.ok);
    // User-visible message stays separate from raw traceback.
    CHECK(res.text == "ValueError: bad input");
  }

  // Sync RPC error with traceback.
  {
    const auto ev = callOp(host, "python:evict", Json{{"job_id", "__trigger_traceback_error__"}});
    CHECK(!ev.ok);
    CHECK(ev.text == "RuntimeError: evict failed");
  }

  {
    std::lock_guard lock(errMu);
    CHECK(observedErrors.size() == 2);
    if (observedErrors.size() == 2) {
      CHECK(observedErrors[0].nodeType == "test.traceback_error");
      CHECK(observedErrors[0].nodeId == "tb-node-1");
      CHECK(observedErrors[0].message == "ValueError: bad input");
      CHECK(observedErrors[0].traceback.find("mock_node.py") != std::string::npos);

      CHECK(observedErrors[1].rpcType == "models.evict");
      CHECK(observedErrors[1].message == "RuntimeError: evict failed");
      CHECK(observedErrors[1].traceback.find("evict.py") != std::string::npos);
    }
  }
  shutdown();
}

// ---------------------------------------------------------------------------
// Test 19: Launch candidate discovery (NODETOOL_CONDA_ENV, settings.yaml, XDG)
// ---------------------------------------------------------------------------
void testPythonLaunchCandidateDiscovery() {
  struct TempDirGuard {
    fs::path dir;
    explicit TempDirGuard(fs::path p) : dir(std::move(p)) {}
    ~TempDirGuard() {
      std::error_code ec;
      if (!dir.empty()) fs::remove_all(dir, ec);
    }
    TempDirGuard(const TempDirGuard&) = delete;
    TempDirGuard& operator=(const TempDirGuard&) = delete;
  };

  auto createFakePython = [](const fs::path& envDir) -> fs::path {
#if defined(_WIN32)
    const fs::path py = (envDir / "python.exe").lexically_normal();
#else
    const fs::path py = (envDir / "bin" / "python").lexically_normal();
#endif
    fs::create_directories(py.parent_path());
    {
      std::ofstream out(py, std::ios::binary);
      out << "#!/bin/sh\n";
    }
#if !defined(_WIN32)
    std::error_code ec;
    fs::permissions(py,
                    fs::perms::owner_read | fs::perms::owner_write | fs::perms::owner_exec,
                    fs::perm_options::replace, ec);
#endif
    return py;
  };

  auto writeTextFile = [](const fs::path& p, const std::string& text) {
    fs::create_directories(p.parent_path());
    std::ofstream out(p, std::ios::binary);
    out << text;
  };

  TempDirGuard tmp{makeTempDir("discovery")};
  const fs::path fakeHome = tmp.dir / "home";
  fs::create_directories(fakeHome);

  // Isolate from the host environment for every discovery test case.
  ScopedEnvVar envBridgeCmd("NODETOOL_PYTHON_BRIDGE_CMD", std::nullopt);
  ScopedEnvVar envWorkerCmd("NODETOOL_WORKER_CMD", std::nullopt);
  ScopedEnvVar envPy("NODETOOL_PYTHON", std::nullopt);
  ScopedEnvVar envCondaOverride("NODETOOL_CONDA_ENV", std::nullopt);
  ScopedEnvVar envVenv("VIRTUAL_ENV", std::nullopt);
  ScopedEnvVar envCondaPrefix("CONDA_PREFIX", std::nullopt);
  ScopedEnvVar envHost("NODETOOL_HOST", std::nullopt);
#if defined(_WIN32)
  ScopedEnvVar envHome("USERPROFILE", fakeHome.string());
  ScopedEnvVar envAppData("APPDATA", (fakeHome / "AppData" / "Roaming").string());
  ScopedEnvVar envAllUsers("ALLUSERSPROFILE", std::nullopt);
#else
  ScopedEnvVar envHome("HOME", fakeHome.string());
  ScopedEnvVar envXdgConfig("XDG_CONFIG_HOME", std::nullopt);
  ScopedEnvVar envXdgData("XDG_DATA_HOME", std::nullopt);
#endif

  const fs::path overrideEnv = tmp.dir / "override-env";
  const fs::path overridePy = createFakePython(overrideEnv);
  const fs::path homeSettingsEnv = tmp.dir / "settings env";
  const fs::path homeSettingsPy = createFakePython(homeSettingsEnv);
#if defined(_WIN32)
  const fs::path defaultManagedPy =
      createFakePython(fakeHome / "AppData" / "Roaming" / "nodetool" / "conda_env");
  const fs::path homeSettingsFile = fakeHome / "AppData" / "Roaming" / "nodetool" / "settings.yaml";
#else
  const fs::path fakeXdgData = tmp.dir / "xdg-data";
  const fs::path fakeXdgConfig = tmp.dir / "xdg-config";
  const fs::path xdgSettingsEnv = tmp.dir / "xdg-settings-env";
  const fs::path xdgSettingsPy = createFakePython(xdgSettingsEnv);
  const fs::path xdgDataPy = createFakePython(fakeXdgData / "nodetool" / "conda_env");
  const fs::path defaultManagedPy =
      createFakePython(fakeHome / ".local" / "share" / "nodetool" / "conda_env");
  const fs::path homeSettingsFile = fakeHome / ".config" / "nodetool" / "settings.yaml";
#endif

  // 19A: Default managed path (~/.local/share/nodetool/conda_env on macOS/Linux)
  // is discovered with no env overrides or settings.yaml.
  {
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!cands.empty());
    if (!cands.empty()) {
      CHECK(cands[0].command == defaultManagedPy.string());
      CHECK(cands[0].source == "NodeTool-managed env");
      CHECK(cands[0].args == std::vector<std::string>({"-m", "nodetool.worker", "--stdio"}));
    }
  }

  // 19B: NODETOOL_CONDA_ENV overrides settings.yaml and managed envs, and deduplicates.
  {
    writeTextFile(homeSettingsFile, "CONDA_ENV: " + overrideEnv.string() + "\n");
    ScopedEnvVar setOverride("NODETOOL_CONDA_ENV", overrideEnv.string() + "/");
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(cands.size() >= 2);
    if (cands.size() >= 2) {
      CHECK(cands[0].command == overridePy.string());
      CHECK(cands[0].source == "NODETOOL_CONDA_ENV");
      CHECK(cands[1].command == defaultManagedPy.string());
    }
    int overrideMatches = 0;
    for (const auto& c : cands) {
      if (c.command == overridePy.string()) ++overrideMatches;
    }
    CHECK(overrideMatches == 1);
  }

  // 19C: settings.yaml CONDA_ENV parsing (comments, blank lines, nested key ignored,
  // unquoted, single-quoted, double-quoted, inline comments, null/oversized fallback).
  {
    writeTextFile(
        homeSettingsFile,
        "# leading comment\n"
        "\n"
        "NESTED:\n"
        "  CONDA_ENV: " + overrideEnv.string() + "\n"
        "CONDA_ENV: '" + homeSettingsEnv.string() + "'  # inline comment\n");
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!cands.empty());
    if (!cands.empty()) {
      CHECK(cands[0].command == homeSettingsPy.string());
      CHECK(cands[0].source == "configured NodeTool env");
    }

    // Double-quoted value with spaces + CRLF.
    writeTextFile(homeSettingsFile,
                  "\xEF\xBB\xBF# BOM + CRLF\r\nCONDA_ENV: \"" + homeSettingsEnv.string() + "\"\r\n");
    const auto doubleQuoted = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!doubleQuoted.empty());
    if (!doubleQuoted.empty()) {
      CHECK(doubleQuoted[0].command == homeSettingsPy.string());
      CHECK(doubleQuoted[0].source == "configured NodeTool env");
    }

    // Unquoted value with inline comment.
    writeTextFile(homeSettingsFile, "CONDA_ENV: " + overrideEnv.string() + " # comment\n");
    const auto unquoted = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!unquoted.empty());
    if (!unquoted.empty()) {
      CHECK(unquoted[0].command == overridePy.string());
      CHECK(unquoted[0].source == "configured NodeTool env");
    }

    // Non-existent CONDA_ENV in settings.yaml falls through cleanly to default managed env.
    writeTextFile(homeSettingsFile, "CONDA_ENV: " + (tmp.dir / "does-not-exist").string() + "\n");
    const auto missingConfigured = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!missingConfigured.empty());
    if (!missingConfigured.empty()) {
      CHECK(missingConfigured[0].command == defaultManagedPy.string());
      CHECK(missingConfigured[0].source == "NodeTool-managed env");
    }

    // Oversized settings.yaml (> 64 KiB) is safely skipped without unbounded reads.
    std::string oversized(std::size_t{70} * std::size_t{1024}, '#');
    oversized += "\nCONDA_ENV: " + overrideEnv.string() + "\n";
    writeTextFile(homeSettingsFile, oversized);
    const auto oversizedRes = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!oversizedRes.empty());
    if (!oversizedRes.empty()) {
      CHECK(oversizedRes[0].command == defaultManagedPy.string());
    }
    std::error_code ec;
    fs::remove(homeSettingsFile, ec);
  }

#if !defined(_WIN32)
  // 19D: XDG_CONFIG_HOME/nodetool/settings.yaml precedence and fallback to ~/.config.
  {
    writeTextFile(homeSettingsFile, "CONDA_ENV: " + homeSettingsEnv.string() + "\n");
    const fs::path xdgSettingsFile = fakeXdgConfig / "nodetool" / "settings.yaml";
    writeTextFile(xdgSettingsFile, "CONDA_ENV: " + xdgSettingsEnv.string() + "\n");
    ScopedEnvVar setXdgCfg("XDG_CONFIG_HOME", fakeXdgConfig.string());
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!cands.empty());
    if (!cands.empty()) {
      CHECK(cands[0].command == xdgSettingsPy.string());
      CHECK(cands[0].source == "configured NodeTool env");
    }

    // When XDG_CONFIG_HOME settings.yaml sets CONDA_ENV: null, fall back to ~/.config.
    writeTextFile(xdgSettingsFile, "CONDA_ENV: null\n");
    const auto fallback = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!fallback.empty());
    if (!fallback.empty()) {
      CHECK(fallback[0].command == homeSettingsPy.string());
      CHECK(fallback[0].source == "configured NodeTool env");
    }
    std::error_code ec;
    fs::remove(homeSettingsFile, ec);
    fs::remove(xdgSettingsFile, ec);
  }

  // 19E: XDG_DATA_HOME/nodetool/conda_env/bin/python discovery (and relative XDG ignored).
  {
    ScopedEnvVar setXdgData("XDG_DATA_HOME", fakeXdgData.string());
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(cands.size() >= 2);
    if (cands.size() >= 2) {
      CHECK(cands[0].command == xdgDataPy.string());
      CHECK(cands[0].source == "NodeTool-managed env");
      CHECK(cands[1].command == defaultManagedPy.string());
    }
  }
  {
    ScopedEnvVar setRelXdgData("XDG_DATA_HOME", std::string("relative/xdg"));
    const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
    CHECK(!cands.empty());
    if (!cands.empty()) {
      CHECK(cands[0].command == defaultManagedPy.string());
    }
  }
#endif

  // 19F: active CONDA_PREFIX vs configured NodeTool env ordering under NODETOOL_HOST=source.
  {
    const fs::path activeCondaEnv = tmp.dir / "nodetool";
    const fs::path activeCondaPy = createFakePython(activeCondaEnv);
    writeTextFile(homeSettingsFile, "CONDA_ENV: " + homeSettingsEnv.string() + "\n");
    ScopedEnvVar setCondaPrefix("CONDA_PREFIX", activeCondaEnv.string());

    // Default host: configured NodeTool env precedes active CONDA_PREFIX.
    {
      const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
      CHECK(cands.size() >= 2);
      if (cands.size() >= 2) {
        CHECK(cands[0].command == homeSettingsPy.string());
        CHECK(cands[0].source == "configured NodeTool env");
      }
    }
    // NODETOOL_HOST=source: active CONDA_PREFIX precedes configured NodeTool env.
    {
      ScopedEnvVar setSourceHost("NODETOOL_HOST", std::string("source"));
      const auto cands = gr::python::discoverPythonLaunchCandidates(gr::PythonBridgeOptions{});
      CHECK(cands.size() >= 2);
      if (cands.size() >= 2) {
        CHECK(cands[0].command == activeCondaPy.string());
        CHECK(cands[0].source == "active CONDA_PREFIX");
        CHECK(cands[1].command == homeSettingsPy.string());
      }
    }
  }
}

}  // namespace

int main(int argc, char** argv) {
  try {
    const std::string guestBundlePath = (argc > 1 && argv[1] != nullptr) ? std::string(argv[1]) : std::string();
    testFramingEdgeCases();
    testWindowsArgQuoting();
    testContextCallRulesCleanupOps();
    testMissingRuntimeError();
    testEndToEndStdioBridge();
    testInlineBlobFallbackWithoutAssetDir();
    testInactivityTimeout();
    testConcurrentShutdownAndWatchdogRace();
    testBlockedStdinWriteAndDescendantShutdown();
    testWriteFailureDisconnectAndReaping();
    testStreamQueueBounding();
    testChunkedBlobDigestValidation();
    testStatusNegotiationDowngrade();
    testConcurrentConnectAndChangedArgs();
    testCancelOrderingAndSyncRpcCancel();
    testEnvTimeoutsAndResultBlobLimits();
    testWorkerTracebackPropagation();
    testPythonLaunchCandidateDiscovery();
    testGraphRunnerE2E(guestBundlePath);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "test_python_bridge: uncaught exception: %s\n", e.what());
    return 1;
  } catch (...) {
    std::fprintf(stderr, "test_python_bridge: uncaught unknown exception\n");
    return 1;
  }

  if (gFailures > 0) {
    std::fprintf(stderr, "test_python_bridge: %d failure(s)\n", gFailures);
    return 1;
  }
  std::printf("test_python_bridge: ALL PASSED\n");
  return 0;
}

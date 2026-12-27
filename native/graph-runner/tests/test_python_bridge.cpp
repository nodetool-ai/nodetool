#include "nodetool/python_bridge.h"

#include "host/context_async.h"
#include "kernel/async_jobs.h"
#include "nodetool/graph_runner.h"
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

OpCallOutcome callOp(gr::HostOptions& host,
                     const std::string& opName,
                     const Json& reqJson,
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
                                      gr::host::newRunIdentity("test-job"),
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

}  // namespace

int main(int argc, char** argv) {
  const std::string guestBundlePath = (argc > 1 && argv[1] != nullptr) ? std::string(argv[1]) : std::string();
  testFramingEdgeCases();
  testMissingRuntimeError();
  testEndToEndStdioBridge();
  testInlineBlobFallbackWithoutAssetDir();
  testInactivityTimeout();
  testGraphRunnerE2E(guestBundlePath);

  if (gFailures > 0) {
    std::fprintf(stderr, "test_python_bridge: %d failure(s)\n", gFailures);
    return 1;
  }
  std::printf("test_python_bridge: ALL PASSED\n");
  return 0;
}

// Tests for the image and gpu host capabilities: the uniform packer against
// typegpu's packing, the image codec, one shader pass, one recipe, texture
// lifetime per run, the message boundary, the JavaScript functions, and the
// adapter fallback.
//
//   gr_gpu_tests <gpu-catalog.json>
//
// The catalog comes from `node guest/host/gpu-catalog.mjs build/gpu-catalog.json`.
// GPU cases need a WebGPU adapter. ctest points the Vulkan loader at lavapipe
// when it is installed, so no hardware GPU is involved.
#include "host/capabilities.h"
#include "host/gpu.h"
#include "host/gpu_catalog.h"
#include "host/gpu_device.h"
#include "host/image.h"
#include "js/engine.h"
#include "kernel/task.h"
#include "kernel/guest.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <thread>
#include <vector>
#include <condition_variable>
#include <mutex>

namespace {

// native-rules #14: file-scope mutable test counters
int failures = 0;
int checks = 0;

#define CHECK(cond)                                                    \
  do {                                                                 \
    ++checks;                                                          \
    if (!(cond)) {                                                     \
      ++failures;                                                      \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__,      \
                   __LINE__, #cond);                                   \
    }                                                                  \
  } while (0)

using gr::Json;
namespace gpu = gr::host::gpu;
namespace js = gr::js;

// native-rules #14: file-scope mutable catalog text
std::string catalogText;
std::shared_ptr<const gpu::Catalog> catalog;

int maxDiff(const std::vector<uint8_t>& a, const std::vector<uint8_t>& b) {
  if (a.size() != b.size()) return 256;
  int worst = 0;
  for (size_t i = 0; i < a.size(); ++i) worst = std::max(worst, std::abs(int(a[i]) - int(b[i])));
  return worst;
}

std::vector<uint8_t> gradient(uint32_t w, uint32_t h, bool opaque) {
  std::vector<uint8_t> px(size_t(w) * h * 4);
  for (uint32_t y = 0; y < h; ++y) {
    for (uint32_t x = 0; x < w; ++x) {
      uint8_t* p = &px[(size_t(y) * w + x) * 4];
      p[0] = uint8_t(x * 255 / std::max(1u, w - 1));
      p[1] = uint8_t(y * 255 / std::max(1u, h - 1));
      p[2] = 96;
      p[3] = opaque ? 255 : uint8_t(64 + (x + y) * 191 / std::max(1u, w + h - 2));
    }
  }
  return px;
}

// --- no GPU needed --------------------------------------------------------

void packerMatchesTypegpu() {
  int compared = 0;
  for (const auto& [key, module] : catalog->modules) {
    if (!module.hasUniform) continue;
    CHECK(!module.packedDefaults.empty());
    std::vector<uint8_t> packed = gpu::packUniform(module, module.paramDefaults);
    if (packed != module.packedDefaults) std::fprintf(stderr, "packer differs from typegpu for %s\n", key.c_str());
    CHECK(packed == module.packedDefaults);
    ++compared;
  }
  CHECK(compared > 40);
}

void numbersFollowJavaScript() {
  auto num = [](const char* json) {
    Json v = Json::parse(json);
    return gpu::jsNumber(&v);
  };
  CHECK(std::isnan(gpu::jsNumber(nullptr)));
  CHECK(num("null") == 0);
  CHECK(num("true") == 1);
  CHECK(num("\" 2.5 \"") == 2.5);
  CHECK(num("\"\"") == 0);
  CHECK(num("\"0x10\"") == 16);
  CHECK(std::isnan(num("\"NaN\"")));
  CHECK(std::isinf(num("\"-Infinity\"")) && num("\"-Infinity\"") < 0);
  CHECK(std::isnan(num("\"inf\"")));
  CHECK(num("[]") == 0);
  CHECK(num("[7]") == 7);
  CHECK(std::isnan(num("[1, 2]")));
  CHECK(std::isnan(num("{}")));

  // A vector field reads indices; a missing vector throws as typegpu does.
  const gpu::Module& blur = catalog->module("filters.blur.gaussian@1");
  auto packed = gpu::packUniform(blur, Json::parse(R"({"radius": 2, "sigma": 1, "direction": [0, 1]})"));
  float direction[2];
  std::memcpy(direction, packed.data() + 8, 8);
  CHECK(direction[0] == 0 && direction[1] == 1);
  bool threw = false;
  try {
    gpu::packUniform(blur, Json::parse(R"({"radius": 2, "sigma": 1})"));
  } catch (const std::exception&) {
    threw = true;
  }
  CHECK(threw);
}

void recipeParamsResolve() {
  Json pass = Json::parse(R"({"radius": "$.radius", "sigma": 0, "direction": [1, 0], "gone": "$.missing"})");
  Json out = gpu::resolvePassParams(pass, Json::parse(R"({"radius": 4})"));
  CHECK(out["radius"] == 4);
  CHECK(out["sigma"] == 0);
  CHECK(out["direction"] == Json::parse("[1, 0]"));
  CHECK(!out.contains("gone"));
}

void codecRoundTrips() {
  for (const uint32_t dim : {7u, 512u}) {
    const uint32_t h = dim == 7u ? 5u : 512u;
    for (bool opaque : {true, false}) {
      auto px = gradient(dim, h, opaque);
      auto png = gr::host::encodePng(px.data(), dim, h);
      CHECK(png.size() > 33);
      // IHDR colour type: 2 (RGB) for an opaque image, 6 (RGBA) otherwise.
      CHECK(png[25] == (opaque ? 2 : 6));
      gr::host::RgbaImage back = gr::host::decodeImage(png.data(), png.size());
      CHECK(back.width == dim && back.height == h);
      CHECK(back.pixels == px);
      uint32_t w = 0, outH = 0;
      gr::host::imageSize(png.data(), png.size(), w, outH);
      CHECK(w == dim && outH == h);
    }
  }
  // Strict maxBytes enforcement on multi-strip parallel PNG encode.
  {
    auto px = gradient(512, 512, true);
    bool overflowed = false;
    try {
      gr::host::encodePng(px.data(), 512, 512, 1024);
    } catch (const std::exception&) {
      overflowed = true;
    }
    CHECK(overflowed);
  }
  bool threw = false;
  try {
    const uint8_t junk[4] = {1, 2, 3, 4};
    gr::host::decodeImage(junk, sizeof junk);
  } catch (const std::exception&) {
    threw = true;
  }
  CHECK(threw);
}

// --- GPU ------------------------------------------------------------------

gr::GpuOptions enabled() {
  gr::GpuOptions o;
  o.enabled = true;
  return o;
}

std::shared_ptr<gpu::Device> device() {
  std::string error;
  auto d = gpu::Device::acquire(enabled(), error);
  if (!d) std::fprintf(stderr, "no GPU device: %s\n", error.c_str());
  return d;
}

void shaderPass() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;
  auto px = gradient(5, 3, true);
  uint64_t source = d->upload(px.data(), 5, 3, "shader-pass");
  // color.invert is a fragment module with an optional mask, so the pass
  // also binds the white default texture.
  uint64_t out = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", source}}, 5, 3, "shader-pass");
  uint32_t w = 0, h = 0;
  auto result = d->read(out, w, h);
  CHECK(w == 5 && h == 3);
  std::vector<uint8_t> expected = px;
  for (size_t i = 0; i < expected.size(); i += 4) {
    for (int c = 0; c < 3; ++c) expected[i + c] = uint8_t(255 - px[i + c]);
  }
  CHECK(maxDiff(result, expected) <= 1);

  // A compute module: a zero-radius gaussian copies its input.
  uint64_t copy = d->run(*catalog, "filters.blur.gaussian@1",
                         Json::parse(R"({"radius": 0, "sigma": 1, "direction": [1, 0]})"), {{"source", source}}, 5, 3,
                         "shader-pass");
  CHECK(maxDiff(d->read(copy, w, h), px) <= 1);

  // A module input missing is an error, not a crash.
  bool threw = false;
  try {
    d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {}, 5, 3, "shader-pass");
  } catch (const std::exception& e) {
    threw = std::string(e.what()).find("missing required input") != std::string::npos;
  }
  CHECK(threw);
  d->releaseRun("shader-pass");
}

void recipeRuns() {
  auto d = device();
  if (!d) return;
  // A flat colour stays flat under the separable blur recipe (two compute
  // passes through an intermediate).
  std::vector<uint8_t> flat(8 * 8 * 4);
  for (size_t i = 0; i < flat.size(); i += 4) {
    flat[i] = 200;
    flat[i + 1] = 40;
    flat[i + 2] = 90;
    flat[i + 3] = 255;
  }
  uint64_t source = d->upload(flat.data(), 8, 8, "recipe");
  Json params = {{"radius", 3}, {"sigma", 1.5}};
  uint64_t out = d->run(*catalog, "filters.blur.gaussianSeparable@1", params, {{"source", source}}, 8, 8, "recipe");
  uint32_t w = 0, h = 0;
  CHECK(maxDiff(d->read(out, w, h), flat) <= 1);

  // A single bright pixel spreads in both directions, so both passes ran.
  std::vector<uint8_t> spike(8 * 8 * 4, 0);
  for (size_t i = 3; i < spike.size(); i += 4) spike[i] = 255;
  const size_t centre = (4 * 8 + 4) * 4;
  spike[centre] = spike[centre + 1] = spike[centre + 2] = 255;
  uint64_t spikeId = d->upload(spike.data(), 8, 8, "recipe");
  auto blurred = d->read(d->run(*catalog, "filters.blur.gaussianSeparable@1", params, {{"source", spikeId}}, 8, 8, "recipe"), w, h);
  CHECK(blurred[centre] < 255);
  CHECK(blurred[(4 * 8 + 5) * 4] > 0);  // right neighbour: horizontal pass
  CHECK(blurred[(5 * 8 + 4) * 4] > 0);  // lower neighbour: vertical pass
  CHECK(blurred[(5 * 8 + 5) * 4] > 0);  // diagonal: both
  d->releaseRun("recipe");
}

#ifdef NODETOOL_GRAPH_RUNNER_GPU
// RT-9.2 rules 1-5 (WP14): verify that when a live BatchGate is attached to
// gr::host::gpu::Device, upload(), run() (fragment + compute + recipe), and
// read() route all queue writes and submits through the gate on the render
// thread, never hold > 1 batch ahead of a frame, rely on the separate poll
// thread for completion/readback callbacks, and produce pixel-identical output
// to the ungated path.
void batchGateRoutesUploadsRunsAndReadbacks() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;

  const auto native = d->nativeContext();
  CHECK(native.valid());

  // Compute ungated reference outputs first.
  auto px = gradient(12, 10, true);
  uint32_t w = 0, h = 0;
  uint64_t refSrc = d->upload(px.data(), 12, 10, "gate-ref");
  uint64_t refInv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", refSrc}}, 12, 10, "gate-ref");
  uint64_t refBlur = d->run(*catalog, "filters.blur.gaussianSeparable@1", Json{{"radius", 2}, {"sigma", 1.2}},
                            {{"source", refInv}}, 12, 10, "gate-ref");
  auto expectedInv = d->read(refInv, w, h);
  auto expectedBlur = d->read(refBlur, w, h);
  d->releaseRun("gate-ref");

  // Minimal SubmitGate-compatible BatchGate driven by a dedicated render thread
  // and a dedicated poll thread (distinct from the calling batch thread).
  struct TestGate final : gpu::BatchGate {
    std::mutex mutex;
    std::condition_variable cv;
    std::deque<std::function<void()>> queue;
    bool inFlight = false;
    bool closed = false;
    uint64_t submittedUnits = 0;
    uint64_t completedUnits = 0;
    uint64_t frames = 0;
    uint64_t batchesSinceFrame = 0;
    uint64_t maxBatchesAheadOfFrame = 0;
    std::atomic<uint64_t> unitsRunOnRenderThread{0};
    std::thread::id renderThreadId;

    bool submitBatch(std::function<void()> unit) override {
      std::lock_guard lk(mutex);
      if (closed) return false;
      queue.push_back(std::move(unit));
      cv.notify_one();
      return true;
    }

    void batchDone() override {
      std::lock_guard lk(mutex);
      if (inFlight) {
        inFlight = false;
        ++completedUnits;
      }
      cv.notify_one();
    }

    void stepFrame() {
      std::function<void()> unit;
      {
        std::lock_guard lk(mutex);
        ++frames;
        batchesSinceFrame = 0;
        if (!inFlight && !queue.empty()) {
          unit = std::move(queue.front());
          queue.pop_front();
          inFlight = true;
          ++submittedUnits;
          ++batchesSinceFrame;
          maxBatchesAheadOfFrame = std::max(maxBatchesAheadOfFrame, batchesSinceFrame);
        }
      }
      if (unit) {
        if (std::this_thread::get_id() == renderThreadId) {
          unitsRunOnRenderThread.fetch_add(1, std::memory_order_relaxed);
        }
        unit();
      }
    }

    void close() {
      std::lock_guard lk(mutex);
      closed = true;
      queue.clear();
      cv.notify_all();
    }
  };

  auto gate = std::make_shared<TestGate>();
  std::atomic<bool> stop{false};
  std::atomic<uint64_t> pollCalls{0};
  std::thread renderThread([&] {
    gate->renderThreadId = std::this_thread::get_id();
    while (!stop.load(std::memory_order_acquire)) {
      gate->stepFrame();
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  });
  std::thread pollThread([&] {
    while (!stop.load(std::memory_order_acquire)) {
      d->pollEvents();
      pollCalls.fetch_add(1, std::memory_order_relaxed);
      std::this_thread::sleep_for(std::chrono::microseconds(500));
    }
  });

  // Ensure renderThread recorded its id before batch units run.
  std::this_thread::sleep_for(std::chrono::milliseconds(5));

  d->attachBatchGate(gate);
  uint64_t src = d->upload(px.data(), 12, 10, "gate-live");
  uint64_t inv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 12, 10, "gate-live");
  uint64_t blur = d->run(*catalog, "filters.blur.gaussianSeparable@1", Json{{"radius", 2}, {"sigma", 1.2}},
                         {{"source", inv}}, 12, 10, "gate-live");
  auto gotInv = d->read(inv, w, h);
  auto gotBlur = d->read(blur, w, h);
  d->detachBatchGate();
  d->releaseRun("gate-live");

  stop.store(true, std::memory_order_release);
  gate->close();
  renderThread.join();
  pollThread.join();

  CHECK(maxDiff(gotInv, expectedInv) == 0);
  CHECK(maxDiff(gotBlur, expectedBlur) == 0);
  // upload + fragment run + recipe run + 2 readback copies = 5 gated units.
  CHECK(gate->submittedUnits >= 5);
  CHECK(gate->completedUnits == gate->submittedUnits);
  CHECK(gate->unitsRunOnRenderThread.load() == gate->submittedUnits);
  CHECK(gate->maxBatchesAheadOfFrame <= 1);
  CHECK(pollCalls.load() > 0);
}
#endif

void texturesLiveForTheirRun() {
  auto d = device();
  if (!d) return;
  const size_t before = d->liveTextures();
  auto e = js::createQuickJsEngine();
  auto object = e->object();
  gr::HostOptions options; options.gpu = enabled();
  gr::host::installGpu(*e, object, options);
  e->call(e->get(object, "init"), e->undefined(), {e->string(catalogText)});
  auto px = gradient(4, 4, false);
  auto upload = [&](const std::string& label) {
    return Json::parse(e->toString(e->call(e->get(object, "uploadRgba"), e->undefined(),
      {e->bytes(px.data(), px.size()), e->number(4), e->number(4), e->string(label)})))["texture"].get<uint64_t>();
  };
  const uint64_t a1 = upload("run-a");
  const Json request = {{"module", "color.invert@1"}, {"inputs", {{"source", a1}}},
    {"width", 4}, {"height", 4}, {"run", "run-a"}};
  const uint64_t a2 = Json::parse(e->toString(e->call(e->get(object, "run"), e->undefined(),
    {e->string(request.dump()), e->string(R"({"amount":1})")})))["texture"].get<uint64_t>();
  const uint64_t b1 = upload("run-b");
  CHECK(d->liveTextures() == before + 3);

  Json message = {{"type", "output_update"},
                  {"value", {{"type", "image"}, {"mimeType", "image/x-gpu-texture"}, {"texture", {{"gpu", a2}}},
                             {"width", 400}, {"height", 400}}}};
  auto portable = gr::host::atBoundary(*e, message);
  CHECK(portable.has_value());
  if (portable) {
    const Json& v = (*portable)["value"];
    CHECK(v["mimeType"] == "image/png");
    CHECK(!v.contains("texture"));
    CHECK(v["width"] == 4 && v["height"] == 4);
    uint32_t w = 0, h = 0;
    auto expected = d->read(a2, w, h);
    const std::string b64 = v["data"].get<std::string>();
    std::vector<uint8_t> png;
    const std::string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    uint32_t acc = 0;
    int bits = 0;
    for (char c : b64) {
      if (c == '=') break;
      acc = (acc << 6) | uint32_t(alphabet.find(c));
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        png.push_back(uint8_t(acc >> bits));
      }
    }
    CHECK(gr::host::decodeImage(png.data(), png.size()).pixels == expected);
  }
  CHECK(!gr::host::atBoundary(*e, Json{{"type", "output_update"}, {"value", 3}}).has_value());
  e->call(e->get(object, "releaseRun"), e->undefined(), {e->string("run-a")});
  CHECK(!d->has(a1) && !d->has(a2));
  CHECK(d->has(b1));
  CHECK(d->liveTextures() == before + 1);
  auto stale = gr::host::atBoundary(*e, message);
  CHECK(stale && (*stale)["value"]["data"] == "");
  gr::host::endRun(*e, "actual-job");
  CHECK(d->liveTextures() == before);
}

// Every catalog module compiles on wgpu-native (naga) and runs with its
// defaults: the WGSL was written against Dawn (Tint).
void everyModuleRuns() {
  auto d = device();
  if (!d) return;
  auto px = gradient(6, 4, false);
  uint64_t source = d->upload(px.data(), 6, 4, "every-module");
  int ran = 0;
  for (const auto& [key, module] : catalog->modules) {
    std::map<std::string, uint64_t> inputs;
    for (const auto& [name, contract] : module.inputs) inputs[name] = source;
    try {
      d->run(*catalog, key, module.paramDefaults, inputs, 6, 4, "every-module");
      ++ran;
    } catch (const std::exception& e) {
      std::fprintf(stderr, "%s: %s\n", key.c_str(), e.what());
      CHECK(false);
    }
  }
  CHECK(ran == int(catalog->modules.size()));
  d->releaseRun("every-module");
}

// The capability's JavaScript functions, as guest/host/gpu.mjs calls them.
void javascriptFunctions() {
  auto e = js::createQuickJsEngine();
  js::Value object = e->object();
  gr::HostOptions options;
  options.gpu = enabled();
  gr::host::installGpu(*e, object, options);
  js::Value image = e->object();
  gr::host::installImage(*e, image, options);
  js::Value host = e->object();
  e->set(host, "gpu", object);
  e->set(host, "image", image);
  e->set(e->global(), "__host", host);
  e->set(e->global(), "catalogJson", e->string(catalogText));
  js::Value r = e->evaluateScript(R"JS(
    (() => {
      const g = __host.gpu;
      const status = JSON.parse(g.init(catalogJson));
      if (!status.ok) return "init: " + status.error;
      for (const handle of [0, -1, 1.5, Infinity, NaN, 9007199254740992]) {
        try { g.readback(handle); return "invalid handle accepted"; }
        catch (err) { if (!String(err).includes("invalid texture handle")) return "handle validation " + err; }
      }
      for (const width of [1.5, Infinity, NaN, 4294967296]) {
        try { g.uploadRgba(new Uint8Array(4), width, 1, "js"); return "invalid size accepted"; }
        catch (err) {}
      }
      const before = g.liveTextures();
      const bad = JSON.stringify({ module: "color.invert@1", inputs: {}, width: 2, height: 2, run: "js" });
      try { g.run(bad, "{}"); return "missing input accepted"; } catch (err) {}
      if (g.liveTextures() !== before) return "failed shader leaked texture";
      const px = new Uint8Array(2 * 2 * 4).fill(255);
      px[0] = 10;
      const up = JSON.parse(g.uploadRgba(px, 2, 2, "js"));
      const req = JSON.stringify({ module: "color.invert@1", inputs: { source: up.texture }, width: 2, height: 2, run: "js" });
      const out = JSON.parse(g.run(req, JSON.stringify({ amount: 1 })));
      const back = g.readback(out.texture);
      if (!(back.rgba instanceof Uint8Array) || back.width !== 2) return "readback shape";
      if (Math.abs(back.rgba[0] - 245) > 1 || back.rgba[1] !== 0 || back.rgba[3] !== 255) return "pixels " + Array.from(back.rgba).join(",");
      const png = __host.image.encodePng(back.rgba, 2, 2);
      const metadata = __host.image.info(png);
      if (metadata.width !== 2 || metadata.height !== 2 || metadata.channels !== 3 || metadata.format !== "png") return "metadata";
      const transparent = __host.image.encodePng(new Uint8Array(4), 1, 1);
      if (__host.image.info(transparent).channels !== 4) return "alpha metadata";
      try { __host.image.info(new Uint8Array([1, 2, 3])); return "invalid image accepted"; } catch (err) {}
      const decoded = __host.image.decode(png);
      if (decoded.rgba[0] !== back.rgba[0]) return "codec";
      const enc = JSON.parse(g.uploadEncoded(png, "js"));
      if (enc.width !== 2 || enc.height !== 2) return "uploadEncoded";
      if (g.liveTextures() < 3) return "live " + g.liveTextures();
      // The decode cache returns each image's own pixels across hits and evictions.
      const solid = (r, gr, b) => __host.image.encodePng(new Uint8Array([r, gr, b, 255]), 1, 1);
      const colors = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255] };
      const pngs = { red: solid(...colors.red), green: solid(...colors.green), blue: solid(...colors.blue) };
      for (const name of ["red", "blue", "red", "green", "blue", "red", "red"]) {
        const texture = JSON.parse(g.uploadEncoded(pngs[name], "js")).texture;
        const pixel = Array.from(g.readback(texture).rgba).slice(0, 3).join(",");
        if (pixel !== colors[name].join(",")) return "decode cache " + name + " " + pixel;
      }
      g.releaseRun("js");
      try { g.readback(out.texture); return "released texture still readable"; } catch (err) {}
      return "ok";
    })()
  )JS", "gpu-test.js");
  const std::string result = e->toString(r);
  if (result != "ok") std::fprintf(stderr, "javascript: %s\n", result.c_str());
  CHECK(result == "ok");
}

// The opaque fast path gives the reference formula's result for every value.
void alphaConversionsMatchTheFormula() {
  std::vector<uint8_t> px;
  for (int a = 0; a < 256; ++a) {
    for (int v = 0; v < 256; ++v) { px.insert(px.end(), {uint8_t(v), uint8_t(255 - v), uint8_t(v / 2), uint8_t(a)}); }
  }
  auto pre = px, un = px;
  gpu::premultiply(pre.data(), px.size() / 4);
  gpu::unpremultiply(un.data(), px.size() / 4);
  bool same = true;
  for (size_t i = 0; i < px.size(); i += 4) {
    const uint8_t a = px[i + 3];
    for (size_t c = 0; c < 3; ++c) {
      const auto premultiplied = uint8_t(std::round(px[i + c] * (a / 255.0)));
      const auto straight = a == 0 ? px[i + c] : uint8_t(std::min(255.0, std::round(px[i + c] * (255.0 / a))));
      same = same && pre[i + c] == premultiplied && un[i + c] == straight;
    }
    same = same && pre[i + 3] == a && un[i + 3] == a;
  }
  CHECK(same);
}

// Catalog texture ids are untrusted guest data, even when devices are shared.
void catalogOwnerIsolation() {
  auto make = [](std::function<std::string(gr::OutputImage)> outputImages = {}) {
    auto engine = js::createQuickJsEngine();
    auto object = engine->object();
    gr::HostOptions options; options.gpu = enabled(); options.gpu.outputImages = std::move(outputImages);
    gr::host::installGpu(*engine, object, options);
    engine->set(engine->global(), "gpu", object);
    engine->set(engine->global(), "catalogJson", engine->string(catalogText));
    engine->evaluateScript("if (!JSON.parse(gpu.init(catalogJson)).ok) throw Error('catalog init')", "owner-init");
    return engine;
  };
  auto a = make(), b = make();
  auto upload = [](js::Engine& e, const std::string& label) {
    return uint64_t(e.toNumber(e.evaluateScript(
      "JSON.parse(gpu.uploadRgba(new Uint8Array([17,31,59,255]),1,1," + Json(label).dump() + ")).texture", "owner-upload")));
  };
  auto readable = [](js::Engine& e, uint64_t id) {
    try {
      const auto result = e.evaluateScript("Array.from(gpu.readback(" + std::to_string(id) + ").rgba).join(',')", "owner-read");
      return e.toString(result) == "17,31,59,255";
    } catch (const std::exception&) { return false; }
  };
  auto rejects = [](js::Engine& e, const std::string& source) {
    try { e.evaluateScript(source, "owner-reject"); return false; }
    catch (const std::exception&) { return true; }
  };
  auto ref = [](uint64_t id) {
    return Json{{"type", "output_update"}, {"value", {{"type", "image"},
      {"mimeType", "image/x-gpu-texture"}, {"texture", {{"gpu", id}}}, {"width", 1}, {"height", 1}}}};
  };
  uint64_t first = upload(*a, "same-job"), peer = upload(*b, "same-job");
  CHECK(readable(*a, first)); CHECK(readable(*b, peer));
  for (const auto& bad : {Json(-1), Json(0), Json(1.5), Json("1"), Json(nullptr), Json(9007199254740992ULL)}) {
    const Json request = {{"module", "color.invert@1"}, {"inputs", {{"source", bad}}}, {"width", 1}, {"height", 1}};
    CHECK(rejects(*a, "gpu.run(" + Json(request.dump()).dump() + ", '{}')"));
    auto malformed = ref(first); malformed["value"]["texture"]["gpu"] = bad;
    const auto output = gr::host::gpuBoundary(*a, malformed);
    CHECK(output && !(*output)["value"].contains("texture") && !(*output)["value"].contains("mimeType"));
  }
  CHECK(rejects(*a, "gpu.uploadRgba(new Uint8Array(4),1,1,{toString(){throw Error('bad label')}})"));
  CHECK(a->toNumber(a->evaluateScript("gpu.liveTextures()", "owner-count")) == 1);
  CHECK(rejects(*a, "gpu.run(" + Json(Json{{"module", "color.invert@1"}, {"inputs", {{"source", first}}},
    {"width", 65535}, {"height", 65535}}.dump()).dump() + ", '{}')"));
  CHECK(a->toNumber(a->evaluateScript("gpu.liveTextures()", "owner-count")) == 1);
  {
    auto denied = js::createQuickJsEngine();
    auto object = denied->object();
    gr::host::installGpu(*denied, object, gr::HostOptions{});
    const auto status = Json::parse(denied->toString(denied->call(denied->get(object, "init"), denied->undefined(), {denied->string(catalogText)})));
    CHECK(status["ok"] == false);
    auto output = gr::host::gpuBoundary(*denied, ref(first));
    CHECK(output && !(*output)["value"].contains("texture") && !(*output)["value"].contains("mimeType"));
    auto uninstalled = js::createQuickJsEngine();
    output = gr::host::gpuBoundary(*uninstalled, ref(first));
    CHECK(output && !(*output)["value"].contains("texture") && !(*output)["value"].contains("mimeType"));
  }
  CHECK(rejects(*b, "gpu.readback(" + std::to_string(first) + ")"));
  CHECK(rejects(*b, "gpu.run(" + Json(Json{{"module", "color.invert@1"}, {"inputs", {{"source", first}}},
      {"width", 1}, {"height", 1}, {"run", "same-job"}}.dump()).dump() + ", '{}')"));
  auto foreignOutput = gr::host::gpuBoundary(*b, ref(first));
  CHECK(foreignOutput && (*foreignOutput)["value"].value("mimeType", std::string()) != "image/png");
  CHECK(rejects(*b, "gpu.release(" + std::to_string(first) + ")"));
  CHECK(readable(*a, first));
  // Keep testing cleanup even when the negative release check destroyed it.
  if (!readable(*a, first)) first = upload(*a, "same-job");
  b->evaluateScript("gpu.releaseRun('same-job')", "owner-release-label");
  CHECK(readable(*a, first));
  CHECK(!readable(*b, peer));
  peer = upload(*b, "same-job");
  // Public job strings do not identify owners. One context's run end must
  // neither retain mislabeled textures nor destroy another context's work.
  const uint64_t mislabeled = upload(*a, "guest-controlled-label");
  a->releaseRunResources();
  gr::host::gpuEndRun(*a, "same-job");
  CHECK(!readable(*a, first)); CHECK(!readable(*a, mislabeled));
  CHECK(readable(*b, peer));
  auto ownOutput = gr::host::gpuBoundary(*b, ref(peer));
  CHECK(ownOutput && (*ownOutput)["value"].value("mimeType", std::string()) == "image/png");
  // Every message that carries the texture gets the same encoding, and a
  // released texture's encoding is never served again.
  auto again = gr::host::gpuBoundary(*b, ref(peer));
  CHECK(again && (*again)["value"]["data"] == (*ownOutput)["value"]["data"]);
  b->evaluateScript("gpu.release(" + std::to_string(peer) + ")", "owner-release-encoded");
  auto released = gr::host::gpuBoundary(*b, ref(peer));
  CHECK(released && (*released)["value"].value("mimeType", std::string()) != "image/png");
  peer = upload(*b, "same-job");
  {
    // An embedder that shows outputs in process takes the pixels once and
    // messages carry its URI instead of image data.
    std::vector<gr::OutputImage> taken;
    auto embedded = make([&](gr::OutputImage image) {
      taken.push_back(std::move(image));
      return "local-media://" + std::to_string(taken.size());
    });
    const auto texture = upload(*embedded, "embedded-job");
    auto first = gr::host::gpuBoundary(*embedded, ref(texture));
    auto second = gr::host::gpuBoundary(*embedded, ref(texture));
    CHECK(first && (*first)["value"].value("uri", std::string()) == "local-media://1");
    CHECK(first && !(*first)["value"].contains("data") && !(*first)["value"].contains("mimeType") && !(*first)["value"].contains("texture"));
    CHECK(second && (*second)["value"] == (*first)["value"]);
    CHECK(taken.size() == 1 && taken[0].run == "embedded-job" && taken[0].width == 1 && taken[0].height == 1);
    CHECK(taken.size() == 1 && taken[0].rgba == std::vector<uint8_t>({17, 31, 59, 255}));
    // A hook that returns no URI leaves the output as PNG data.
    auto declined = make([](gr::OutputImage) { return std::string(); });
    const auto kept = upload(*declined, "declined-job");
    auto png = gr::host::gpuBoundary(*declined, ref(kept));
    CHECK(png && (*png)["value"].value("mimeType", std::string()) == "image/png" && !(*png)["value"].contains("uri"));

    // O1: Default headless mode (readbackIntermediate=false, no outputImages)
    // strips GPU handles from intermediate node_update / generation_complete
    // messages without stalling/encoding, while output_update still encodes PNG.
    auto headless = make();
    const auto tex = upload(*headless, "headless-job");
    const Json nodeMsg = {
        {"type", "node_update"},
        {"result", {{"output", {{"type", "image"}, {"mimeType", "image/x-gpu-texture"}, {"texture", {{"gpu", tex}}}, {"width", 1}, {"height", 1}}}}}};
    const Json genMsg = {
        {"type", "generation_complete"},
        {"outputs", {{"output", {{"type", "image"}, {"mimeType", "image/x-gpu-texture"}, {"texture", {{"gpu", tex}}}, {"width", 1}, {"height", 1}}}}}};
    auto strippedNode = gr::host::gpuBoundary(*headless, nodeMsg);
    auto strippedGen = gr::host::gpuBoundary(*headless, genMsg);
    CHECK(strippedNode && !(*strippedNode)["result"]["output"].contains("texture") &&
          !(*strippedNode)["result"]["output"].contains("mimeType") &&
          !(*strippedNode)["result"]["output"].contains("data") &&
          (*strippedNode)["result"]["output"]["width"] == 1);
    CHECK(strippedGen && !(*strippedGen)["outputs"]["output"].contains("texture") &&
          !(*strippedGen)["outputs"]["output"].contains("data"));
    auto terminalOut = gr::host::gpuBoundary(*headless, ref(tex));
    CHECK(terminalOut && (*terminalOut)["value"].value("mimeType", std::string()) == "image/png" &&
          !(*terminalOut)["value"].value("data", std::string()).empty());

    // Opt-in readbackIntermediate=true encodes intermediate messages too.
    auto optIn = js::createQuickJsEngine();
    {
      auto object = optIn->object();
      gr::HostOptions options;
      options.gpu = enabled();
      options.gpu.readbackIntermediate = true;
      gr::host::installGpu(*optIn, object, options);
      optIn->set(optIn->global(), "gpu", object);
      optIn->set(optIn->global(), "catalogJson", optIn->string(catalogText));
      optIn->evaluateScript("if (!JSON.parse(gpu.init(catalogJson)).ok) throw Error('optIn init')", "optin-init");
      const auto optTex = upload(*optIn, "optin-job");
      Json optNodeMsg = nodeMsg;
      optNodeMsg["result"]["output"]["texture"]["gpu"] = optTex;
      auto encodedNode = gr::host::gpuBoundary(*optIn, optNodeMsg);
      CHECK(encodedNode && (*encodedNode)["result"]["output"].value("mimeType", std::string()) == "image/png" &&
            !(*encodedNode)["result"]["output"].value("data", std::string()).empty());
    }
    for (auto* engine : {embedded.get(), declined.get(), headless.get(), optIn.get()}) {
      engine->releaseRunResources();
    }
    gr::host::gpuEndRun(*embedded, "embedded-job");
    gr::host::gpuEndRun(*declined, "declined-job");
    gr::host::gpuEndRun(*headless, "headless-job");
    gr::host::gpuEndRun(*optIn, "optin-job");
  }
  b->releaseRunResources();
  gr::host::gpuEndRun(*b, "same-job");
  gr::host::gpuEndRun(*b, "guest-controlled-label");
  CHECK(a->toNumber(a->evaluateScript("gpu.liveTextures()", "owner-count")) == 0);
  CHECK(b->toNumber(b->evaluateScript("gpu.liveTextures()", "owner-count")) == 0);
  const auto baseline = device()->liveTextures();
  for (int run = 0; run < 4; ++run) {
    const auto owned = upload(*a, "repeated-run"), survivor = upload(*b, "repeated-run");
    gr::host::gpuEndRun(*a, "repeated-run");
    gr::host::gpuEndRun(*a, "repeated-run");
    CHECK(!readable(*a, owned)); CHECK(readable(*b, survivor));
    b->releaseRunResources();
    CHECK(device()->liveTextures() == baseline);
  }
  const auto survivor = upload(*b, "context-teardown");
  upload(*a, "context-teardown");
  a.reset();
  CHECK(device()->liveTextures() == baseline + 1);
  CHECK(readable(*b, survivor));
  b.reset();
  CHECK(device()->liveTextures() == baseline);
}

// Adapter selection: the GPU is opt-in, a software (CPU) adapter such as
// lavapipe serves when no hardware one does, and a build without GPU support
// says so.
void computeRuns(const std::string& path) {
  gr::HostOptions opts; opts.gpu=enabled();
  gr::GraphRunner runner(path,opts);
  CHECK(runner.waitUntilLoaded(60000));
  if(!runner.ready()) {std::fprintf(stderr,"compute bundle: %s\n",runner.loadError().c_str());return;}
  const std::string graph=R"({"nodes":[{"id":"gpu","type":"native.ComputeProbe","data":{}}],"edges":[]})";
  for(int i=0;i<4;++i) {
    std::mutex mutex; std::condition_variable cv; bool done=false, success=false;
    runner.submit("compute-"+std::to_string(i),"wf",graph,"{}",[&](const std::string& text,bool last) {
      std::lock_guard lock(mutex); auto msg=Json::parse(text);
      if(msg.value("status",std::string())=="failed") std::fprintf(stderr,"compute run: %s\n",text.c_str());
      if(msg.value("type",std::string())=="job_update" && msg.value("status",std::string())=="completed") success=true;
      if(last) {done=true;cv.notify_one();}
    });
    std::unique_lock lock(mutex); CHECK(cv.wait_for(lock,std::chrono::seconds(30),[&]{return done;})); CHECK(success);
  }
  CHECK(runner.contextLoads()==1);
}

void catalogOwnerRuns(const std::string& path) {
  auto graph = [](bool hold, uint64_t foreign = 0) {
    Json data = {{"hold", hold}};
    if (foreign) data["foreignId"] = foreign;
    return Json{{"nodes", Json::array({{{"id", "gpu"}, {"type", "native.CatalogOwnerProbe"}, {"data", data}}})},
      {"edges", Json::array()}}.dump();
  };
  std::mutex mutex; std::condition_variable changed;
  uint64_t texture = 0;
  bool resume = false, heldDone = false, peerDone = false, heldSuccess = false, peerSuccess = false;
  bool heldPng = false, peerPng = false, foreignSanitized = false;
  auto inspect = [](const Json& value, auto&& self) -> bool {
    if (value.is_object() && value.value("mimeType", std::string()) == "image/png" && value.contains("data")) return true;
    if (value.is_object() || value.is_array()) for (const auto& child : value) if (self(child, self)) return true;
    return false;
  };
  bool barrierDone = false, barrierSuccess = false;
  gr::HostOptions options; options.gpu = enabled();
  gr::GraphRunner held(path, options), peer(path, options);
  CHECK(held.waitUntilLoaded(60000)); CHECK(peer.waitUntilLoaded(60000));
  if (!held.ready() || !peer.ready()) return;
  held.submit("same-public-job", "wf", graph(true), "{}", [&](const std::string& text, bool last) {
    std::unique_lock lock(mutex); const auto message = Json::parse(text);
    heldPng = heldPng || inspect(message, inspect);
    if (message.value("content", std::string()) == "catalog-held") {
      texture = message.at("texture_id").get<uint64_t>(); changed.notify_all();
      if (!changed.wait_for(lock, std::chrono::seconds(30), [&] { return resume; })) ++failures;
    }
    if (message.value("status", std::string()) == "completed") heldSuccess = true;
    if (message.value("status", std::string()) == "failed") std::fprintf(stderr, "held catalog run: %s\n", text.c_str());
    if (last) { heldDone = true; changed.notify_all(); }
  });
  {
    std::unique_lock lock(mutex);
    CHECK(changed.wait_for(lock, std::chrono::seconds(30), [&] { return texture != 0; }));
  }
  peer.submit("same-public-job", "wf", graph(false, texture), "{}", [&](const std::string& text, bool last) {
    std::lock_guard lock(mutex); const auto message = Json::parse(text);
    if (message.value("content", std::string()) == "foreign-output") {
      foreignSanitized = message.at("value").value("mimeType", std::string()) != "image/png" &&
        !message.at("value").contains("texture") && message.at("value").value("data", std::string("missing")).empty();
    } else peerPng = peerPng || inspect(message, inspect);
    if (message.value("status", std::string()) == "completed") peerSuccess = true;
    if (message.value("status", std::string()) == "failed") std::fprintf(stderr, "peer catalog run: %s\n", text.c_str());
    if (last) { peerDone = true; changed.notify_all(); }
  });
  {
    std::unique_lock lock(mutex);
    CHECK(changed.wait_for(lock, std::chrono::seconds(30), [&] { return peerDone; }));
  }
  // A second job is a worker barrier: the previous run's cleanup occurs
  // after its final message and before the next job can execute.
  peer.submit("same-public-job", "wf", graph(false), "{}", [&](const std::string& text, bool last) {
    std::lock_guard lock(mutex); const auto message = Json::parse(text);
    if (message.value("status", std::string()) == "failed") std::fprintf(stderr, "catalog repeat: %s\n", text.c_str());
    if (message.value("status", std::string()) == "completed") barrierSuccess = true;
    if (last) { barrierDone = true; changed.notify_all(); }
  });
  {
    std::unique_lock lock(mutex);
    CHECK(changed.wait_for(lock, std::chrono::seconds(30), [&] { return barrierDone; }));
    resume = true; changed.notify_all();
    CHECK(changed.wait_for(lock, std::chrono::seconds(30), [&] { return heldDone; }));
    CHECK(heldSuccess); CHECK(peerSuccess); CHECK(barrierSuccess); CHECK(heldPng); CHECK(peerPng); CHECK(foreignSanitized);
  }
  CHECK(held.contextLoads() == 1); CHECK(peer.contextLoads() == 1);
}

void renderGuest(const char* path) {
  std::ifstream file(path); std::string source((std::istreambuf_iterator<char>(file)), {});
  CHECK(!source.empty());
  auto e=js::createQuickJsEngine(); auto host=e->object(); gr::HostOptions opts; opts.gpu=enabled();
  gr::Guest guest(*e,opts);
  e->evaluateScript(source,"render-test.js");
  e->evaluateScript("renderTest().catch(e=>{globalThis.renderResult=String(e)+' '+e.stack})","render-start");
  auto& loop=gr::Loop::current(); loop.setPump([&]{return e->drainJobs()>0;}); loop.run(); loop.setPump(nullptr);
  auto result=e->toString(e->get(e->global(),"renderResult"));
  if(result!="ok") std::fprintf(stderr,"render: %s\n",result.c_str());
  CHECK(result=="ok");
  e->releaseRunResources();
}

void computeEngineTeardown() {
  auto& loop=gr::Loop::current();
  {
    auto e=js::createQuickJsEngine(); auto host=e->object(); gr::HostOptions options; options.gpu=enabled();
    gr::host::installGpu(*e,host,options);
    e->evaluateScript(R"JS((async()=>{
      const a=await navigator.gpu.requestAdapter(); const d=await a.requestDevice();
      const b=d.createBuffer({size:16,usage:9});
      b.mapAsync(1).catch(()=>{});
    })())JS","teardown.js");
    e->drainJobs();
    CHECK(loop.pendingTimers()>0);
  }
  CHECK(loop.pendingTimers()==0);
}

void computeGuest() {
  auto e = js::createQuickJsEngine();
  gr::HostOptions options;
  options.gpu = enabled();
  auto host = e->object();
  gr::host::installGpu(*e, host, options);
  auto peer=js::createQuickJsEngine(); auto peerHost=peer->object();
  gr::host::installGpu(*peer,peerHost,options);
  auto peerResult=peer->evaluateScript(
#include "compute.js.inc"
  , "peer-compute.js");
  CHECK(peer->isPromise(peerResult));
  auto token=e->nativeObject(std::make_shared<js::NativePayload>());
  CHECK(!peer->nativePayload(token));
  auto result = e->evaluateScript(
#include "compute.js.inc"
  , "compute-test.js");
  CHECK(e->isPromise(result));
  auto& loop = gr::Loop::current();
  loop.setPump([&] { const auto ran=e->drainJobs(); return peer->drainJobs()+ran > 0; });
  loop.run();
  loop.setPump(nullptr);
  const auto status = e->toString(e->get(e->global(), "computeResult"));
  if (status != "ok") std::fprintf(stderr,"compute: %s\n",status.c_str());
  CHECK(status == "ok");
  CHECK(peer->toString(peer->get(peer->global(),"computeResult")) == "ok");
  peer->releaseRunResources();
  CHECK(e->toNumber(e->call(e->get(host,"computeResourceCount"),e->undefined(),{})) == 0);
  e->evaluateScript(R"JS(globalThis.cancelled='pending'; (async()=>{
    const a=await navigator.gpu.requestAdapter(); globalThis.cancelDevice=await a.requestDevice();
    globalThis.cancelBuffer=cancelDevice.createBuffer({size:16,usage:9});
    cancelBuffer.mapAsync(1).then(()=>{cancelled='resolved'},()=>{cancelled='cancelled'});
  })())JS","cancel-test");
  e->drainJobs();
  CHECK(loop.pendingTimers() > 0);
  loop.clearTimers();
  e->drainJobs();
  CHECK(e->toString(e->get(e->global(),"cancelled")) == "cancelled");
  e->releaseRunResources();
  CHECK(e->toNumber(e->call(e->get(host,"computeResourceCount"),e->undefined(),{})) == 0);
  // F48: invalid map calls must not leak pendingCount (budget is 256).
  e->evaluateScript(R"JS(globalThis.mapBudgetOk=false; (async()=>{
    const a=await navigator.gpu.requestAdapter(); const d=await a.requestDevice();
    const b=d.createBuffer({size:16,usage:9});
    for (let i=0; i<300; ++i) {
      let failed=false;
      try { await b.mapAsync(1, 4, 8); } catch { failed=true; }
      if (!failed) throw new Error('expected misaligned mapAsync to fail');
    }
    await b.mapAsync(1, 0, 16);
    b.unmap();
    globalThis.mapBudgetOk=true;
  })())JS","f48-map-budget");
  loop.setPump([&] { return e->drainJobs() > 0; });
  loop.run();
  loop.setPump(nullptr);
  CHECK(e->toBoolean(e->get(e->global(),"mapBudgetOk")));
  e->releaseRunResources();
  CHECK(e->toNumber(e->call(e->get(host,"computeResourceCount"),e->undefined(),{})) == 0);
}

void adapterFallback() {
  gr::GpuOptions off;
  std::string error;
  CHECK(gpu::Device::acquire(off, error) == nullptr);
  CHECK(error.find("did not enable the GPU") != std::string::npos);

  auto e = js::createQuickJsEngine();
  js::Value object = e->object();
  gr::host::installGpu(*e, object, gr::HostOptions{});
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  e->evaluateScript("globalThis.denied='pending'; navigator.gpu.requestAdapter().then(()=>{denied='granted'},e=>{denied=e instanceof Error?'denied':'wrong error'})", "denied.js");
  e->drainJobs();
  CHECK(e->toString(e->get(e->global(),"denied")) == "denied");
#endif
  Json status = Json::parse(e->toString(e->call(e->get(object, "init"), e->undefined(), {e->string(catalogText)})));
  CHECK(status["ok"] == false);
  CHECK(status["error"].get<std::string>().find("did not enable") != std::string::npos);

#ifdef NODETOOL_GRAPH_RUNNER_GPU
  gr::GpuOptions software = enabled();
  software.softwareOnly = true;
  error.clear();
  auto cpu = gpu::Device::acquire(software, error);
#if defined(__APPLE__)
  // Metal offers no CPU adapter, so a software-only request finds none.
  CHECK(cpu == nullptr);
#else
  CHECK(cpu != nullptr);
#endif
  if (cpu) {
    CHECK(cpu->description().find("CPU") != std::string::npos);
    auto px = gradient(3, 3, false);
    uint64_t id = cpu->upload(px.data(), 3, 3, "software");
    uint32_t w = 0, h = 0;
    // Premultiplied upload and readback round-trip within one level.
    CHECK(maxDiff(cpu->read(id, w, h), px) <= 1);
    cpu->releaseRun("software");
  }
  // With only lavapipe visible, the default request lands on it too.
  const char* icd = std::getenv("VK_ICD_FILENAMES");
  if (icd && std::string(icd).find("lvp_icd") != std::string::npos) {
    auto d = device();
    CHECK(d && d->description().find("CPU") != std::string::npos);
  }
#else
  error.clear();
  CHECK(gpu::Device::acquire(enabled(), error) == nullptr);
  CHECK(error.find("without GPU support") != std::string::npos);
#endif
}

#ifdef NODETOOL_GRAPH_RUNNER_GPU
// A BatchGate that runs units on its own render thread, one in flight, and
// optionally polls the device on its own poll thread. close() stops it the
// way a stopping live session does: no more units run and queued ones drop.
// Thread-safe: `mutex` guards the queue and flags.
class ThreadedGate final : public gpu::BatchGate {
public:
  ThreadedGate(std::shared_ptr<gpu::Device> device, bool poll, int closeAfterUnits)
      : device_(std::move(device)), closeAfterUnits_(closeAfterUnits) {
    render_ = std::thread([this] { renderLoop(); });
    if (poll) {
      poll_ = std::thread([this] {
        while (!stop_.load()) {
          device_->pollEvents();
          std::this_thread::sleep_for(std::chrono::microseconds(500));
        }
      });
    }
  }
  ~ThreadedGate() override {
    stop_.store(true);
    close();
    render_.join();
    if (poll_.joinable()) poll_.join();
  }
  ThreadedGate(const ThreadedGate&) = delete;
  ThreadedGate& operator=(const ThreadedGate&) = delete;

  bool submitBatch(std::function<void()> unit) override {
    std::function<void()> dropped;
    {
      const std::lock_guard lk(mutex_);
      if (closed_) {
        dropped = std::move(unit);
      } else {
        queue_.push_back(std::move(unit));
        return true;
      }
    }
    return false;
  }
  void batchDone() override {
    const std::lock_guard lk(mutex_);
    inFlight_ = false;
  }
  bool accepting() const override {
    const std::lock_guard lk(mutex_);
    return !closed_;
  }
  void close() {
    std::deque<std::function<void()>> dropped;
    {
      const std::lock_guard lk(mutex_);
      closed_ = true;
      dropped.swap(queue_);
    }
  }
  int unitsRun() const { return unitsRun_.load(); }

private:
  void renderLoop() {
    while (!stop_.load()) {
      std::function<void()> unit;
      {
        const std::lock_guard lk(mutex_);
        if (!closed_ && !inFlight_ && !queue_.empty()) {
          unit = std::move(queue_.front());
          queue_.pop_front();
          inFlight_ = true;
        }
      }
      if (unit) {
        unit();
        unit = nullptr;
        if (unitsRun_.fetch_add(1) + 1 == closeAfterUnits_) close();
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  }

  std::shared_ptr<gpu::Device> device_;
  const int closeAfterUnits_;
  mutable std::mutex mutex_;
  std::deque<std::function<void()>> queue_;
  bool inFlight_ = false;
  bool closed_ = false;
  std::atomic<bool> stop_{false};
  std::atomic<int> unitsRun_{0};
  std::thread render_;
  std::thread poll_;
};

// Runs `fn` on its own thread and ends the process when it takes longer than
// `limit`, because a hung batch wait cannot be cancelled.
template <typename Fn>
void withinDeadline(const char* what, std::chrono::seconds limit, Fn fn) {
  std::mutex m;
  std::condition_variable cv;
  bool finished = false;
  std::thread worker([&] {
    fn();
    const std::lock_guard lk(m);
    finished = true;
    cv.notify_one();
  });
  std::unique_lock lk(m);
  if (!cv.wait_for(lk, limit, [&] { return finished; })) {
    std::fprintf(stderr, "%s did not finish within %llds\n", what, static_cast<long long>(limit.count()));
    std::_Exit(1);
  }
  lk.unlock();
  worker.join();
}

// Error scopes are off while gated, so a validation error during a gated run
// must fail that run through the uncaptured-error report, and must not fail
// the next ungated run once the gate detaches.
void gatedRunReportsValidationErrors() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;
  auto px = gradient(12, 10, true);
  const uint64_t src = d->upload(px.data(), 12, 10, "gate-error");
  {
    auto gate = std::make_shared<ThreadedGate>(d, /*poll=*/true, /*closeAfterUnits=*/0);
    d->attachBatchGate(gate);
    std::string message;
    withinDeadline("gated invalid run", std::chrono::seconds(30), [&] {
      try {
        // Wider than any device's maxTextureDimension2D.
        d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 60000, 1, "gate-error");
      } catch (const std::exception& e) {
        message = e.what();
      }
    });
    CHECK(!message.empty());
    d->detachBatchGate();
  }
  bool threw = false;
  try {
    const uint64_t inv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 12, 10, "gate-error");
    uint32_t w = 0, h = 0;
    CHECK(d->read(inv, w, h).size() == size_t(12) * 10 * 4);
  } catch (const std::exception& e) {
    threw = true;
    std::fprintf(stderr, "ungated run after a gated error failed: %s\n", e.what());
  }
  CHECK(!threw);
  d->releaseRun("gate-error");
}

// Two batch threads share one gated device. A validation error belongs to the
// run that caused it: the failing run must report it, and the valid run on the
// other thread must neither take it nor clear it. A failing run that loses
// its report would submit an invalid command buffer.
void gatedRunsKeepTheirOwnValidationErrors() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;
  auto px = gradient(12, 10, true);
  const uint64_t src = d->upload(px.data(), 12, 10, "gate-pair");
  constexpr int rounds = 40;
  std::atomic<int> validFailed{0};
  std::atomic<int> invalidPassed{0};
  std::atomic<int> invalidRefused{0};
  {
    auto gate = std::make_shared<ThreadedGate>(d, /*poll=*/true, /*closeAfterUnits=*/0);
    d->attachBatchGate(gate);
    withinDeadline("two gated batch threads", std::chrono::seconds(120), [&] {
      std::thread invalid([&] {
        for (int i = 0; i < rounds; ++i) {
          try {
            // Wider than any device's maxTextureDimension2D.
            d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 60000, 1, "gate-pair");
            invalidPassed.fetch_add(1);
          } catch (const std::exception&) {
            invalidRefused.fetch_add(1);
          }
        }
      });
      for (int i = 0; i < rounds; ++i) {
        try {
          d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 12, 10, "gate-pair");
        } catch (const std::exception& e) {
          if (validFailed.fetch_add(1) == 0) std::fprintf(stderr, "valid gated run failed: %s\n", e.what());
        }
      }
      invalid.join();
    });
    d->detachBatchGate();
  }
  CHECK(validFailed.load() == 0);
  CHECK(invalidPassed.load() == 0);
  CHECK(invalidRefused.load() == rounds);
  d->releaseRun("gate-pair");
}

// A batch waiting on a unit the gate already ran must finish after the live
// session stops, when no poll thread drives its completion callback.
void gatedWaitsFinishAfterTheSessionStops() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;
  auto px = gradient(12, 10, true);
  const uint64_t src = d->upload(px.data(), 12, 10, "gate-stop");
  auto expected = std::vector<uint8_t>{};
  {
    const uint64_t inv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 12, 10, "gate-stop");
    uint32_t w = 0, h = 0;
    expected = d->read(inv, w, h);
  }
  // The gate runs the run's unit, then stops. The readback's unit is dropped.
  auto gate = std::make_shared<ThreadedGate>(d, /*poll=*/false, /*closeAfterUnits=*/1);
  d->attachBatchGate(gate);
  uint64_t inv = 0;
  withinDeadline("gated run after the session stopped", std::chrono::seconds(30), [&] {
    inv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", src}}, 12, 10, "gate-stop");
  });
  CHECK(inv != 0);
  CHECK(gate->unitsRun() == 1);
  std::string readError;
  withinDeadline("gated read after the session stopped", std::chrono::seconds(30), [&] {
    try {
      uint32_t w = 0, h = 0;
      d->read(inv, w, h);
    } catch (const std::exception& e) {
      readError = e.what();
    }
  });
  CHECK(readError.find("gate closed") != std::string::npos);
  d->detachBatchGate();
  uint32_t w = 0, h = 0;
  CHECK(maxDiff(d->read(inv, w, h), expected) == 0);
  d->releaseRun("gate-stop");
}

void gateAttachmentFlushesPendingBatch() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) {
    return;
  }
  const auto pixels = gradient(12, 10, true);
  const auto src = d->upload(pixels.data(), 12, 10, "review-F4");
  const auto out =
      d->run(*catalog, "color.invert@1", Json{{"amount", 0}}, {{"source", src}}, 12, 10, "review-F4");
  auto gate = std::make_shared<ThreadedGate>(d, /*poll=*/true, /*closeAfterUnits=*/0);
  d->attachBatchGate(gate);
  uint32_t w = 0, h = 0;
  CHECK(maxDiff(d->read(out, w, h), pixels) <= 1);
  d->detachBatchGate();
  d->releaseRun("review-F4");
}

void sparseComputeStartsCleared() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) {
    return;
  }
  gpu::Catalog custom = *catalog;
  custom.hash ^= 0xF600u;
  gpu::Module sparse;
  sparse.key = "review.sparse@1";
  sparse.kind = "compute";
  sparse.entryPoint = "main";
  sparse.wgsl = R"WGSL(
    @group(0) @binding(0) var dst: texture_storage_2d<rgba8unorm, write>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
      if (id.x == 0u && id.y == 0u) { textureStore(dst, vec2i(0, 0), vec4f(1, 0, 0, 1)); }
    }
  )WGSL";
  sparse.layout = Json::parse(
      R"([{"binding":0,"visibility":4,"storageTexture":{"access":"write-only","format":"rgba8unorm"}}])");
  sparse.bindings.push_back({"dst", 0, gpu::Binding::Kind::StorageTexture});
  custom.modules.emplace(sparse.key, sparse);
  const std::string runId = "review-F6";
  std::vector<uint8_t> pixels(size_t{16} * 16 * 4, 255);
  const auto src = d->upload(pixels.data(), 16, 16, runId);
  const auto old = d->run(*catalog, "color.invert@1", Json{{"amount", 0}}, {{"source", src}}, 16, 16, runId);
  d->release(old);
  const auto out = d->run(custom, sparse.key, Json::object(), {}, 16, 16, runId);
  uint32_t w = 0, h = 0;
  const auto actual = d->read(out, w, h);
  CHECK(actual[0] == 255 && actual[3] == 255);
  CHECK(std::all_of(actual.begin() + 4, actual.end(), [](uint8_t v) { return v == 0; }));
  d->releaseRun(runId);
}

// Before the fix, submitting after either failed run could abort wgpu-native.
void failedBatchPassPreservesEarlierWork() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) {
    return;
  }
  gpu::Catalog custom = *catalog;
  custom.hash ^= 0xF500u;
  gpu::Module recipe;
  recipe.key = "review.failedRecipe@1";
  recipe.kind = "recipe";
  recipe.intermediates = Json::object();
  recipe.passes = Json::parse(R"([
    {"op":{"id":"color.invert","version":1},"in":{"source":"source"},"out":"output","params":{"amount":1}},
    {"op":{"id":"color.invert","version":1},"in":{"source":{"kind":"input","name":"missing"}},"out":"output","params":{"amount":1}}
  ])");
  custom.modules.emplace(recipe.key, recipe);
  auto badBinding = custom.module("color.invert@1");
  badBinding.key = "review.badBinding@1";
  for (auto& b : badBinding.bindings) {
    if (b.kind == gpu::Binding::Kind::Texture) {
      b.name = "undeclared";
    }
  }
  custom.modules.emplace(badBinding.key, badBinding);
  const std::string runId = "review-F5";
  const auto pixels = gradient(16, 16, true);
  const auto src = d->upload(pixels.data(), 16, 16, runId);
  for (const auto& key : {recipe.key, badBinding.key}) {
    const auto good =
        d->run(*catalog, "color.invert@1", Json{{"amount", 0}}, {{"source", src}}, 16, 16, runId);
    bool threw = false;
    try {
      d->run(custom, key, Json{{"amount", 1}}, {{"source", src}}, 16, 16, runId);
    } catch (const std::exception&) {
      threw = true;
    }
    CHECK(threw);
    uint32_t w = 0, h = 0;
    CHECK(maxDiff(d->read(good, w, h), pixels) <= 1);
  }
  d->releaseRun(runId);
}

void textureAndStagingPoolReuse() {
  auto d = device();
  CHECK(d != nullptr);
  if (!d) return;
  const size_t baseLive = d->liveTextures();
  // Repeated runs with identical dimensions reuse pooled textures and staging
  // buffers without leaking stale pixels or inflating liveTextures().
  for (int i = 0; i < 6; ++i) {
    const uint8_t r = uint8_t(20 + i * 35);
    const uint8_t g = uint8_t(220 - i * 30);
    const uint8_t b = uint8_t(40 + i * 25);
    std::vector<uint8_t> px(size_t{64} * 64 * 4);
    for (size_t p = 0; p < px.size(); p += 4) {
      px[p] = r; px[p + 1] = g; px[p + 2] = b; px[p + 3] = 255;
    }
    const std::string runId = "pool-reuse-" + std::to_string(i);
    uint64_t up = d->upload(px.data(), 64, 64, runId);
    uint64_t inv = d->run(*catalog, "color.invert@1", Json{{"amount", 1}}, {{"source", up}}, 64, 64, runId);
    uint32_t w = 0, h = 0;
    auto out = d->read(inv, w, h);
    CHECK(w == 64 && h == 64);
    CHECK(std::abs(int(out[0]) - (255 - r)) <= 1);
    CHECK(std::abs(int(out[1]) - (255 - g)) <= 1);
    CHECK(std::abs(int(out[2]) - (255 - b)) <= 1);
    CHECK(out[3] == 255);
    d->releaseRun(runId);
    CHECK(d->liveTextures() == baseLive);
  }
  // Exercise staging buffer size-bucketing across smaller and larger textures.
  for (uint32_t dim : {32u, 48u, 128u, 64u}) {
    std::vector<uint8_t> px(size_t(dim) * dim * 4, 255);
    for (size_t p = 0; p < px.size(); p += 4) {
      px[p] = uint8_t(dim); px[p + 1] = uint8_t(255 - dim); px[p + 2] = 99;
    }
    uint64_t up = d->upload(px.data(), dim, dim, "pool-sizes");
    uint32_t w = 0, h = 0;
    auto out = d->read(up, w, h);
    CHECK(w == dim && h == dim && out[0] == uint8_t(dim) && out[1] == uint8_t(255 - dim) && out[2] == 99);
    d->releaseRun("pool-sizes");
    CHECK(d->liveTextures() == baseLive);
  }
}
#endif

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: gr_gpu_tests <gpu-catalog.json>\n");
    return 2;
  }
  std::ifstream in(argv[1], std::ios::binary);
  if (!in) {
    std::fprintf(stderr, "cannot read %s (node guest/host/gpu-catalog.mjs %s)\n", argv[1], argv[1]);
    return 2;
  }
  catalogText.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
  catalog = gpu::parseCatalog(catalogText);

  packerMatchesTypegpu();
  numbersFollowJavaScript();
  recipeParamsResolve();
  codecRoundTrips();
  adapterFallback();
#ifdef NODETOOL_GRAPH_RUNNER_GPU
  if (auto d = device()) std::fprintf(stderr, "adapter: %s\n", d->description().c_str());
  computeGuest();
  computeGuest();
  computeEngineTeardown();
  if(argc>2) {
    renderGuest(argv[2]);
    if(argc<4 || std::string(argv[3])!="--engine-only") {
      computeRuns(std::string(argv[2])+".runner.js");
      catalogOwnerRuns(std::string(argv[2])+".runner.js");
    }
  }
  shaderPass();
  recipeRuns();
  batchGateRoutesUploadsRunsAndReadbacks();
  gatedRunReportsValidationErrors();
  gatedRunsKeepTheirOwnValidationErrors();
  gatedWaitsFinishAfterTheSessionStops();
  everyModuleRuns();
  texturesLiveForTheirRun();
  textureAndStagingPoolReuse();
  gateAttachmentFlushesPendingBatch();
  sparseComputeStartsCleared();
  failedBatchPassPreservesEarlierWork();
  javascriptFunctions();
  alphaConversionsMatchTheFormula();
  catalogOwnerIsolation();
#endif
  std::printf("%d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}

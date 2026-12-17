#include "host/capabilities.h"
#include "host/exec.h"
#include "host/media.h"
#include "host/sandbox_av_tracks.h"

#include "host/sqlite.h"
#include "host/gpu.h"
#include "host/image.h"
#include "host/image_vips.h"
#include "host/intl.h"
#include "host/context.h"
#include "host/sandbox.h"
#include "host/canvas.h"
#include "host/webassembly.h"
#include "kernel/async_jobs.h"

#include <cmath>
#include <stdexcept>

namespace gr::host {

// Each defined in src/host/<name>.cpp.
void installFiles(js::Engine&, const js::Value&, const HostOptions&);
void installFolders(js::Engine&, const js::Value&, const HostOptions&);
void installAssets(js::Engine&, const js::Value&, const HostOptions&);
void installPackageAssets(js::Engine&, const js::Value&, const HostOptions&);
void installBundleAssets(js::Engine&, const js::Value&, const HostOptions&);
void installSecrets(js::Engine&, const js::Value&, const HostOptions&);
void installHttp(js::Engine&, const js::Value&, const HostOptions&);
void installProcess(js::Engine&, const js::Value&, const HostOptions&);
void installTimers(js::Engine&, const js::Value&, const HostOptions&);
void installKernels(js::Engine&, const js::Value&, const HostOptions&);

void installImageSvg(js::Engine& engine, const js::Value& object) {
  auto binding = RunBinding::of(engine);
  engine.set(object, "rasterizeSvg",
             engine.function("rasterizeSvg", 4, [binding](js::Engine& e, const std::vector<js::Value>& a) {
               if (a.empty() || (!e.isBytes(a[0]) && !e.isString(a[0]))) {
                 throw std::runtime_error("__host.image.rasterizeSvg: expected bytes or SVG string");
               }
               std::vector<uint8_t> svgBytes;
               if (e.isBytes(a[0])) {
                 svgBytes = e.toBytes(a[0]);
               } else {
                 const std::string text = e.toString(a[0]);
                 svgBytes.assign(text.begin(), text.end());
               }
               auto optionalDim = [&](size_t idx) -> int {
                 if (a.size() <= idx || e.isUndefined(a[idx]) || e.isNull(a[idx])) return 0;
                 const double d = e.toNumber(a[idx]);
                 if (!std::isfinite(d) || d < 0 || d > 65535 || d != std::floor(d)) {
                   throw std::runtime_error("__host.image.rasterizeSvg: invalid dimension");
                 }
                 return int(d);
               };
               const int width = optionalDim(1);
               const int height = optionalDim(2);
               double density = 72.0;
               if (a.size() > 3 && !e.isUndefined(a[3]) && !e.isNull(a[3])) {
                 density = e.toNumber(a[3]);
                 if (!std::isfinite(density) || density <= 0.0 || density > 2400.0) {
                   throw std::runtime_error("__host.image.rasterizeSvg: invalid density");
                 }
               }
               std::vector<uint8_t> png = vipsRasterizeSvg(svgBytes, width, height, density);
               if (AsyncRun* run = binding->run()) return run->adoptBytes(std::move(png));
               return e.bytes(png.data(), png.size());
             }));
}

const std::vector<Capability>& capabilities() {
  // One line per capability: {"name", installName}.
  static const std::vector<Capability> list = {
      {"webassembly", [](js::Engine& e, const js::Value& o, const HostOptions& options) { installWebAssembly(e, o, options.context.cancelled); }},
      {"sqlite", installSqlite},
      {"sandbox", [](js::Engine& e, const js::Value& o, const HostOptions& options) { installSandbox(e, o, options.context.cancelled); }},
      {"files", installFiles},
      {"folders", installFolders, nullptr, nullptr, true},
      {"assets", installAssets},
      {"secrets", installSecrets},
      {"http", installHttp},
      {"process", installProcess},
      {"timers", installTimers},
      {"kernels", installKernels},
      execCapability(),
      {"image", [](js::Engine& e, const js::Value& o, const HostOptions& options) {
        installImage(e, o, options);
        installImageSvg(e, o);
      }},
      {"media", [](js::Engine& e, const js::Value& o, const HostOptions& options) {
        MediaOptions media;
        media.enabled = options.allowMedia;
        media.encoders.insert(options.mediaEncoders.begin(), options.mediaEncoders.end());
        media.cancelled = options.context.cancelled;
        installMedia(e, o, options, media);
        installSandboxAvTracks(e, o, options, media);
      }},
      {"canvas", installCanvas},
      {"intl", [](js::Engine& e, const js::Value& o, const HostOptions&) { installIntl(e, o); }},
      {"packageAssets", installPackageAssets},
      {"bundleAssets", installBundleAssets},
      {"providers", [](js::Engine& e, const js::Value& o, const HostOptions& options) {
        const bool fake = options.fakeProviders;
        e.set(o, "fake", e.function("fake", 0, [fake](js::Engine& en, const std::vector<js::Value>&) { return en.boolean(fake); }));
      }},
      {"context", [](js::Engine& e, const js::Value& o, const HostOptions& options) {
        if (!options.fakeProviders) return installContext(e, o, options.context);
        // A name in both maps is an error in either mode.
        checkGrantMaps(options.context);
        // Fake providers: no provider call may reach an embedder callback,
        // through either transport.
        ContextOptions grants = options.context;
        dropProviderGrants(grants.operations);
        dropProviderGrants(grants.asyncOperations);
        dropProviderGrants(grants.binaryAsyncOperations);
        installContext(e, o, grants);
      }},
      {"gpu", installGpu, gpuBoundary, gpuEndRun},
  };
  return list;
}

std::optional<Json> atBoundary(js::Engine& engine, const Json& message) {
  std::optional<Json> rewritten;
  for (const auto& capability : capabilities()) {
    if (!capability.boundary) continue;
    if (auto next = capability.boundary(engine, rewritten ? *rewritten : message)) rewritten = std::move(next);
  }
  return rewritten;
}

void endRun(js::Engine& engine, const std::string& jobId) {
  for (const auto& capability : capabilities()) {
    if (capability.endRun) capability.endRun(engine, jobId);
  }
}

}  // namespace gr::host

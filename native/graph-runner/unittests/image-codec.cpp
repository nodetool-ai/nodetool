#include "host/image.h"
#include "host/image_jobs.h"
#include "js/engine.h"
#include <fstream>
#include <filesystem>
#include <vips/vips.h>
namespace gr::host { void installFiles(js::Engine&, const js::Value&, const HostOptions&); }
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

namespace {

void require(bool condition, const char* label) {
  if (!condition) throw std::runtime_error(std::string("Native image parity check failed: ") + label);
}

void verifyNativeTransformCostsAndJpeg() {
  std::vector<uint8_t> rgba400x200(size_t{400} * 200 * 4, 200u);
  rgba400x200[3] = 128u;  // Non-opaque alpha to verify JPEG alpha flattening.
  const std::vector<uint8_t> png400x200 = gr::host::encodePng(rgba400x200.data(), 400, 200);

  // Single-axis width resize: cost must match actual 100x50 output (not 0).
  {
    const auto spec = gr::host::parseImageSpec(R"({"resize":{"width":100},"format":"raw"})");
    const auto job = gr::host::makeTransformJob(png400x200, spec, {});
    require(job->cost().outputBytes == uint64_t{100} * 50 * 4, "single-axis width cost");
    const auto out = gr::host::vipsTransform(png400x200, spec, {}, job->cost().outputBytes);
    require(out.info.width == 100 && out.info.height == 50, "single-axis width output");
  }

  // Single-axis height resize: cost must match actual 100x50 output.
  {
    const auto spec = gr::host::parseImageSpec(R"({"resize":{"height":50},"format":"raw"})");
    const auto job = gr::host::makeTransformJob(png400x200, spec, {});
    require(job->cost().outputBytes == uint64_t{100} * 50 * 4, "single-axis height cost");
    const auto out = gr::host::vipsTransform(png400x200, spec, {}, job->cost().outputBytes);
    require(out.info.width == 100 && out.info.height == 50, "single-axis height output");
  }

  // Fit::Outside expands beyond box dimensions; cost must reserve full 800x200 output.
  {
    const std::vector<uint8_t> rgba400x100(size_t{400} * 100 * 4, 150u);
    const std::vector<uint8_t> png400x100 = gr::host::encodePng(rgba400x100.data(), 400, 100);
    const auto spec = gr::host::parseImageSpec(R"({"resize":{"width":200,"height":200,"fit":"outside"},"format":"raw"})");
    const auto job = gr::host::makeTransformJob(png400x100, spec, {});
    require(job->cost().outputBytes == uint64_t{800} * 200 * 4, "fit outside cost");
    const auto out = gr::host::vipsTransform(png400x100, spec, {}, job->cost().outputBytes);
    require(out.info.width == 800 && out.info.height == 200, "fit outside output");
  }

  // Extreme Fit::Outside must be capped in cost() and rejected by vipsTransform before allocation.
  {
    const std::vector<uint8_t> raw2000x1(size_t{2000} * 4, 255u);
    const auto spec = gr::host::parseImageSpec(
        R"({"raw":{"width":2000,"height":1,"channels":4},"resize":{"width":100,"height":100,"fit":"outside"},"format":"raw"})");
    const auto job = gr::host::makeTransformJob(raw2000x1, spec, {});
    require(job->cost().outputBytes == static_cast<uint64_t>(gr::host::kMaxImagePixels) * 4, "extreme outside cost cap");
    bool threw = false;
    try {
      (void)gr::host::vipsTransform(raw2000x1, spec, {}, job->cost().outputBytes);
    } catch (const std::runtime_error&) {
      threw = true;
    }
    require(threw, "extreme outside rejected");
  }

  // extractBeforeResize: extract 20x20 then upscale to 100x100 must reserve 100x100.
  {
    const auto spec = gr::host::parseImageSpec(
        R"({"extract":{"left":10,"top":10,"width":20,"height":20},"extractBeforeResize":true,)"
        R"("resize":{"width":100,"height":100,"fit":"fill"},"format":"raw"})");
    const auto job = gr::host::makeTransformJob(png400x200, spec, {});
    require(job->cost().outputBytes == uint64_t{100} * 100 * 4, "extractBeforeResize cost");
    const auto out = gr::host::vipsTransform(png400x200, spec, {}, job->cost().outputBytes);
    require(out.info.width == 100 && out.info.height == 100, "extractBeforeResize output");
  }

  // Format::Jpeg encodes valid JPEG bytes, flattens alpha, and round-trips metadata.
  {
    const auto spec = gr::host::parseImageSpec(R"({"format":"jpeg","jpeg":{"quality":85}})");
    const auto job = gr::host::makeTransformJob(png400x200, spec, {});
    const auto out = gr::host::vipsTransform(png400x200, spec, {}, job->cost().outputBytes);
    require(out.data.size() > 2 && out.data[0] == 0xFF && out.data[1] == 0xD8, "jpeg magic");
    require(out.info.format == "jpeg" && out.info.channels == 3 && !out.info.hasAlpha, "jpeg output info");
    const auto meta = gr::host::vipsMetadata(out.data, gr::host::ImageSpec{});
    require(meta.format == "jpeg" && meta.width == 400 && meta.height == 200 && meta.channels == 3, "jpeg metadata");
  }

  std::cout << "PASS native image transform cost & jpeg parity\n";
}

}  // namespace

int main(int argc, char** argv) {
  std::cout << std::unitbuf;
  if (argc != 2 && argc != 3) return 2;
  try {
    if (argc == 2) {
      std::ifstream input(argv[1], std::ios::binary);
      std::vector<uint8_t> encoded{std::istreambuf_iterator<char>(input), {}};
      const auto image = gr::host::decodeImage(encoded.data(), encoded.size());
      if (!image.width || !image.height || image.pixels.empty()) return 1;
      std::cout << "PASS WebP decode " << image.width << 'x' << image.height << '\n'; return 0;
    }
    for (bool granted : {false, true}) {
    auto e = gr::js::createQuickJsEngine();
    auto host = e->object(), image = e->object();
    gr::host::installImage(*e, image, {});
    auto files = e->object(); gr::HostOptions options;
    if (granted) options.workspaceDir = std::filesystem::path(argv[2]).parent_path().string();
    gr::host::installFiles(*e, files, options); e->set(host, "files", files);
    e->set(e->global(), "granted", e->boolean(granted));
    e->set(e->global(), "fixturePath", e->string((std::filesystem::path(argv[2]).parent_path() / "base.png").string()));
    e->set(host, "image", image); e->set(e->global(), "__host", host);
    std::ifstream fixtures(argv[2]); std::string json{std::istreambuf_iterator<char>(fixtures), {}};
    e->set(e->global(), "fixtureJson", e->string(json));
    std::ifstream source(argv[1]); std::string text{std::istreambuf_iterator<char>(source), {}};
    auto result = e->evaluateModule(text, argv[1]);
    std::string rejected;
    gr::js::then(*e, result, [](auto&, const auto&) {}, [&](auto& engine, const auto& error) { rejected = engine.toString(error); });
    e->drainJobs();
    if (!rejected.empty()) { std::cerr << rejected << '\n'; return 1; }
    auto value = e->evaluateScript("globalThis.testResult || 'pending'", "result");
    auto message = e->toString(value); std::cout << message << '\n';
    if (!message.starts_with("PASS")) return 1;
    }
    verifyNativeTransformCostsAndJpeg();
    vips_shutdown();
    return 0;
  } catch (const std::exception& error) { std::cerr << error.what() << '\n'; return 1; }
}

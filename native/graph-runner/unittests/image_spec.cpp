// parseImageSpec (src/host/image_spec.h): the bound on what it allocates,
// null and type checks of the fields the image adapter reads, and unknown
// keys skipped as sharp ignores them.
//
//   gr_image_spec_tests
//
// The binary replaces the global operator new and delete to measure the
// parser's live and peak heap bytes. The counters are thread_local and count
// only while a Tracking scope is open on that thread, so allocations of
// other threads and of the test's own setup are not counted.
#include "host/image_spec.h"

#include <algorithm>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <optional>
#include <stdexcept>
#include <string>

// The sanitizer runtimes replace operator new and delete themselves, so a
// sanitizer build cannot also replace them and skips the allocation gate.
#if defined(__has_feature)
#if __has_feature(address_sanitizer) || __has_feature(thread_sanitizer)
#define GR_SANITIZED_ALLOCATOR 1
#endif
#endif
#if defined(__SANITIZE_ADDRESS__) || defined(__SANITIZE_THREAD__)
#define GR_SANITIZED_ALLOCATOR 1
#endif

namespace {

// Per-thread allocation counters of the replaced operator new and delete.
// A replacement cannot take a context argument, so this test-only
// instrumentation lives in thread storage, touched only by its own thread.
struct Counters {
  bool tracking = false;
  size_t live = 0;
  size_t peak = 0;
};
thread_local Counters counters;

// Each block carries its size in a header, so the unsized delete can count
// what it frees.
constexpr size_t kHeader = alignof(std::max_align_t);

void* allocate(size_t size) {
  void* block = std::malloc(size + kHeader);
  if (!block) throw std::bad_alloc();
  std::memcpy(block, &size, sizeof(size));
  if (counters.tracking) {
    counters.live += size;
    if (counters.live > counters.peak) counters.peak = counters.live;
  }
  return static_cast<char*>(block) + kHeader;
}

void release(void* pointer) noexcept {
  if (!pointer) return;
  void* block = static_cast<char*>(pointer) - kHeader;
  size_t size = 0;
  std::memcpy(&size, block, sizeof(size));
  if (counters.tracking) counters.live -= std::min(size, counters.live);
  std::free(block);
}

}  // namespace

#ifndef GR_SANITIZED_ALLOCATOR
void* operator new(size_t size) { return allocate(size); }
void* operator new[](size_t size) { return allocate(size); }
void operator delete(void* pointer) noexcept { release(pointer); }
void operator delete[](void* pointer) noexcept { release(pointer); }
void operator delete(void* pointer, size_t) noexcept { release(pointer); }
void operator delete[](void* pointer, size_t) noexcept { release(pointer); }
#endif

namespace {

using gr::host::ImageSpec;
using gr::host::ResizePlan;
using gr::host::kImageSpecParseBytes;
using gr::host::kMaxImageSpecBytes;
using gr::host::parseImageSpec;
using gr::host::planImageResize;

// Thread affinity: main thread only.
struct Checks {
  int checks = 0;
  int failures = 0;
  void check(bool ok, int line, const char* expression) {
    ++checks;
    if (ok) return;
    ++failures;
    std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, line, expression);
  }
};
#define CHECK(cond) t.check(static_cast<bool>(cond), __LINE__, #cond)

// What one parse did: its error message, if it threw, and the peak heap
// bytes it held.
struct Parsed {
  std::optional<ImageSpec> spec;
  std::string error;
  size_t peak = 0;
};

Parsed parse(const std::string& text) {
  Parsed out;
  counters = {true, 0, 0};
  try {
    out.spec = parseImageSpec(text);
  } catch (const std::runtime_error& e) {
    // Measured before the message is copied out.
    out.peak = counters.peak;
    counters.tracking = false;
    out.error = e.what();
    return out;
  }
  out.peak = counters.peak;
  counters.tracking = false;
  return out;
}

bool same(const ImageSpec& a, const ImageSpec& b) {
  auto sameSize = [](const std::optional<ImageSpec::Size>& x, const std::optional<ImageSpec::Size>& y) {
    return x.has_value() == y.has_value() &&
           (!x || (x->width == y->width && x->height == y->height && x->channels == y->channels));
  };
  const auto sameRect = [](const std::optional<ImageSpec::Rect>& x, const std::optional<ImageSpec::Rect>& y) {
    return x.has_value() == y.has_value() &&
           (!x || (x->left == y->left && x->top == y->top && x->width == y->width && x->height == y->height));
  };
  return sameSize(a.raw, b.raw) && sameSize(a.create, b.create) && sameSize(a.resize, b.resize) &&
         sameRect(a.extract, b.extract) && sameRect(a.extractBefore, b.extractBefore) &&
         sameRect(a.extractAfter, b.extractAfter) &&
         a.background.r == b.background.r && a.background.g == b.background.g && a.background.b == b.background.b &&
         a.background.alpha == b.background.alpha && a.resizeFit == b.resizeFit &&
         a.resizeKernel == b.resizeKernel && a.resizePosition == b.resizePosition &&
         a.resizeWithoutEnlargement == b.resizeWithoutEnlargement &&
         a.resizeWithoutReduction == b.resizeWithoutReduction &&
         a.resizeHasBackground == b.resizeHasBackground &&
         a.resizeBackground.r == b.resizeBackground.r && a.resizeBackground.g == b.resizeBackground.g &&
         a.resizeBackground.b == b.resizeBackground.b && a.resizeBackground.alpha == b.resizeBackground.alpha &&
         a.extractBeforeResize == b.extractBeforeResize && a.greyscale == b.greyscale &&
         a.removeAlpha == b.removeAlpha && a.ensureAlpha == b.ensureAlpha && a.format == b.format &&
         a.webpLossless == b.webpLossless && a.webpQuality == b.webpQuality &&
         a.jpegQuality == b.jpegQuality && a.pngCompressionLevel == b.pngCompressionLevel &&
         a.pngPalette == b.pngPalette && a.density == b.density;
}

// `prefix` + `fill` repeated + `suffix`, as long as possible within the
// spec limit.
std::string nearLimit(const std::string& prefix, const std::string& fill, const std::string& suffix) {
  std::string text = prefix;
  while (text.size() + fill.size() + suffix.size() <= kMaxImageSpecBytes) text += fill;
  return text + suffix;
}

// Gate: the parser's peak heap bytes stay within kImageSpecParseBytes for
// one long string token, one long number token and many short tokens near
// the 4096-byte limit, whether the token is skipped or read, and whether the
// parse succeeds or fails.
void allocationStaysWithinTheBound(Checks& t) {
  // The counters see allocations: a direct ::operator new call, which the
  // compiler may not elide, is counted.
  counters = {true, 0, 0};
  void* volatile probe = ::operator new(1000);
  ::operator delete(probe);
  counters.tracking = false;
  CHECK(counters.peak == 1000);
  CHECK(counters.live == 0);
  struct Case {
    const char* name;
    std::string text;
    bool ok;
  };
  const Case cases[] = {
      {"long skipped string", nearLimit(R"({"format":"png","note":")", "x", R"("})"), true},
      {"long escaped string", nearLimit(R"({"format":"png","note":")", "\\u00e9", R"("})"), true},
      {"long string key", nearLimit(R"({"format":"png",")", "k", R"(":1})"), true},
      {"long format value", nearLimit(R"({"format":")", "p", R"("})"), false},
      {"long skipped number", nearLimit(R"({"format":"png","n":1)", "7", "}"), true},
      {"long skipped fraction", nearLimit(R"({"format":"png","n":0.)", "3", "e-5}"), true},
      {"long read number", nearLimit(R"({"resize":{"height":2,"width":1)", "0", "}}"), false},
      {"many short tokens", nearLimit(R"({"format":"png","a":[0)", ",0", "]}"), true},
      {"many short keys", nearLimit(R"({"format":"png")", R"(,"k":0)", "}"), true},
      {"many short objects", nearLimit(R"({"a":[{})", ",{}", "]}"), true},
      {"deep unknown value", std::string(R"({"a":)") + std::string(64, '[') + std::string(64, ']') + "}", true},
      {"too deep unknown value", std::string(R"({"a":)") + std::string(65, '[') + std::string(65, ']') + "}", false},
      {"malformed near the end", nearLimit(R"({"format":"png","a":[0)", ",0", "]"), false},
      {"full spec",
       R"({"raw":{"width":4,"height":3,"channels":4},"resize":{"width":2,"height":2},)"
       R"("extract":{"left":0,"top":0,"width":1,"height":1},"greyscale":true,"removeAlpha":false,)"
       R"("ensureAlpha":true,"format":"webp","webp":{"lossless":true,"quality":90}})",
       true},
      {"full parity spec",
       R"({"resize":{"width":100,"fit":"outside","kernel":"lanczos2","position":"right bottom",)"
       R"("withoutEnlargement":true,"withoutReduction":false},"extract":{"left":1,"top":2,"width":10,"height":8},)"
       R"("extractBeforeResize":true,"format":"jpeg","jpeg":{"quality":92,"mozjpeg":true},)"
       R"("png":{"compressionLevel":9,"palette":false}})",
       true},
  };
  for (const Case& c : cases) {
    const Parsed parsed = parse(c.text);
    const bool ok = parsed.spec.has_value();
    if (ok != c.ok || parsed.peak > kImageSpecParseBytes) {
      std::fprintf(stderr, "%s: %zu bytes, ok %d, peak %zu, error '%s'\n", c.name, c.text.size(), ok, parsed.peak,
                   parsed.error.c_str());
    }
    CHECK(c.text.size() <= kMaxImageSpecBytes);
    CHECK(ok == c.ok);
    CHECK(parsed.peak <= kImageSpecParseBytes);
    // A parse that succeeds allocates nothing.
    if (ok) CHECK(parsed.peak == 0);
  }
  const Parsed tooLong = parse(std::string(kMaxImageSpecBytes + 1, ' '));
  CHECK(tooLong.error == "Image spec exceeds 4096 bytes");
  CHECK(tooLong.peak <= kImageSpecParseBytes);
}

// Gate: a field the adapter reads rejects null and other types, and a
// required member counts only when its value was valid.
void nullAndWrongTypesReject(Checks& t) {
  struct Case {
    const char* text;
    const char* error;
  };
  const Case cases[] = {
      {R"({"resize":{"width":null,"height":1}})", "Invalid image spec field type"},
      {R"({"resize":{}})", "Invalid image dimension"},
      {R"({"resize":null})", "Invalid image spec field type"},
      {R"({"resize":{"width":2,"height":2,"fit":"bogus"}})", "Unsupported image resize fit"},
      {R"({"resize":{"width":2,"height":2,"position":null}})", "Invalid image spec field type"},
      {R"({"resize":{"width":2,"height":2,"position":"middle"}})", "Unsupported image resize position"},
      {R"({"resize":{"width":2,"height":2,"withoutEnlargement":null}})", "Invalid image spec field type"},
      {R"({"resize":{"width":2,"height":2,"withoutReduction":"true"}})", "Invalid image spec field type"},
      {R"({"extractBeforeResize":null})", "Invalid image spec field type"},
      {R"({"extractBeforeResize":1})", "Invalid image spec field type"},
      {R"({"raw":null})", "Invalid image spec field type"},
      {R"({"raw":{"width":1,"height":1}})", "Invalid image dimension"},
      {R"({"raw":{"width":1,"height":1,"channels":4.5}})", "Invalid image dimension"},
      {R"({"create":{"width":1,"height":1,"channels":4,"background":null}})", "Invalid image spec field type"},
      {R"({"create":{"width":1,"height":1,"channels":4}})", "Image creation needs a background colour"},
      {R"({"create":{"width":1,"height":1,"channels":4,"background":{"r":0,"g":0}}})",
       "Image creation needs a background colour"},
      {R"({"create":{"width":1,"height":1,"channels":4,"background":{"r":0,"g":0,"b":null}}})",
       "Invalid image spec field type"},
      {R"({"extract":{"left":0,"top":null,"width":1,"height":1}})", "Invalid image spec field type"},
      {R"({"extract":{"left":0,"width":1,"height":1}})", "Invalid image dimension"},
      {R"({"format":null})", "Invalid image spec field type"},
      {R"({"format":["png"]})", "Invalid image spec field type"},
      {R"({"format":"tiff"})", "Unsupported image output format"},
      {R"({"greyscale":null})", "Invalid image spec field type"},
      {R"({"greyscale":1})", "Invalid image spec field type"},
      {R"({"webp":null})", "Invalid image spec field type"},
      {R"({"webp":{"lossless":null}})", "Invalid image spec field type"},
      {R"({"webp":{"quality":0}})", "Invalid WebP quality"},
      {R"({"format":"webp","webp":{"effort":4}})", "Unsupported native WebP option"},
      {R"({"jpeg":null})", "Invalid image spec field type"},
      {R"({"jpeg":{"quality":null}})", "Invalid image spec field type"},
      {R"({"jpeg":{"quality":0}})", "Invalid JPEG quality"},
      {R"({"jpeg":{"quality":101}})", "Invalid JPEG quality"},
      {R"({"png":null})", "Invalid image spec field type"},
      {R"({"png":{"compressionLevel":10}})", "Invalid PNG compression level"},
      {R"({"png":{"compressionLevel":4.5}})", "Invalid PNG compression level"},
      {R"({"png":{"palette":"yes"}})", "Invalid image spec field type"},
      {"[]", "Image spec must be an object"},
      {"null", "Image spec must be an object"},
      {R"({"format":"png",})", "Invalid image spec JSON"},
      {R"({"format":"png"} x)", "Invalid image spec JSON"},
      {R"({"a":"\ud800"})", "Invalid image spec JSON"},
      {R"({"a":"\q"})", "Invalid image spec JSON"},
      {"{\"a\":\"\x01\"}", "Invalid image spec JSON"},
      {R"({"a":01})", "Invalid image spec JSON"},
  };
  for (const Case& c : cases) {
    const Parsed parsed = parse(c.text);
    if (parsed.error != c.error) std::fprintf(stderr, "%s: got '%s'\n", c.text, parsed.error.c_str());
    CHECK(parsed.error == c.error);
  }
  // Duplicate keys: the last value counts, as in the base's JSON parser.
  const Parsed duplicate = parse(R"({"format":"raw","format":"png"})");
  CHECK(duplicate.spec && duplicate.spec->format == ImageSpec::Format::Png);
}

// Gate: unknown keys are skipped with their values, objects and arrays
// included, at the top level and inside every object the adapter reads, and
// the result is the spec without them.
void unknownKeysAreIgnored(Checks& t) {
  const std::string plain =
      R"({"raw":{"width":4,"height":3,"channels":4},"create":{"width":2,"height":2,"channels":4,)"
      R"("background":{"r":1,"g":2,"b":3,"alpha":0.5}},"resize":{"width":2,"height":2},)"
      R"("extract":{"left":1,"top":0,"width":1,"height":1},"greyscale":true,"removeAlpha":true,)"
      R"("ensureAlpha":false,"format":"webp","webp":{"lossless":true,"quality":70}})";
  const std::string extra =
      R"({"premultiplied":false,"raw":{"width":4,"premultiplied":true,"height":3,"channels":4,"x":{"y":[1,{"z":null}]}},)"
      R"("create":{"noise":{"type":"gaussian","mean":128,"sigma":30},"width":2,"height":2,"channels":4,)"
      R"("background":{"r":1,"g":2,"b":3,"alpha":0.5,"space":"srgb","tags":[[],{}]}},)"
      R"("resize":{"width":2,"height":2,"fit":"fill","kernel":"lanczos3","options":{"a":[true,false,null]}},)"
      R"("extract":{"left":1,"top":0,"width":1,"height":1,"unit":"px"},"greyscale":true,"removeAlpha":true,)"
      R"("ensureAlpha":false,"format":"webp","density":72,"meta":{"list":[1,2.5e3,"s\"\\\/é😀"]},)"
      R"("webp":{"lossless":true,"quality":70}})";
  const Parsed a = parse(plain);
  const Parsed b = parse(extra);
  CHECK(a.spec.has_value());
  CHECK(b.spec.has_value());
  CHECK(a.spec && b.spec && same(*a.spec, *b.spec));
  // WebP options the adapter does not write are ignored when the output is
  // not WebP, as in the base.
  const Parsed png = parse(R"({"format":"png","webp":{"effort":4}})");
  CHECK(png.spec && png.spec->format == ImageSpec::Format::Png);
}

// Gate: all 5 fits, withoutEnlargement/withoutReduction, all 18 position
// aliases, single-axis resize, extractBeforeResize, JPEG/PNG options, and
// planImageResize math match sharp's exact semantics and pixel limits.
void resizeAndFormatParity(Checks& t) {
  struct FitCase {
    const char* name;
    ImageSpec::Fit expected;
  };
  const FitCase fits[] = {
      {"fill", ImageSpec::Fit::Fill},
      {"contain", ImageSpec::Fit::Contain},
      {"cover", ImageSpec::Fit::Cover},
      {"inside", ImageSpec::Fit::Inside},
      {"outside", ImageSpec::Fit::Outside},
  };
  for (const FitCase& c : fits) {
    const Parsed parsed = parse(std::string(R"({"resize":{"width":10,"height":10,"fit":")") + c.name + R"("}})");
    CHECK(parsed.spec && parsed.spec->resizeFit == c.expected);
  }

  struct PosCase {
    const char* name;
    ImageSpec::Position expected;
  };
  const PosCase positions[] = {
      {"centre", ImageSpec::Position::Centre},
      {"center", ImageSpec::Position::Centre},
      {"top", ImageSpec::Position::North},
      {"north", ImageSpec::Position::North},
      {"right top", ImageSpec::Position::Northeast},
      {"northeast", ImageSpec::Position::Northeast},
      {"right", ImageSpec::Position::East},
      {"east", ImageSpec::Position::East},
      {"right bottom", ImageSpec::Position::Southeast},
      {"southeast", ImageSpec::Position::Southeast},
      {"bottom", ImageSpec::Position::South},
      {"south", ImageSpec::Position::South},
      {"left bottom", ImageSpec::Position::Southwest},
      {"southwest", ImageSpec::Position::Southwest},
      {"left", ImageSpec::Position::West},
      {"west", ImageSpec::Position::West},
      {"left top", ImageSpec::Position::Northwest},
      {"northwest", ImageSpec::Position::Northwest},
  };
  for (const PosCase& c : positions) {
    const Parsed parsed = parse(std::string(R"({"resize":{"width":10,"height":10,"position":")") + c.name + R"("}})");
    CHECK(parsed.spec && parsed.spec->resizePosition == c.expected);
  }

  // Single-axis resize parses cleanly with 0 on the omitted axis.
  const Parsed wOnly = parse(R"({"resize":{"width":100}})");
  CHECK(wOnly.spec && wOnly.spec->resize && wOnly.spec->resize->width == 100 && wOnly.spec->resize->height == 0 &&
        wOnly.spec->resizeFit == ImageSpec::Fit::Cover);
  const Parsed hOnly = parse(R"({"resize":{"height":50}})");
  CHECK(hOnly.spec && hOnly.spec->resize && hOnly.spec->resize->width == 0 && hOnly.spec->resize->height == 50 &&
        hOnly.spec->resizeFit == ImageSpec::Fit::Cover);
  const Parsed wFill = parse(R"({"resize":{"width":100,"fit":"fill"}})");
  CHECK(wFill.spec && wFill.spec->resize && wFill.spec->resizeFit == ImageSpec::Fit::Fill);

  // Flags, extractBeforeResize, JPEG, and PNG options.
  const Parsed flags = parse(
      R"({"resize":{"width":64,"height":64,"fit":"inside","withoutEnlargement":true,"withoutReduction":true},)"
      R"("extract":{"left":1,"top":2,"width":10,"height":10},"extractBeforeResize":true,)"
      R"("format":"jpeg","jpeg":{"quality":92,"mozjpeg":true},"png":{"compressionLevel":9,"palette":true,"progressive":true}})");
  CHECK(flags.spec.has_value());
  if (flags.spec) {
    CHECK(flags.spec->resizeWithoutEnlargement);
    CHECK(flags.spec->resizeWithoutReduction);
    CHECK(flags.spec->extractBeforeResize);
    CHECK(flags.spec->format == ImageSpec::Format::Jpeg);
    CHECK(flags.spec->jpegQuality == 92);
    CHECK(flags.spec->pngCompressionLevel == 9);
    CHECK(flags.spec->pngPalette);
  }

  // ASTRA-R2-GR-27: separate extractBefore and extractAfter rectangles both parse.
  const Parsed dual = parse(
      R"({"extractBefore":{"left":1,"top":2,"width":20,"height":10},)"
      R"("resize":{"width":8,"height":8,"fit":"fill"},)"
      R"("extractAfter":{"left":2,"top":3,"width":4,"height":4}})");
  CHECK(dual.spec.has_value());
  if (dual.spec) {
    const auto pre = dual.spec->preResizeExtract();
    const auto post = dual.spec->postResizeExtract();
    CHECK(pre && pre->left == 1 && pre->top == 2 && pre->width == 20 && pre->height == 10);
    CHECK(post && post->left == 2 && post->top == 3 && post->width == 4 && post->height == 4);
  }

  // planImageResize exact dimension parity with sharp.
  auto planFor = [](int sw, int sh, const char* json) { return planImageResize(sw, sh, parseImageSpec(json)); };
  const ResizePlan fillPlan = planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"fill"}})");
  CHECK(!fillPlan.exceedsLimit && fillPlan.outputW == 100 && fillPlan.outputH == 100);
  const ResizePlan containPlan = planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"contain"}})");
  CHECK(!containPlan.exceedsLimit && containPlan.scaledW == 100 && containPlan.scaledH == 50 &&
        containPlan.outputW == 100 && containPlan.outputH == 100);
  const ResizePlan coverPlan = planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"cover"}})");
  CHECK(!coverPlan.exceedsLimit && coverPlan.scaledW == 200 && coverPlan.scaledH == 100 &&
        coverPlan.outputW == 100 && coverPlan.outputH == 100);
  const ResizePlan insidePlan = planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"inside"}})");
  CHECK(!insidePlan.exceedsLimit && insidePlan.outputW == 100 && insidePlan.outputH == 50);
  const ResizePlan outsidePlan = planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"outside"}})");
  CHECK(!outsidePlan.exceedsLimit && outsidePlan.outputW == 200 && outsidePlan.outputH == 100);

  // Half-integer rounding (std::round / Math.round) and >= 1 clamping.
  const ResizePlan halfSingle = planFor(2, 5, R"({"resize":{"width":1}})");
  CHECK(!halfSingle.exceedsLimit && halfSingle.outputW == 1 && halfSingle.outputH == 3);
  const ResizePlan halfOutside = planFor(2, 5, R"({"resize":{"width":3,"height":3,"fit":"outside"}})");
  CHECK(!halfOutside.exceedsLimit && halfOutside.outputW == 3 && halfOutside.outputH == 8);
  const ResizePlan clampMin = planFor(100, 1, R"({"resize":{"width":1}})");
  CHECK(!clampMin.exceedsLimit && clampMin.outputW == 1 && clampMin.outputH == 1);

  // withoutEnlargement and withoutReduction semantics.
  const ResizePlan noEnlargeInside =
      planFor(50, 30, R"({"resize":{"width":100,"height":100,"fit":"inside","withoutEnlargement":true}})");
  CHECK(!noEnlargeInside.exceedsLimit && !noEnlargeInside.needsScale &&
        noEnlargeInside.outputW == 50 && noEnlargeInside.outputH == 30);
  const ResizePlan noEnlargeContain =
      planFor(50, 30, R"({"resize":{"width":100,"height":100,"fit":"contain","withoutEnlargement":true}})");
  CHECK(!noEnlargeContain.exceedsLimit && !noEnlargeContain.needsScale &&
        noEnlargeContain.outputW == 100 && noEnlargeContain.outputH == 100);
  const ResizePlan noEnlargeCover =
      planFor(50, 30, R"({"resize":{"width":20,"height":100,"fit":"cover","withoutEnlargement":true}})");
  CHECK(!noEnlargeCover.exceedsLimit && !noEnlargeCover.needsScale &&
        noEnlargeCover.outputW == 20 && noEnlargeCover.outputH == 30);
  const ResizePlan noReduceInside =
      planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"inside","withoutReduction":true}})");
  CHECK(!noReduceInside.exceedsLimit && !noReduceInside.needsScale &&
        noReduceInside.outputW == 400 && noReduceInside.outputH == 200);
  const ResizePlan noReduceCover =
      planFor(400, 200, R"({"resize":{"width":100,"height":100,"fit":"cover","withoutReduction":true}})");
  CHECK(!noReduceCover.exceedsLimit && !noReduceCover.needsScale &&
        noReduceCover.outputW == 100 && noReduceCover.outputH == 100);
  const ResizePlan noReduceContain =
      planFor(400, 200, R"({"resize":{"width":600,"height":100,"fit":"contain","withoutReduction":true}})");
  CHECK(!noReduceContain.exceedsLimit && !noReduceContain.needsScale &&
        noReduceContain.outputW == 600 && noReduceContain.outputH == 200);

  // Single-axis resize.
  const ResizePlan singleW = planFor(400, 200, R"({"resize":{"width":100}})");
  CHECK(!singleW.exceedsLimit && singleW.outputW == 100 && singleW.outputH == 50);
  const ResizePlan singleH = planFor(400, 200, R"({"resize":{"height":50}})");
  CHECK(!singleH.exceedsLimit && singleH.outputW == 100 && singleH.outputH == 50);
  const ResizePlan singleFill = planFor(400, 200, R"({"resize":{"width":100,"fit":"fill"}})");
  CHECK(!singleFill.exceedsLimit && singleFill.outputW == 100 && singleFill.outputH == 200);

  // Pixel-limit bounds prevent runaway allocations on Fit::Outside and single-axis resize.
  CHECK(planFor(10000, 1, R"({"resize":{"width":10000,"height":10000,"fit":"outside"}})").exceedsLimit);
  CHECK(planFor(10000, 1, R"({"resize":{"height":10000}})").exceedsLimit);
  CHECK(planFor(5000, 5000, R"({"resize":{"width":5000,"height":5000,"fit":"fill"}})").exceedsLimit);
  // A large maxSide box with inside + withoutEnlargement on a small image stays within limits.
  const ResizePlan boundedInside =
      planFor(100, 100, R"({"resize":{"width":5000,"height":5000,"fit":"inside","withoutEnlargement":true}})");
  CHECK(!boundedInside.exceedsLimit && boundedInside.outputW == 100 && boundedInside.outputH == 100);
}

}  // namespace

int main() {
  Checks t;
#ifdef GR_SANITIZED_ALLOCATOR
  std::fprintf(stderr, "allocationStaysWithinTheBound skipped: sanitizer build\n");
  (void)&allocationStaysWithinTheBound;
#else
  allocationStaysWithinTheBound(t);
#endif
  nullAndWrongTypesReject(t);
  unknownKeysAreIgnored(t);
  resizeAndFormatParity(t);
  std::fprintf(stderr, "%d checks, %d failures\n", t.checks, t.failures);
  return t.failures == 0 ? 0 : 1;
}

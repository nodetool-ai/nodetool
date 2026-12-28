#include "common/c_abi.h"
#include "common/id_seed.h"
#include "common/patch_engine.h"
#include "common/save_json.h"
#include "common/smoke_core.h"

#include <climits>
#include <clocale>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <limits>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::SmokeDocumentCore;
using nodetool::document_cores::UniqueNtDocHandle;
using nodetool::document_cores::makeNtDocHandle;
using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::sha256Hex;
namespace patch = nodetool::document_cores::patch;
namespace savejson = nodetool::document_cores::savejson;

struct TestContext {
    int failures = 0;

    void expectEq(std::string_view label, std::string_view actual, std::string_view expected) {
        if (actual != expected) {
            std::cerr << "FAIL [" << label << "]: expected \"" << expected
                      << "\", got \"" << actual << "\"\n";
            ++failures;
        }
    }

    void expectTrue(std::string_view label, bool cond) {
        if (!cond) {
            std::cerr << "FAIL [" << label << "]: condition was false\n";
            ++failures;
        }
    }
};

void testJsNumberVectors(TestContext& ctx, std::string_view localeLabel) {
    struct Vector {
        const char* name;
        double value;
        const char* expected;
    };
    const std::vector<Vector> vectors = {
        {"+0.0", 0.0, "0"},
        {"-0.0", -0.0, "0"},
        {"NaN", std::numeric_limits<double>::quiet_NaN(), "null"},
        {"+Inf", std::numeric_limits<double>::infinity(), "null"},
        {"-Inf", -std::numeric_limits<double>::infinity(), "null"},
        {"1", 1.0, "1"},
        {"-1", -1.0, "-1"},
        {"0.1", 0.1, "0.1"},
        {"0.2", 0.2, "0.2"},
        {"0.3", 0.3, "0.3"},
        {"0.1+0.2", 0.1 + 0.2, "0.30000000000000004"},
        {"midpoint 1.5", 1.5, "1.5"},
        {"midpoint 2.5", 2.5, "2.5"},
        {"midpoint 1e23", 1e23, "1e+23"},
        {"midpoint 1.25e23", 1.25e23, "1.25e+23"},
        {"subnormal MIN_VALUE", 5e-324, "5e-324"},
        {"subnormal 1e-323", 1e-323, "1e-323"},
        {"subnormal 1.5e-323", 1.5e-323, "1.5e-323"},
        {"subnormal max", 2.2250738585072009e-308, "2.225073858507201e-308"},
        {"normal min", 2.2250738585072014e-308, "2.2250738585072014e-308"},
        {"normal max", 1.7976931348623157e+308, "1.7976931348623157e+308"},
        {"1e-6", 1e-6, "0.000001"},
        {"9.999999999999997e-7", 9.999999999999997e-7, "9.999999999999997e-7"},
        {"1e-7", 1e-7, "1e-7"},
        {"1e20", 1e20, "100000000000000000000"},
        {"9.999999999999999e20", 9.999999999999999e20, "999999999999999900000"},
        {"1e21", 1e21, "1e+21"},
        {"-1e21", -1e21, "-1e+21"},
        {"MAX_SAFE_INTEGER", 9007199254740991.0, "9007199254740991"},
        {"MAX_SAFE_INTEGER+1", 9007199254740992.0, "9007199254740992"},
        {"1+eps", 1.0000000000000002, "1.0000000000000002"},
        {"pi", 3.141592653589793, "3.141592653589793"},
        {"-0.000001", -1e-6, "-0.000001"},
        {"-1e-7", -1e-7, "-1e-7"},
    };
    for (const auto& v : vectors) {
        const std::string label = std::string(localeLabel) + "/" + v.name;
        ctx.expectEq(label, savejson::jsNumber(v.value), v.expected);
    }
}

void testLocaleIndependence(TestContext& ctx) {
    // Save current locale and exercise a comma-decimal locale when installed.
    const char* prevLocale = std::setlocale(LC_NUMERIC, nullptr);
    const std::string savedLocale = prevLocale != nullptr ? prevLocale : "C";

    testJsNumberVectors(ctx, "C");

    const std::vector<const char*> commaLocales = {
        "de_DE.UTF-8",
        "de_DE.utf8",
        "fr_FR.UTF-8",
        "fr_FR.utf8",
        "de_DE",
    };
    const char* activated = nullptr;
    for (const char* loc : commaLocales) {
        if (std::setlocale(LC_NUMERIC, loc) != nullptr) {
            activated = loc;
            break;
        }
    }
    ctx.expectTrue("comma-decimal locale available", activated != nullptr);
    if (activated != nullptr) {
        testJsNumberVectors(ctx, activated);

        // Also test stringify with floats under comma-decimal locale.
        const auto parsed = savejson::Ordered::parse(
            R"({"b":1.5,"2":"two","0":"zero","10":"ten","a":1e-6,"c":1e21,"d":9007199254740991})");
        const std::string compact = savejson::stringify(parsed, 0);
        ctx.expectEq(
            "stringify under comma locale",
            compact,
            R"({"0":"zero","2":"two","10":"ten","b":1.5,"a":0.000001,"c":1e+21,"d":9007199254740991})");
    }

    (void)std::setlocale(LC_NUMERIC, savedLocale.c_str());
}

void testSha256AndIdSeed(TestContext& ctx) {
    // NIST FIPS 180-4 golden vectors.
    ctx.expectEq(
        "sha256 empty",
        sha256Hex(""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    ctx.expectEq(
        "sha256 abc",
        sha256Hex("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    ctx.expectEq(
        "sha256 448-bit boundary",
        sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");

    // Deterministic idSeed golden vectors:
    // SHA-256("0123456789abcdef0123456789abcdef:0:0")[0..32)
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string full00 = sha256Hex(seed + ":0:0");
    const std::string id00 = mintDeterministicId(seed, 0, 0);
    ctx.expectEq("mintDeterministicId len", std::to_string(id00.size()), "32");
    ctx.expectEq("mintDeterministicId matches sha256 prefix", id00, full00.substr(0, 32));

    const std::string id01 = mintDeterministicId(seed, 0, 1);
    const std::string id10 = mintDeterministicId(seed, 1, 0);
    ctx.expectTrue("distinct mintOrdinal produces distinct id", id00 != id01);
    ctx.expectTrue("distinct batchOpIndex produces distinct id", id00 != id10);
    ctx.expectEq("id01 matches sha256 prefix", id01, sha256Hex(seed + ":0:1").substr(0, 32));
    ctx.expectEq("id10 matches sha256 prefix", id10, sha256Hex(seed + ":1:0").substr(0, 32));
}

void testCAbiExceptionTrappingAndDispose(TestContext& ctx) {
    UniqueNtDocHandle handle = makeNtDocHandle();
    ctx.expectTrue("makeNtDocHandle non-null", handle != nullptr);
    ctx.expectTrue("initial not disposed", nt_doc_is_disposed(handle.get()) == 0);

    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // Apply normal op.
    const std::string addOp = R"({"type":"addItem","label":"alpha","weight":1.5})";
    const nt_doc_status_t addStatus = nt_doc_smoke_apply_op(
        handle.get(), addOp.data(), addOp.size(), seed.data(), seed.size(), 0);
    ctx.expectTrue("addItem ok", addStatus == NT_DOC_OK);
    const std::string_view addOut(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get()));
    const auto addParsed = savejson::Ordered::parse(addOut);
    ctx.expectTrue("addItem envelope ok", addParsed["ok"].get<bool>());
    ctx.expectEq("addItem revision", std::to_string(addParsed["revision"].get<int>()), "1");
    ctx.expectEq("addItem minted id", addParsed["idMap"]["item"].get<std::string>(), mintDeterministicId(seed, 0, 0));

    // Trap std::bad_alloc.
    const std::string oomOp = R"({"type":"triggerError","mode":"bad_alloc"})";
    const nt_doc_status_t oomStatus = nt_doc_smoke_apply_op(
        handle.get(), oomOp.data(), oomOp.size(), seed.data(), seed.size(), 1);
    ctx.expectTrue("bad_alloc trapped as OOM", oomStatus == NT_DOC_ERR_OUT_OF_MEMORY);
    const auto oomParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    ctx.expectTrue("bad_alloc ok=false", !oomParsed["ok"].get<bool>());
    ctx.expectEq("bad_alloc code", oomParsed["error"]["code"].get<std::string>(), "out_of_memory");

    // Trap std::runtime_error.
    const std::string rtOp = R"({"type":"triggerError","mode":"runtime_error"})";
    const nt_doc_status_t rtStatus = nt_doc_smoke_apply_op(
        handle.get(), rtOp.data(), rtOp.size(), seed.data(), seed.size(), 2);
    ctx.expectTrue("runtime_error trapped as internal", rtStatus == NT_DOC_ERR_INTERNAL);
    const auto rtParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    ctx.expectEq("runtime_error code", rtParsed["error"]["code"].get<std::string>(), "internal_error");

    // Trap unknown non-std::exception.
    const std::string unkOp = R"({"type":"triggerError","mode":"unknown"})";
    const nt_doc_status_t unkStatus = nt_doc_smoke_apply_op(
        handle.get(), unkOp.data(), unkOp.size(), seed.data(), seed.size(), 3);
    ctx.expectTrue("unknown exception trapped", unkStatus == NT_DOC_ERR_UNKNOWN);
    const auto unkParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    ctx.expectEq("unknown code", unkParsed["error"]["code"].get<std::string>(), "unknown_error");

    // Handle remains valid and state untouched after trapped exceptions.
    const nt_doc_status_t snapStatus = nt_doc_smoke_get_snapshot(handle.get(), 0);
    ctx.expectTrue("snapshot still works after trapped errors", snapStatus == NT_DOC_OK);
    const auto snapParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    ctx.expectEq("revision preserved after errors", std::to_string(snapParsed["revision"].get<int>()), "1");

    // Idempotent nt_doc_dispose.
    nt_doc_dispose(handle.get());
    nt_doc_dispose(handle.get());
    nt_doc_dispose(nullptr);
    ctx.expectTrue("disposed flag set", nt_doc_is_disposed(handle.get()) == 1);

    const nt_doc_status_t postDispose = nt_doc_smoke_get_snapshot(handle.get(), 0);
    ctx.expectTrue("post-dispose returns NT_DOC_ERR_DISPOSED", postDispose == NT_DOC_ERR_DISPOSED);
    const auto disposedParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    ctx.expectEq("post-dispose code", disposedParsed["error"]["code"].get<std::string>(), "handle_disposed");

    // Explicit destroy on nullptr is safe; UniqueNtDocHandle destroys `handle` on scope exit.
    nt_doc_destroy(nullptr);
}

void testJsonDepthAndIterativeStringify(TestContext& ctx) {
    // CPP-7: exact depth boundary at kMaxJsonDepth (128).
    const std::string ok128 = std::string(savejson::kMaxJsonDepth, '[') + "1" +
                              std::string(savejson::kMaxJsonDepth, ']');
    savejson::Ordered parsedOk;
    std::string err;
    ctx.expectTrue("parseStrict accepts depth 128", savejson::parseStrict(ok128, parsedOk, err));
    ctx.expectTrue("checkDepth accepts depth 128", savejson::checkDepth(parsedOk, savejson::kMaxJsonDepth));
    ctx.expectTrue("checkDepth rejects depth 128 with limit 127", !savejson::checkDepth(parsedOk, savejson::kMaxJsonDepth - 1U));

    const std::string tooDeep129 = std::string(savejson::kMaxJsonDepth + 1U, '[') + "1" +
                                   std::string(savejson::kMaxJsonDepth + 1U, ']');
    savejson::Ordered parsedBad;
    ctx.expectTrue("parseStrict rejects depth 129", !savejson::parseStrict(tooDeep129, parsedBad, err));
    ctx.expectTrue("parseStrict depth error non-empty", !err.empty());

    const std::string veryDeep = std::string(2048U, '[') + std::string(2048U, ']');
    ctx.expectTrue("parseStrict rejects depth 2048", !savejson::parseStrict(veryDeep, parsedBad, err));

    // Programmatically constructed deep array (> 256) serializes iteratively without stack overflow.
    savejson::Ordered deep = 42;
    for (int i = 0; i < 300; ++i) {
        savejson::Ordered wrap = savejson::Ordered::array();
        wrap.push_back(std::move(deep));
        deep = std::move(wrap);
    }
    ctx.expectTrue("checkDepth rejects programmatic depth 300", !savejson::checkDepth(deep));
    const std::string serialized = savejson::stringify(deep, 0);
    ctx.expectEq("iterative stringify deep array", serialized, std::string(300U, '[') + "42" + std::string(300U, ']'));

    // Patch that pushes depth past kMaxJsonDepth must be rejected.
    savejson::Ordered nested = 1;
    for (std::size_t i = 0; i < savejson::kMaxJsonDepth; ++i) {
        savejson::Ordered wrap = savejson::Ordered::array();
        wrap.push_back(std::move(nested));
        nested = std::move(wrap);
    }
    savejson::Ordered rootObj = savejson::Ordered::object();
    rootObj["x"] = 0;
    savejson::Ordered deepPatch = savejson::Ordered::parse(R"([{"op":"replace","path":"/x","value":null}])");
    deepPatch[0]["value"] = std::move(nested);
    const auto patchRes = patch::applyJsonPatch(rootObj, deepPatch);
    ctx.expectTrue("patch exceeding kMaxJsonDepth rejected", !patchRes.ok);
    ctx.expectEq("patch depth error code", patchRes.errorCode, "max_depth_exceeded");
}

void testUtf8ValidationAndIndentClamp(TestContext& ctx) {
    // CPP-9: UTF-8 validation and sanitization.
    ctx.expectTrue("valid ASCII", savejson::isValidUtf8("hello"));
    ctx.expectTrue("valid multi-byte UTF-8", savejson::isValidUtf8("caf\xC3\xA9 \xE2\x82\xAC \xF0\x9F\x98\x80"));
    ctx.expectTrue("rejects lone 0xFF", !savejson::isValidUtf8(std::string_view("\xFF", 1U)));
    ctx.expectTrue("rejects unpaired surrogate ED A0 80", !savejson::isValidUtf8(std::string_view("\xED\xA0\x80", 3U)));
    ctx.expectTrue("rejects overlong 2-byte", !savejson::isValidUtf8(std::string_view("\xC0\xAF", 2U)));
    ctx.expectTrue("rejects truncated 3-byte", !savejson::isValidUtf8(std::string_view("\xE2\x82", 2U)));
    ctx.expectTrue("rejects code point > U+10FFFF", !savejson::isValidUtf8(std::string_view("\xF4\x90\x80\x80", 4U)));

    const std::string sanitized = savejson::sanitizeUtf8(std::string_view("a\xFF" "b", 3U));
    ctx.expectEq("sanitizeUtf8 replaces invalid byte with U+FFFD", sanitized, "a\xEF\xBF\xBD" "b");
    ctx.expectTrue("sanitized string is valid UTF-8", savejson::isValidUtf8(sanitized));

    // appendEscaped via stringify replaces invalid UTF-8 bytes in string values and keys.
    savejson::Ordered badStrObj = savejson::Ordered::object();
    badStrObj[std::string("k\xFF", 2U)] = std::string("v\xED\xA0\x80", 4U);
    const std::string badOut = savejson::stringify(badStrObj, 0);
    ctx.expectTrue("stringify output is valid UTF-8", savejson::isValidUtf8(badOut));
    ctx.expectEq(
        "stringify replaces invalid UTF-8 sequences with U+FFFD",
        badOut,
        "{\"k\xEF\xBF\xBD\":\"v\xEF\xBF\xBD\xEF\xBF\xBD\xEF\xBF\xBD\"}");

    // C ABI error envelope sanitizes invalid UTF-8 bytes.
    UniqueNtDocHandle handle = makeNtDocHandle();
    const std::string badInput = std::string("{\xFF}", 3U);
    const nt_doc_status_t status = nt_doc_smoke_init(handle.get(), badInput.data(), badInput.size());
    ctx.expectTrue("invalid UTF-8 init rejected", status == NT_DOC_ERR_INVALID_ARGUMENT);
    const std::string_view envOut(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get()));
    ctx.expectTrue("C ABI error envelope is valid UTF-8", savejson::isValidUtf8(envOut));

    // CPP-162: indent clamped to [0, 10].
    const auto obj = savejson::Ordered::parse(R"({"a":1})");
    ctx.expectEq("indent 12 clamped to 10", savejson::stringify(obj, 12), "{\n          \"a\": 1\n}");
    ctx.expectEq("negative indent clamped to 0", savejson::stringify(obj, -3), R"({"a":1})");
}

void testSmokeRevisionSyncAndBounds(TestContext& ctx) {
    // CPP-12: embedded revision synchronized across snapshot reload.
    SmokeDocumentCore core;
    const auto initRes = core.init(R"({"kind":"smoke","revision":5,"items":{},"meta":{}})");
    ctx.expectTrue("init revision 5 ok", initRes.ok);
    ctx.expectEq("init revision is 5", std::to_string(initRes.revision), "5");

    const auto op1 = core.applyOp(R"({"type":"setMeta","key":"name","value":"hello"})", "seed", 0);
    ctx.expectTrue("op1 ok", op1.ok);
    ctx.expectEq("op1 revision is 6", std::to_string(op1.revision), "6");
    ctx.expectTrue("delta excludes revision", !op1.delta.contains("revision"));
    const std::string snap1 = core.getSnapshot(0);
    const auto snap1Obj = savejson::Ordered::parse(snap1);
    ctx.expectEq("snapshot embedded revision is 6", std::to_string(snap1Obj["revision"].get<std::int64_t>()), "6");

    SmokeDocumentCore reloaded;
    const auto reinit = reloaded.init(snap1);
    ctx.expectTrue("reinit ok", reinit.ok);
    ctx.expectEq("reinit revision is 6", std::to_string(reinit.revision), "6");
    const auto op2 = reloaded.applyOp(R"({"type":"setMeta","key":"name","value":"world"})", "seed", 1);
    ctx.expectTrue("op2 ok", op2.ok);
    ctx.expectEq("op2 revision is 7", std::to_string(op2.revision), "7");

    // Reject negative revision and out-of-range revisions.
    const auto negRev = core.init(R"({"revision":-1})");
    ctx.expectTrue("negative revision rejected", !negRev.ok);
    ctx.expectEq("negative revision code", negRev.errorCode, "invalid_revision");

    const auto int64MaxRev = core.init(R"({"revision":9223372036854775807})");
    ctx.expectTrue("INT64_MAX revision rejected", !int64MaxRev.ok);
    ctx.expectEq("INT64_MAX revision code", int64MaxRev.errorCode, "invalid_revision");

    const auto maxSafePlus1 = core.init(R"({"revision":9007199254740992})");
    ctx.expectTrue("MAX_SAFE_INTEGER+1 revision rejected", !maxSafePlus1.ok);

    // At MAX_SAFE_INTEGER, applyOp rejects overflow without mutating revision or doc.
    const auto atMax = core.init(R"({"revision":9007199254740991})");
    ctx.expectTrue("MAX_SAFE_INTEGER accepted", atMax.ok);
    const auto overflowOp = core.applyOp(R"({"type":"setMeta","key":"k","value":1})", "seed", 0);
    ctx.expectTrue("overflow op rejected", !overflowOp.ok);
    ctx.expectEq("overflow error code", overflowOp.errorCode, "revision_overflow");
    ctx.expectEq("revision unchanged on overflow", std::to_string(core.revision()), "9007199254740991");
}

void testJsonPatchFixes(TestContext& ctx) {
    // CPP-88: reject embedded raw NUL while preserving valid \u0000.
    const auto doc = savejson::Ordered::parse(R"({"a":1,"b":2})");
    std::string trailingNul = R"([{"op":"add","path":"/c","value":3}])";
    trailingNul.push_back('\0');
    trailingNul.append("bad");
    const auto nulRes = patch::applyStoredJsonPatchPayload(doc, trailingNul);
    ctx.expectTrue("stored JSON patch rejects trailing raw NUL", !nulRes.ok);
    ctx.expectEq("raw NUL error code", nulRes.errorCode, "invalid_json");

    const std::string escapedNul = R"([{"op":"add","path":"/z","value":"x\u0000y"}])";
    const auto escRes = patch::applyStoredJsonPatchPayload(doc, escapedNul);
    ctx.expectTrue("stored JSON patch accepts escaped \\u0000", escRes.ok);
    const std::string zVal = escRes.document["z"].get<std::string>();
    ctx.expectTrue("escaped \\u0000 preserved", zVal.size() == 3U && zVal[0] == 'x' && zVal[1] == '\0' && zVal[2] == 'y');

    // CPP-89: order-independent object equality in RFC 6902 `test`, array order preserved.
    const auto testEqOps = savejson::Ordered::parse(
        R"([{"op":"test","path":"","value":{"b":2,"a":1}}])");
    const auto testEqRes = patch::applyJsonPatch(doc, testEqOps);
    ctx.expectTrue("RFC 6902 test ignores object key order", testEqRes.ok);

    const auto arrDoc = savejson::Ordered::parse(R"({"arr":[1,2]})");
    const auto testArrNeq = savejson::Ordered::parse(
        R"([{"op":"test","path":"/arr","value":[2,1]}])");
    const auto testArrRes = patch::applyJsonPatch(arrDoc, testArrNeq);
    ctx.expectTrue("RFC 6902 test preserves array order", !testArrRes.ok);
    ctx.expectEq("array order mismatch code", testArrRes.errorCode, "test_failed");

    const auto numDoc = savejson::Ordered::parse(R"({"n":1})");
    const auto testNumEq = savejson::Ordered::parse(R"([{"op":"test","path":"/n","value":1.0}])");
    ctx.expectTrue("jsonSemanticEqual treats 1 == 1.0", patch::applyJsonPatch(numDoc, testNumEq).ok);

    // CPP-90: remove inverse restores exact key order; computeJsonPatch detects order-only changes.
    const auto removeA = savejson::Ordered::parse(R"([{"op":"remove","path":"/a"}])");
    const auto remRes = patch::applyJsonPatch(doc, removeA);
    ctx.expectTrue("remove /a ok", remRes.ok);
    const auto undoRem = patch::applyJsonPatch(remRes.document, remRes.inversePatch);
    ctx.expectTrue("undo remove /a ok", undoRem.ok);
    ctx.expectEq("undo remove /a restores exact key order", savejson::stringify(undoRem.document, 0), R"({"a":1,"b":2})");

    const auto removeB = savejson::Ordered::parse(R"([{"op":"remove","path":"/b"}])");
    const auto remBRes = patch::applyJsonPatch(doc, removeB);
    ctx.expectTrue("remove last key /b ok", remBRes.ok);
    ctx.expectEq("remove last key uses compact add inverse", remBRes.inversePatch[0]["op"].get<std::string>(), "add");
    const auto undoRemB = patch::applyJsonPatch(remBRes.document, remBRes.inversePatch);
    ctx.expectEq("undo remove /b restores exact key order", savejson::stringify(undoRemB.document, 0), R"({"a":1,"b":2})");

    const auto reordered = savejson::Ordered::parse(R"({"b":2,"a":1})");
    const auto orderPatch = patch::computeJsonPatch(doc, reordered);
    ctx.expectTrue("computeJsonPatch emits patch for order-only diff", !orderPatch.empty());
    const auto appliedOrder = patch::applyJsonPatch(doc, orderPatch);
    ctx.expectTrue("order-only patch applies ok", appliedOrder.ok && appliedOrder.changed);
    ctx.expectEq("order-only patch matches target bytes", savejson::stringify(appliedOrder.document, 0), R"({"b":2,"a":1})");

    const auto prependKey = savejson::Ordered::parse(R"({"z":0,"a":1,"b":2})");
    const auto prependPatch = patch::computeJsonPatch(doc, prependKey);
    const auto appliedPrepend = patch::applyJsonPatch(doc, prependPatch);
    ctx.expectTrue("prepend-key patch applies ok", appliedPrepend.ok);
    ctx.expectEq("prepend-key patch matches target bytes", savejson::stringify(appliedPrepend.document, 0), R"({"z":0,"a":1,"b":2})");
}

void testUnifiedDiffAndLineSpliceFixes(TestContext& ctx) {
    // CPP-52: reject inconsistent destination coordinates in both apply and invert.
    const std::string badCoordDiff = "@@ -1 +99 @@\n-a\n+b\n";
    const auto badCoordRes = patch::applyUnifiedDiff("a\n", badCoordDiff);
    ctx.expectTrue("applyUnifiedDiff rejects @@ -1 +99 @@", !badCoordRes.ok);
    ctx.expectTrue("invertUnifiedDiff rejects @@ -1 +99 @@", !patch::invertUnifiedDiff(badCoordDiff).has_value());
    ctx.expectTrue("invertUnifiedDiff rejects @@ -0,1 +1,1 @@", !patch::invertUnifiedDiff("@@ -0,1 +1,1 @@\n-a\n+b\n").has_value());

    const std::string badSecondHunk = "@@ -1,1 +1,1 @@\n-a\n+x\n@@ -3,1 +5,1 @@\n-c\n+y\n";
    ctx.expectTrue("invertUnifiedDiff rejects inconsistent multi-hunk gap", !patch::invertUnifiedDiff(badSecondHunk).has_value());

    // Valid zero-count hunk round-trips forward and inverse.
    const std::string insDiff = patch::computeUnifiedDiff("a\n", "a\nb\n", 0);
    const auto fwdIns = patch::applyUnifiedDiff("a\n", insDiff);
    ctx.expectTrue("zero-count insert forward ok", fwdIns.ok);
    ctx.expectEq("zero-count insert text", fwdIns.text, "a\nb\n");
    const auto invIns = patch::applyUnifiedDiff(fwdIns.text, fwdIns.inverseDiff);
    ctx.expectTrue("zero-count insert inverse ok", invIns.ok);
    ctx.expectEq("zero-count insert inverse text", invIns.text, "a\n");

    // CPP-53: reject unterminated non-final lines and invalid no-newline markers.
    const std::string concatDiff = "@@ -1,0 +2 @@\n+b\n";
    const auto concatRes = patch::applyUnifiedDiff("a", concatDiff);
    ctx.expectTrue("rejects unterminated non-final line", !concatRes.ok);
    ctx.expectEq("unterminated error code", concatRes.errorCode, "diff_unterminated_line");

    const std::string badMarkerDiff = "@@ -1,1 +1,2 @@\n-a\n\\ No newline at end of file\n+a\n\\ No newline at end of file\n+b\n";
    ctx.expectTrue("rejects new-side line after no-newline marker", !patch::applyUnifiedDiff("a", badMarkerDiff).ok);

    const std::string validAppend = "@@ -1,1 +1,2 @@\n-a\n\\ No newline at end of file\n+a\n+b\n";
    const auto validAppendRes = patch::applyUnifiedDiff("a", validAppend);
    ctx.expectTrue("explicit replacement of unterminated line ok", validAppendRes.ok);
    ctx.expectEq("explicit replacement output", validAppendRes.text, "a\nb\n");
    const auto validAppendInv = patch::applyUnifiedDiff(validAppendRes.text, validAppendRes.inverseDiff);
    ctx.expectTrue("explicit replacement inverse ok", validAppendInv.ok);
    ctx.expectEq("explicit replacement inverse restores unterminated line", validAppendInv.text, "a");

    // CPP-91: INT_MAX / INT_MIN context lines must not overflow.
    const std::string maxCtxDiff = patch::computeUnifiedDiff("x", "y", INT_MAX);
    const auto maxCtxApplied = patch::applyUnifiedDiff("x", maxCtxDiff);
    ctx.expectTrue("computeUnifiedDiff INT_MAX round-trips", maxCtxApplied.ok && maxCtxApplied.text == "y");
    const std::string minCtxDiff = patch::computeUnifiedDiff("x", "y", INT_MIN);
    const auto minCtxApplied = patch::applyUnifiedDiff("x", minCtxDiff);
    ctx.expectTrue("computeUnifiedDiff INT_MIN round-trips", minCtxApplied.ok && minCtxApplied.text == "y");

    // CPP-163: applyLineSplice preserves CRLF / LF terminators and no-op status.
    const auto crlfNoop = patch::applyLineSplice("alpha\r\nbeta\r\n", 0U, 1U, {"alpha"});
    ctx.expectTrue("CRLF same-content splice ok", crlfNoop.ok);
    ctx.expectTrue("CRLF same-content splice reports unchanged", !crlfNoop.changed);
    ctx.expectEq("CRLF same-content splice preserves CRLF bytes", crlfNoop.text, "alpha\r\nbeta\r\n");

    const auto crlfInsert = patch::applyLineSplice("alpha\r\nbeta\r\n", 0U, 0U, {"zero"});
    ctx.expectTrue("CRLF insert ok", crlfInsert.ok);
    ctx.expectEq("CRLF insert uses doc CRLF", crlfInsert.text, "zero\r\nalpha\r\nbeta\r\n");

    const auto crlfNoTail = patch::applyLineSplice("alpha\r\nbeta", 1U, 1U, {"beta"});
    ctx.expectTrue("CRLF no-trailing-newline splice ok", crlfNoTail.ok && !crlfNoTail.changed);
    ctx.expectEq("CRLF no-trailing-newline preserved", crlfNoTail.text, "alpha\r\nbeta");

    const auto lfNoop = patch::applyLineSplice("alpha\nbeta\n", 0U, 1U, {"alpha"});
    ctx.expectTrue("LF same-content splice ok", lfNoop.ok && !lfNoop.changed);
    ctx.expectEq("LF same-content splice preserves LF bytes", lfNoop.text, "alpha\nbeta\n");

    const auto mixedNoop = patch::applyLineSplice("a\r\nb\nc\r\n", 1U, 1U, {"b"});
    ctx.expectTrue("mixed line ending splice ok", mixedNoop.ok && !mixedNoop.changed);
    ctx.expectEq("mixed line ending preserves replaced line terminator", mixedNoop.text, "a\r\nb\nc\r\n");
}

void testExactIntegerSerialization(TestContext& ctx) {
    // Adjacent integers around 2^53 and signed/unsigned 64-bit extrema.
    savejson::Ordered obj = savejson::Ordered::object();
    obj["safeMax"] = static_cast<std::int64_t>(9007199254740991LL);
    obj["pow53"] = static_cast<std::int64_t>(9007199254740992LL);
    obj["pow53Plus1"] = static_cast<std::int64_t>(9007199254740993LL);
    obj["negPow53Minus1"] = static_cast<std::int64_t>(-9007199254740993LL);
    obj["i64Max"] = std::numeric_limits<std::int64_t>::max();
    obj["i64Min"] = std::numeric_limits<std::int64_t>::min();
    obj["u64Max"] = std::numeric_limits<std::uint64_t>::max();
    obj["nested"] = savejson::Ordered::array({
        static_cast<std::int64_t>(9007199254740993LL),
        std::numeric_limits<std::uint64_t>::max(),
    });

    const std::string exact = savejson::stringifyExact(obj, 0);
    ctx.expectEq(
        "stringifyExact preserves exact 64-bit integers",
        exact,
        R"({"safeMax":9007199254740991,"pow53":9007199254740992,"pow53Plus1":9007199254740993,"negPow53Minus1":-9007199254740993,"i64Max":9223372036854775807,"i64Min":-9223372036854775808,"u64Max":18446744073709551615,"nested":[9007199254740993,18446744073709551615]})");

    // Round-trip through parseStrict preserves exact integer values.
    savejson::Ordered reparsed;
    std::string err;
    ctx.expectTrue("parseStrict reparses stringifyExact output", savejson::parseStrict(exact, reparsed, err));
    ctx.expectTrue("reparsed pow53Plus1 exact", reparsed["pow53Plus1"].get<std::int64_t>() == 9007199254740993LL);
    ctx.expectTrue("reparsed i64Max exact", reparsed["i64Max"].get<std::int64_t>() == std::numeric_limits<std::int64_t>::max());
    ctx.expectTrue("reparsed i64Min exact", reparsed["i64Min"].get<std::int64_t>() == std::numeric_limits<std::int64_t>::min());
    ctx.expectTrue("reparsed u64Max exact", reparsed["u64Max"].get<std::uint64_t>() == std::numeric_limits<std::uint64_t>::max());

    // stringifyJsCompat (and compat stringify wrapper) preserves JS double rounding.
    const std::string jsCompat = savejson::stringifyJsCompat(obj, 0);
    ctx.expectEq("stringify wrapper matches stringifyJsCompat", savejson::stringify(obj, 0), jsCompat);
    ctx.expectTrue("jsCompat rounds pow53Plus1 to 9007199254740992",
                   jsCompat.find(R"("pow53Plus1":9007199254740992)") != std::string::npos);

    // Core-F2: stringifyExact retains floating-point syntax (.0) for integral doubles
    // outside the safe integer range so parseStrict reloads the exact double instead of
    // rejecting >uint64 tokens or misparsing shortened Ryu integers.
    savejson::Ordered floats = savejson::Ordered::object();
    floats["safe"] = 9007199254740991.0;
    floats["zero"] = 0.0;
    floats["one"] = 1.0;
    floats["pow54Plus8"] = 18014398509481992.0;
    floats["two63"] = 9223372036854775808.0;
    floats["negTwo63"] = -9223372036854775809.0;
    floats["belowInt64Min"] = -9223372036854777856.0;
    floats["e20"] = 1e20;
    floats["e21"] = 1e21;
    floats["nan"] = std::numeric_limits<double>::quiet_NaN();
    floats["inf"] = std::numeric_limits<double>::infinity();

    const std::string exactFloats = savejson::stringifyExact(floats, 0);
    ctx.expectEq(
        "stringifyExact formats large integral doubles with .0 and leaves safe/exp/nonfinite unchanged",
        exactFloats,
        R"({"safe":9007199254740991,"zero":0,"one":1,"pow54Plus8":18014398509481990.0,"two63":9223372036854776000.0,"negTwo63":-9223372036854776000.0,"belowInt64Min":-9223372036854778000.0,"e20":100000000000000000000.0,"e21":1e+21,"nan":null,"inf":null})");

    savejson::Ordered reparsedFloats;
    ctx.expectTrue("parseStrict reloads stringifyExact large doubles",
                   savejson::parseStrict(exactFloats, reparsedFloats, err));
    ctx.expectTrue("reparsed pow54Plus8 is exact double (not 18014398509481990)",
                   reparsedFloats["pow54Plus8"].is_number_float() &&
                   reparsedFloats["pow54Plus8"].get<double>() == 18014398509481992.0);
    ctx.expectTrue("reparsed two63 is exact 2^63 double (not 9223372036854776000)",
                   reparsedFloats["two63"].is_number_float() &&
                   reparsedFloats["two63"].get<double>() == 9223372036854775808.0);
    ctx.expectTrue("reparsed negTwo63 is exact -2^63 double",
                   reparsedFloats["negTwo63"].is_number_float() &&
                   reparsedFloats["negTwo63"].get<double>() == -9223372036854775808.0);
    ctx.expectTrue("reparsed belowInt64Min is exact double",
                   reparsedFloats["belowInt64Min"].is_number_float() &&
                   reparsedFloats["belowInt64Min"].get<double>() == -9223372036854777856.0);
    ctx.expectTrue("reparsed 1e20 is exact double",
                   reparsedFloats["e20"].is_number_float() &&
                   reparsedFloats["e20"].get<double>() == 1e20);
    ctx.expectTrue("reparsed 1e21 is exact double",
                   reparsedFloats["e21"].is_number_float() &&
                   reparsedFloats["e21"].get<double>() == 1e21);

    // Snapshot round-trip starting from parsed JSON text with 1e20 and -9223372036854775809.0.
    savejson::Ordered parsedSrc;
    ctx.expectTrue("parseStrict accepts 1e20 and -9223372036854775809.0 JSON",
                   savejson::parseStrict(R"({"shots":[],"x":1e20,"y":9223372036854775808.0,"z":-9223372036854775809.0})",
                                         parsedSrc, err));
    const std::string snapExact = savejson::stringifyExact(parsedSrc, 0);
    savejson::Ordered parsedAgain;
    ctx.expectTrue("parseStrict reloads snapshot with 1e20/2^63/-2^63",
                   savejson::parseStrict(snapExact, parsedAgain, err));
    ctx.expectTrue("snapshot round-trip is semantically equal",
                   savejson::jsonSemanticEqual(parsedSrc, parsedAgain));

    // stringifyJsCompat remains unchanged for 1e20 and 2^63.
    const std::string jsCompatFloats = savejson::stringifyJsCompat(floats, 0);
    ctx.expectTrue("stringifyJsCompat keeps 1e20 without .0",
                   jsCompatFloats.find(R"("e20":100000000000000000000,)") != std::string::npos);
    ctx.expectTrue("stringifyJsCompat keeps 2^63 without .0",
                   jsCompatFloats.find(R"("two63":9223372036854776000,)") != std::string::npos);
}

void testExactMixedNumericEqualityAndIntegerOverflow(TestContext& ctx) {
    // F1: exact mixed-type numeric equality without casting large int64/uint64 to double.
    const savejson::Ordered iPow53 = static_cast<std::int64_t>(9007199254740992LL);
    const savejson::Ordered iPow53Plus1 = static_cast<std::int64_t>(9007199254740993LL);
    const savejson::Ordered dPow53 = 9007199254740992.0;
    ctx.expectTrue("9007199254740992 == 9007199254740992.0", savejson::jsonSemanticEqual(iPow53, dPow53));
    ctx.expectTrue("9007199254740992.0 == 9007199254740992", savejson::jsonSemanticEqual(dPow53, iPow53));
    ctx.expectTrue("9007199254740993 != 9007199254740992.0", !savejson::jsonSemanticEqual(iPow53Plus1, dPow53));
    ctx.expectTrue("9007199254740992.0 != 9007199254740993", !savejson::jsonSemanticEqual(dPow53, iPow53Plus1));

    const savejson::Ordered iNegPow53Plus1 = static_cast<std::int64_t>(-9007199254740993LL);
    const savejson::Ordered dNegPow53 = -9007199254740992.0;
    ctx.expectTrue("-9007199254740993 != -9007199254740992.0", !savejson::jsonSemanticEqual(iNegPow53Plus1, dNegPow53));

    const savejson::Ordered iMax = std::numeric_limits<std::int64_t>::max();
    const savejson::Ordered iMin = std::numeric_limits<std::int64_t>::min();
    const savejson::Ordered iMinPlus1 = std::numeric_limits<std::int64_t>::min() + 1LL;
    const savejson::Ordered uMax = std::numeric_limits<std::uint64_t>::max();
    const savejson::Ordered dTwo63 = 9223372036854775808.0;
    const savejson::Ordered dNegTwo63 = -9223372036854775808.0;
    const savejson::Ordered dTwo64 = 18446744073709551616.0;
    ctx.expectTrue("INT64_MAX != 2^63 double", !savejson::jsonSemanticEqual(iMax, dTwo63));
    ctx.expectTrue("INT64_MIN == -2^63 double", savejson::jsonSemanticEqual(iMin, dNegTwo63));
    ctx.expectTrue("INT64_MIN+1 != -2^63 double", !savejson::jsonSemanticEqual(iMinPlus1, dNegTwo63));
    ctx.expectTrue("UINT64_MAX != 2^64 double", !savejson::jsonSemanticEqual(uMax, dTwo64));

    const savejson::Ordered uExactDouble = static_cast<std::uint64_t>(18446744073709549568ULL);
    const savejson::Ordered uExactDoublePlus1 = static_cast<std::uint64_t>(18446744073709549569ULL);
    const savejson::Ordered dNearTwo64 = 18446744073709549568.0;
    ctx.expectTrue("2^64-2048 uint64 == double", savejson::jsonSemanticEqual(uExactDouble, dNearTwo64));
    ctx.expectTrue("2^64-2047 uint64 != 2^64-2048 double", !savejson::jsonSemanticEqual(uExactDoublePlus1, dNearTwo64));

    const savejson::Ordered iZero = static_cast<std::int64_t>(0);
    const savejson::Ordered uZero = static_cast<std::uint64_t>(0);
    const savejson::Ordered dNegZero = -0.0;
    const savejson::Ordered dInf = std::numeric_limits<double>::infinity();
    const savejson::Ordered dNan = std::numeric_limits<double>::quiet_NaN();
    ctx.expectTrue("0 == -0.0", savejson::jsonSemanticEqual(iZero, dNegZero));
    ctx.expectTrue("0u == -0.0", savejson::jsonSemanticEqual(uZero, dNegZero));
    ctx.expectTrue("0 == 0u", savejson::jsonSemanticEqual(iZero, uZero));
    ctx.expectTrue("-1 != UINT64_MAX", !savejson::jsonSemanticEqual(savejson::Ordered(static_cast<std::int64_t>(-1)), uMax));
    ctx.expectTrue("1 != 1.5", !savejson::jsonSemanticEqual(savejson::Ordered(1), savejson::Ordered(1.5)));
    ctx.expectTrue("Inf != 0", !savejson::jsonSemanticEqual(dInf, iZero));
    ctx.expectTrue("NaN != 0", !savejson::jsonSemanticEqual(dNan, iZero));

    // F4: parseStrict rejects integer tokens overflowing int64/uint64 and exponent overflow.
    savejson::Ordered parsed;
    std::string err;
    for (const std::string& badNum : {
             std::string("18446744073709551616"),
             std::string("18446744073709551617"),
             std::string("-9223372036854775809"),
             std::string("999999999999999999999999999"),
             std::string(R"({"shots":[{"id":"s1","action":"walk","seed":18446744073709551617}]})"),
             std::string("1e400"),
             std::string("-1e400"),
         }) {
        ctx.expectTrue("parseStrict rejects overflow: " + badNum, !savejson::parseStrict(badNum, parsed, err));
        ctx.expectTrue("parseStrict overflow error non-empty: " + badNum, !err.empty());
    }

    // Valid extrema, finite floats, and digits inside strings remain accepted.
    for (const std::string& okJson : {
             std::string("18446744073709551615"),
             std::string("-9223372036854775808"),
             std::string("9223372036854775807"),
             std::string("1e21"),
             std::string("1e308"),
             std::string(R"({"text":"18446744073709551617 -9223372036854775809"})"),
         }) {
        ctx.expectTrue("parseStrict accepts valid boundary: " + okJson, savejson::parseStrict(okJson, parsed, err));
    }
}

} // namespace

int main() {
    TestContext ctx;
    testLocaleIndependence(ctx);
    testSha256AndIdSeed(ctx);
    testCAbiExceptionTrappingAndDispose(ctx);
    testJsonDepthAndIterativeStringify(ctx);
    testUtf8ValidationAndIndentClamp(ctx);
    testSmokeRevisionSyncAndBounds(ctx);
    testJsonPatchFixes(ctx);
    testUnifiedDiffAndLineSpliceFixes(ctx);
    testExactIntegerSerialization(ctx);
    testExactMixedNumericEqualityAndIntegerOverflow(ctx);

    if (ctx.failures > 0) {
        std::cerr << ctx.failures << " test failure(s)\n";
        return 1;
    }
    std::cout << "All document_cores_common tests passed.\n";
    return 0;
}

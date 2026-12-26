#include "common/c_abi.h"
#include "common/id_seed.h"
#include "common/save_json.h"
#include "common/smoke_core.h"

#include <clocale>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <limits>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace {

using nodetool::document_cores::mintDeterministicId;
using nodetool::document_cores::sha256Hex;
namespace savejson = nodetool::document_cores::savejson;

struct DocHandleDeleter {
    void operator()(nt_doc_handle_t* handle) const noexcept {
        nt_doc_destroy(handle);
    }
};

using UniqueDocHandle = std::unique_ptr<nt_doc_handle_t, DocHandleDeleter>;

int gFailures = 0;

void expectEq(std::string_view label, std::string_view actual, std::string_view expected) {
    if (actual != expected) {
        std::cerr << "FAIL [" << label << "]: expected \"" << expected
                  << "\", got \"" << actual << "\"\n";
        ++gFailures;
    }
}

void expectTrue(std::string_view label, bool cond) {
    if (!cond) {
        std::cerr << "FAIL [" << label << "]: condition was false\n";
        ++gFailures;
    }
}

void testJsNumberVectors(std::string_view localeLabel) {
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
        expectEq(label, savejson::jsNumber(v.value), v.expected);
    }
}

void testLocaleIndependence() {
    // Save current locale and exercise a comma-decimal locale when installed.
    const char* prevLocale = std::setlocale(LC_NUMERIC, nullptr);
    const std::string savedLocale = prevLocale != nullptr ? prevLocale : "C";

    testJsNumberVectors("C");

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
    expectTrue("comma-decimal locale available", activated != nullptr);
    if (activated != nullptr) {
        testJsNumberVectors(activated);

        // Also test stringify with floats under comma-decimal locale.
        const auto parsed = savejson::Ordered::parse(
            R"({"b":1.5,"2":"two","0":"zero","10":"ten","a":1e-6,"c":1e21,"d":9007199254740991})");
        const std::string compact = savejson::stringify(parsed, 0);
        expectEq(
            "stringify under comma locale",
            compact,
            R"({"0":"zero","2":"two","10":"ten","b":1.5,"a":0.000001,"c":1e+21,"d":9007199254740991})");
    }

    (void)std::setlocale(LC_NUMERIC, savedLocale.c_str());
}

void testSha256AndIdSeed() {
    // NIST FIPS 180-4 golden vectors.
    expectEq(
        "sha256 empty",
        sha256Hex(""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expectEq(
        "sha256 abc",
        sha256Hex("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expectEq(
        "sha256 448-bit boundary",
        sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");

    // Deterministic idSeed golden vectors:
    // SHA-256("0123456789abcdef0123456789abcdef:0:0")[0..32)
    const std::string seed = "0123456789abcdef0123456789abcdef";
    const std::string full00 = sha256Hex(seed + ":0:0");
    const std::string id00 = mintDeterministicId(seed, 0, 0);
    expectEq("mintDeterministicId len", std::to_string(id00.size()), "32");
    expectEq("mintDeterministicId matches sha256 prefix", id00, full00.substr(0, 32));

    const std::string id01 = mintDeterministicId(seed, 0, 1);
    const std::string id10 = mintDeterministicId(seed, 1, 0);
    expectTrue("distinct mintOrdinal produces distinct id", id00 != id01);
    expectTrue("distinct batchOpIndex produces distinct id", id00 != id10);
    expectEq("id01 matches sha256 prefix", id01, sha256Hex(seed + ":0:1").substr(0, 32));
    expectEq("id10 matches sha256 prefix", id10, sha256Hex(seed + ":1:0").substr(0, 32));
}

void testCAbiExceptionTrappingAndDispose() {
    UniqueDocHandle handle(nt_doc_create());
    expectTrue("nt_doc_create non-null", handle != nullptr);
    expectTrue("initial not disposed", nt_doc_is_disposed(handle.get()) == 0);

    const std::string seed = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // Apply normal op.
    const std::string addOp = R"({"type":"addItem","label":"alpha","weight":1.5})";
    const nt_doc_status_t addStatus = nt_doc_smoke_apply_op(
        handle.get(), addOp.data(), addOp.size(), seed.data(), seed.size(), 0);
    expectTrue("addItem ok", addStatus == NT_DOC_OK);
    const std::string_view addOut(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get()));
    const auto addParsed = savejson::Ordered::parse(addOut);
    expectTrue("addItem envelope ok", addParsed["ok"].get<bool>());
    expectEq("addItem revision", std::to_string(addParsed["revision"].get<int>()), "1");
    expectEq("addItem minted id", addParsed["idMap"]["item"].get<std::string>(), mintDeterministicId(seed, 0, 0));

    // Trap std::bad_alloc.
    const std::string oomOp = R"({"type":"triggerError","mode":"bad_alloc"})";
    const nt_doc_status_t oomStatus = nt_doc_smoke_apply_op(
        handle.get(), oomOp.data(), oomOp.size(), seed.data(), seed.size(), 1);
    expectTrue("bad_alloc trapped as OOM", oomStatus == NT_DOC_ERR_OUT_OF_MEMORY);
    const auto oomParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    expectTrue("bad_alloc ok=false", !oomParsed["ok"].get<bool>());
    expectEq("bad_alloc code", oomParsed["error"]["code"].get<std::string>(), "out_of_memory");

    // Trap std::runtime_error.
    const std::string rtOp = R"({"type":"triggerError","mode":"runtime_error"})";
    const nt_doc_status_t rtStatus = nt_doc_smoke_apply_op(
        handle.get(), rtOp.data(), rtOp.size(), seed.data(), seed.size(), 2);
    expectTrue("runtime_error trapped as internal", rtStatus == NT_DOC_ERR_INTERNAL);
    const auto rtParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    expectEq("runtime_error code", rtParsed["error"]["code"].get<std::string>(), "internal_error");

    // Trap unknown non-std::exception.
    const std::string unkOp = R"({"type":"triggerError","mode":"unknown"})";
    const nt_doc_status_t unkStatus = nt_doc_smoke_apply_op(
        handle.get(), unkOp.data(), unkOp.size(), seed.data(), seed.size(), 3);
    expectTrue("unknown exception trapped", unkStatus == NT_DOC_ERR_UNKNOWN);
    const auto unkParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    expectEq("unknown code", unkParsed["error"]["code"].get<std::string>(), "unknown_error");

    // Handle remains valid and state untouched after trapped exceptions.
    const nt_doc_status_t snapStatus = nt_doc_smoke_get_snapshot(handle.get(), 0);
    expectTrue("snapshot still works after trapped errors", snapStatus == NT_DOC_OK);
    const auto snapParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    expectEq("revision preserved after errors", std::to_string(snapParsed["revision"].get<int>()), "1");

    // Idempotent nt_doc_dispose.
    nt_doc_dispose(handle.get());
    nt_doc_dispose(handle.get());
    nt_doc_dispose(nullptr);
    expectTrue("disposed flag set", nt_doc_is_disposed(handle.get()) == 1);

    const nt_doc_status_t postDispose = nt_doc_smoke_get_snapshot(handle.get(), 0);
    expectTrue("post-dispose returns NT_DOC_ERR_DISPOSED", postDispose == NT_DOC_ERR_DISPOSED);
    const auto disposedParsed = savejson::Ordered::parse(
        std::string_view(nt_doc_last_output_ptr(handle.get()), nt_doc_last_output_len(handle.get())));
    expectEq("post-dispose code", disposedParsed["error"]["code"].get<std::string>(), "handle_disposed");

    // Explicit destroy on nullptr is safe; UniqueDocHandle destroys `handle` on scope exit.
    nt_doc_destroy(nullptr);
}

} // namespace

int main() {
    testLocaleIndependence();
    testSha256AndIdSeed();
    testCAbiExceptionTrappingAndDispose();

    if (gFailures > 0) {
        std::cerr << gFailures << " test failure(s)\n";
        return 1;
    }
    std::cout << "All document_cores_common tests passed.\n";
    return 0;
}

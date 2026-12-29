#include <nodetool/documents/document_writer.h>
#include <nodetool/documents/script_writer.h>
#include <nodetool/documents/sketch_file.h>

#include "sketch_zip.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using namespace nodetool;
using namespace nodetool::documents;
using Json = nlohmann::json;

namespace {

void require(bool ok, const std::string& message) {
    if (!ok) throw std::runtime_error(message);
}

std::vector<std::string> idsOf(const Json& arr) {
    require(arr.is_array(), "expected array");
    std::vector<std::string> out;
    out.reserve(arr.size());
    for (const auto& item : arr) {
        out.push_back(item.at("id").get<std::string>());
    }
    return out;
}

// Valid 1x1 transparent PNG encoded as base64.
constexpr std::string_view kPng1x1Base64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

std::string toBase64(std::string_view input) {
    static constexpr char kTable[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((input.size() + 2) / 3) * 4);
    for (std::size_t i = 0; i < input.size(); i += 3) {
        const auto b0 = static_cast<unsigned char>(input[i]);
        const bool has1 = i + 1 < input.size();
        const bool has2 = i + 2 < input.size();
        const auto b1 = has1 ? static_cast<unsigned char>(input[i + 1]) : 0U;
        const auto b2 = has2 ? static_cast<unsigned char>(input[i + 2]) : 0U;
        const std::uint32_t triple = (std::uint32_t(b0) << 16U) | (std::uint32_t(b1) << 8U) | std::uint32_t(b2);
        out.push_back(kTable[(triple >> 18U) & 0x3FU]);
        out.push_back(kTable[(triple >> 12U) & 0x3FU]);
        out.push_back(has1 ? kTable[(triple >> 6U) & 0x3FU] : '=');
        out.push_back(has2 ? kTable[triple & 0x3FU] : '=');
    }
    return out;
}

// STOR-7: three-way document merge preserves disk-inserted ID-array item positions
// relative to surviving neighbors, and reports .order conflicts on ambiguous placements.
void documentMergeInsertOrderCase() {
    {
        const auto saved = mergeTimelineDocumentForSave(
            R"({"markers":[],"future":42,"clips":[],"templateId":"old","tracks":[],"camera2d":{}})",
            R"({"clips":[{"z":9007199254740993,"a":1}],"tracks":null,"templateId":"new","future":0,"other":1,"camera2d":null})");
        require(saved.has_value() && saved.value() ==
                    R"({"markers":[],"future":42,"clips":[{"z":9007199254740993,"a":1}],"templateId":"old","tracks":[],"camera2d":null})",
                "save must preserve stored order and replace only writable document fields");
    }
    auto track = [](std::string id, std::string name, int idx) {
        return Json{{"id", std::move(id)}, {"name", std::move(name)}, {"type", "video"},
                    {"index", idx}, {"visible", true}, {"locked", false}};
    };
    auto timelineDoc = [](Json tracks) {
        return Json{{"tracks", std::move(tracks)}, {"clips", Json::array()}, {"markers", Json::array()}}.dump();
    };
    auto makeData = [&](std::string docJson) {
        ProjectFileData data;
        data.id = "tl-1";
        data.documentJson = std::move(docJson);
        data.fps = 30;
        data.width = 1920;
        data.height = 1080;
        data.durationMs = 0;
        return data;
    };

    // 1. Disk inserts tx between t1 and t2 while incoming edits t2.name -> [t1, tx, t2'].
    {
        const auto base = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2", 1)})));
        const auto disk = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("tx", "Inserted", 1), track("t2", "V2", 2)})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2 Edited", 1)}));
        auto merged = mergeDocumentProjectFile(DocumentKind::Timeline, base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "disk middle insertion + incoming edit must merge");
        const Json doc = Json::parse(merged.value().data.documentJson);
        const auto ids = idsOf(doc.at("tracks"));
        require((ids == std::vector<std::string>{"t1", "tx", "t2"}),
                "disk-inserted track must stay between t1 and t2");
        require(doc.at("tracks")[2].at("name") == "V2 Edited", "incoming edit preserved");
    }

    // 2. Disk prepends t0 before t1 while incoming appends t3 after t2 -> [t0, t1, t2, t3].
    {
        const auto base = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2", 1)})));
        const auto disk = makeData(timelineDoc(Json::array({track("t0", "Pre", 0), track("t1", "V1", 1), track("t2", "V2", 2)})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2", 1), track("t3", "Post", 2)}));
        auto merged = mergeDocumentProjectFile(DocumentKind::Timeline, base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "prepend + append must merge");
        const auto ids = idsOf(Json::parse(merged.value().data.documentJson).at("tracks"));
        require((ids == std::vector<std::string>{"t0", "t1", "t2", "t3"}),
                "prepended and appended tracks must stay anchored");
    }

    // 3. Both disk and incoming insert different tracks into the SAME interior gap -> .order conflict.
    {
        const auto base = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2", 1)})));
        const auto disk = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("tx", "Disk", 1), track("t2", "V2", 2)})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = timelineDoc(Json::array({track("t1", "V1", 0), track("ty", "Incoming", 1), track("t2", "V2", 2)}));
        auto merged = mergeDocumentProjectFile(DocumentKind::Timeline, base, disk, incoming);
        require(merged.has_value() && !merged.value().merged, "ambiguous interior insertions must conflict");
        require(std::ranges::find(merged.value().conflicts, "document.tracks.order") != merged.value().conflicts.end(),
                "conflict must report document.tracks.order");
    }

    // 4. Both sides append different tracks at the end -> merges cleanly.
    {
        const auto base = makeData(timelineDoc(Json::array({track("t1", "V1", 0)})));
        const auto disk = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("tx", "Disk", 1)})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = timelineDoc(Json::array({track("t1", "V1", 0), track("ty", "Incoming", 1)}));
        auto merged = mergeDocumentProjectFile(DocumentKind::Timeline, base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "concurrent trailing appends must merge");
        const auto ids = idsOf(Json::parse(merged.value().data.documentJson).at("tracks"));
        require((ids == std::vector<std::string>{"t1", "ty", "tx"}),
                "concurrent trailing appends must preserve both items");
    }

    // 5. Disk reorders [t2, t1] while incoming inserts ty between t1 and t2 -> .order conflict.
    {
        const auto base = makeData(timelineDoc(Json::array({track("t1", "V1", 0), track("t2", "V2", 1)})));
        const auto disk = makeData(timelineDoc(Json::array({track("t2", "V2", 0), track("t1", "V1", 1)})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = timelineDoc(Json::array({track("t1", "V1", 0), track("ty", "Mid", 1), track("t2", "V2", 2)}));
        auto merged = mergeDocumentProjectFile(DocumentKind::Timeline, base, disk, incoming);
        require(merged.has_value() && !merged.value().merged, "reorder across insertion point must conflict");
        require(std::ranges::find(merged.value().conflicts, "document.tracks.order") != merged.value().conflicts.end(),
                "conflict must report document.tracks.order");
    }

    // 6. ImageDocument sketch.layers: disk inserts layer between l1 and l2 while incoming edits l2.name.
    {
        auto layer = [](std::string id, std::string name) {
            return Json{{"id", std::move(id)}, {"name", std::move(name)}, {"type", "raster"},
                        {"visible", true}, {"opacity", 1.0}, {"locked", false}, {"blendMode", "normal"},
                        {"data", nullptr}};
        };
        auto sketchDoc = [](Json layers) {
            return Json{
                {"sketch", {{"version", 3}, {"canvas", {{"width", 64}, {"height", 64}, {"backgroundColor", "#ffffff"}}},
                            {"layers", std::move(layers)}, {"activeLayerId", "l1"}, {"maskLayerId", nullptr}}},
                {"layerBindings", Json::array()}}.dump();
        };
        auto makeSketch = [&](std::string docJson) {
            ProjectFileData data;
            data.id = "sk-1";
            data.documentJson = std::move(docJson);
            data.width = 64;
            data.height = 64;
            data.backgroundColor = "#ffffff";
            return data;
        };
        const auto base = makeSketch(sketchDoc(Json::array({layer("l1", "Base"), layer("l2", "Top")})));
        const auto disk = makeSketch(sketchDoc(Json::array({layer("l1", "Base"), layer("lx", "Middle"), layer("l2", "Top")})));
        DocumentIncomingEdits incoming;
        incoming.documentJson = sketchDoc(Json::array({layer("l1", "Base"), layer("l2", "Top Renamed")}));
        auto merged = mergeDocumentProjectFile(DocumentKind::ImageDocument, base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "sketch layer middle insertion must merge");
        const Json doc = Json::parse(merged.value().data.documentJson);
        const auto ids = idsOf(doc.at("sketch").at("layers"));
        require((ids == std::vector<std::string>{"l1", "lx", "l2"}),
                "disk-inserted sketch layer must remain between l1 and l2");
        require(doc.at("sketch").at("layers")[2].at("name") == "Top Renamed", "incoming layer edit preserved");
    }
}

// STOR-8: three-way script merge preserves disk-inserted lines/sections positions
// and reports .order conflicts on ambiguous interior insertions.
void scriptMergeInsertOrderCase() {
    auto line = [](std::string id, std::string text) {
        return Json{{"id", std::move(id)}, {"speakerId", "c1"}, {"text", std::move(text)}, {"takes", Json::array()}};
    };
    auto scriptDoc = [](Json lines) {
        return Json{
            {"cast", Json::array({Json{{"id", "c1"}, {"name", "Alice"}}})},
            {"sections", Json::array({Json{{"id", "s1"}, {"title", "Scene 1"}, {"lines", std::move(lines)}}})}}.dump();
    };

    // 1. Disk inserts lx between l1 and l2 while incoming edits l2.text -> [l1, lx, l2'].
    {
        const std::string base = scriptDoc(Json::array({line("l1", "First"), line("l2", "Second")}));
        const std::string disk = scriptDoc(Json::array({line("l1", "First"), line("lx", "Inserted"), line("l2", "Second")}));
        const std::string incoming = scriptDoc(Json::array({line("l1", "First"), line("l2", "Second edited")}));
        auto merged = mergeScriptDocuments(base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "script middle insertion + edit must merge");
        const Json doc = Json::parse(merged.value().documentJson);
        const auto& lines = doc.at("sections")[0].at("lines");
        require((idsOf(lines) == std::vector<std::string>{"l1", "lx", "l2"}),
                "disk-inserted script line must remain between l1 and l2");
        require(lines[2].at("text") == "Second edited", "incoming line edit preserved");
    }

    // 2. Both disk and incoming insert different lines between l1 and l2 -> .order conflict.
    {
        const std::string base = scriptDoc(Json::array({line("l1", "First"), line("l2", "Second")}));
        const std::string disk = scriptDoc(Json::array({line("l1", "First"), line("lx", "Disk"), line("l2", "Second")}));
        const std::string incoming = scriptDoc(Json::array({line("l1", "First"), line("ly", "App"), line("l2", "Second")}));
        auto merged = mergeScriptDocuments(base, disk, incoming);
        require(merged.has_value() && !merged.value().merged, "ambiguous interior line insertions must conflict");
        require(std::ranges::find(merged.value().conflicts, "document.sections[s1].lines.order") != merged.value().conflicts.end(),
                "conflict must report document.sections[s1].lines.order");
    }

    // 3. Concurrent trailing line appends merge cleanly.
    {
        const std::string base = scriptDoc(Json::array({line("l1", "First")}));
        const std::string disk = scriptDoc(Json::array({line("l1", "First"), line("lx", "Disk tail")}));
        const std::string incoming = scriptDoc(Json::array({line("l1", "First"), line("ly", "App tail")}));
        auto merged = mergeScriptDocuments(base, disk, incoming);
        require(merged.has_value() && merged.value().merged, "concurrent trailing script line appends must merge");
        const Json doc = Json::parse(merged.value().documentJson);
        const auto& lines = doc.at("sections")[0].at("lines");
        require((idsOf(lines) == std::vector<std::string>{"l1", "ly", "lx"}),
                "concurrent trailing script appends must preserve both lines");
    }
}

// STOR-9: sketch encoder enforces archive entry count, decompressed byte limit,
// and DecodeBudget so encodeSketchProjectFile never produces an archive decode refuses.
void sketchEncodeLimitsCase() {
    if (!hasNativeSketchCodec()) {
        std::cout << "SKIP sketch_encode_limits (native sketch codec disabled)\n";
        return;
    }
    const std::string tinyDataUrl = "data:image/png;base64," + std::string(kPng1x1Base64);

    auto makeEnvelope = [&](Json history) {
        return Json{
            {"format", "nodetool.sketch"},
            {"version", 1},
            {"id", "sk-limit"},
            {"width", 1},
            {"height", 1},
            {"background_color", "#ffffff"},
            {"workflow_id", nullptr},
            {"document", {
                {"sketch", {
                    {"version", 3},
                    {"canvas", {{"width", 1}, {"height", 1}, {"backgroundColor", "#ffffff"}}},
                    {"layers", Json::array({{
                        {"id", "l1"}, {"name", "Layer 1"}, {"type", "raster"},
                        {"visible", true}, {"opacity", 1.0}, {"locked", false}, {"blendMode", "normal"},
                        {"data", tinyDataUrl},
                        {"transform", {{"x", 0}, {"y", 0}}},
                        {"contentBounds", {{"x", 0}, {"y", 0}, {"width", 1}, {"height", 1}}},
                        {"effects", Json::array()}
                    }})},
                    {"activeLayerId", "l1"},
                    {"maskLayerId", nullptr},
                    {"history", std::move(history)}
                }},
                {"layerBindings", Json::array()}
            }}
        }.dump();
    };

    // 1. Small valid sketch round-trips cleanly.
    {
        const auto encoded = encodeSketchProjectFile(makeEnvelope(Json::array()));
        require(encoded.has_value(), "valid small sketch must encode");
        const auto decoded = decodeSketchProjectFile(encoded.value());
        require(decoded.has_value(), "encoded small sketch must decode cleanly");
    }

    // 2. Entry count > 10,000 is rejected before emitting an unreadable zip.
    {
        Json history = Json::array();
        Json snapshots = Json::object();
        // 10,000 history images + 1 layer image + 5 base zip entries = 10,006 > 10,000.
        for (int i = 0; i < 10000; ++i) {
            snapshots["s" + std::to_string(i)] = tinyDataUrl;
        }
        history.push_back(Json{{"layerSnapshots", std::move(snapshots)}});
        const auto encoded = encodeSketchProjectFile(makeEnvelope(std::move(history)));
        require(!encoded.has_value() && encoded.error().code == Errc::Invalid,
                "sketch exceeding 10,000 zip entries must fail to encode");
    }

    // 3. Reconstructed DecodeBudget > 256 MiB (even when raw archive bytes < 256 MiB via
    //    ntlayer double base64 expansion) is rejected by encodeSketchProjectFile.
    {
        // 1 MiB raw payload wrapped in ntlayer: envelope:
        // - archive raw bytes: ~1 MiB per snapshot
        // - decode budget: base64(1 MiB) (~1.33 MiB) + base64(stringify(envelope)) (~1.78 MiB) = ~3.11 MiB per snapshot.
        // 86 snapshots -> ~86 MiB raw (< 256 MiB), ~268 MiB DecodeBudget (> 256 MiB)!
        const std::string rawChunk(1024ULL * 1024ULL, 'A');
        const std::string innerUrl = "data:image/png;base64," + toBase64(rawChunk);
        const std::string envJson = Json{{"image", innerUrl}}.dump();
        const std::string ntlayerVal = "ntlayer:" + toBase64(envJson);
        Json history = Json::array();
        Json snapshots = Json::object();
        for (int i = 0; i < 86; ++i) {
            snapshots["h" + std::to_string(i)] = ntlayerVal;
        }
        history.push_back(Json{{"layerSnapshots", std::move(snapshots)}});
        const auto encoded = encodeSketchProjectFile(makeEnvelope(std::move(history)));
        require(!encoded.has_value() && encoded.error().code == Errc::Invalid,
                "sketch exceeding 256 MiB DecodeBudget must fail to encode");
    }
}

// STOR-10: ZIP reader must verify central-directory CRC32 on both stored and deflated entries.
void sketchZipCrcCase() {
#ifndef NODETOOL_DOCUMENTS_HAS_SKETCH_CODEC
    std::cout << "SKIP sketch_zip_crc (native sketch codec disabled)\n";
    return;
#else
    require(hasNativeSketchCodec(), "native sketch codec expected");

    const std::string storedPayload = "stored-layer-png-payload-bytes";
    const std::string deflatedPayload = "deflated-sketch-json-payload-with-repetition-aaaaaaaaaaaa";
    const auto zip = sketchzip::write({
        {"data/layer.png", storedPayload, true},
        {"nodetool/sketch.json", deflatedPayload, false},
    });
    if (!zip.has_value()) {
        throw std::runtime_error("sketchzip::write must succeed");
    }

    // 1. Untampered archive reads cleanly.
    {
        std::string err;
        const auto archive = sketchzip::read(*zip, {}, err);
        if (!archive.has_value()) {
            throw std::runtime_error("untampered zip must read: " + err);
        }
        const auto* stored = archive->find("data/layer.png");
        const auto* deflated = archive->find("nodetool/sketch.json");
        require(stored != nullptr && *stored == storedPayload,
                "stored entry content matches");
        require(deflated != nullptr && *deflated == deflatedPayload,
                "deflated entry content matches");
    }

    // 2. Flip 1 bit inside the stored entry payload -> must be rejected by CRC32 check.
    {
        std::string corrupted = *zip;
        const std::size_t pos = corrupted.find(storedPayload);
        require(pos != std::string::npos, "locate stored payload in zip");
        corrupted[pos + 5] = static_cast<char>(static_cast<unsigned char>(corrupted[pos + 5]) ^ 0x01U);
        std::string err;
        const auto archive = sketchzip::read(corrupted, {}, err);
        require(!archive.has_value(), "corrupted stored entry must be rejected");
        require(err.find("CRC") != std::string::npos, "error must mention CRC: " + err);
    }

    // 3. Tamper central-directory CRC32 of the deflated entry -> must be rejected by CRC32 check.
    {
        std::string corrupted = *zip;
        // Locate second central directory header (signature 0x02014b50 = PK\x01\x02).
        const std::string cdSig("PK\x01\x02", 4);
        const std::size_t firstCd = corrupted.find(cdSig);
        require(firstCd != std::string::npos, "locate first central directory header");
        const std::size_t secondCd = corrupted.find(cdSig, firstCd + 4);
        require(secondCd != std::string::npos, "locate second central directory header");
        corrupted[secondCd + 16] =
            static_cast<char>(static_cast<unsigned char>(corrupted[secondCd + 16]) ^ 0x01U);  // flip bit in CRC32 field
        std::string err;
        const auto archive = sketchzip::read(corrupted, {}, err);
        require(!archive.has_value(), "deflated entry with mismatched CRC must be rejected");
        require(err.find("CRC") != std::string::npos, "error must mention CRC: " + err);
    }

    // 4. End-to-end: corrupted stored PNG byte inside an encoded .sketch.ora is rejected by decodeSketchProjectFile.
    {
        const std::string tinyDataUrl = "data:image/png;base64," + std::string(kPng1x1Base64);
        const std::string env = Json{
            {"format", "nodetool.sketch"},
            {"version", 1},
            {"id", "sk-crc"},
            {"width", 1},
            {"height", 1},
            {"background_color", "#ffffff"},
            {"workflow_id", nullptr},
            {"document", {
                {"sketch", {
                    {"version", 3},
                    {"canvas", {{"width", 1}, {"height", 1}, {"backgroundColor", "#ffffff"}}},
                    {"layers", Json::array({{
                        {"id", "l1"}, {"name", "Layer 1"}, {"type", "raster"},
                        {"visible", true}, {"opacity", 1.0}, {"locked", false}, {"blendMode", "normal"},
                        {"data", tinyDataUrl},
                        {"transform", {{"x", 0}, {"y", 0}}},
                        {"contentBounds", {{"x", 0}, {"y", 0}, {"width", 1}, {"height", 1}}},
                        {"effects", Json::array()}
                    }})},
                    {"activeLayerId", "l1"},
                    {"maskLayerId", nullptr}
                }},
                {"layerBindings", Json::array()}
            }}
        }.dump();
        auto encoded = encodeSketchProjectFile(env);
        require(encoded.has_value(), "encode valid sketch for CRC test");
        std::string corrupted = std::move(encoded).value();
        // Flip a byte inside the stored `data/l1.png` payload (local header: 30 + nameLen).
        const std::string entryName = "data/l1.png";
        const std::size_t namePos = corrupted.find(entryName);
        require(namePos != std::string::npos && namePos + entryName.size() + 4 < corrupted.size(),
                "locate stored layer entry in .ora");
        corrupted[namePos + entryName.size() + 4] =
            static_cast<char>(static_cast<unsigned char>(corrupted[namePos + entryName.size() + 4]) ^ 0xFFU);
        const auto decoded = decodeSketchProjectFile(corrupted);
        require(!decoded.has_value() && decoded.error().code == Errc::Conflict,
                "decodeSketchProjectFile must reject corrupted stored PNG entry");
    }
#endif
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::runtime_error("usage: tst_documents_writer <case>");
        const std::string test = argv[1];
        if (test == "document_merge_insert_order") documentMergeInsertOrderCase();
        else if (test == "script_merge_insert_order") scriptMergeInsertOrderCase();
        else if (test == "sketch_encode_limits") sketchEncodeLimitsCase();
        else if (test == "sketch_zip_crc") sketchZipCrcCase();
        else throw std::runtime_error("unknown case: " + test);
        std::cout << "PASS documents_writer_" << test << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL documents_writer: " << error.what() << '\n';
        return 1;
    }
}

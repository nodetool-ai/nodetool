#include "storyboard/storyboard_normalize.h"

#include <cstddef>
#include <string>
#include <utility>

namespace nodetool::document_cores::storyboard {
namespace {

using savejson::Ordered;

bool isAsciiSpace(char c) noexcept {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
}

// Trims leading/trailing ASCII whitespace and UTF-8 NBSP (U+00A0) / BOM (U+FEFF),
// matching JS String.prototype.trim() for common storyboard inputs.
std::string trimWhitespace(std::string_view s) {
    std::size_t start = 0;
    std::size_t end = s.size();
    while (start < end) {
        if (isAsciiSpace(s[start])) {
            ++start;
        } else if (end - start >= 2U &&
                   static_cast<unsigned char>(s[start]) == 0xC2U &&
                   static_cast<unsigned char>(s[start + 1U]) == 0xA0U) {
            start += 2U;
        } else if (end - start >= 3U &&
                   static_cast<unsigned char>(s[start]) == 0xEFU &&
                   static_cast<unsigned char>(s[start + 1U]) == 0xBBU &&
                   static_cast<unsigned char>(s[start + 2U]) == 0xBFU) {
            start += 3U;
        } else {
            break;
        }
    }
    while (end > start) {
        if (isAsciiSpace(s[end - 1U])) {
            --end;
        } else if (end - start >= 2U &&
                   static_cast<unsigned char>(s[end - 2U]) == 0xC2U &&
                   static_cast<unsigned char>(s[end - 1U]) == 0xA0U) {
            end -= 2U;
        } else if (end - start >= 3U &&
                   static_cast<unsigned char>(s[end - 3U]) == 0xEFU &&
                   static_cast<unsigned char>(s[end - 2U]) == 0xBBU &&
                   static_cast<unsigned char>(s[end - 1U]) == 0xBFU) {
            end -= 3U;
        } else {
            break;
        }
    }
    return std::string(s.substr(start, end - start));
}

std::string shotIdOf(const Ordered& shot) {
    const auto it = shot.find("id");
    if (it != shot.end() && it->is_string()) {
        return it->get<std::string>();
    }
    return {};
}

} // namespace

bool normalizeShotCameraInPlace(
    Ordered& shot,
    std::string_view pathPrefix,
    bool& migrated,
    std::vector<NormalizationDiagnostic>& diagnostics,
    std::string& errorOut) {
    if (!shot.is_object()) {
        return true;
    }
    const auto it = shot.find("camera");
    if (it == shot.end() || it->is_null() || it->is_object()) {
        return true;
    }

    const std::string fieldPath = pathPrefix.empty()
        ? std::string("camera")
        : (std::string(pathPrefix) + ".camera");

    if (it->is_string()) {
        const std::string trimmed = trimWhitespace(it->get_ref<const std::string&>());
        if (trimmed.empty()) {
            shot.erase(it);
            migrated = true;
            diagnostics.push_back({
                fieldPath,
                "camera_empty_string_omitted",
                "Whitespace-only legacy camera string omitted."
            });
        } else {
            Ordered cam = Ordered::object();
            cam["movement"] = trimmed;
            *it = std::move(cam);
            migrated = true;
            diagnostics.push_back({
                fieldPath,
                "camera_sentence_converted",
                "Legacy camera sentence converted to structured movement."
            });
        }
        return true;
    }

    const std::string sid = shotIdOf(shot);
    errorOut = sid.empty()
        ? ("Shot camera at " + fieldPath + " must be an object, string, or null")
        : ("Shot " + sid + " camera at " + fieldPath + " must be an object, string, or null");
    diagnostics.push_back({fieldPath, "invalid_camera_type", errorOut});
    return false;
}

bool normalizeStoryboardInnerInPlace(
    Ordered& innerDoc,
    std::string_view pathPrefix,
    bool& migrated,
    std::vector<NormalizationDiagnostic>& diagnostics,
    std::string& errorOut) {
    if (!innerDoc.is_object()) {
        return true;
    }
    const auto normalizeShotArray = [&](Ordered& container, std::string_view arrayPath) -> bool {
        const auto shotsIt = container.find("shots");
        if (shotsIt == container.end() || !shotsIt->is_array()) {
            return true;
        }
        for (std::size_t i = 0; i < shotsIt->size(); ++i) {
            const std::string itemPath = std::string(arrayPath) + "[" + std::to_string(i) + "]";
            if (!normalizeShotCameraInPlace((*shotsIt)[i], itemPath, migrated, diagnostics, errorOut)) {
                return false;
            }
        }
        return true;
    };

    const std::string shotsPath = pathPrefix.empty()
        ? std::string("shots")
        : (std::string(pathPrefix) + ".shots");
    if (!normalizeShotArray(innerDoc, shotsPath)) {
        return false;
    }

    const auto spIt = innerDoc.find("screenplay");
    if (spIt != innerDoc.end() && spIt->is_object()) {
        const std::string spShotsPath = pathPrefix.empty()
            ? std::string("screenplay.shots")
            : (std::string(pathPrefix) + ".screenplay.shots");
        if (!normalizeShotArray(*spIt, spShotsPath)) {
            return false;
        }
    }

    return true;
}

NormalizationResult normalizeStoryboardDocument(const Ordered& input, bool wrapped) {
    NormalizationResult out;
    out.document = input;
    if (!out.document.is_object()) {
        out.ok = false;
        out.errorMessage = "Storyboard document must be a JSON object";
        out.diagnostics.push_back({"", "invalid_document", out.errorMessage});
        return out;
    }

    if (wrapped) {
        const auto docIt = out.document.find("document");
        if (docIt == out.document.end() || !docIt->is_object()) {
            out.ok = false;
            out.errorMessage = "Wrapped storyboard resource requires a document object";
            out.diagnostics.push_back({"document", "invalid_document", out.errorMessage});
            return out;
        }
        out.ok = normalizeStoryboardInnerInPlace(*docIt, "document", out.migrated, out.diagnostics, out.errorMessage);
        return out;
    }

    out.ok = normalizeStoryboardInnerInPlace(out.document, "", out.migrated, out.diagnostics, out.errorMessage);
    return out;
}

} // namespace nodetool::document_cores::storyboard

#include "storyboard/storyboard_normalize.h"

#include <cstddef>
#include <cstdint>
#include <string>
#include <utility>

namespace nodetool::document_cores::storyboard {
namespace {

using savejson::Ordered;

constexpr std::size_t kMaxCameraPresetIds = 3U;

bool isJsWhitespaceCodePoint(std::uint32_t cp) noexcept {
    // ECMA-262 WhiteSpace + LineTerminator
    if (cp <= 0x20U) {
        return cp == 0x09U || cp == 0x0AU || cp == 0x0BU || cp == 0x0CU || cp == 0x0DU || cp == 0x20U;
    }
    return cp == 0xA0U || cp == 0x1680U || (cp >= 0x2000U && cp <= 0x200AU) || cp == 0x2028U ||
           cp == 0x2029U || cp == 0x202FU || cp == 0x205FU || cp == 0x3000U || cp == 0xFEFFU;
}

bool decodeUtf8At(std::string_view s, std::size_t pos, std::uint32_t& cp, std::size_t& len) noexcept {
    const auto b0 = static_cast<unsigned char>(s[pos]);
    if (b0 < 0x80U) {
        cp = b0;
        len = 1U;
        return true;
    }
    if (b0 >= 0xC2U && b0 <= 0xDFU && pos + 1U < s.size()) {
        const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
        if ((b1 & 0xC0U) == 0x80U) {
            cp = (static_cast<std::uint32_t>(b0 & 0x1FU) << 6U) |
                 static_cast<std::uint32_t>(b1 & 0x3FU);
            len = 2U;
            return true;
        }
    } else if (b0 >= 0xE0U && b0 <= 0xEFU && pos + 2U < s.size()) {
        const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
        const auto b2 = static_cast<unsigned char>(s[pos + 2U]);
        if ((b1 & 0xC0U) == 0x80U && (b2 & 0xC0U) == 0x80U) {
            cp = (static_cast<std::uint32_t>(b0 & 0x0FU) << 12U) |
                 (static_cast<std::uint32_t>(b1 & 0x3FU) << 6U) |
                 static_cast<std::uint32_t>(b2 & 0x3FU);
            len = 3U;
            return true;
        }
    } else if (b0 >= 0xF0U && b0 <= 0xF4U && pos + 3U < s.size()) {
        const auto b1 = static_cast<unsigned char>(s[pos + 1U]);
        const auto b2 = static_cast<unsigned char>(s[pos + 2U]);
        const auto b3 = static_cast<unsigned char>(s[pos + 3U]);
        if ((b1 & 0xC0U) == 0x80U && (b2 & 0xC0U) == 0x80U && (b3 & 0xC0U) == 0x80U) {
            cp = (static_cast<std::uint32_t>(b0 & 0x07U) << 18U) |
                 (static_cast<std::uint32_t>(b1 & 0x3FU) << 12U) |
                 (static_cast<std::uint32_t>(b2 & 0x3FU) << 6U) |
                 static_cast<std::uint32_t>(b3 & 0x3FU);
            len = 4U;
            return true;
        }
    }
    cp = b0;
    len = 1U;
    return false;
}

std::string shotIdOf(const Ordered& shot) {
    const auto it = shot.find("id");
    if (it != shot.end() && it->is_string()) {
        return it->get<std::string>();
    }
    return {};
}

std::string formatCameraError(
    std::string_view shotId,
    std::string_view path,
    std::string_view requirement) {
    if (shotId.empty()) {
        return "Shot camera field at " + std::string(path) + " " + std::string(requirement);
    }
    return "Shot " + std::string(shotId) + " camera field at " + std::string(path) + " " +
           std::string(requirement);
}

} // namespace

std::string trimJsWhitespace(std::string_view s) {
    std::size_t start = 0;
    while (start < s.size()) {
        std::uint32_t cp = 0;
        std::size_t len = 0;
        if (!decodeUtf8At(s, start, cp, len) || !isJsWhitespaceCodePoint(cp)) {
            break;
        }
        start += len;
    }
    std::size_t pos = start;
    std::size_t lastNonWsEnd = start;
    while (pos < s.size()) {
        std::uint32_t cp = 0;
        std::size_t len = 0;
        const bool decoded = decodeUtf8At(s, pos, cp, len);
        pos += len;
        if (!decoded || !isJsWhitespaceCodePoint(cp)) {
            lastNonWsEnd = pos;
        }
    }
    return std::string(s.substr(start, lastNonWsEnd - start));
}

bool validateShotCameraObject(
    const Ordered& camera,
    std::string_view shotId,
    std::string_view fieldPath,
    std::vector<NormalizationDiagnostic>& diagnostics,
    std::string& errorOut) {
    if (!camera.is_object()) {
        errorOut = formatCameraError(shotId, fieldPath, "must be an object");
        diagnostics.push_back({std::string(fieldPath), "invalid_camera_type", errorOut});
        return false;
    }
    for (const char* key : {"framing", "lens", "angle", "movement", "equipment"}) {
        const auto it = camera.find(key);
        if (it != camera.end() && !it->is_string()) {
            const std::string subPath = std::string(fieldPath) + "." + key;
            errorOut = formatCameraError(shotId, subPath, "must be a string");
            diagnostics.push_back({subPath, "invalid_camera_field", errorOut});
            return false;
        }
    }
    const auto presetsIt = camera.find("preset_ids");
    if (presetsIt != camera.end()) {
        const std::string presetsPath = std::string(fieldPath) + ".preset_ids";
        if (!presetsIt->is_array()) {
            errorOut = formatCameraError(shotId, presetsPath, "must be an array of strings");
            diagnostics.push_back({presetsPath, "invalid_camera_field", errorOut});
            return false;
        }
        if (presetsIt->size() > kMaxCameraPresetIds) {
            errorOut = formatCameraError(shotId, presetsPath, "must contain at most 3 preset ids");
            diagnostics.push_back({presetsPath, "invalid_camera_field", errorOut});
            return false;
        }
        for (std::size_t i = 0; i < presetsIt->size(); ++i) {
            if (!(*presetsIt)[i].is_string()) {
                const std::string elemPath = presetsPath + "[" + std::to_string(i) + "]";
                errorOut = formatCameraError(shotId, elemPath, "must be a string");
                diagnostics.push_back({elemPath, "invalid_camera_field", errorOut});
                return false;
            }
        }
    }
    return true;
}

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
    if (it == shot.end() || it->is_null()) {
        return true;
    }

    const std::string fieldPath = pathPrefix.empty()
        ? std::string("camera")
        : (std::string(pathPrefix) + ".camera");
    const std::string sid = shotIdOf(shot);

    if (it->is_object()) {
        return validateShotCameraObject(*it, sid, fieldPath, diagnostics, errorOut);
    }

    if (it->is_string()) {
        const std::string trimmed = trimJsWhitespace(it->get_ref<const std::string&>());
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

#include "core/DocumentEmbeds.h"

#include <QByteArray>
#include <QHash>
#include <QStringList>
#include <algorithm>
#include <utility>

namespace nt::document_editor {

namespace {

constexpr char16_t kDefaultMimeType[] = u"application/octet-stream";

bool isJsSpace(QChar c) noexcept {
    const ushort u = c.unicode();
    if (u == 0x20 || (u >= 0x09 && u <= 0x0D) || u == 0xA0 || u == 0xFEFF) {
        return true;
    }
    return u >= 0x1680 && c.isSpace();
}

QString jsTrim(const QString& text) {
    qsizetype start = 0;
    qsizetype end = text.size();
    while (start < end && isJsSpace(text.at(start))) {
        ++start;
    }
    while (end > start && isJsSpace(text.at(end - 1))) {
        --end;
    }
    return text.mid(start, end - start);
}

std::optional<ResourceUriSubTarget> parseFragment(const QString& fragment) {
    const qsizetype separator = fragment.indexOf(QLatin1Char('='));
    if (separator <= 0) {
        return std::nullopt;
    }
    const QString key = fragment.left(separator);
    const QString value = fragment.mid(separator + 1);
    if (value.isEmpty() || value.contains(QLatin1Char('='))) {
        return std::nullopt;
    }
    return ResourceUriSubTarget{key, value};
}

std::optional<ResourceUri> buildResourceRef(
    ResourceKind kind,
    const QString& id,
    const std::optional<QString>& fragment) {
    if (id.isEmpty() || id.contains(QLatin1Char('/'))) {
        return std::nullopt;
    }
    if (!fragment.has_value()) {
        return ResourceUri{kind, id, std::nullopt};
    }
    const auto subTarget = parseFragment(*fragment);
    if (!subTarget.has_value()) {
        return std::nullopt;
    }
    return ResourceUri{kind, id, subTarget};
}

const QHash<QString, QString>& mimeTypesByExtension() {
    static const QHash<QString, QString> kTable = {
        {QStringLiteral(".png"), QStringLiteral("image/png")},
        {QStringLiteral(".jpg"), QStringLiteral("image/jpeg")},
        {QStringLiteral(".jpeg"), QStringLiteral("image/jpeg")},
        {QStringLiteral(".gif"), QStringLiteral("image/gif")},
        {QStringLiteral(".webp"), QStringLiteral("image/webp")},
        {QStringLiteral(".bmp"), QStringLiteral("image/bmp")},
        {QStringLiteral(".tif"), QStringLiteral("image/tiff")},
        {QStringLiteral(".tiff"), QStringLiteral("image/tiff")},
        {QStringLiteral(".svg"), QStringLiteral("image/svg+xml")},
        {QStringLiteral(".mp3"), QStringLiteral("audio/mpeg")},
        {QStringLiteral(".wav"), QStringLiteral("audio/wav")},
        {QStringLiteral(".ogg"), QStringLiteral("audio/ogg")},
        {QStringLiteral(".aac"), QStringLiteral("audio/aac")},
        {QStringLiteral(".m4a"), QStringLiteral("audio/mp4")},
        {QStringLiteral(".flac"), QStringLiteral("audio/flac")},
        {QStringLiteral(".mp4"), QStringLiteral("video/mp4")},
        {QStringLiteral(".m4v"), QStringLiteral("video/mp4")},
        {QStringLiteral(".webm"), QStringLiteral("video/webm")},
        {QStringLiteral(".mov"), QStringLiteral("video/quicktime")},
        {QStringLiteral(".avi"), QStringLiteral("video/x-msvideo")},
        {QStringLiteral(".mkv"), QStringLiteral("video/x-matroska")},
        {QStringLiteral(".mpg"), QStringLiteral("video/mpeg")},
        {QStringLiteral(".mpeg"), QStringLiteral("video/mpeg")},
        {QStringLiteral(".glb"), QStringLiteral("model/gltf-binary")},
        {QStringLiteral(".gltf"), QStringLiteral("model/gltf+json")},
        {QStringLiteral(".pdf"), QStringLiteral("application/pdf")},
        {QStringLiteral(".zip"), QStringLiteral("application/zip")},
        {QStringLiteral(".json"), QStringLiteral("application/json")},
        {QStringLiteral(".xml"), QStringLiteral("application/xml")},
        {QStringLiteral(".js"), QStringLiteral("application/javascript")},
        {QStringLiteral(".txt"), QStringLiteral("text/plain")},
        {QStringLiteral(".csv"), QStringLiteral("text/csv")},
        {QStringLiteral(".md"), QStringLiteral("text/markdown")},
        {QStringLiteral(".html"), QStringLiteral("text/html")},
        {QStringLiteral(".htm"), QStringLiteral("text/html")},
        {QStringLiteral(".css"), QStringLiteral("text/css")},
        {QStringLiteral(".py"), QStringLiteral("text/x-python")},
        {QStringLiteral(".ts"), QStringLiteral("text/typescript")},
    };
    return kTable;
}

bool isAbsoluteSrc(QStringView src) noexcept {
    if (src.startsWith(u"//")) {
        return true;
    }
    if (src.isEmpty()) {
        return false;
    }
    const ushort first = src.at(0).unicode();
    if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z'))) {
        return false;
    }
    for (qsizetype i = 1; i < src.size(); ++i) {
        const ushort u = src.at(i).unicode();
        if (u == ':') {
            return true;
        }
        const bool schemeChar = (u >= 'a' && u <= 'z')
            || (u >= 'A' && u <= 'Z')
            || (u >= '0' && u <= '9')
            || u == '+' || u == '.' || u == '-';
        if (!schemeChar) {
            return false;
        }
    }
    return false;
}

int hexValue(QChar c) noexcept {
    const ushort u = c.unicode();
    if (u >= '0' && u <= '9') return u - '0';
    if (u >= 'a' && u <= 'f') return 10 + (u - 'a');
    if (u >= 'A' && u <= 'F') return 10 + (u - 'A');
    return -1;
}

bool isDecodeUriReservedByte(uint8_t b) noexcept {
    switch (b) {
    case ';':
    case ',':
    case '/':
    case '?':
    case ':':
    case '@':
    case '&':
    case '=':
    case '+':
    case '$':
    case '#':
        return true;
    default:
        return false;
    }
}

// Implements ECMAScript decodeURI: decodes valid UTF-8 %XX sequences except
// URI reserved characters. Returns std::nullopt on malformed escapes/UTF-8.
std::optional<QString> jsDecodeUriStrict(const QString& input) {
    QString out;
    out.reserve(input.size());
    const qsizetype len = input.size();
    qsizetype i = 0;
    while (i < len) {
        const QChar ch = input.at(i);
        if (ch != QLatin1Char('%')) {
            out.append(ch);
            ++i;
            continue;
        }
        const qsizetype start = i;
        if (i + 2 >= len) {
            return std::nullopt;
        }
        const int hi = hexValue(input.at(i + 1));
        const int lo = hexValue(input.at(i + 2));
        if (hi < 0 || lo < 0) {
            return std::nullopt;
        }
        const uint8_t b0 = static_cast<uint8_t>(
            (static_cast<uint32_t>(hi) << 4u) | static_cast<uint32_t>(lo));
        i += 3;
        if ((b0 & 0x80u) == 0) {
            if (isDecodeUriReservedByte(b0)) {
                out.append(input.mid(start, 3));
            } else {
                out.append(QChar(b0));
            }
            continue;
        }
        // Multi-byte UTF-8 sequence.
        int n = 0;
        uint32_t cp = 0;
        uint32_t minCp = 0;
        if ((b0 & 0xE0u) == 0xC0u) {
            n = 2;
            cp = b0 & 0x1Fu;
            minCp = 0x80u;
        } else if ((b0 & 0xF0u) == 0xE0u) {
            n = 3;
            cp = b0 & 0x0Fu;
            minCp = 0x800u;
        } else if ((b0 & 0xF8u) == 0xF0u) {
            n = 4;
            cp = b0 & 0x07u;
            minCp = 0x10000u;
        } else {
            return std::nullopt;
        }
        for (int k = 1; k < n; ++k) {
            if (i + 2 >= len || input.at(i) != QLatin1Char('%')) {
                return std::nullopt;
            }
            const int chi = hexValue(input.at(i + 1));
            const int clo = hexValue(input.at(i + 2));
            if (chi < 0 || clo < 0) {
                return std::nullopt;
            }
            const uint8_t bk = static_cast<uint8_t>(
                (static_cast<uint32_t>(chi) << 4u) | static_cast<uint32_t>(clo));
            if ((bk & 0xC0u) != 0x80u) {
                return std::nullopt;
            }
            cp = (cp << 6u) | (static_cast<uint32_t>(bk) & 0x3Fu);
            i += 3;
        }
        if (cp < minCp || cp > 0x10FFFFu || (cp >= 0xD800u && cp <= 0xDFFFu)) {
            return std::nullopt;
        }
        if (cp <= 0xFFFFu) {
            out.append(QChar(static_cast<ushort>(cp)));
        } else {
            const uint32_t v = cp - 0x10000u;
            out.append(QChar(static_cast<ushort>(0xD800u + (v >> 10u))));
            out.append(QChar(static_cast<ushort>(0xDC00u + (v & 0x3FFu))));
        }
    }
    return out;
}

bool isEncodeLinkUnescapedByte(uint8_t b) noexcept {
    // ECMAScript encodeURI unescaped set minus '(' and ')' (which encodeLinkPath escapes).
    if ((b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9')) {
        return true;
    }
    switch (b) {
    case ';':
    case ',':
    case '/':
    case '?':
    case ':':
    case '@':
    case '&':
    case '=':
    case '+':
    case '$':
    case '-':
    case '_':
    case '.':
    case '!':
    case '~':
    case '*':
    case '\'':
    case '#':
        return true;
    default:
        return false;
    }
}

QString encodeLinkPath(const QString& path) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    const QByteArray utf8 = path.toUtf8();
    QString out;
    out.reserve(utf8.size());
    for (const char rawByte : utf8) {
        const uint8_t b = static_cast<uint8_t>(rawByte);
        if (isEncodeLinkUnescapedByte(b)) {
            out.append(QChar(b));
        } else {
            out.append(QLatin1Char('%'));
            out.append(QLatin1Char(kHex[(static_cast<uint32_t>(b) >> 4u) & 0x0Fu]));
            out.append(QLatin1Char(kHex[b & 0x0Fu]));
        }
    }
    return out;
}

QString parentDirectory(const QString& path) {
    const qsizetype slash = path.lastIndexOf(QLatin1Char('/'));
    return slash >= 0 ? path.left(slash) : QString();
}

}  // namespace

QString resourceKindToString(ResourceKind kind) {
    switch (kind) {
    case ResourceKind::Asset:
        return QStringLiteral("asset");
    case ResourceKind::Workflow:
        return QStringLiteral("workflow");
    case ResourceKind::Timeline:
        return QStringLiteral("timeline");
    case ResourceKind::Storyboard:
        return QStringLiteral("storyboard");
    case ResourceKind::Sketch:
        return QStringLiteral("sketch");
    case ResourceKind::Script:
        return QStringLiteral("script");
    case ResourceKind::App:
        return QStringLiteral("app");
    case ResourceKind::Game:
        return QStringLiteral("game");
    case ResourceKind::JsScript:
        return QStringLiteral("jsscript");
    case ResourceKind::Model3D:
        return QStringLiteral("model3d");
    case ResourceKind::Collection:
        return QStringLiteral("collection");
    case ResourceKind::Thread:
        return QStringLiteral("thread");
    }
    return QStringLiteral("asset");
}

std::optional<ResourceKind> resourceKindFromString(const QString& value) {
    if (value == u"asset") return ResourceKind::Asset;
    if (value == u"workflow") return ResourceKind::Workflow;
    if (value == u"timeline") return ResourceKind::Timeline;
    if (value == u"storyboard") return ResourceKind::Storyboard;
    if (value == u"sketch") return ResourceKind::Sketch;
    if (value == u"script") return ResourceKind::Script;
    if (value == u"app") return ResourceKind::App;
    if (value == u"game") return ResourceKind::Game;
    if (value == u"jsscript") return ResourceKind::JsScript;
    if (value == u"model3d") return ResourceKind::Model3D;
    if (value == u"collection") return ResourceKind::Collection;
    if (value == u"thread") return ResourceKind::Thread;
    return std::nullopt;
}

std::optional<ResourceUri> parseResourceUri(const QString& uri) {
    const QString trimmed = jsTrim(uri);
    if (trimmed.isEmpty()) {
        return std::nullopt;
    }

    const qsizetype hashIndex = trimmed.indexOf(QLatin1Char('#'));
    const QString body = hashIndex < 0 ? trimmed : trimmed.left(hashIndex);
    const std::optional<QString> fragment =
        hashIndex < 0 ? std::nullopt : std::optional<QString>(trimmed.mid(hashIndex + 1));

    constexpr QStringView kLegacyScheme = u"nodetool://";
    if (body.startsWith(kLegacyScheme)) {
        const QString path = body.mid(kLegacyScheme.size());
        const qsizetype slashIndex = path.indexOf(QLatin1Char('/'));
        if (slashIndex <= 0) {
            return std::nullopt;
        }
        const auto kind = resourceKindFromString(path.left(slashIndex));
        if (!kind.has_value()) {
            return std::nullopt;
        }
        return buildResourceRef(*kind, path.mid(slashIndex + 1), fragment);
    }

    const qsizetype schemeIndex = body.indexOf(u"://");
    if (schemeIndex <= 0) {
        return std::nullopt;
    }
    const auto kind = resourceKindFromString(body.left(schemeIndex));
    if (!kind.has_value()) {
        return std::nullopt;
    }
    return buildResourceRef(*kind, body.mid(schemeIndex + 3), fragment);
}

QString formatResourceUri(const ResourceUri& ref) {
    const QString base = resourceKindToString(ref.kind) + QStringLiteral("://") + ref.id;
    if (!ref.subTarget.has_value()) {
        return base;
    }
    return base + QLatin1Char('#') + ref.subTarget->key + QLatin1Char('=') + ref.subTarget->value;
}

bool isResourceUri(const QString& uri) {
    return parseResourceUri(uri).has_value();
}

QString fileExtension(const QString& path) {
    const qsizetype sep = std::max(path.lastIndexOf(QLatin1Char('/')), path.lastIndexOf(QLatin1Char('\\')));
    const QString name = path.mid(sep + 1);
    const qsizetype dot = name.lastIndexOf(QLatin1Char('.'));
    return dot > 0 ? name.mid(dot).toLower() : QString();
}

QString mimeTypeForPath(const QString& path) {
    const QString ext = fileExtension(path);
    if (ext.isEmpty()) {
        return QString(kDefaultMimeType);
    }
    const auto& table = mimeTypesByExtension();
    const auto it = table.constFind(ext);
    return it != table.constEnd() ? it.value() : QString(kDefaultMimeType);
}

QString documentEmbedKindToString(DocumentEmbedKind kind) {
    switch (kind) {
    case DocumentEmbedKind::Image:
        return QStringLiteral("image");
    case DocumentEmbedKind::Video:
        return QStringLiteral("video");
    case DocumentEmbedKind::Audio:
        return QStringLiteral("audio");
    case DocumentEmbedKind::Model3D:
        return QStringLiteral("model3d");
    }
    return QStringLiteral("image");
}

std::optional<DocumentEmbedKind> documentEmbedKindFromString(const QString& value) {
    if (value == u"image") return DocumentEmbedKind::Image;
    if (value == u"video") return DocumentEmbedKind::Video;
    if (value == u"audio") return DocumentEmbedKind::Audio;
    if (value == u"model3d") return DocumentEmbedKind::Model3D;
    return std::nullopt;
}

DocumentResourceEmbed DocumentResourceEmbed::shot(QString storyboardId, QString shotId) {
    DocumentResourceEmbed result;
    result.kind = DocumentResourceEmbedKind::Shot;
    result.storyboardId = std::move(storyboardId);
    result.shotId = std::move(shotId);
    return result;
}

DocumentResourceEmbed DocumentResourceEmbed::timeline(QString timelineId) {
    DocumentResourceEmbed result;
    result.kind = DocumentResourceEmbedKind::Timeline;
    result.timelineId = std::move(timelineId);
    return result;
}

DocumentResourceEmbed DocumentResourceEmbed::script(QString scriptId) {
    DocumentResourceEmbed result;
    result.kind = DocumentResourceEmbedKind::Script;
    result.scriptId = std::move(scriptId);
    return result;
}

QString resourceEmbedSrc(const DocumentResourceEmbed& target) {
    switch (target.kind) {
    case DocumentResourceEmbedKind::Shot:
        return formatResourceUri(ResourceUri{
            ResourceKind::Storyboard,
            target.storyboardId,
            ResourceUriSubTarget{QStringLiteral("shot"), target.shotId},
        });
    case DocumentResourceEmbedKind::Timeline:
        return formatResourceUri(ResourceUri{
            ResourceKind::Timeline,
            target.timelineId,
            std::nullopt,
        });
    case DocumentResourceEmbedKind::Script:
        return formatResourceUri(ResourceUri{
            ResourceKind::Script,
            target.scriptId,
            std::nullopt,
        });
    }
    return {};
}

std::optional<DocumentResourceEmbed> parseResourceEmbedSrc(const QString& src) {
    const auto ref = parseResourceUri(jsTrim(src));
    if (!ref.has_value()) {
        return std::nullopt;
    }
    if (ref->kind == ResourceKind::Storyboard
        && ref->subTarget.has_value()
        && ref->subTarget->key == u"shot") {
        return DocumentResourceEmbed::shot(ref->id, ref->subTarget->value);
    }
    if (ref->kind == ResourceKind::Timeline && !ref->subTarget.has_value()) {
        return DocumentResourceEmbed::timeline(ref->id);
    }
    if (ref->kind == ResourceKind::Script && !ref->subTarget.has_value()) {
        return DocumentResourceEmbed::script(ref->id);
    }
    return std::nullopt;
}

std::optional<DocumentEmbedKind> embedKindFromContentType(const std::optional<QString>& contentType) {
    if (!contentType.has_value()) {
        return std::nullopt;
    }
    return embedKindFromContentType(*contentType);
}

std::optional<DocumentEmbedKind> embedKindFromContentType(const QString& contentType) {
    const qsizetype semi = contentType.indexOf(QLatin1Char(';'));
    const QString base = semi < 0 ? contentType : contentType.left(semi);
    const QString type = jsTrim(base.toLower());
    if (type.startsWith(u"image/")) return DocumentEmbedKind::Image;
    if (type.startsWith(u"video/")) return DocumentEmbedKind::Video;
    if (type.startsWith(u"audio/")) return DocumentEmbedKind::Audio;
    if (type.startsWith(u"model/")) return DocumentEmbedKind::Model3D;
    return std::nullopt;
}

std::optional<DocumentEmbedKind> embedKindFromSrc(const QString& src) {
    const QString trimmed = jsTrim(src);
    if (trimmed.startsWith(u"data:", Qt::CaseInsensitive)) {
        qsizetype end = 5;
        while (end < trimmed.size()
               && trimmed.at(end) != QLatin1Char(';')
               && trimmed.at(end) != QLatin1Char(',')) {
            ++end;
        }
        if (end > 5) {
            return embedKindFromContentType(trimmed.mid(5, end - 5));
        }
    }
    qsizetype cut = trimmed.size();
    const qsizetype q = trimmed.indexOf(QLatin1Char('?'));
    if (q >= 0 && q < cut) {
        cut = q;
    }
    const qsizetype h = trimmed.indexOf(QLatin1Char('#'));
    if (h >= 0 && h < cut) {
        cut = h;
    }
    return embedKindFromContentType(mimeTypeForPath(trimmed.left(cut)));
}

std::optional<QString> resolveDocumentPath(
    const std::optional<QString>& documentPath,
    const QString& src) {
    if (isAbsoluteSrc(src)) {
        return std::nullopt;
    }
    qsizetype cut = src.size();
    const qsizetype q = src.indexOf(QLatin1Char('?'));
    if (q >= 0 && q < cut) {
        cut = q;
    }
    const qsizetype h = src.indexOf(QLatin1Char('#'));
    if (h >= 0 && h < cut) {
        cut = h;
    }
    QString target = src.left(cut);
    if (const auto decoded = jsDecodeUriStrict(target); decoded.has_value()) {
        target = *decoded;
    }

    QStringList parts;
    if (!target.startsWith(QLatin1Char('/'))) {
        const QString doc = documentPath.value_or(QString());
        const QStringList docSegments = doc.split(QLatin1Char('/'));
        for (qsizetype i = 0; i + 1 < docSegments.size(); ++i) {
            if (!docSegments.at(i).isEmpty()) {
                parts.append(docSegments.at(i));
            }
        }
    }

    const QStringList targetSegments = target.split(QLatin1Char('/'));
    for (const QString& segment : targetSegments) {
        if (segment.isEmpty() || segment == u".") {
            continue;
        }
        if (segment == u"..") {
            if (parts.isEmpty()) {
                return std::nullopt;
            }
            parts.removeLast();
            continue;
        }
        parts.append(segment);
    }

    return parts.isEmpty() ? std::nullopt : std::optional<QString>(parts.join(QLatin1Char('/')));
}

QString relativeDocumentPath(
    const std::optional<QString>& documentPath,
    const QString& targetPath) {
    if (!documentPath.has_value()) {
        return encodeLinkPath(QStringLiteral("/") + targetPath);
    }
    const QStringList from = parentDirectory(*documentPath).split(QLatin1Char('/'), Qt::SkipEmptyParts);
    const QStringList to = targetPath.split(QLatin1Char('/'), Qt::SkipEmptyParts);
    qsizetype shared = 0;
    while (shared < from.size() && shared < to.size() - 1 && from.at(shared) == to.at(shared)) {
        ++shared;
    }
    QStringList segments;
    segments.reserve((from.size() - shared) + (to.size() - shared));
    for (qsizetype i = shared; i < from.size(); ++i) {
        segments.append(QStringLiteral(".."));
    }
    for (qsizetype i = shared; i < to.size(); ++i) {
        segments.append(to.at(i));
    }
    return encodeLinkPath(segments.join(QLatin1Char('/')));
}

QString captionFromName(const QString& name) {
    const QString base = name.mid(name.lastIndexOf(QLatin1Char('/')) + 1);
    const qsizetype dot = base.lastIndexOf(QLatin1Char('.'));
    return dot > 0 ? base.left(dot) : base;
}

bool isEmbedLocator(const QString& src) {
    return src.startsWith(u"asset://", Qt::CaseInsensitive)
        || src.startsWith(u"storyboard://", Qt::CaseInsensitive)
        || parseResourceEmbedSrc(src).has_value();
}

bool isEmbeddableFile(const QString& fileName, const QString& mimeType) {
    if (mimeType.startsWith(u"image/")
        || mimeType.startsWith(u"video/")
        || mimeType.startsWith(u"audio/")
        || mimeType.startsWith(u"model/")) {
        return true;
    }
    return fileName.endsWith(u".glb", Qt::CaseInsensitive)
        || fileName.endsWith(u".gltf", Qt::CaseInsensitive);
}

}  // namespace nt::document_editor

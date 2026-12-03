#pragma once
// Media and project-document embeds in Markdown documents: C++20 port of
// packages/protocol/src/resource-uri.ts, packages/protocol/src/document-embeds.ts,
// packages/protocol/src/mime-types.ts,
// documentEditorContext.ts, and
// documentEmbeds.ts.
//
// Thread affinity: thread-safe. All types are pure value types and all
// functions are pure with no mutable shared state.

#include <QString>
#include <optional>

namespace nt::document_editor {

// The folder, beside the document, that uploaded embeds are saved to.
inline constexpr char EMBED_UPLOAD_FOLDER[] = "assets";

enum class ResourceKind {
    Asset,
    Workflow,
    Timeline,
    Storyboard,
    Sketch,
    Script,
    App,
    Game,
    JsScript,
    Model3D,
    Collection,
    Thread,
};

QString resourceKindToString(ResourceKind kind);
std::optional<ResourceKind> resourceKindFromString(const QString& value);

// Kind-specific sub-target, e.g. { key: "shot", value: "s3" }.
// Thread affinity: thread-safe value type.
struct ResourceUriSubTarget {
    QString key;
    QString value;

    bool operator==(const ResourceUriSubTarget&) const = default;
};

// Parsed resource URI (<kind>://<id>[#<key>=<value>]).
// Thread affinity: thread-safe value type.
struct ResourceUri {
    ResourceKind kind = ResourceKind::Asset;
    QString id;
    std::optional<ResourceUriSubTarget> subTarget;

    bool operator==(const ResourceUri&) const = default;
};

std::optional<ResourceUri> parseResourceUri(const QString& uri);
QString formatResourceUri(const ResourceUri& ref);
bool isResourceUri(const QString& uri);

// Lowercase extension (including leading dot) of the path's last segment, or "".
QString fileExtension(const QString& path);

// Content type for a file path or name (falls back to "application/octet-stream").
QString mimeTypeForPath(const QString& path);

enum class DocumentEmbedKind {
    Image,
    Video,
    Audio,
    Model3D,
};

QString documentEmbedKindToString(DocumentEmbedKind kind);
std::optional<DocumentEmbedKind> documentEmbedKindFromString(const QString& value);

enum class DocumentResourceEmbedKind {
    Shot,
    Timeline,
    Script,
};

// A project document a Markdown document embeds by its resource URI.
// Thread affinity: thread-safe value type.
struct DocumentResourceEmbed {
    DocumentResourceEmbedKind kind = DocumentResourceEmbedKind::Shot;
    QString storyboardId;
    QString shotId;
    QString timelineId;
    QString scriptId;

    static DocumentResourceEmbed shot(QString storyboardId, QString shotId);
    static DocumentResourceEmbed timeline(QString timelineId);
    static DocumentResourceEmbed script(QString scriptId);

    bool operator==(const DocumentResourceEmbed&) const = default;
};

// The `src` that embeds a storyboard shot, a timeline or a script.
QString resourceEmbedSrc(const DocumentResourceEmbed& target);

// The document an embed's `src` names, or nullopt for media and other links.
std::optional<DocumentResourceEmbed> parseResourceEmbedSrc(const QString& src);

// The embed kind of a content type, or nullopt when it is not media.
std::optional<DocumentEmbedKind> embedKindFromContentType(const std::optional<QString>& contentType);
std::optional<DocumentEmbedKind> embedKindFromContentType(const QString& contentType);

// The embed kind a path or URL names by its extension or data: MIME type.
std::optional<DocumentEmbedKind> embedKindFromSrc(const QString& src);

// The project-relative path an image `src` names, or nullopt when `src` is a
// URL/locator or climbs out of the project folder.
std::optional<QString> resolveDocumentPath(
    const std::optional<QString>& documentPath,
    const QString& src);

// The link from the document at `documentPath` to the project file `targetPath`,
// relative to the document's directory (or from root with leading `/` when
// `documentPath` is nullopt). Spaces and parentheses are percent-encoded.
QString relativeDocumentPath(
    const std::optional<QString>& documentPath,
    const QString& targetPath);

// A file name without its extension, as a default caption.
QString captionFromName(const QString& name);

// Whether `src` is a locator an embed resolves itself rather than a URL to fetch.
bool isEmbedLocator(const QString& src);

// Whether a dropped or pasted file is media a document can show.
bool isEmbeddableFile(const QString& fileName, const QString& mimeType = {});

}  // namespace nt::document_editor

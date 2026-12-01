#include "RunOutputModel.h"
#include <QJsonArray>    // json-boundary: dynamic node output payload inspection
#include <QJsonDocument> // json-boundary: dynamic node output payload formatting
#include <QCryptographicHash>
#include <QDateTime>
#include <QBuffer>
#include <QColor>
#include <QImage>
#include <QPainter>
#include <QRegularExpression>
#include <QSet>
#include <QSvgRenderer>
#include <QTextDocument>
#include <QUrl>
#include <algorithm>
#include <cmath>
#include <optional>

namespace nodetool::node_editor {
namespace {
constexpr qsizetype MaxRuns = 20;
constexpr qsizetype MaxEntries = 500;
constexpr qsizetype MaxPcmStreams = 64;
static_assert(MaxEntries > MaxPcmStreams + 1);
constexpr qsizetype MaxText = 65536;
constexpr qsizetype MaxRunText = 4 * 1024 * 1024;
QString display(const QJsonValue &value) { // json-boundary: dynamic output value formatting
  if (value.isString()) {
    return value.toString();
  }
  const auto object = value.toObject();
  if (object["type"] == "chunk" && object["content_type"] == "audio") { return "Streaming PCM audio"; }
  const auto wrapped = QJsonDocument(QJsonArray{value}).toJson(QJsonDocument::Compact); // json-boundary: dynamic output value formatting
  return QString::fromUtf8(wrapped.mid(1, wrapped.size() - 2));
}
// TaskView.tsx: the title, its description, then each step as a checklist line.
QString taskMarkdown(const QJsonObject &task, const QString &heading) { // json-boundary: dynamic task output formatting
  QStringList lines{heading + ' ' + task["title"].toString()};
  if (!task["description"].toString().isEmpty()) { lines << QString{} << task["description"].toString(); }
  const auto steps = task["steps"].toArray();
  if (!steps.isEmpty()) {
    lines << QString{};
    for (const auto &value : steps) {
      const auto step = value.toObject();
      lines << QStringLiteral("- [%1] %2").arg(step["completed"].toBool() ? 'x' : ' ').arg(step["instructions"].toString());
    }
  }
  return lines.join('\n');
}
QString datetimeText(const QJsonValue &value) { // json-boundary: dynamic datetime output formatting
  const auto object = value.toObject();
  const QDateTime when(QDate(object["year"].toInt(), object["month"].toInt(), object["day"].toInt()),
                       QTime(object["hour"].toInt(), object["minute"].toInt(), object["second"].toInt()));
  return when.isValid() ? when.toString("yyyy-MM-dd HH:mm") : value.toString();
}
// ThreadMessageList.tsx: the role, then the message's text parts.
QString messageMarkdown(const QJsonObject &message) { // json-boundary: dynamic message output formatting
  QStringList parts;
  const auto content = message["content"];
  if (content.isString()) { parts << content.toString(); }
  for (const auto &value : content.toArray()) {
    const auto part = value.toObject();
    if (part["type"] == "text") { parts << part["text"].toString(); }
    else if (!part["type"].toString().isEmpty()) { parts << '[' + part["type"].toString() + ']'; }
  }
  for (const auto &value : message["tool_calls"].toArray()) {
    parts << QStringLiteral("Tool call: `%1`").arg(value.toObject()["name"].toString());
  }
  return QStringLiteral("**%1**\n\n%2").arg(message["role"].toString("message"), parts.join("\n\n"));
}
bool isTypedOutputTag(const QString &tag) {
  static const QSet<QString> tags{
      QStringLiteral("chunk"), QStringLiteral("svg_element"), QStringLiteral("svg"),
      QStringLiteral("thread_message"), QStringLiteral("message"), QStringLiteral("image"),
      QStringLiteral("audio"), QStringLiteral("video"), QStringLiteral("html"),
      QStringLiteral("sketch"), QStringLiteral("document"), QStringLiteral("dataframe"),
      QStringLiteral("image_comparison"), QStringLiteral("plotly_config"), QStringLiteral("model_3d"),
      QStringLiteral("timeline"), QStringLiteral("np_array"), QStringLiteral("task"),
      QStringLiteral("task_plan"), QStringLiteral("calendar_event"), QStringLiteral("email"),
      QStringLiteral("json"), QStringLiteral("text"), QStringLiteral("boolean"),
      QStringLiteral("datetime"), QStringLiteral("segmentation_result"),
      QStringLiteral("classification_result"), QStringLiteral("asset")};
  return tags.contains(tag);
}
bool isFlatRecordArray(const QJsonArray &array) { // json-boundary: dynamic dataframe record array inspection
  if (array.isEmpty()) { return false; }
  bool hasRecord = false;
  for (const auto &item : array) {
    if (item.isNull()) { continue; }
    if (!item.isObject()) { return false; }
    const auto row = item.toObject();
    const auto rowType = row.value(QStringLiteral("type"));
    if (rowType.isString() && isTypedOutputTag(rowType.toString())) { return false; }
    for (auto it = row.begin(); it != row.end(); ++it) {
      if (it.value().isObject() || it.value().isArray()) { return false; }
    }
    if (!row.isEmpty()) { hasRecord = true; }
  }
  return hasRecord;
}
bool isDataframeColumnHeader(const QJsonValue &column) { // json-boundary: dynamic dataframe column inspection
  return column.isString() || (column.isObject() && column.toObject().value(QStringLiteral("name")).isString());
}
bool isDataframeEnvelopeKey(const QString &key) {
  return key == QLatin1String("rows") || key == QLatin1String("columns") || key == QLatin1String("data")
      || key == QLatin1String("uri") || key == QLatin1String("asset_id") || key == QLatin1String("temp_id")
      || key == QLatin1String("metadata");
}
// Matches web OutputRenderer + DataframeRenderer + data-nodes shapes:
// tagged { type: "dataframe", ... }, untyped { rows }, { columns, data },
// { rows, columns, data }, declared output_type "dataframe", or flat row arrays.
bool isDataframeValue(const QJsonValue &value, const QString &outputType = {}) { // json-boundary: dynamic dataframe shape detection
  if (value.isArray()) {
    return outputType == QLatin1String("dataframe") || isFlatRecordArray(value.toArray());
  }
  if (!value.isObject()) { return false; }
  const auto object = value.toObject();
  const auto tag = object.value(QStringLiteral("type")).toString();
  if (tag == QLatin1String("dataframe")) { return true; }
  if (outputType == QLatin1String("dataframe") && tag.isEmpty()) { return true; }
  if (!tag.isEmpty() || object.isEmpty()) { return false; }
  for (auto it = object.begin(); it != object.end(); ++it) {
    if (!isDataframeEnvelopeKey(it.key())) { return false; }
  }
  if (object.value(QStringLiteral("columns")).isArray() && object.value(QStringLiteral("data")).isArray()) {
    const auto cols = object.value(QStringLiteral("columns")).toArray();
    if (std::all_of(cols.begin(), cols.end(), isDataframeColumnHeader)) { return true; }
  }
  if (object.value(QStringLiteral("rows")).isArray()) {
    const auto rows = object.value(QStringLiteral("rows")).toArray();
    const bool validRows = std::all_of(rows.begin(), rows.end(), [](const QJsonValue &row) {
      return row.isNull() || row.isObject();
    });
    if (validRows && (!rows.isEmpty() || object.value(QStringLiteral("columns")).isArray() || object.size() == 1)) {
      return true;
    }
  }
  return false;
}
void populateDataframeEntry(QVariantMap &entry, const QJsonValue &value) { // json-boundary: dynamic dataframe table extraction
  QVariantList columns;
  QVariantList rows;
  QJsonArray matrix;  // json-boundary: dynamic dataframe matrix rows
  QJsonArray records; // json-boundary: dynamic dataframe record rows
  if (value.isArray()) {
    records = value.toArray();
  } else {
    const auto object = value.toObject();
    for (const auto &column : object.value(QStringLiteral("columns")).toArray()) {
      auto name = column.isString() ? column.toString() : column.toObject().value(QStringLiteral("name")).toString();
      if (name.isEmpty()) { name = QStringLiteral("Column %1").arg(columns.size() + 1); }
      columns.append(name);
      if (columns.size() == 64) { break; }
    }
    records = object.value(QStringLiteral("rows")).toArray();
    const auto rawData = object.value(QStringLiteral("data")).toArray();
    if (!rawData.isEmpty()) {
      bool hasArrayRow = false;
      bool hasObjectRow = false;
      for (const auto &item : rawData) {
        if (item.isArray()) { hasArrayRow = true; break; }
        if (item.isObject()) { hasObjectRow = true; }
      }
      if (!hasArrayRow && hasObjectRow) {
        records = rawData;
      } else {
        matrix = rawData;
      }
    }
  }
  if (columns.isEmpty()) {
    if (!matrix.isEmpty()) {
      qsizetype width = 0;
      const auto limit = std::min<qsizetype>(matrix.size(), 1000);
      for (qsizetype row = 0; row < limit; ++row) {
        width = std::max<qsizetype>(width, matrix[row].toArray().size());
        if (width >= 64) { width = 64; break; }
      }
      for (qsizetype col = 0; col < width; ++col) {
        columns.append(QStringLiteral("Column %1").arg(col + 1));
      }
    } else {
      for (const auto &record : records) {
        if (!record.isObject()) { continue; }
        const auto fields = record.toObject();
        for (auto field = fields.begin(); field != fields.end(); ++field) {
          if (!columns.contains(field.key()) && columns.size() < 64) { columns.append(field.key()); }
        }
      }
    }
  }
  const auto count = matrix.isEmpty() ? records.size() : matrix.size();
  for (qsizetype row = 0; row < std::min<qsizetype>(count, 1000); ++row) {
    QVariantList cells;
    const auto matrixRow = matrix.isEmpty() ? QJsonArray{} : matrix[row].toArray(); // json-boundary: dynamic dataframe row inspection
    const auto record = matrix.isEmpty() ? records[row].toObject() : QJsonObject{}; // json-boundary: dynamic dataframe row inspection
    for (qsizetype col = 0; col < columns.size(); ++col) {
      const auto cell = matrix.isEmpty()
          ? record.value(columns[col].toString())
          : (col < matrixRow.size() ? matrixRow.at(col) : QJsonValue(QJsonValue::Null)); // json-boundary: dynamic dataframe cell inspection
      cells.append(cell.isNull() || cell.isUndefined() ? QString{} : display(cell).left(4096));
    }
    rows.append(QVariantMap{{"cells", cells}});
  }
  entry["tableColumns"] = columns;
  entry["tableRows"] = rows;
  entry["tableNotice"] = QStringLiteral("Read-only preview: %1 of %2 rows, up to 64 columns and 4096 characters per cell").arg(rows.size()).arg(count);
}
constexpr qsizetype MaxInlineBytes = qsizetype{4} * 1024 * 1024;
QString uriPathLower(const QString &uri) {
  if (uri.isEmpty() || uri.startsWith(QLatin1String("data:"), Qt::CaseInsensitive)) { return {}; }
  const QUrl parsed(uri);
  const QString path = parsed.isValid() && !parsed.path().isEmpty() ? parsed.path() : uri.section('?', 0, 0).section('#', 0, 0);
  return path.toLower();
}
QString uriBasename(const QString &uri) {
  if (uri.isEmpty() || uri.startsWith(QLatin1String("data:"), Qt::CaseInsensitive)) { return {}; }
  const QUrl parsed(uri);
  const QString path = parsed.isValid() && !parsed.path().isEmpty() ? parsed.path() : uri.section('?', 0, 0).section('#', 0, 0);
  const QString base = path.section('/', -1);
  return base == QLatin1String(".") || base == QLatin1String("..") ? QString{} : base;
}
std::optional<QByteArray> decodeInlineBytes(const QJsonValue &dataValue) { // json-boundary: dynamic inline byte payload decode
  if (dataValue.isArray()) {
    const auto arr = dataValue.toArray();
    if (arr.isEmpty() || arr.size() > MaxInlineBytes) { return std::nullopt; }
    QByteArray out;
    out.reserve(arr.size());
    for (const auto &item : arr) {
      if (!item.isDouble()) { return std::nullopt; }
      const double v = item.toDouble();
      if (v < 0.0 || v > 255.0 || std::floor(v) != v) { return std::nullopt; }
      out.append(static_cast<char>(static_cast<int>(v)));
    }
    return out;
  }
  if (dataValue.isObject()) {
    const auto obj = dataValue.toObject();
    if (obj.isEmpty() || obj.size() > MaxInlineBytes) { return std::nullopt; }
    QByteArray out(obj.size(), Qt::Uninitialized);
    for (qsizetype i = 0; i < obj.size(); ++i) {
      const auto item = obj.value(QString::number(i));
      if (!item.isDouble()) { return std::nullopt; }
      const double v = item.toDouble();
      if (v < 0.0 || v > 255.0 || std::floor(v) != v) { return std::nullopt; }
      out[i] = static_cast<char>(static_cast<int>(v));
    }
    return out;
  }
  return std::nullopt;
}
bool hasResolvableLocator(const QJsonObject &object) { // json-boundary: dynamic asset locator validation
  const QString uri = object.value(QStringLiteral("uri")).toString().trimmed();
  if (!uri.isEmpty() && !uri.startsWith(QLatin1String("memory://"), Qt::CaseInsensitive)) { return true; }
  if (!object.value(QStringLiteral("asset_id")).toString().trimmed().isEmpty()) { return true; }
  const auto data = object.value(QStringLiteral("data"));
  if (data.isString() && !data.toString().isEmpty()) { return true; }
  return decodeInlineBytes(data).has_value();
}
bool isModel3DAsset(const QJsonObject &object) { // json-boundary: dynamic model_3d type detection
  const QString tag = object.value(QStringLiteral("type")).toString();
  if (tag == QLatin1String("model_3d")) { return true; }
  if (tag != QLatin1String("asset")) { return false; }
  const QString mime = object.value(QStringLiteral("mime_type")).toString(object.value(QStringLiteral("content_type")).toString()).toLower();
  if (mime.startsWith(QLatin1String("model/"))) { return true; }
  for (const auto key : {"uri", "filename", "name"}) {
    const QString path = uriPathLower(object.value(QLatin1String(key)).toString());
    if (path.endsWith(QLatin1String(".glb")) || path.endsWith(QLatin1String(".gltf")) || path.endsWith(QLatin1String(".obj"))) {
      return true;
    }
  }
  return false;
}
void populateModel3DEntry(QVariantMap &entry, const QJsonObject &object) { // json-boundary: dynamic model_3d entry extraction
  QJsonObject locator; // json-boundary: dynamic model_3d locator
  for (const auto key : {"type", "mime_type", "content_type", "uri", "asset_id", "data"}) {
    if (object.contains(QLatin1String(key))) { locator.insert(QLatin1String(key), object.value(QLatin1String(key))); }
  }
  locator.insert(QStringLiteral("type"), QStringLiteral("model_3d"));
  QString filename = object.value(QStringLiteral("filename")).toString();
  if (filename.isEmpty()) { filename = object.value(QStringLiteral("name")).toString(); }
  if (filename.isEmpty()) { filename = uriBasename(object.value(QStringLiteral("uri")).toString()); }
  if (filename.isEmpty()) { filename = QStringLiteral("3D Model"); }
  QString format = object.value(QStringLiteral("format")).toString();
  if (format.isEmpty()) {
    const QString path = uriPathLower(filename.contains('.') ? filename : object.value(QStringLiteral("uri")).toString());
    if (path.endsWith(QLatin1String(".glb"))) { format = QStringLiteral("glb"); }
    else if (path.endsWith(QLatin1String(".gltf"))) { format = QStringLiteral("gltf"); }
    else if (path.endsWith(QLatin1String(".obj"))) { format = QStringLiteral("obj"); }
  }
  entry["model3d"] = QVariantMap{
      {"locator", locator.toVariantMap()},
      {"filename", filename},
      {"format", format}};
  entry["text"] = filename;
}
bool isDocumentAsset(const QJsonObject &object) { // json-boundary: dynamic document type detection
  const QString tag = object.value(QStringLiteral("type")).toString();
  if (tag == QLatin1String("document")) { return true; }
  if (tag != QLatin1String("asset")) { return false; }
  const QString mime = object.value(QStringLiteral("mime_type")).toString(object.value(QStringLiteral("content_type")).toString()).toLower();
  if (mime == QLatin1String("application/pdf") || mime.startsWith(QLatin1String("text/"))) { return true; }
  for (const auto key : {"uri", "filename", "name"}) {
    const QString path = uriPathLower(object.value(QLatin1String(key)).toString());
    if (path.endsWith(QLatin1String(".pdf")) || path.endsWith(QLatin1String(".md"))
        || path.endsWith(QLatin1String(".markdown")) || path.endsWith(QLatin1String(".txt"))) {
      return true;
    }
  }
  return false;
}
bool isBinaryBytes(const QByteArray &bytes) {
  if (bytes.startsWith("%PDF-") || bytes.startsWith("PK\x03\x04")) { return true; }
  const qsizetype sample = std::min<qsizetype>(bytes.size(), 512);
  for (qsizetype i = 0; i < sample; ++i) {
    if (bytes.at(i) == '\0') { return true; }
  }
  return false;
}
bool populateDocumentEntry(QVariantMap &entry, const QJsonObject &object) { // json-boundary: dynamic document entry extraction
  const QString uri = object.value(QStringLiteral("uri")).toString().trimmed();
  const QString assetId = object.value(QStringLiteral("asset_id")).toString().trimmed();
  const QString mime = object.value(QStringLiteral("mime_type")).toString(object.value(QStringLiteral("content_type")).toString()).toLower();
  const bool hasUri = !uri.isEmpty() && !uri.startsWith(QLatin1String("memory://"), Qt::CaseInsensitive);
  const bool hasAssetId = !assetId.isEmpty();
  bool hasInlineText = false;
  QString inlineText;
  bool isPdf = mime.contains(QLatin1String("pdf")) || uriPathLower(uri).endsWith(QLatin1String(".pdf"))
      || uriPathLower(object.value(QStringLiteral("filename")).toString()).endsWith(QLatin1String(".pdf"))
      || uriPathLower(object.value(QStringLiteral("name")).toString()).endsWith(QLatin1String(".pdf"));
  bool isBinary = false;
  if (object.value(QStringLiteral("text")).isString()) {
    hasInlineText = true;
    inlineText = object.value(QStringLiteral("text")).toString();
  } else if (object.contains(QStringLiteral("data")) && !object.value(QStringLiteral("data")).isNull()) {
    const auto dataVal = object.value(QStringLiteral("data"));
    if (dataVal.isString()) {
      const QString dataStr = dataVal.toString();
      if (dataStr.startsWith(QLatin1String("data:"), Qt::CaseInsensitive)) {
        const qsizetype comma = dataStr.indexOf(',');
        const QString header = comma > 0 ? dataStr.left(comma).toLower() : QString{};
        if (header.contains(QLatin1String("application/pdf"))) {
          isPdf = true;
        } else if (comma > 0 && (header.contains(QLatin1String("text/")) || header.contains(QLatin1String("application/json")) || header == QLatin1String("data:"))) {
          const QByteArray payload = dataStr.mid(comma + 1).toUtf8();
          const QByteArray decoded = header.contains(QLatin1String(";base64"))
              ? QByteArray::fromBase64(payload)
              : QByteArray::fromPercentEncoding(payload);
          if (decoded.startsWith("%PDF-")) { isPdf = true; }
          else if (isBinaryBytes(decoded)) { isBinary = true; }
          else { hasInlineText = true; inlineText = QString::fromUtf8(decoded); }
        } else {
          isBinary = true;
        }
      } else if (dataStr.startsWith(QLatin1String("JVBERi0"))) {
        isPdf = true;
      } else if (!dataStr.isEmpty()) {
        hasInlineText = true;
        inlineText = dataStr;
      }
    } else if (const auto bytes = decodeInlineBytes(dataVal)) {
      if (bytes->startsWith("%PDF-")) { isPdf = true; }
      else if (isBinaryBytes(*bytes)) { isBinary = true; }
      else { hasInlineText = true; inlineText = QString::fromUtf8(*bytes); }
    }
  }
  if (!hasInlineText && !isPdf && !isBinary && !hasUri && !hasAssetId) { return false; }
  QJsonObject locator; // json-boundary: dynamic document locator
  if (!hasInlineText) {
    for (const auto key : {"type", "mime_type", "content_type", "uri", "asset_id", "data"}) {
      if (object.contains(QLatin1String(key))) { locator.insert(QLatin1String(key), object.value(QLatin1String(key))); }
    }
    locator.insert(QStringLiteral("type"), QStringLiteral("document"));
  }
  QString title = object.value(QStringLiteral("name")).toString();
  if (title.isEmpty()) { title = object.value(QStringLiteral("filename")).toString(); }
  if (title.isEmpty()) { title = uriBasename(uri); }
  if (title.isEmpty()) { title = isPdf ? QStringLiteral("PDF Document") : QStringLiteral("Document"); }
  static const QRegularExpression httpPattern(QStringLiteral("^https?://"));
  const QString externalUrl = httpPattern.match(uri).hasMatch() ? uri : QString{};
  QString subtitle;
  if (!externalUrl.isEmpty()) { subtitle = externalUrl; }
  else if (!assetId.isEmpty()) { subtitle = QStringLiteral("Asset %1").arg(assetId.left(12)); }
  else if (!mime.isEmpty()) { subtitle = mime; }
  else { subtitle = QStringLiteral("Use Open or Save to inspect this document."); }
  entry["document"] = QVariantMap{
      {"title", title},
      {"hasInlineText", hasInlineText},
      {"inlineText", inlineText.left(MaxText)},
      {"isPdf", isPdf},
      {"isBinary", isBinary},
      {"externalUrl", externalUrl},
      {"subtitle", subtitle},
      {"locator", locator.toVariantMap()}};
  if (!externalUrl.isEmpty()) {
    // Preserve markdown link text for external document references.
    entry["text"] = QStringLiteral("[Open document](%1)").arg(externalUrl);
  } else if (hasInlineText) {
    entry["text"] = inlineText.left(MaxText);
  } else {
    entry["text"] = title;
  }
  return true;
}
std::optional<QJsonObject> unwrapSketchDocument(const QJsonValue &value, int depth = 0) { // json-boundary: dynamic sketch document unwrap
  if (depth > 4 || !value.isObject()) { return std::nullopt; }
  const auto obj = value.toObject();
  const auto canvas = obj.value(QStringLiteral("canvas")).toObject();
  if (obj.value(QStringLiteral("canvas")).isObject() && obj.value(QStringLiteral("layers")).isArray()
      && canvas.value(QStringLiteral("width")).toDouble() > 0.0
      && canvas.value(QStringLiteral("height")).toDouble() > 0.0) {
    return obj;
  }
  for (const auto key : {"document", "sketch", "data"}) {
    const auto nested = obj.value(QLatin1String(key));
    if (nested.isObject()) {
      if (auto found = unwrapSketchDocument(nested, depth + 1)) { return found; }
    }
  }
  return std::nullopt;
}
bool isSketchValue(const QJsonValue &value) { // json-boundary: dynamic sketch output detection
  if (!value.isObject()) { return false; }
  if (value.toObject().value(QStringLiteral("type")).toString() == QLatin1String("sketch")) { return true; }
  return unwrapSketchDocument(value).has_value();
}
QPainter::CompositionMode sketchBlendMode(const QString &mode) {
  if (mode == QLatin1String("multiply")) { return QPainter::CompositionMode_Multiply; }
  if (mode == QLatin1String("screen")) { return QPainter::CompositionMode_Screen; }
  if (mode == QLatin1String("overlay")) { return QPainter::CompositionMode_Overlay; }
  if (mode == QLatin1String("darken")) { return QPainter::CompositionMode_Darken; }
  if (mode == QLatin1String("lighten")) { return QPainter::CompositionMode_Lighten; }
  if (mode == QLatin1String("difference")) { return QPainter::CompositionMode_Difference; }
  if (mode == QLatin1String("exclusion")) { return QPainter::CompositionMode_Exclusion; }
  if (mode == QLatin1String("color-dodge")) { return QPainter::CompositionMode_ColorDodge; }
  if (mode == QLatin1String("color-burn")) { return QPainter::CompositionMode_ColorBurn; }
  if (mode == QLatin1String("hard-light")) { return QPainter::CompositionMode_HardLight; }
  if (mode == QLatin1String("soft-light")) { return QPainter::CompositionMode_SoftLight; }
  return QPainter::CompositionMode_SourceOver;
}
QImage decodeImageDataUrl(const QString &dataUrl) {
  if (!dataUrl.startsWith(QLatin1String("data:image/"), Qt::CaseInsensitive)) { return {}; }
  const qsizetype comma = dataUrl.indexOf(',');
  if (comma < 0) { return {}; }
  const QByteArray raw = QByteArray::fromBase64(dataUrl.mid(comma + 1).toLatin1());
  QImage img;
  img.loadFromData(raw);
  return img;
}
QString compositeSketchPreview(const QJsonObject &doc, int &visibleCount) { // json-boundary: dynamic sketch layer compositing
  const auto canvas = doc.value(QStringLiteral("canvas")).toObject();
  const double rawW = canvas.value(QStringLiteral("width")).toDouble();
  const double rawH = canvas.value(QStringLiteral("height")).toDouble();
  if (rawW <= 0.0 || rawH <= 0.0) { return {}; }
  const double scale = std::min({1.0, 1024.0 / rawW, 1024.0 / rawH});
  const int outW = std::max(1, static_cast<int>(std::lround(rawW * scale)));
  const int outH = std::max(1, static_cast<int>(std::lround(rawH * scale)));
  QImage surface(outW, outH, QImage::Format_ARGB32_Premultiplied);
  const QString bgText = canvas.value(QStringLiteral("backgroundColor")).toString();
  const QColor bg(bgText);
  surface.fill(bg.isValid() ? bg : Qt::transparent);
  const auto layers = doc.value(QStringLiteral("layers")).toArray();
  QHash<QString, QPair<bool, QString>> layerMeta;
  for (const auto &entry : layers) {
    const auto layer = entry.toObject();
    const QString id = layer.value(QStringLiteral("id")).toString();
    if (!id.isEmpty()) {
      layerMeta.insert(id, {layer.value(QStringLiteral("visible")).toBool(true),
                            layer.value(QStringLiteral("parentId")).toString()});
    }
  }
  auto effectivelyVisible = [&layerMeta](const QJsonObject &layer) { // json-boundary: dynamic sketch layer visibility
    if (!layer.value(QStringLiteral("visible")).toBool(true)) { return false; }
    QString parentId = layer.value(QStringLiteral("parentId")).toString();
    for (int hops = 0; hops < 32 && !parentId.isEmpty(); ++hops) {
      const auto it = layerMeta.constFind(parentId);
      if (it == layerMeta.constEnd()) { break; }
      if (!it->first) { return false; }
      parentId = it->second;
    }
    return true;
  };
  QPainter painter(&surface);
  painter.setRenderHint(QPainter::SmoothPixmapTransform, true);
  visibleCount = 0;
  for (const auto &entry : layers) {
    const auto layer = entry.toObject();
    if (!effectivelyVisible(layer)) { continue; }
    ++visibleCount;
    if (layer.value(QStringLiteral("type")).toString() == QLatin1String("group")) { continue; }
    const QString data = layer.value(QStringLiteral("data")).toString();
    if (data.isEmpty()) { continue; }
    QImage layerImage;
    QRectF targetRect(0.0, 0.0, rawW, rawH);
    if (data.startsWith(QLatin1String("ntlayer:"))) {
      const auto parsed = QJsonDocument::fromJson(QByteArray::fromBase64(data.mid(8).toLatin1())); // json-boundary: decode ntlayer metadata
      const auto payload = parsed.object();
      layerImage = decodeImageDataUrl(payload.value(QStringLiteral("image")).toString());
      const auto bounds = payload.value(QStringLiteral("bounds")).toObject();
      const double bw = bounds.value(QStringLiteral("width")).toDouble();
      const double bh = bounds.value(QStringLiteral("height")).toDouble();
      if (bw > 0.0 && bh > 0.0) {
        targetRect = QRectF(bounds.value(QStringLiteral("x")).toDouble(),
                            bounds.value(QStringLiteral("y")).toDouble(), bw, bh);
      }
    } else if (data.startsWith(QLatin1String("data:image/"), Qt::CaseInsensitive)) {
      layerImage = decodeImageDataUrl(data);
      const auto transform = layer.value(QStringLiteral("transform")).toObject();
      const double tx = transform.value(QStringLiteral("x")).toDouble();
      const double ty = transform.value(QStringLiteral("y")).toDouble();
      const double lw = layerImage.width() > 0 ? static_cast<double>(layerImage.width()) : rawW;
      const double lh = layerImage.height() > 0 ? static_cast<double>(layerImage.height()) : rawH;
      targetRect = QRectF(tx, ty, lw, lh);
    }
    if (layerImage.isNull()) { continue; }
    const double opacity = std::clamp(layer.value(QStringLiteral("opacity")).toDouble(1.0), 0.0, 1.0);
    painter.save();
    painter.setOpacity(opacity);
    painter.setCompositionMode(sketchBlendMode(layer.value(QStringLiteral("blendMode")).toString()));
    const QRectF scaled(targetRect.x() * scale, targetRect.y() * scale,
                        targetRect.width() * scale, targetRect.height() * scale);
    painter.drawImage(scaled, layerImage);
    painter.restore();
  }
  painter.end();
  QByteArray png;
  QBuffer buffer(&png);
  buffer.open(QIODevice::WriteOnly);
  surface.save(&buffer, "PNG");
  return QStringLiteral("data:image/png;base64,") + QString::fromLatin1(png.toBase64());
}
void populateSketchEntry(QVariantMap &entry, const QJsonObject &object) { // json-boundary: dynamic sketch entry extraction
  const QString id = object.value(QStringLiteral("sketch_id")).toString(
      object.value(QStringLiteral("id")).toString(object.value(QStringLiteral("asset_id")).toString()));
  QString name = object.value(QStringLiteral("name")).toString(object.value(QStringLiteral("title")).toString());
  if (name.isEmpty()) { name = QStringLiteral("Sketch"); }
  int width = 0;
  int height = 0;
  int layerCount = 0;
  int visibleLayerCount = 0;
  QString previewUri;
  QString meta;
  QString summary;
  if (const auto doc = unwrapSketchDocument(object)) {
    const auto canvas = doc->value(QStringLiteral("canvas")).toObject();
    width = static_cast<int>(std::lround(canvas.value(QStringLiteral("width")).toDouble()));
    height = static_cast<int>(std::lround(canvas.value(QStringLiteral("height")).toDouble()));
    layerCount = static_cast<int>(doc->value(QStringLiteral("layers")).toArray().size());
    previewUri = compositeSketchPreview(*doc, visibleLayerCount);
    meta = QStringLiteral("%1 %2 (%3 visible)")
        .arg(layerCount)
        .arg(layerCount == 1 ? QStringLiteral("layer") : QStringLiteral("layers"))
        .arg(visibleLayerCount);
  } else {
    const QString uri = object.value(QStringLiteral("uri")).toString();
    if (!id.isEmpty()) { summary = QStringLiteral("Sketch reference · %1").arg(id.left(12)); }
    else if (!uri.isEmpty()) { summary = uri; }
    else { summary = QStringLiteral("Sketch reference"); }
  }
  entry["sketch"] = QVariantMap{
      {"id", id},
      {"name", name},
      {"width", width},
      {"height", height},
      {"layerCount", layerCount},
      {"visibleLayerCount", visibleLayerCount},
      {"previewUri", previewUri},
      {"meta", meta},
      {"summary", summary}};
  entry["text"] = !meta.isEmpty() ? QStringLiteral("%1 (%2×%3, %4)").arg(name).arg(width).arg(height).arg(meta) : summary;
}
std::optional<QJsonObject> unwrapTimelineSequence(const QJsonValue &value, int depth = 0) { // json-boundary: dynamic timeline unwrap
  if (depth > 4 || !value.isObject()) { return std::nullopt; }
  const auto obj = value.toObject();
  if (obj.value(QStringLiteral("tracks")).isArray()
      && (obj.value(QStringLiteral("clips")).isArray()
          || obj.value(QStringLiteral("durationMs")).toDouble() > 0.0
          || obj.value(QStringLiteral("duration_ms")).toDouble() > 0.0
          || obj.value(QStringLiteral("fps")).toDouble() > 0.0)) {
    return obj;
  }
  for (const auto key : {"sequence", "document", "timeline", "data"}) {
    const auto nested = obj.value(QLatin1String(key));
    if (nested.isObject()) {
      if (auto found = unwrapTimelineSequence(nested, depth + 1)) { return found; }
    }
  }
  return std::nullopt;
}
bool isTimelineValue(const QJsonValue &value) { // json-boundary: dynamic timeline output detection
  if (!value.isObject()) { return false; }
  if (value.toObject().value(QStringLiteral("type")).toString() == QLatin1String("timeline")) { return true; }
  return unwrapTimelineSequence(value).has_value();
}
void populateTimelineEntry(QVariantMap &entry, const QJsonObject &object) { // json-boundary: dynamic timeline entry extraction
  const QString id = object.value(QStringLiteral("timeline_id")).toString(
      object.value(QStringLiteral("id")).toString(object.value(QStringLiteral("asset_id")).toString()));
  QString name = object.value(QStringLiteral("name")).toString(object.value(QStringLiteral("title")).toString());
  int width = 0;
  int height = 0;
  double fps = 0.0;
  double durationMs = 0.0;
  QVariantList tracksOut;
  QString meta;
  QString stats;
  QString summary;
  if (const auto seq = unwrapTimelineSequence(object)) {
    if (name.isEmpty()) { name = seq->value(QStringLiteral("name")).toString(seq->value(QStringLiteral("title")).toString()); }
    width = seq->value(QStringLiteral("width")).toInt();
    height = seq->value(QStringLiteral("height")).toInt();
    fps = seq->value(QStringLiteral("fps")).toDouble();
    durationMs = seq->value(QStringLiteral("durationMs")).toDouble(seq->value(QStringLiteral("duration_ms")).toDouble());
    const auto rawTracks = seq->value(QStringLiteral("tracks")).toArray();
    const auto rawClips = seq->value(QStringLiteral("clips")).toArray();
    QHash<QString, QVariantList> clipsByTrack;
    int totalClips = 0;
    for (const auto &clipVal : rawClips) {
      const auto clip = clipVal.toObject();
      const QString trackId = clip.value(QStringLiteral("trackId")).toString(clip.value(QStringLiteral("track_id")).toString());
      const double startMs = std::max(0.0, clip.value(QStringLiteral("startMs")).toDouble(clip.value(QStringLiteral("start_ms")).toDouble()));
      const double clipDur = std::max(0.0, clip.value(QStringLiteral("durationMs")).toDouble(clip.value(QStringLiteral("duration_ms")).toDouble()));
      durationMs = std::max(durationMs, startMs + clipDur);
      auto &bucket = clipsByTrack[trackId];
      if (bucket.size() < 128) {
        bucket.append(QVariantMap{
            {"startMs", startMs},
            {"durationMs", clipDur},
            {"label", clip.value(QStringLiteral("name")).toString(clip.value(QStringLiteral("label")).toString())}});
      }
      ++totalClips;
    }
    const qsizetype trackLimit = std::min<qsizetype>(rawTracks.size(), 32);
    for (qsizetype i = 0; i < trackLimit; ++i) {
      const auto track = rawTracks.at(i).toObject();
      const QString trackId = track.value(QStringLiteral("id")).toString(QString::number(i));
      const QString kind = track.value(QStringLiteral("kind")).toString(track.value(QStringLiteral("type")).toString(QStringLiteral("video"))).toLower();
      const QString trackName = track.value(QStringLiteral("name")).toString(kind);
      QVariantList clips = clipsByTrack.value(trackId);
      if (clips.isEmpty() && track.value(QStringLiteral("clips")).isArray()) {
        const auto nestedClips = track.value(QStringLiteral("clips")).toArray();
        const qsizetype clipLimit = std::min<qsizetype>(nestedClips.size(), 128);
        for (qsizetype c = 0; c < clipLimit; ++c) {
          const auto clip = nestedClips.at(c).toObject();
          const double startMs = std::max(0.0, clip.value(QStringLiteral("startMs")).toDouble(clip.value(QStringLiteral("start_ms")).toDouble()));
          const double clipDur = std::max(0.0, clip.value(QStringLiteral("durationMs")).toDouble(clip.value(QStringLiteral("duration_ms")).toDouble()));
          durationMs = std::max(durationMs, startMs + clipDur);
          clips.append(QVariantMap{{"startMs", startMs}, {"durationMs", clipDur},
                                   {"label", clip.value(QStringLiteral("name")).toString()}});
          ++totalClips;
        }
      }
      tracksOut.append(QVariantMap{{"id", trackId}, {"name", trackName}, {"kind", kind}, {"clips", clips}});
    }
    QStringList metaParts;
    if (width > 0 && height > 0) { metaParts << QStringLiteral("%1×%2").arg(width).arg(height); }
    if (fps > 0.0) { metaParts << QStringLiteral("%1 fps").arg(fps, 0, 'f', std::floor(fps) == fps ? 0 : 2); }
    if (durationMs > 0.0) { metaParts << QStringLiteral("%1s").arg(durationMs / 1000.0, 0, 'f', 1); }
    meta = metaParts.join(QStringLiteral(" · "));
    QStringList statParts;
    statParts << QStringLiteral("%1 %2").arg(rawTracks.size()).arg(rawTracks.size() == 1 ? QStringLiteral("track") : QStringLiteral("tracks"));
    statParts << QStringLiteral("%1 %2").arg(totalClips).arg(totalClips == 1 ? QStringLiteral("clip") : QStringLiteral("clips"));
    const qsizetype markerCount = seq->value(QStringLiteral("markers")).toArray().size();
    if (markerCount > 0) {
      statParts << QStringLiteral("%1 %2").arg(markerCount).arg(markerCount == 1 ? QStringLiteral("marker") : QStringLiteral("markers"));
    }
    stats = statParts.join(QStringLiteral(" · "));
  } else {
    const QString uri = object.value(QStringLiteral("uri")).toString();
    if (!id.isEmpty()) { summary = QStringLiteral("Timeline reference · %1").arg(id.left(12)); }
    else if (!uri.isEmpty()) { summary = uri; }
    else { summary = QStringLiteral("Timeline reference"); }
  }
  if (name.isEmpty()) { name = QStringLiteral("Timeline"); }
  entry["timeline"] = QVariantMap{
      {"id", id},
      {"name", name},
      {"width", width},
      {"height", height},
      {"fps", fps},
      {"durationMs", durationMs},
      {"tracks", tracksOut},
      {"meta", meta},
      {"stats", stats},
      {"summary", summary}};
  entry["text"] = !meta.isEmpty() ? QStringLiteral("%1 · %2").arg(name, meta) : (!summary.isEmpty() ? summary : name);
}
bool isClassificationArray(const QJsonValue &value) { // json-boundary: dynamic classification_result array detection
  if (!value.isArray()) { return false; }
  const auto array = value.toArray();
  if (array.isEmpty()) { return false; }
  return std::all_of(array.begin(), array.end(), [](const QJsonValue &item) {
    return item.isObject() && item.toObject().value(QStringLiteral("type")).toString() == QLatin1String("classification_result");
  });
}
void populateClassificationArrayEntry(QVariantMap &entry, const QJsonArray &array) { // json-boundary: dynamic classification_result table extraction
  const QVariantList columns{QStringLiteral("label"), QStringLiteral("score")};
  QVariantList rows;
  const qsizetype limit = std::min<qsizetype>(array.size(), 1000);
  for (qsizetype i = 0; i < limit; ++i) {
    const auto item = array.at(i).toObject();
    const auto label = item.value(QStringLiteral("label")).toString();
    const auto scoreVal = item.value(QStringLiteral("score"));
    const QString score = scoreVal.isDouble() ? QString::number(scoreVal.toDouble(), 'f', 4) : display(scoreVal);
    rows.append(QVariantMap{{"cells", QVariantList{label, score}}});
  }
  entry["tableColumns"] = columns;
  entry["tableRows"] = rows;
  entry["tableNotice"] = QStringLiteral("Read-only preview: %1 of %2 classifications").arg(rows.size()).arg(array.size());
}
QVariantMap renderTree(const QJsonValue &value, int &budget, int depth = 0) { // json-boundary: dynamic output tree inspection
  if (--budget < 0 || depth >= 8) { return {{"renderer", "text"}, {"text", "[Preview truncated]"}}; }
  const auto object = value.toObject();
  if (object["type"] == "chunk" && object["content_type"] == "audio") {
    return {{"renderer", "pcm"}, {"text", "Streaming PCM audio"}};
  }
  if (!isDataframeValue(value) && !isSketchValue(value) && !isTimelineValue(value) && !isClassificationArray(value)
      && (value.isArray() || (value.isObject() && object["type"].toString().isEmpty()))) {
    QVariantList fields, children;
    if (value.isArray()) {
      for (const auto &child : value.toArray()) {
        if (budget <= 0) { break; }
        children.append(renderTree(child, budget, depth + 1));
      }
      return {{"renderer", "sequence"}, {"children", children}};
    }
    for (auto it = object.begin(); it != object.end() && budget > 0; ++it) {
      fields.append(QVariantMap{{"name", it.key().left(1024)}, {"output", renderTree(it.value(), budget, depth + 1)}});
    }
    return {{"renderer", "object"}, {"fields", fields}, {"text", budget <= 0 ? "[Preview truncated]" : ""}};
  }
  RunOutputModel model;
  model.beginRun("preview");
  model.ingest("preview", {{"type", "output_update"}, {"job_id", "preview"}, {"node_id", "preview"}, {"value", value}});
  return model.entries().last().toMap();
}
// svg.tsx builds only drawing elements and drops attributes that can carry
// script or a navigation. The rendered PNG carries no live content at all.
const QSet<QString> &svgElements() {
  static const QSet<QString> names{
      "svg", "g", "defs", "symbol", "use", "title", "desc", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
      "text", "tspan", "textPath", "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "mask", "marker", "image",
      "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feConvolveMatrix", "feDiffuseLighting",
      "feDisplacementMap", "feDistantLight", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR",
      "feGaussianBlur", "feImage", "feMerge", "feMergeNode", "feMorphology", "feOffset", "fePointLight",
      "feSpecularLighting", "feSpotLight", "feTile", "feTurbulence"};
  return names;
}
bool safeSvgAttribute(const QString &name, const QString &value) {
  const auto key = name.toLower();
  if (key.startsWith("on") || key == "srcdoc") { return false; }
  if (key == "href" || key == "xlink:href" || key == "src") {
    // Only fragment references and inline images: never a file or the network.
    return value.startsWith('#') || value.startsWith("data:image/");
  }
  return true;
}
QString svgMarkup(const QJsonObject &element, int depth) { // json-boundary: dynamic svg_element output inspection
  if (depth > 32) { return {}; }
  const auto name = element["name"].toString(QStringLiteral("svg"));
  if (!svgElements().contains(name)) { return QStringLiteral("<g/>"); }
  QString markup = '<' + name;
  if (depth == 0 && name == "svg") { markup += QStringLiteral(" xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\""); }
  const auto attributes = element["attributes"].toObject();
  for (auto it = attributes.begin(); it != attributes.end(); ++it) {
    const auto value = it.value().isString() ? it.value().toString() : it.value().toVariant().toString();
    if (it.key() == "xmlns" || it.key().startsWith("xmlns:") || !safeSvgAttribute(it.key(), value)) { continue; }
    markup += ' ' + it.key().toHtmlEscaped() + "=\"" + value.toHtmlEscaped() + '"';
  }
  markup += '>';
  const auto content = element["content"].toString();
  if (!content.trimmed().startsWith('<')) { markup += content.toHtmlEscaped(); }
  for (const auto &child : element["children"].toArray()) { markup += svgMarkup(child.toObject(), depth + 1); }
  return markup + "</" + name + '>';
}
QJsonValue renderSvgMarkupToImageRef(const QString &markup) { // json-boundary: dynamic svg image preview
  QSvgRenderer renderer(markup.toUtf8());
  if (!renderer.isValid()) { return {}; }
  QSizeF size = renderer.defaultSize();
  if (size.isEmpty()) { size = renderer.viewBoxF().size(); }
  if (size.isEmpty()) { size = QSizeF(512, 512); }
  size.scale(std::min(size.width(), 1024.0), std::min(size.height(), 1024.0), Qt::KeepAspectRatio);
  QImage image(size.toSize().expandedTo(QSize(1, 1)), QImage::Format_ARGB32_Premultiplied);
  image.fill(Qt::transparent);
  QPainter painter(&image);
  renderer.render(&painter);
  painter.end();
  QByteArray png;
  QBuffer buffer(&png);
  buffer.open(QIODevice::WriteOnly);
  image.save(&buffer, "PNG");
  return QJsonObject{{"type", "image"}, {"content_type", "image/png"}, {"data", QString::fromLatin1(png.toBase64())}}; // json-boundary: dynamic image ref preview
}
QString sanitizeRawSvg(QString markup) {
  static const QRegularExpression scriptTag(QStringLiteral(R"(<script\b[^>]*>[\s\S]*?</script>)"), QRegularExpression::CaseInsensitiveOption);
  static const QRegularExpression foreignTag(QStringLiteral(R"(<foreignObject\b[^>]*>[\s\S]*?</foreignObject>)"), QRegularExpression::CaseInsensitiveOption);
  static const QRegularExpression eventAttr(QStringLiteral(R"(\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))"), QRegularExpression::CaseInsensitiveOption);
  static const QRegularExpression externalHref(QStringLiteral(R"(\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"(?!#|data:image/)[^"]*"|'(?!#|data:image/)[^']*'))"), QRegularExpression::CaseInsensitiveOption);
  markup.remove(scriptTag);
  markup.remove(foreignTag);
  markup.remove(eventAttr);
  markup.remove(externalHref);
  return markup;
}
// The PNG of an svg or svg_element output (one element or a list), or null when the
// value is not one or does not parse.
QJsonValue svgPreview(const QJsonValue &value) { // json-boundary: dynamic svg_element output preview
  if (value.isObject()) {
    const auto obj = value.toObject();
    if (obj.value(QStringLiteral("type")).toString() == QLatin1String("svg")) {
      const QString raw = obj.value(QStringLiteral("data")).toString(obj.value(QStringLiteral("content")).toString()).trimmed();
      if (raw.contains(QLatin1String("<svg"), Qt::CaseInsensitive)) {
        return renderSvgMarkupToImageRef(sanitizeRawSvg(raw));
      }
      return {};
    }
  }
  QJsonArray elements = value.isArray() ? value.toArray() : QJsonArray{value}; // json-boundary: dynamic svg_element output preview
  if (elements.isEmpty()) { return {}; }
  for (const auto &element : elements) {
    if (element.toObject()["type"] != "svg_element") { return {}; }
  }
  QString markup;
  const auto first = elements.first().toObject();
  if (elements.size() == 1 && first["name"].toString(QStringLiteral("svg")) == "svg") {
    markup = svgMarkup(first, 0);
  } else {
    markup = QStringLiteral("<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" width=\"512\" height=\"512\">");
    for (const auto &element : elements) { markup += svgMarkup(element.toObject(), 1); }
    markup += QStringLiteral("</svg>");
  }
  return renderSvgMarkupToImageRef(markup);
}
// The html output as Markdown. QTextDocument runs no script and loads nothing,
// and images are reduced to their alt text so the Markdown view loads nothing either.
QString htmlMarkdown(const QString &html) {
  QTextDocument document;
  document.setHtml(html);
  static const QRegularExpression image(QStringLiteral(R"(!\[([^\]]*)\]\([^)]*\))"));
  return document.toMarkdown().replace(image, QStringLiteral("\\1")).trimmed();
}
QString mediaKind(const QJsonObject &object) { // json-boundary: dynamic media output inspection
  auto kind = object["type"].toString();
  if (kind != "image" && kind != "video" && kind != "audio") { kind = object["mime_type"].toString(object["content_type"].toString()).section('/', 0, 0); }
  return kind == "image" || kind == "video" || kind == "audio" ? kind : QString{};
}
QString childPath(const QString &path, QString key) { return path + '/' + key.replace('~', "~0").replace('/', "~1"); }
void collectMedia(const QJsonValue &value, QVariantList &media, int &visited, // json-boundary: dynamic media output scan
                  qsizetype &mediaBytes, bool &truncated, int depth = 0, const QString &path = "$") {
  if (depth > 8 || visited >= 4096 || media.size() >= 256) { truncated = true; return; }
  ++visited;
  if (value.isArray()) {
    const auto values = value.toArray();
    for (qsizetype i = 0; i < values.size(); ++i) { if (visited >= 4096 || media.size() >= 256) { truncated = true; break; } collectMedia(values[i], media, visited, mediaBytes, truncated, depth + 1, childPath(path, QString::number(i))); }
  } else if (value.isObject()) {
    const auto object = value.toObject();
    const auto kind = mediaKind(object);
    if (!kind.isEmpty()) {
      QJsonObject locator; // json-boundary: dynamic media locator extract
      for (const auto &key : {"type", "mime_type", "content_type", "uri", "asset_id", "data"}) { if (object.contains(key)) { locator[key] = object[key]; } }
      const bool validUri = locator.value("uri").isString() && !locator.value("uri").toString().isEmpty();
      const bool validId = locator.value("asset_id").isString() && !locator.value("asset_id").toString().isEmpty();
      bool validData = locator.value("data").isString() && !locator.value("data").toString().isEmpty();
      if (locator.value("data").isArray() && !locator.value("data").toArray().isEmpty()) {
        validData = true;
        for (const auto &byte : locator.value("data").toArray()) {
          if (!byte.isDouble() || byte.toDouble() < 0 || byte.toDouble() > 255 || std::floor(byte.toDouble()) != byte.toDouble()) { validData = false; break; }
        }
      }
      const auto encoded = QJsonDocument(locator).toJson(QJsonDocument::Compact); // json-boundary: dynamic media byte accounting
      if (validUri || validId || validData) {
        if (mediaBytes + encoded.size() > 2 * 1024 * 1024) { truncated = true; return; }
        mediaBytes += encoded.size();
        media.append(QVariantMap{{"kind", kind}, {"locator", locator.toVariantMap()}, {"path", path},
          {"filename", object["filename"].toString(object["name"].toString())}});
        return;
      }
    }
    for (auto child = object.begin(); child != object.end(); ++child) {
      if (visited >= 4096 || media.size() >= 256) { truncated = true; break; }
      if (child.key() != "data") { collectMedia(child.value(), media, visited, mediaBytes, truncated, depth + 1, childPath(path, child.key())); }
    }
  }
}
void collectionParts(const QJsonValue &value, const QString &path, // json-boundary: dynamic output collection scan
    const QHash<QString, QVariantMap> &media, const QSet<QString> &parents,
    QVariantList &items, bool &truncated, int depth = 0) {
  if (depth > 8 || items.size() >= 256) { truncated = true; return; }
  if (media.contains(path)) { items.append(media.value(path)); return; }
  if (value.isArray()) {
    const auto array = value.toArray();
    for (qsizetype i = 0; i < array.size(); ++i) { if (items.size() >= 256) { truncated = true; break; } collectionParts(array[i], childPath(path, QString::number(i)), media, parents, items, truncated, depth + 1); }
    return;
  }
  if (value.isObject() && parents.contains(path)) {
    const auto object = value.toObject();
    for (auto child = object.begin(); child != object.end(); ++child) {
      if (items.size() >= 256) { truncated = true; break; }
      const auto next = childPath(path, child.key());
      if (parents.contains(next) || media.contains(next)) { collectionParts(child.value(), next, media, parents, items, truncated, depth + 1); }
      else {
        auto text = child.key() + ": " + display(child.value());
        if (text.size() > 4096) { text = text.left(4096) + " [Preview truncated]"; truncated = true; }
        items.append(QVariantMap{{"kind", "text"}, {"text", text}, {"itemKey", next}});
      }
    }
    return;
  }
  auto text = value.isObject() && !mediaKind(value.toObject()).isEmpty() ? QString("[Media preview omitted]") : display(value);
  if (text.size() > 4096) { text = text.left(4096) + " [Preview truncated]"; truncated = true; }
  items.append(QVariantMap{{"kind", "text"}, {"text", text}, {"itemKey", path}});
}
QVariantList collectionItems(const QJsonValue &value, QVariantList &media, bool &truncated) { // json-boundary: dynamic output collection scan
  QHash<QString, QVariantMap> paths;
  QHash<QByteArray, int> occurrences;
  QSet<QString> parents;
  for (auto &entry : media) {
    auto item = entry.toMap();
    const auto hash = QCryptographicHash::hash(QJsonDocument::fromVariant(item["locator"]).toJson(QJsonDocument::Compact), QCryptographicHash::Sha256).toHex(); // json-boundary: canonical locator hash
    item["itemKey"] = "media:" + QString::fromLatin1(hash) + ':' + QString::number(occurrences[hash]++);
    entry = item;
    auto path = item["path"].toString();
    paths.insert(path, item);
    while (path.contains('/')) { path = path.left(path.lastIndexOf('/')); parents.insert(path); }
  }
  QVariantList items;
  collectionParts(value, "$", paths, parents, items, truncated);
  return items;
}
QString collectionCaption(const QVariantList &items) {
  QStringList captions;
  for (const auto &part : items) { const auto item = part.toMap(); captions.append(item["kind"] == "text" ? item["text"].toString() : '[' + item["kind"].toString() + ']'); }
  return captions.join('\n');
}
void appendCollection(QVariantMap &entry, const QVariantMap &existing) {
  const auto incoming = entry.value("items").toList();
  auto items = existing.value("items").toList();
  items.append(incoming);
  QVariantList retained, media;
  QHash<QByteArray, int> occurrences;
  qsizetype mediaBytes = 0;
  for (const auto &value : items) {
    auto item = value.toMap();
    if (retained.size() >= 256) { entry["truncated"] = true; break; }
    const bool isMedia = item.value("kind") != "text";
    const auto encoded = isMedia ? QJsonDocument::fromVariant(item["locator"]).toJson(QJsonDocument::Compact) : item["text"].toString().toUtf8(); // json-boundary: canonical locator hash
    if (isMedia && mediaBytes + encoded.size() > 2 * 1024 * 1024) { entry["truncated"] = true; break; }
    const auto hash = QCryptographicHash::hash(encoded, QCryptographicHash::Sha256).toHex();
    item["itemKey"] = (isMedia ? "media:" : "text:") + QString::fromLatin1(hash) + ':' + QString::number(occurrences[hash]++);
    retained.append(item);
    if (isMedia) { mediaBytes += encoded.size(); media.append(item); }
  }
  entry["items"] = retained; entry["media"] = media;
  entry["text"] = collectionCaption(retained);
  if (entry["truncated"].toBool() || existing.value("truncated").toBool()) {
    entry["truncated"] = true;
    entry["previewNotice"] = "Additional output is omitted from this bounded display preview";
  }
}
qsizetype entrySize(const QVariant &value) {
  const auto entry = value.toMap();
  return entry["text"].toString().size()
      + entry.value("sketch").toMap().value("previewUri").toString().size()
      + QJsonDocument::fromVariant(entry["media"]).toJson(QJsonDocument::Compact).size(); // json-boundary: dynamic media byte accounting
}
bool terminal(const QString &status) {
  return status == "completed" || status == "finished" || status == "failed" || status == "cancelled";
}
}
RunOutputModel::RunOutputModel(QObject *parent, PcmQueue *queue)
  : QObject(parent), m_audioQueue(queue ? queue : PcmQueue::applicationQueue()), m_pcm(this, m_audioQueue), m_collections(this), m_richEntries(this) {}
RunOutputModel::~RunOutputModel() { resetAudio(); }
void RunOutputModel::setPcmSinkFactory(PcmStream::SinkFactory factory) {
  m_sinkFactory = std::move(factory);
  for (const auto &stream : m_streams) { if (stream) { stream->setSinkFactory(m_sinkFactory); } }
}
namespace {
QString streamKey(const QString &nodeId, const QString &outputName) {
  return nodeId + QChar(0) + outputName;
}
}
QObject *RunOutputModel::pcmFor(QString nodeId, QString outputName) const {
  return m_streams.value(streamKey(nodeId, outputName));
}
PcmStream *RunOutputModel::streamFor(const QString &nodeId, const QString &outputName) {
  const auto key = streamKey(nodeId, outputName);
  if (const auto existing = m_streams.value(key)) { return existing; }
  if (m_streams.size() >= MaxPcmStreams) { return nullptr; }
  auto *stream = m_streams.isEmpty() ? &m_pcm : new PcmStream(this, m_audioQueue);
  stream->reset(QString::number(m_audioGeneration) + ':' + m_selected + ':' + key, m_liveNodes.contains(nodeId));
  if (m_sinkFactory) { stream->setSinkFactory(m_sinkFactory); }
  m_streams.insert(key, stream);
  return stream;
}
void RunOutputModel::resetAudio() {
  QList<PcmStream *> streams{&m_pcm};
  for (const auto &stream : m_streams) { if (stream && stream != &m_pcm) { streams.append(stream); } }
  if (m_audioQueue) { m_audioQueue->stopStreams(streams); }
  m_richEntries.setGroups(m_selected, {});
  // native-rules #2: naked delete on a Qt child that also has a parent or scene owner
  for (auto *stream : streams) { if (stream != &m_pcm) { delete stream; } }
  m_streams.clear(); ++m_audioGeneration; m_pcm.reset();
  for (auto &run : m_runs) {
    for (auto &value : run.entries) {
      auto entry = value.toMap(); entry.remove("pcmController");
      auto children = entry["children"].toList();
      for (auto &child : children) { auto output = child.toMap(); output.remove("pcmController"); child = output; }
      if (entry.contains("children")) { entry["children"] = children; }
      if (entry["renderer"] == "pcm") { entry["text"] = "Streaming audio is no longer retained"; }
      value = entry;
    }
  }
}
void RunOutputModel::publish() {
  QVariantList groups, richGroups;
  for (const auto &value : entries()) {
    const auto entry = value.toMap();
    const auto richKey = entry["kind"].toString() + QChar(0) + entry["nodeId"].toString() + QChar(0)
        + entry["outputName"].toString() + QChar(0) + entry["rowKey"].toString();
    richGroups.append(QVariantMap{{"key", richKey}, {"entry", entry}});
    if (entry.value("items").toList().isEmpty()) { continue; }
    const auto key = entry["kind"].toString() + QChar(0) + entry["nodeId"].toString() + QChar(0)
        + entry["outputName"].toString();
    groups.append(QVariantMap{{"key", m_selected + QChar(0) + key}, {"items", entry["items"]},
      {"title", (entry["nodeName"].toString().isEmpty() ? entry["nodeId"].toString() : entry["nodeName"].toString()) + " · " + entry["outputName"].toString()}, {"notice", entry["previewNotice"].toString()}});
  }
  m_collections.setGroups(m_selected, groups);
  m_richEntries.setGroups(m_selected, richGroups);
  emit changed();
}
QVariantList RunOutputModel::runs() const {
  QVariantList result;
  for (const auto &run : m_runs) {
    result.append(QVariantMap{{"jobId", run.id}, {"status", run.status},
                             {"terminal", run.terminal}, {"truncated", run.truncated}});
  }
  return result;
}
QString RunOutputModel::selectedRunId() const { return m_selected; }
QVariantList RunOutputModel::entries() const {
  for (const auto &run : m_runs) {
    if (run.id == m_selected) {
      return run.entries;
    }
  }
  return {};
}
void RunOutputModel::beginRun(QString jobId) {
  if (jobId.isEmpty() || jobId.size() > 1024) {
    return;
  }
  for (const auto &run : m_runs) {
    if (run.id == jobId) {
      selectRun(jobId);
      return;
    }
  }
  if (m_runs.size() == MaxRuns) {
    m_runs.removeFirst();
  }
  Run run;
  run.id = jobId;
  m_runs.append(run);
  m_selected = jobId;
  resetAudio();
  publish();
}
void RunOutputModel::selectRun(QString jobId) {
  if (m_selected == jobId) {
    return;
  }
  for (const auto &run : m_runs) {
    if (run.id == jobId) {
      m_selected = jobId;
      resetAudio();
      publish();
      return;
    }
  }
}
void RunOutputModel::reset() {
  resetAudio();
  m_runs.clear();
  m_selected.clear();
  publish();
}
void RunOutputModel::clear() {
  resetAudio();
  m_runs.removeIf([](const Run &run) { return run.terminal; });
  bool selectedRemains = false;
  for (auto &run : m_runs) {
    run.entries.clear();
    run.truncated = false;
    selectedRemains = selectedRemains || run.id == m_selected;
  }
  if (!selectedRemains) {
    m_selected = m_runs.isEmpty() ? QString() : m_runs.last().id;
  }
  publish();
}
void RunOutputModel::ingest(QString jobId, QJsonObject event) { // json-boundary: dynamic wire run event ingest
  auto found = std::find_if(m_runs.begin(), m_runs.end(), [&jobId](const Run &run) { return run.id == jobId; });
  if (found == m_runs.end() || event["job_id"].toString() != jobId) {
    return;
  }
  auto &run = *found;
  for (const auto &key : {"node_id", "node_name", "output_name", "status", "severity"}) {
    if (event[key].toString().size() > 1024) {
      return;
    }
  }
  const auto seq = event["job_seq"].toDouble();
  if (std::isfinite(seq) && seq > 0) {
    if (seq <= run.sequence) {
      return;
    }
    run.sequence = seq;
  }
  const auto type = event["type"].toString();
  const auto nodeId = event["node_id"].toString();
  QVariantMap entry{{"nodeId", nodeId}, {"nodeName", event["node_name"].toString()},
                    {"status", event["status"].toString()}, {"outputName", QString()},
                    {"text", QString()}, {"severity", QString()}, {"done", false}, {"truncated", false}};
  bool replace = false;
  if (type == "job_update" || type == "job_resumed") {
    const auto status = event["status"].toString();
    if (status.isEmpty() || (run.terminal && !terminal(status))) {
      return;
    }
    if (!run.terminal) {
      run.status = status;
      run.terminal = terminal(status);
    }
    if (jobId == m_selected) {
      QList<PcmStream *> streams;
      for (const auto &stream : m_streams) { if (stream) { streams.append(stream); } }
      if (status == "failed" || status == "cancelled") { resetAudio(); }
      else if (run.terminal) { for (auto *stream : streams) { stream->finish(); } }
    }
    entry["kind"] = "job";
    entry["status"] = run.status;
    entry["text"] = event["error"].toString(event["message"].toString());
    if (event["result"].isObject()) {
      entry["text"] = entry["text"].toString() + display(event["result"]);
    }
    replace = true;
  } else if (type == "node_update" && !nodeId.isEmpty()) {
    entry["kind"] = "status";
    entry["text"] = event["error"].toString();
    if (event["result"].isObject()) {
      entry["text"] = entry["text"].toString() + display(event["result"]);
    }
    replace = true;
  } else if (type == "output_update" && !nodeId.isEmpty() && event.contains("value")) {
    entry["kind"] = "output";
    entry["outputName"] = event["output_name"].toString();
    if (jobId == m_selected && event["disposition"] == "replace") {
      const auto key = streamKey(nodeId, entry["outputName"].toString());
      if (const auto stream = m_streams.value(key)) {
        stream->replace(QString::number(m_audioGeneration) + ':' + m_selected + ':' + key, m_liveNodes.contains(nodeId));
      }
    }
    const auto outputValue = event["value"];
    const auto outputObject = outputValue.toObject();
    bool audioValue = outputObject["type"] == "chunk" && outputObject["content_type"] == "audio";
    if (outputValue.isArray()) {
      for (const auto &part : outputValue.toArray()) {
        const auto chunk = part.toObject();
        if (chunk["type"] == "chunk" && chunk["content_type"] == "audio") { audioValue = true; break; }
      }
    }
    entry["text"] = audioValue ? QString("Streaming PCM audio") : display(outputValue);
    entry["done"] = event["done"].toBool();
    replace = true;
  } else if (type == "log_update" && event["content"].isString()) {
    entry["kind"] = "log";
    entry["text"] = event["content"].toString();
    entry["severity"] = event["severity"].toString();
  } else {
    return;
  }
  QVariantList media;
  int visited = 0;
  qsizetype mediaBytes = 0;
  bool previewTruncated = false;
  QJsonValue preview = type == "output_update" ? event["value"] : event["result"]; // json-boundary: dynamic node output value
  const auto svg = type == "output_update" ? svgPreview(preview) : QJsonValue{}; // json-boundary: dynamic svg_element preview
  if (!svg.isUndefined() && !svg.isNull()) { preview = svg; }
  if (type == "output_update" || type == "node_update" || type == "job_update") { collectMedia(preview, media, visited, mediaBytes, previewTruncated); }
  if (!media.isEmpty()) {
    entry["items"] = collectionItems(preview, media, previewTruncated);
    entry["text"] = collectionCaption(entry["items"].toList());
  }
  if (previewTruncated) {
    entry["previewNotice"] = "Additional output is omitted from this bounded display preview";
    entry["truncated"] = true;
    run.truncated = true;
  }
  if (type == "output_update") {
    const QJsonValue value = event.value(QStringLiteral("value"));
    const auto object = value.toObject();
    const auto tag = object["type"].toString();
    const auto outputType = event.value(QStringLiteral("output_type")).toString();
    QString renderer = "generic";
    if (value.isString() || tag == "text") { renderer = "text"; }
    else if (tag == "chunk" && object["content_type"] == "tool_call") {
      renderer = "tool_call";
      const auto meta = object["content_metadata"].toObject();
      entry["toolName"] = meta["tool_name"].toString(object["content"].toString().section('(', 0, 0));
      entry["toolId"] = meta["tool_call_id"].toString();
      entry["toolArgs"] = display(meta.contains("args") ? meta["args"] : QJsonValue(QJsonObject{})).left(MaxText); // json-boundary: dynamic tool args display
      const auto args = meta["args"];
      QStringList keys;
      if (args.isObject()) { keys = args.toObject().keys(); }
      else if (args.isArray()) {
        for (qsizetype i = 0; i < args.toArray().size(); ++i) { keys.append(QString::number(i)); }
      }
      entry["toolSummary"] = args.isObject() || args.isArray()
        ? "(" + keys.mid(0, 3).join(", ") + (keys.size() > 3 ? ", +" + QString::number(keys.size() - 3) : QString{}) + ")" : QString{};
      if (args.isObject() || args.isArray()) {
        entry["toolArgs"] = QString::fromUtf8(args.isObject() ? QJsonDocument(args.toObject()).toJson(QJsonDocument::Indented) : QJsonDocument(args.toArray()).toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: dynamic tool args formatting
      }
    }
    else if (isDataframeValue(value, outputType) || isClassificationArray(value)) { renderer = "dataframe"; }
    else if (tag == "image_comparison") { renderer = "image_comparison"; entry["comparison"] = object.toVariantMap(); }
    else if (tag == "plotly_config") {
      renderer = "plotly";
      const auto configVal = object.value(QStringLiteral("config"));
      if (configVal.isObject()) {
        entry["plotlyConfig"] = configVal.toObject().toVariantMap();
        entry["text"] = QString::fromUtf8(QJsonDocument(configVal.toObject()).toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: plotly_config display
      } else {
        entry["text"] = QString::fromUtf8(QJsonDocument(object).toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: plotly_config display
      }
    }
    else if (isModel3DAsset(object)) {
      if (hasResolvableLocator(object)) {
        renderer = "model_3d";
        populateModel3DEntry(entry, object);
      } else {
        renderer = "json";
        entry["text"] = QString::fromUtf8(QJsonDocument(object).toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: empty model_3d fallback
      }
    }
    else if (isDocumentAsset(object)) {
      if (populateDocumentEntry(entry, object)) {
        renderer = "document";
      } else {
        renderer = "json";
        entry["text"] = QString::fromUtf8(QJsonDocument(object).toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: empty document fallback
      }
    }
    else if (isSketchValue(value)) {
      renderer = "sketch";
      populateSketchEntry(entry, object);
    }
    else if (isTimelineValue(value)) {
      renderer = "timeline";
      populateTimelineEntry(entry, object);
    }
    else if (tag == "classification_result") {
      renderer = "text";
      const QString label = object.value(QStringLiteral("label")).toString();
      const auto scoreVal = object.value(QStringLiteral("score"));
      const QString score = scoreVal.isDouble() ? QString::number(scoreVal.toDouble(), 'f', 4) : display(scoreVal);
      entry["text"] = QStringLiteral("%1: %2").arg(label, score);
    }
    else if (tag == "segmentation_result" || (value.isObject() && tag.isEmpty())) { renderer = "object"; }
    if (value.isBool() || (tag == "boolean" && object["value"].isBool())) {
      renderer = "text";
      entry["text"] = (value.isBool() ? value : object["value"]).toBool() ? QString("TRUE") : QString("FALSE");
    }
    else if (tag == "datetime") {
      renderer = "text";
      const QDateTime when(QDate(object["year"].toInt(), object["month"].toInt(), object["day"].toInt()),
        QTime(object["hour"].toInt(), object["minute"].toInt(), object["second"].toInt()));
      entry["text"] = when.isValid() ? when.toString("yyyy-MM-dd HH:mm:ss") : display(value);
    }
    else if (tag == "json") {
      renderer = "json";
      const auto data = object["data"];
      const auto parsed = data.isString() ? QJsonDocument::fromJson(data.toString().toUtf8()) : QJsonDocument{}; // json-boundary: json output pretty-print
      const auto body = data.isObject() ? QJsonDocument(data.toObject()) : data.isArray() ? QJsonDocument(data.toArray()) : parsed; // json-boundary: json output pretty-print
      entry["text"] = body.isNull() ? (data.isString() ? data.toString() : display(data))
                                    : QString::fromUtf8(body.toJson(QJsonDocument::Indented)).left(MaxText); // json-boundary: json output pretty-print
    }
    else if (tag == "task") {
      renderer = "text";
      entry["text"] = taskMarkdown(object, QStringLiteral("###")).left(MaxText);
    }
    else if (tag == "task_plan") {
      // TaskPlanView.tsx: the plan title over each task.
      renderer = "text";
      QStringList tasks{"## " + object["title"].toString()};
      for (const auto &task : object["tasks"].toArray()) { tasks << taskMarkdown(task.toObject(), QStringLiteral("###")); }
      entry["text"] = tasks.join("\n\n").left(MaxText);
    }
    else if (tag == "calendar_event") {
      // CalendarEventView.tsx: title, time span, location, calendar and notes.
      renderer = "text";
      QStringList lines{"**" + object["title"].toString() + "**", datetimeText(object["start_date"]) + " - " + datetimeText(object["end_date"])};
      for (const auto key : {"location", "calendar"}) {
        if (!object[key].toString().isEmpty()) { lines << object[key].toString(); }
      }
      if (!object["notes"].toString().isEmpty()) { lines << object["notes"].toString(); }
      entry["text"] = lines.join("\n\n").left(MaxText);
    }
    else if (tag == "thread_message" || tag == "message") {
      renderer = "text";
      entry["text"] = messageMarkdown(object).left(MaxText);
    }
    else if (tag == "np_array") {
      // ArrayView.tsx: dtype, shape, then the values, cut after 100 entries.
      renderer = "json";
      const auto values = object["value"].toArray();
      QStringList shape;
      for (const auto &dimension : object["shape"].toArray()) { shape << QString::number(dimension.toInteger()); }
      const auto shown = values.size() > 100 ? QJsonArray::fromVariantList(values.toVariantList().mid(0, 100)) : values; // json-boundary: np_array output display
      const auto body = object["value"].isArray() ? QString::fromUtf8(QJsonDocument(shown).toJson(values.size() > 100 ? QJsonDocument::Compact : QJsonDocument::Indented)) + (values.size() > 100 ? QStringLiteral("...") : QString{}) // json-boundary: np_array output display
                                                  : QStringLiteral("No data");
      entry["text"] = (QStringLiteral("Array (%1)\nShape: %2\n\n").arg(object["dtype"].toString(), shape.join(", ")) + body).left(MaxText);
    }
    else if (tag == "html") {
      // OutputRenderer's sandboxed iframe: the page as formatted text, or a link when only stored.
      renderer = "text";
      const auto data = object["data"].toString();
      const auto uri = object["uri"].toString();
      entry["text"] = !data.isEmpty() ? htmlMarkdown(data).left(MaxText)
                    : QRegularExpression(QStringLiteral("^https?://")).match(uri).hasMatch() ? QStringLiteral("[Open HTML output](%1)").arg(uri)
                    : QStringLiteral("HTML output");
    }
    else if (tag == "email") {
      renderer = "text";
      QStringList header{"From: " + object["sender"].toString(), "To: " + object["to"].toString()};
      if (!object["cc"].toString().isEmpty()) { header.append("Cc: " + object["cc"].toString()); }
      header.append("Subject: " + object["subject"].toString());
      entry["text"] = (header.join('\n') + "\n\n" + object["body"].toString()).left(MaxText);
    }
    if (value.isArray() && !value.toArray().isEmpty()) {
      const auto chunks = value.toArray();
      const bool textChunks = std::all_of(chunks.begin(), chunks.end(), [](const QJsonValue &part) { // json-boundary: dynamic chunk list inspection
        const auto chunk = part.toObject();
        const auto contentType = chunk["content_type"];
        return chunk["type"] == "chunk" && chunk["content"].isString()
          && (contentType.isUndefined() || contentType.isNull() || contentType == "" || contentType == "text");
      });
      if (textChunks) {
        renderer = "text";
        QString text;
        for (const auto &part : chunks) {
          const auto content = part.toObject()["content"].toString();
          text += content.left(std::max<qsizetype>(0, MaxText + 1 - text.size()));
          if (text.size() > MaxText) { break; }
        }
        entry["text"] = text;
      }
    }
    if (tag == "chunk" && object["content_type"] != "tool_call" && object["content_type"] != "audio") {
      renderer = "text"; entry["text"] = object["content"].toString().left(MaxText);
    }
    if (tag == "chunk" && object["content_type"] == "agent_status") {
      // AgentStatusRenderer.tsx: kind, severity and a label from the chunk metadata.
      renderer = "agent_status";
      const auto meta = object["content_metadata"].toObject();
      const auto kind = meta["kind"].toString(QStringLiteral("log"));
      entry["statusKind"] = QStringList{"planning", "task", "tool_call"}.contains(kind) ? kind : QStringLiteral("log");
      entry["statusSeverity"] = meta["severity"].toString(QStringLiteral("info"));
      const auto field = kind == "planning" ? "phase" : kind == "task" ? "event" : kind == "tool_call" ? "name" : "";
      const auto fallback = kind == "planning" ? QStringLiteral("planning") : kind == "task" ? QStringLiteral("task") : kind == "tool_call" ? QStringLiteral("tool") : QStringLiteral("log");
      entry["statusLabel"] = *field ? meta[field].toVariant().toString() : fallback;
      if (entry["statusLabel"].toString().isEmpty()) { entry["statusLabel"] = fallback; }
    }
    if (!svg.isUndefined() && !svg.isNull()) { renderer = "generic"; }
    else if (value.isArray() && renderer != "text" && renderer != "dataframe") {
      int budget = 256;
      entry["children"] = renderTree(value, budget)["children"];
      renderer = "sequence";
    }
    QList<schema::WireChunk> audioChunks;
    if (tag == "chunk" && object["content_type"] == "audio") {
      audioChunks.append(schema::WireChunk::fromJson(object)); // json-boundary: decode wire audio chunk
    }
    if (value.isArray()) {
      for (const auto &part : value.toArray()) {
        if (part.toObject()["type"] == "chunk" && part.toObject()["content_type"] == "audio") {
          audioChunks.append(schema::WireChunk::fromJson(part.toObject())); // json-boundary: decode wire audio chunk
        }
      }
    }
    if (!audioChunks.isEmpty()) {
      if (!value.isArray() || audioChunks.size() == value.toArray().size()) { renderer = "pcm"; }
      if (jobId == m_selected && !run.terminal) {
        if (auto *stream = streamFor(nodeId, entry["outputName"].toString())) {
          const auto key = streamKey(nodeId, entry["outputName"].toString());
          const auto scope = QString::number(m_audioGeneration) + ':' + m_selected + ':' + key;
          for (const auto &chunk : audioChunks) {
            stream->append(scope, chunk);
          }
          if (event["done"].toBool()) { stream->finish(); }
          stream->autoplay();
          entry["pcmController"] = QVariant::fromValue(static_cast<QObject *>(stream));
          auto children = entry["children"].toList();
          for (auto &child : children) {
            auto output = child.toMap();
            if (output["renderer"] == "pcm") { output["pcmController"] = entry["pcmController"]; child = output; }
          }
          entry["children"] = children;
        }
      }
      entry["text"] = "Streaming PCM audio";
    }
    entry["renderer"] = renderer;
    if (renderer == "text" && tag == "text") {
      if (!object.contains("text") && !object.contains("data") && !object.contains("value")) {
        entry["textUri"] = object["uri"].toString(); entry["text"] = "";
      }
      for (const auto key : {"text", "data", "value"}) {
        if (object[key].isString()) { entry["text"] = object[key].toString(); break; }
      }
    }
    if (renderer == "dataframe") {
      if (isClassificationArray(value)) {
        populateClassificationArrayEntry(entry, value.toArray());
      } else {
        populateDataframeEntry(entry, value);
      }
    }
    if (renderer == "object") {
      int budget = 256;
      QJsonValue treeInput = value; // json-boundary: dynamic object field expansion
      if (tag == "segmentation_result") {
        auto stripped = object;
        stripped.remove(QStringLiteral("type"));
        treeInput = stripped;
      }
      const auto tree = renderTree(treeInput, budget);
      entry["fields"] = tree["fields"];
      entry["objectNotice"] = tree["text"];
    }
  }
  entry["media"] = media;
  qsizetype index = -1;
  if (replace) {
    for (qsizetype i = 0; i < run.entries.size(); ++i) {
      const auto existing = run.entries[i].toMap();
      if (existing["kind"] == entry["kind"] && existing["nodeId"] == entry["nodeId"] && existing["outputName"] == entry["outputName"]) {
        index = i;
        if (type == "output_update" && event["disposition"] != "replace" && !existing.value("items").toList().isEmpty() && entry.value("items").toList().isEmpty()) {
          QVariantList parts;
          bool limited = false;
          collectionParts(preview, "$", {}, {}, parts, limited);
          entry["items"] = parts;
          if (limited) { entry["truncated"] = true; }
        }
        if (type == "output_update" && event["disposition"] != "replace" && !existing.value("items").toList().isEmpty() && !entry.value("items").toList().isEmpty()) {
          appendCollection(entry, existing);
          if (entry.value("truncated").toBool()) { run.truncated = true; }
        }
        if (type == "output_update" && event["disposition"] != "replace" && event["value"].isString() && existing.value("items").toList().isEmpty()) {
          entry["text"] = existing["text"].toString() + entry["text"].toString();
          entry["truncated"] = existing["truncated"];
          if (media.isEmpty()) { entry["media"] = existing["media"]; }
        }
        break;
      }
    }
  }
  auto text = entry["text"].toString();
  if (text.size() > MaxText) {
    entry["text"] = text.left(MaxText) + "\n[Output truncated]";
    entry["truncated"] = true;
    run.truncated = true;
  }
  auto pinned = [this, &run](const QVariant &value) {
    const auto candidate = value.toMap();
    if (run.id != m_selected || !candidate.contains("pcmController")) { return false; }
    const auto stream = m_streams.value(streamKey(candidate["nodeId"].toString(), candidate["outputName"].toString()));
    return stream && stream->playing();
  };
  auto removeHistory = [&run, &pinned]() -> std::optional<qsizetype> {
    // Prefer diagnostics over output previews, and retain the truncation notice.
    for (const bool diagnosticsOnly : {true, false}) {
      for (qsizetype i = 0; i < run.entries.size(); ++i) {
        const auto candidate = run.entries[i].toMap();
        if (candidate["kind"] == "notice" || pinned(run.entries[i])) { continue; }
        if (diagnosticsOnly && candidate["kind"] == "output") { continue; }
        const auto bytes = entrySize(run.entries[i]);
        run.entries.removeAt(i); return bytes;
      }
    }
    return std::nullopt;
  };
  if (index >= 0) {
    entry["rowKey"] = run.entries[index].toMap().value("rowKey");
    run.entries[index] = entry;
  } else {
    entry["rowKey"] = QString::number(++run.nextEntry);
    if (run.entries.size() >= MaxEntries) {
      removeHistory();
      run.truncated = true;
    }
    run.entries.append(entry);
  }
  qsizetype textSize = 0;
  for (const auto &value : run.entries) {
    textSize += entrySize(value);
  }
  const auto noticeText = QStringLiteral("Run output truncated to display limits");
  if (textSize > MaxRunText) { run.truncated = true; }
  const auto byteLimit = MaxRunText - (run.truncated && run.entries.first().toMap()["kind"] != "notice" ? noticeText.size() : 0);
  while (textSize > byteLimit && run.entries.size() > 1) {
    const auto removed = removeHistory();
    if (removed) { textSize -= *removed; }
    else {
      // A mixed media/PCM output can exceed preview bytes on its own. Keep
      // its controls while omitting the media preview at the existing bound.
      bool compacted = false;
      for (qsizetype i = 0; i < run.entries.size(); ++i) {
        const auto candidate = run.entries[i].toMap();
        if (!pinned(run.entries[i]) || candidate["media"].toList().isEmpty()) { continue; }
        QVariantMap compact;
        for (const auto key : {"kind", "nodeId", "nodeName", "outputName", "status", "severity", "done", "rowKey", "pcmController"}) {
          compact[key] = candidate.value(key);
        }
        compact["renderer"] = "pcm"; compact["text"] = "Streaming PCM audio"; compact["truncated"] = true;
        compact["media"] = QVariantList{};
        textSize -= entrySize(run.entries[i]) - entrySize(compact);
        run.entries[i] = compact; compacted = true; break;
      }
      if (!compacted) { break; }
    }
    run.truncated = true;
  }
  if (run.truncated) {
    if (run.entries.first().toMap()["kind"] != "notice") {
      if (run.entries.size() >= MaxEntries) { removeHistory(); }
      run.entries.prepend(QVariantMap{{"kind", "notice"}, {"text", noticeText}, {"truncated", true}});
    }
  }
  publish();
}
}

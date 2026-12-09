#include "Model3DView.h"

#include <QFile>
#include <QFileInfo>
#include <QImage>
#include <QJsonArray>    // json-boundary: glTF JSON scene/mesh parsing
#include <QJsonDocument> // json-boundary: glTF JSON scene/mesh parsing
#include <QJsonObject>   // json-boundary: glTF JSON scene/mesh parsing
#include <QPainter>
#include <QQuaternion>
#include <QtEndian>
#include <QtMath>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <set>

namespace nodetool::node_editor {
namespace {

constexpr size_t MaxTriangles = 60000;
constexpr qint64 MaxModelBytes = qint64{32} * 1024 * 1024;
constexpr int MaxNodeDepth = 32;
constexpr int MaxRenderDimension = 960;

constexpr quint32 GlbMagic = 0x46546C67U;    // "glTF"
constexpr quint32 GlbJsonChunk = 0x4E4F534AU; // "JSON"
constexpr quint32 GlbBinChunk = 0x004E4942U;  // "BIN\0"

constexpr int ComponentUnsignedByte = 5121;
constexpr int ComponentUnsignedShort = 5123;
constexpr int ComponentUnsignedInt = 5125;
constexpr int ComponentFloat = 5126;

struct BufferViewInfo {
  int buffer = -1;
  qsizetype byteOffset = 0;
  qsizetype byteLength = 0;
  qsizetype byteStride = 0;
};

struct AccessorInfo {
  int bufferView = -1;
  qsizetype byteOffset = 0;
  int componentType = 0;
  qsizetype count = 0;
  QString type;
};

int componentSize(int componentType) {
  switch (componentType) {
  case ComponentUnsignedByte: return 1;
  case ComponentUnsignedShort: return 2;
  case ComponentUnsignedInt:
  case ComponentFloat: return 4;
  default: return 0;
  }
}

int typeComponentCount(const QString &type) {
  if (type == QLatin1String("SCALAR")) { return 1; }
  if (type == QLatin1String("VEC2")) { return 2; }
  if (type == QLatin1String("VEC3")) { return 3; }
  if (type == QLatin1String("VEC4")) { return 4; }
  return 0;
}

bool readAccessorElement(const AccessorInfo &accessor, const std::vector<BufferViewInfo> &views,
                         const std::vector<QByteArray> &buffers, qsizetype index, const char *&outPtr) {
  if (index < 0 || index >= accessor.count || accessor.bufferView < 0 ||
      size_t(accessor.bufferView) >= views.size()) {
    return false;
  }
  const auto &view = views[size_t(accessor.bufferView)];
  if (view.buffer < 0 || size_t(view.buffer) >= buffers.size()) { return false; }
  if (accessor.byteOffset < 0 || view.byteOffset < 0 || view.byteLength < 0 || view.byteStride < 0) {
    return false;
  }
  const int compBytes = componentSize(accessor.componentType);
  const int compCount = typeComponentCount(accessor.type);
  if (compBytes <= 0 || compCount <= 0) { return false; }
  const qsizetype elemBytes = qsizetype(compBytes) * qsizetype(compCount);
  const qsizetype stride = view.byteStride > 0 ? view.byteStride : elemBytes;
  if (stride < elemBytes) { return false; }
  if (elemBytes > view.byteLength || accessor.byteOffset > view.byteLength - elemBytes) {
    return false;
  }
  const qsizetype maxRelative = view.byteLength - elemBytes;
  if (index > (maxRelative - accessor.byteOffset) / stride) {
    return false;
  }
  const qsizetype relative = accessor.byteOffset + index * stride;
  const auto &buffer = buffers[size_t(view.buffer)];
  if (elemBytes > buffer.size() || view.byteOffset > buffer.size() - elemBytes ||
      relative > buffer.size() - elemBytes - view.byteOffset) {
    return false;
  }
  const qsizetype absolute = view.byteOffset + relative;
  outPtr = buffer.constData() + absolute;
  return true;
}

bool readVec3(const AccessorInfo &accessor, const std::vector<BufferViewInfo> &views,
              const std::vector<QByteArray> &buffers, qsizetype index, QVector3D &out) {
  if (accessor.componentType != ComponentFloat || accessor.type != QLatin1String("VEC3")) { return false; }
  const char *ptr = nullptr;
  if (!readAccessorElement(accessor, views, buffers, index, ptr)) { return false; }
  float coords[3] = {0.0F, 0.0F, 0.0F};
  std::memcpy(coords, ptr, sizeof(coords));
  if (!std::isfinite(coords[0]) || !std::isfinite(coords[1]) || !std::isfinite(coords[2])) { return false; }
  out = QVector3D(coords[0], coords[1], coords[2]);
  return true;
}

bool readIndex(const AccessorInfo &accessor, const std::vector<BufferViewInfo> &views,
               const std::vector<QByteArray> &buffers, qsizetype index, qsizetype &out) {
  if (accessor.type != QLatin1String("SCALAR")) { return false; }
  const char *ptr = nullptr;
  if (!readAccessorElement(accessor, views, buffers, index, ptr)) { return false; }
  if (accessor.componentType == ComponentUnsignedByte) {
    out = static_cast<unsigned char>(*ptr);
    return true;
  }
  if (accessor.componentType == ComponentUnsignedShort) {
    quint16 val = 0;
    std::memcpy(&val, ptr, sizeof(val));
    out = qFromLittleEndian(val);
    return true;
  }
  if (accessor.componentType == ComponentUnsignedInt) {
    quint32 val = 0;
    std::memcpy(&val, ptr, sizeof(val));
    out = qsizetype(qFromLittleEndian(val));
    return true;
  }
  return false;
}

QMatrix4x4 nodeLocalMatrix(const QJsonObject &node) { // json-boundary: glTF node transform
  const auto matrixArr = node.value(QStringLiteral("matrix")).toArray();
  if (matrixArr.size() == 16) {
    QMatrix4x4 mat;
    float *data = mat.data();
    for (int i = 0; i < 16; ++i) {
      data[i] = float(matrixArr[i].toDouble(i % 5 == 0 ? 1.0 : 0.0));
    }
    return mat;
  }
  QMatrix4x4 mat;
  const auto trans = node.value(QStringLiteral("translation")).toArray();
  if (trans.size() == 3) {
    mat.translate(float(trans[0].toDouble()), float(trans[1].toDouble()), float(trans[2].toDouble()));
  }
  const auto rot = node.value(QStringLiteral("rotation")).toArray();
  if (rot.size() == 4) {
    QQuaternion quat(float(rot[3].toDouble(1.0)), float(rot[0].toDouble()), float(rot[1].toDouble()),
                     float(rot[2].toDouble()));
    if (!quat.isNull()) { mat.rotate(quat.normalized()); }
  }
  const auto scl = node.value(QStringLiteral("scale")).toArray();
  if (scl.size() == 3) {
    mat.scale(float(scl[0].toDouble(1.0)), float(scl[1].toDouble(1.0)), float(scl[2].toDouble(1.0)));
  }
  return mat;
}

QByteArray decodeDataUriBuffer(const QString &uri) {
  if (!uri.startsWith(QLatin1String("data:"))) { return {}; }
  const auto comma = uri.indexOf(QLatin1Char(','));
  if (comma < 0 || !uri.left(comma).endsWith(QLatin1String(";base64"))) { return {}; }
  const auto decoded = QByteArray::fromBase64Encoding(uri.mid(comma + 1).toLatin1(),
                                                      QByteArray::AbortOnBase64DecodingErrors);
  return decoded ? decoded.decoded : QByteArray{};
}

QVector3D colorToVec(const QColor &color) {
  return QVector3D(float(color.redF()), float(color.greenF()), float(color.blueF()));
}

QRgb shadeColor(const QVector3D &baseColor, const QVector3D &normal, const QVector3D &viewDir) {
  const QVector3D n = normal.lengthSquared() > 1e-8F ? normal.normalized() : QVector3D(0.0F, 1.0F, 0.0F);
  // Two-sided lighting so inside-out normals still shade legibly.
  const QVector3D oriented = QVector3D::dotProduct(n, viewDir) < 0.0F ? -n : n;
  const QVector3D keyDir = QVector3D(0.55F, 0.80F, 0.65F).normalized();
  const QVector3D fillDir = QVector3D(-0.70F, 0.25F, -0.45F).normalized();
  const QVector3D rimDir = QVector3D(0.0F, -0.50F, -0.85F).normalized();

  const float key = std::max(0.0F, QVector3D::dotProduct(oriented, keyDir));
  const float fill = std::max(0.0F, QVector3D::dotProduct(oriented, fillDir));
  const float rim = std::max(0.0F, QVector3D::dotProduct(oriented, rimDir));

  const QVector3D lit =
      baseColor * (0.24F + 0.66F * key) +
      QVector3D(baseColor.x() * 0.16F, baseColor.y() * 0.18F, baseColor.z() * 0.22F) * fill +
      QVector3D(0.08F, 0.09F, 0.11F) * rim;
  const int r = std::clamp(int(std::lround(lit.x() * 255.0F)), 0, 255);
  const int g = std::clamp(int(std::lround(lit.y() * 255.0F)), 0, 255);
  const int b = std::clamp(int(std::lround(lit.z() * 255.0F)), 0, 255);
  return qRgba(r, g, b, 255);
}

} // namespace

Model3DView::Model3DView(QQuickItem *parent) : RasterItem(parent) {}

void Model3DView::setSource(const QUrl &url) {
  if (source_ == url) { return; }
  source_ = url;
  emit sourceChanged();
  if (!url.isValid() || url.isEmpty()) {
    clear();
    return;
  }
  if (!url.isLocalFile()) {
    fail(QStringLiteral("3D preview requires a resolved local file"));
    return;
  }
  QFile file(url.toLocalFile());
  if (!file.open(QIODevice::ReadOnly)) {
    fail(QStringLiteral("Could not read 3D model file"));
    return;
  }
  if (file.size() > MaxModelBytes) {
    fail(QStringLiteral("3D model exceeds the 32 MiB preview limit"));
    return;
  }
  parseBytes(file.read(MaxModelBytes), QFileInfo(url.toLocalFile()).suffix().toLower());
}

void Model3DView::loadBytes(const QByteArray &bytes, const QString &formatHint) {
  source_.clear();
  emit sourceChanged();
  parseBytes(bytes, formatHint.trimmed().toLower());
}

void Model3DView::clear() {
  triangles_.clear();
  meshCount_ = 0;
  vertexCount_ = 0;
  format_.clear();
  errorMessage_.clear();
  status_ = QStringLiteral("empty");
  groundY_ = -0.5F;
  emit modelChanged();
  requestRaster();
}

void Model3DView::setYaw(qreal degrees) {
  const auto wrapped = std::fmod(degrees, 360.0);
  if (qFuzzyCompare(yaw_, wrapped)) { return; }
  yaw_ = wrapped;
  emit cameraChanged();
  requestRaster();
}

void Model3DView::setPitch(qreal degrees) {
  const auto clamped = std::clamp(degrees, -85.0, 85.0);
  if (qFuzzyCompare(pitch_, clamped)) { return; }
  pitch_ = clamped;
  emit cameraChanged();
  requestRaster();
}

void Model3DView::setDistance(qreal value) {
  const auto clamped = std::clamp(value, 1.1, 10.0);
  if (qFuzzyCompare(distance_, clamped)) { return; }
  distance_ = clamped;
  emit cameraChanged();
  requestRaster();
}

void Model3DView::setWireframe(bool enabled) {
  if (wireframe_ == enabled) { return; }
  wireframe_ = enabled;
  emit cameraChanged();
  requestRaster();
}

void Model3DView::setBackgroundColor(const QColor &color) {
  if (backgroundColor_ == color) { return; }
  backgroundColor_ = color;
  emit styleChanged();
  requestRaster();
}

void Model3DView::setGridColor(const QColor &color) {
  if (gridColor_ == color) { return; }
  gridColor_ = color;
  emit styleChanged();
  requestRaster();
}

void Model3DView::setMeshColor(const QColor &color) {
  if (meshColor_ == color) { return; }
  meshColor_ = color;
  emit styleChanged();
  requestRaster();
}

void Model3DView::setWireColor(const QColor &color) {
  if (wireColor_ == color) { return; }
  wireColor_ = color;
  emit styleChanged();
  requestRaster();
}

void Model3DView::resetCamera() {
  yaw_ = 35.0;
  pitch_ = 22.0;
  distance_ = 2.8;
  emit cameraChanged();
  requestRaster();
}

void Model3DView::orbit(qreal deltaX, qreal deltaY) {
  yaw_ = std::fmod(yaw_ - deltaX * 0.65, 360.0);
  pitch_ = std::clamp(pitch_ + deltaY * 0.55, -85.0, 85.0);
  emit cameraChanged();
  requestRaster();
}

void Model3DView::zoomBy(qreal delta) {
  const qreal factor = std::pow(0.9985, delta);
  setDistance(distance_ * factor);
}

void Model3DView::fail(const QString &message) {
  triangles_.clear();
  meshCount_ = 0;
  vertexCount_ = 0;
  status_ = QStringLiteral("error");
  errorMessage_ = message;
  emit modelChanged();
  requestRaster();
}

void Model3DView::parseBytes(const QByteArray &bytes, const QString &formatHint) {
  triangles_.clear();
  meshCount_ = 0;
  vertexCount_ = 0;
  errorMessage_.clear();
  format_.clear();
  if (bytes.isEmpty()) {
    fail(QStringLiteral("3D model file is empty"));
    return;
  }
  if (bytes.size() > MaxModelBytes) {
    fail(QStringLiteral("3D model exceeds the 32 MiB preview limit"));
    return;
  }
  if (bytes.size() >= 12) {
    quint32 magic = 0;
    std::memcpy(&magic, bytes.constData(), sizeof(magic));
    if (qFromLittleEndian(magic) == GlbMagic) {
      if (!parseGlb(bytes)) { return; }
      normalizeGeometry();
      status_ = QStringLiteral("ready");
      emit modelChanged();
      requestRaster();
      return;
    }
  }
  const auto trimmed = bytes.trimmed();
  if (formatHint == QLatin1String("gltf") || trimmed.startsWith('{')) {
    if (!parseGltfJson(bytes, {}, QStringLiteral("GLTF"))) { return; }
    normalizeGeometry();
    status_ = QStringLiteral("ready");
    emit modelChanged();
    requestRaster();
    return;
  }
  if (formatHint == QLatin1String("obj") || trimmed.contains("\nv ") || trimmed.startsWith("v ") || trimmed.startsWith("#")) {
    if (parseObj(bytes)) {
      normalizeGeometry();
      status_ = QStringLiteral("ready");
      emit modelChanged();
      requestRaster();
      return;
    }
  }
  fail(formatHint.isEmpty()
           ? QStringLiteral("Unsupported 3D model format (supported: GLB, glTF, OBJ)")
           : QStringLiteral("3D preview does not support .%1 files (download to view externally)").arg(formatHint));
}

bool Model3DView::parseGlb(const QByteArray &bytes) {
  if (bytes.size() < 20) {
    fail(QStringLiteral("Truncated GLB header"));
    return false;
  }
  quint32 header[3] = {0, 0, 0};
  std::memcpy(header, bytes.constData(), sizeof(header));
  const quint32 version = qFromLittleEndian(header[1]);
  const quint32 declaredLength = qFromLittleEndian(header[2]);
  if (version != 2U || qsizetype(declaredLength) > bytes.size()) {
    fail(QStringLiteral("Unsupported or truncated GLB container"));
    return false;
  }
  QByteArray jsonChunk;
  QByteArray binChunk;
  qsizetype offset = 12;
  const qsizetype limit = std::min<qsizetype>(bytes.size(), qsizetype(declaredLength));
  while (offset + 8 <= limit) {
    quint32 chunkHeader[2] = {0, 0};
    std::memcpy(chunkHeader, bytes.constData() + offset, sizeof(chunkHeader));
    const qsizetype chunkLen = qsizetype(qFromLittleEndian(chunkHeader[0]));
    const quint32 chunkType = qFromLittleEndian(chunkHeader[1]);
    offset += 8;
    if (chunkLen < 0 || chunkLen > limit - offset) {
      fail(QStringLiteral("Invalid GLB chunk bounds"));
      return false;
    }
    if (chunkType == GlbJsonChunk && jsonChunk.isEmpty()) {
      jsonChunk = bytes.mid(offset, chunkLen);
    } else if (chunkType == GlbBinChunk && binChunk.isEmpty()) {
      binChunk = bytes.mid(offset, chunkLen);
    }
    offset += chunkLen;
  }
  if (jsonChunk.isEmpty()) {
    fail(QStringLiteral("GLB file has no JSON scene chunk"));
    return false;
  }
  return parseGltfJson(jsonChunk, binChunk, QStringLiteral("GLB"));
}

bool Model3DView::parseGltfJson(const QByteArray &jsonBytes, const QByteArray &binChunk,
                                const QString &detectedFormat) {
  QJsonParseError err{};
  const auto doc = QJsonDocument::fromJson(jsonBytes, &err); // json-boundary: glTF JSON parse
  if (err.error != QJsonParseError::NoError || !doc.isObject()) {
    fail(QStringLiteral("Invalid glTF scene JSON"));
    return false;
  }
  const auto root = doc.object();
  std::vector<QByteArray> buffers;
  const auto bufferArr = root.value(QStringLiteral("buffers")).toArray();
  buffers.reserve(size_t(bufferArr.size()));
  for (qsizetype i = 0; i < bufferArr.size(); ++i) {
    const auto obj = bufferArr[i].toObject();
    const auto uri = obj.value(QStringLiteral("uri")).toString();
    if (uri.isEmpty() && i == 0 && !binChunk.isEmpty()) {
      buffers.push_back(binChunk);
    } else if (uri.startsWith(QLatin1String("data:"))) {
      buffers.push_back(decodeDataUriBuffer(uri));
    } else {
      buffers.emplace_back();
    }
  }
  if (buffers.empty() && !binChunk.isEmpty()) { buffers.push_back(binChunk); }

  std::vector<BufferViewInfo> views;
  const auto viewArr = root.value(QStringLiteral("bufferViews")).toArray();
  views.reserve(size_t(viewArr.size()));
  for (const auto &v : viewArr) {
    const auto obj = v.toObject();
    const qint64 byteOffset = obj.value(QStringLiteral("byteOffset")).toInteger(0);
    const qint64 byteLength = obj.value(QStringLiteral("byteLength")).toInteger(0);
    const qint64 byteStride = obj.value(QStringLiteral("byteStride")).toInteger(0);
    const qint64 maxSize = std::numeric_limits<qsizetype>::max();
    if (byteOffset < 0 || byteLength < 0 || byteStride < 0 ||
        byteOffset > maxSize || byteLength > maxSize || byteStride > maxSize) {
      views.push_back({-1, 0, 0, 0});
      continue;
    }
    views.push_back({
        obj.value(QStringLiteral("buffer")).toInt(-1),
        qsizetype(byteOffset),
        qsizetype(byteLength),
        qsizetype(byteStride),
    });
  }

  std::vector<AccessorInfo> accessors;
  const auto accArr = root.value(QStringLiteral("accessors")).toArray();
  accessors.reserve(size_t(accArr.size()));
  for (const auto &a : accArr) {
    const auto obj = a.toObject();
    const qint64 byteOffset = obj.value(QStringLiteral("byteOffset")).toInteger(0);
    const qint64 count = obj.value(QStringLiteral("count")).toInteger(0);
    const qint64 maxSize = std::numeric_limits<qsizetype>::max();
    if (byteOffset < 0 || count < 0 || byteOffset > maxSize || count > maxSize) {
      accessors.push_back({-1, 0, 0, 0, {}});
      continue;
    }
    accessors.push_back({
        obj.value(QStringLiteral("bufferView")).toInt(-1),
        qsizetype(byteOffset),
        obj.value(QStringLiteral("componentType")).toInt(0),
        qsizetype(count),
        obj.value(QStringLiteral("type")).toString(),
    });
  }

  struct MaterialInfo {
    QVector3D color;
    bool hasColor = false;
  };
  std::vector<MaterialInfo> materials;
  for (const auto &m : root.value(QStringLiteral("materials")).toArray()) {
    const auto pbr = m.toObject().value(QStringLiteral("pbrMetallicRoughness")).toObject();
    const auto base = pbr.value(QStringLiteral("baseColorFactor")).toArray();
    if (base.size() >= 3) {
      materials.push_back({QVector3D(float(std::clamp(base[0].toDouble(1.0), 0.0, 1.0)),
                                     float(std::clamp(base[1].toDouble(1.0), 0.0, 1.0)),
                                     float(std::clamp(base[2].toDouble(1.0), 0.0, 1.0))),
                           true});
    } else {
      materials.push_back({{}, false});
    }
  }

  const auto meshes = root.value(QStringLiteral("meshes")).toArray();
  auto appendMesh = [&](int meshIndex, const QMatrix4x4 &transform) {
    if (meshIndex < 0 || meshIndex >= meshes.size() || triangles_.size() >= MaxTriangles) { return; }
    ++meshCount_;
    const auto normalMat = transform.normalMatrix();
    const auto primitives = meshes[meshIndex].toObject().value(QStringLiteral("primitives")).toArray();
    for (const auto &primVal : primitives) {
      if (triangles_.size() >= MaxTriangles) { break; }
      const auto prim = primVal.toObject();
      const int mode = prim.value(QStringLiteral("mode")).toInt(4);
      if (mode != 4 && mode != 5 && mode != 6) { continue; }
      const auto attrs = prim.value(QStringLiteral("attributes")).toObject();
      const int posIndex = attrs.value(QStringLiteral("POSITION")).toInt(-1);
      if (posIndex < 0 || size_t(posIndex) >= accessors.size()) { continue; }
      const auto &posAcc = accessors[size_t(posIndex)];
      const int normIndex = attrs.value(QStringLiteral("NORMAL")).toInt(-1);
      const AccessorInfo *normAcc = (normIndex >= 0 && size_t(normIndex) < accessors.size())
                                        ? &accessors[size_t(normIndex)]
                                        : nullptr;
      const int idxAccIndex = prim.value(QStringLiteral("indices")).toInt(-1);
      const AccessorInfo *idxAcc = (idxAccIndex >= 0 && size_t(idxAccIndex) < accessors.size())
                                       ? &accessors[size_t(idxAccIndex)]
                                       : nullptr;
      const int matIndex = prim.value(QStringLiteral("material")).toInt(-1);
      const bool hasMat = matIndex >= 0 && size_t(matIndex) < materials.size() && materials[size_t(matIndex)].hasColor;
      const QVector3D matColor = hasMat ? materials[size_t(matIndex)].color : QVector3D{};

      vertexCount_ += int(std::min<qsizetype>(posAcc.count, 1000000));
      const qsizetype count = idxAcc ? idxAcc->count : posAcc.count;
      auto indexAt = [&](qsizetype i, qsizetype &out) -> bool {
        if (!idxAcc) {
          out = i;
          return i >= 0 && i < posAcc.count;
        }
        return readIndex(*idxAcc, views, buffers, i, out);
      };
      auto pushTri = [&](qsizetype i0, qsizetype i1, qsizetype i2) {
        if (triangles_.size() >= MaxTriangles) { return; }
        QVector3D p0, p1, p2;
        if (!readVec3(posAcc, views, buffers, i0, p0) || !readVec3(posAcc, views, buffers, i1, p1) ||
            !readVec3(posAcc, views, buffers, i2, p2)) {
          return;
        }
        p0 = transform.map(p0);
        p1 = transform.map(p1);
        p2 = transform.map(p2);
        const QVector3D faceNormal = QVector3D::crossProduct(p1 - p0, p2 - p0).normalized();
        QVector3D n0 = faceNormal, n1 = faceNormal, n2 = faceNormal;
        if (normAcc) {
          QVector3D rn0, rn1, rn2;
          if (readVec3(*normAcc, views, buffers, i0, rn0) && readVec3(*normAcc, views, buffers, i1, rn1) &&
              readVec3(*normAcc, views, buffers, i2, rn2)) {
            auto xformNormal = [&](const QVector3D &n) {
              const float nx = normalMat(0, 0) * n.x() + normalMat(0, 1) * n.y() + normalMat(0, 2) * n.z();
              const float ny = normalMat(1, 0) * n.x() + normalMat(1, 1) * n.y() + normalMat(1, 2) * n.z();
              const float nz = normalMat(2, 0) * n.x() + normalMat(2, 1) * n.y() + normalMat(2, 2) * n.z();
              const QVector3D out(nx, ny, nz);
              return out.lengthSquared() > 1e-8F ? out.normalized() : faceNormal;
            };
            n0 = xformNormal(rn0);
            n1 = xformNormal(rn1);
            n2 = xformNormal(rn2);
          }
        }
        triangles_.push_back({p0, p1, p2, n0, n1, n2, matColor, hasMat});
      };

      if (mode == 4) {
        for (qsizetype i = 0; i + 2 < count && triangles_.size() < MaxTriangles; i += 3) {
          qsizetype a = 0, b = 0, c = 0;
          if (indexAt(i, a) && indexAt(i + 1, b) && indexAt(i + 2, c)) { pushTri(a, b, c); }
        }
      } else if (mode == 5) {
        for (qsizetype i = 0; i + 2 < count && triangles_.size() < MaxTriangles; ++i) {
          qsizetype a = 0, b = 0, c = 0;
          if (indexAt(i, a) && indexAt(i + 1, b) && indexAt(i + 2, c)) {
            if (i % 2 == 0) { pushTri(a, b, c); }
            else { pushTri(b, a, c); }
          }
        }
      } else if (mode == 6 && count >= 3) {
        qsizetype rootIdx = 0;
        if (indexAt(0, rootIdx)) {
          for (qsizetype i = 1; i + 1 < count && triangles_.size() < MaxTriangles; ++i) {
            qsizetype b = 0, c = 0;
            if (indexAt(i, b) && indexAt(i + 1, c)) { pushTri(rootIdx, b, c); }
          }
        }
      }
    }
  };

  const auto nodes = root.value(QStringLiteral("nodes")).toArray();
  const auto scenes = root.value(QStringLiteral("scenes")).toArray();
  std::set<int> visited;
  auto visitNode = [&](auto &&self, int nodeIndex, const QMatrix4x4 &parent, int depth) -> void {
    if (depth > MaxNodeDepth || nodeIndex < 0 || nodeIndex >= nodes.size() || visited.contains(nodeIndex)) {
      return;
    }
    visited.insert(nodeIndex);
    const auto nodeObj = nodes[nodeIndex].toObject();
    const QMatrix4x4 world = parent * nodeLocalMatrix(nodeObj);
    if (nodeObj.contains(QStringLiteral("mesh"))) {
      appendMesh(nodeObj.value(QStringLiteral("mesh")).toInt(-1), world);
    }
    for (const auto &child : nodeObj.value(QStringLiteral("children")).toArray()) {
      self(self, child.toInt(-1), world, depth + 1);
    }
    visited.erase(nodeIndex);
  };

  if (!scenes.isEmpty() && !nodes.isEmpty()) {
    const int sceneIndex = std::clamp(root.value(QStringLiteral("scene")).toInt(0), 0, int(scenes.size()) - 1);
    const auto rootNodes = scenes[sceneIndex].toObject().value(QStringLiteral("nodes")).toArray();
    for (const auto &nodeVal : rootNodes) {
      visitNode(visitNode, nodeVal.toInt(-1), QMatrix4x4{}, 0);
    }
  }
  if (triangles_.empty() && !meshes.isEmpty()) {
    for (int i = 0; i < meshes.size() && triangles_.size() < MaxTriangles; ++i) {
      appendMesh(i, QMatrix4x4{});
    }
  }
  if (triangles_.empty()) {
    fail(QStringLiteral("3D model contains no renderable triangle geometry"));
    return false;
  }
  format_ = detectedFormat;
  return true;
}

bool Model3DView::parseObj(const QByteArray &bytes) {
  std::vector<QVector3D> positions;
  std::vector<QVector3D> normals;
  const auto lines = bytes.split('\n');
  for (const auto &rawLine : lines) {
    if (triangles_.size() >= MaxTriangles) { break; }
    const auto line = rawLine.trimmed();
    if (line.isEmpty() || line.startsWith('#')) { continue; }
    const auto parts = line.split(' ');
    std::vector<QByteArray> tokens;
    tokens.reserve(size_t(parts.size()));
    for (const auto &part : parts) {
      if (!part.isEmpty()) { tokens.push_back(part); }
    }
    if (tokens.empty()) { continue; }
    if (tokens[0] == "v" && tokens.size() >= 4) {
      bool ok0 = false, ok1 = false, ok2 = false;
      const float x = tokens[1].toFloat(&ok0);
      const float y = tokens[2].toFloat(&ok1);
      const float z = tokens[3].toFloat(&ok2);
      if (ok0 && ok1 && ok2 && std::isfinite(x) && std::isfinite(y) && std::isfinite(z)) {
        positions.emplace_back(x, y, z);
      }
    } else if (tokens[0] == "vn" && tokens.size() >= 4) {
      bool ok0 = false, ok1 = false, ok2 = false;
      const float x = tokens[1].toFloat(&ok0);
      const float y = tokens[2].toFloat(&ok1);
      const float z = tokens[3].toFloat(&ok2);
      if (ok0 && ok1 && ok2 && std::isfinite(x) && std::isfinite(y) && std::isfinite(z)) {
        normals.emplace_back(QVector3D(x, y, z).normalized());
      }
    } else if (tokens[0] == "f" && tokens.size() >= 4) {
      struct FaceVert { int v = -1; int n = -1; };
      std::vector<FaceVert> face;
      face.reserve(tokens.size() - 1);
      auto resolveIndex = [](int raw, size_t size) -> int {
        if (raw > 0 && size_t(raw) <= size) { return raw - 1; }
        if (raw < 0 && size_t(-raw) <= size) { return int(size) + raw; }
        return -1;
      };
      for (size_t i = 1; i < tokens.size(); ++i) {
        const auto comps = tokens[i].split('/');
        bool okV = false;
        const int vRaw = comps[0].toInt(&okV);
        if (!okV) { continue; }
        const int vi = resolveIndex(vRaw, positions.size());
        if (vi < 0) { continue; }
        int ni = -1;
        if (comps.size() >= 3 && !comps[2].isEmpty()) {
          bool okN = false;
          const int nRaw = comps[2].toInt(&okN);
          if (okN) { ni = resolveIndex(nRaw, normals.size()); }
        }
        face.push_back({vi, ni});
      }
      for (size_t i = 1; i + 1 < face.size() && triangles_.size() < MaxTriangles; ++i) {
        const auto &a = face[0];
        const auto &b = face[i];
        const auto &c = face[i + 1];
        const auto &p0 = positions[size_t(a.v)];
        const auto &p1 = positions[size_t(b.v)];
        const auto &p2 = positions[size_t(c.v)];
        const QVector3D fn = QVector3D::crossProduct(p1 - p0, p2 - p0).normalized();
        const QVector3D n0 = a.n >= 0 ? normals[size_t(a.n)] : fn;
        const QVector3D n1 = b.n >= 0 ? normals[size_t(b.n)] : fn;
        const QVector3D n2 = c.n >= 0 ? normals[size_t(c.n)] : fn;
        triangles_.push_back({p0, p1, p2, n0, n1, n2, {}, false});
      }
    }
  }
  if (triangles_.empty()) { return false; }
  meshCount_ = 1;
  vertexCount_ = int(positions.size());
  format_ = QStringLiteral("OBJ");
  return true;
}

void Model3DView::normalizeGeometry() {
  if (triangles_.empty()) { return; }
  QVector3D minV(std::numeric_limits<float>::max(), std::numeric_limits<float>::max(), std::numeric_limits<float>::max());
  QVector3D maxV(std::numeric_limits<float>::lowest(), std::numeric_limits<float>::lowest(), std::numeric_limits<float>::lowest());
  auto expand = [&](const QVector3D &p) {
    minV.setX(std::min(minV.x(), p.x()));
    minV.setY(std::min(minV.y(), p.y()));
    minV.setZ(std::min(minV.z(), p.z()));
    maxV.setX(std::max(maxV.x(), p.x()));
    maxV.setY(std::max(maxV.y(), p.y()));
    maxV.setZ(std::max(maxV.z(), p.z()));
  };
  for (const auto &tri : triangles_) {
    expand(tri.v0);
    expand(tri.v1);
    expand(tri.v2);
  }
  const QVector3D center = (minV + maxV) * 0.5F;
  float maxRadiusSq = 0.0F;
  for (const auto &tri : triangles_) {
    maxRadiusSq = std::max(maxRadiusSq, (tri.v0 - center).lengthSquared());
    maxRadiusSq = std::max(maxRadiusSq, (tri.v1 - center).lengthSquared());
    maxRadiusSq = std::max(maxRadiusSq, (tri.v2 - center).lengthSquared());
  }
  const float invScale = maxRadiusSq > 1e-10F ? 1.0F / std::sqrt(maxRadiusSq) : 1.0F;
  for (auto &tri : triangles_) {
    tri.v0 = (tri.v0 - center) * invScale;
    tri.v1 = (tri.v1 - center) * invScale;
    tri.v2 = (tri.v2 - center) * invScale;
  }
  groundY_ = (minV.y() - center.y()) * invScale;
}

// The software rasterizer draws at logical size, so a drag costs the same on every display.
QImage Model3DView::rasterize(qreal /*devicePixelRatio*/) {
  const int w = std::clamp(int(std::lround(width())), 1, MaxRenderDimension);
  const int h = std::clamp(int(std::lround(height())), 1, MaxRenderDimension);
  if (w <= 1 || h <= 1) { return {}; }

  QImage frame(w, h, QImage::Format_ARGB32_Premultiplied);
  frame.fill(backgroundColor_);

  const float yawRad = float(qDegreesToRadians(yaw_));
  const float pitchRad = float(qDegreesToRadians(pitch_));
  const float dist = float(distance_);
  const QVector3D eye(dist * std::cos(pitchRad) * std::sin(yawRad),
                      dist * std::sin(pitchRad),
                      dist * std::cos(pitchRad) * std::cos(yawRad));
  const QVector3D viewDir = (-eye).normalized();

  QMatrix4x4 view;
  view.lookAt(eye, QVector3D(0.0F, 0.0F, 0.0F), QVector3D(0.0F, 1.0F, 0.0F));
  QMatrix4x4 proj;
  proj.perspective(38.0F, float(w) / float(h), 0.1F, 50.0F);
  const QMatrix4x4 mvp = proj * view;

  auto project = [&](const QVector3D &p, QVector3D &screen) -> bool {
    const QVector4D clip = mvp.map(QVector4D(p, 1.0F));
    if (clip.w() <= 0.05F) { return false; }
    const float invW = 1.0F / clip.w();
    const float ndcX = clip.x() * invW;
    const float ndcY = clip.y() * invW;
    const float ndcZ = clip.z() * invW;
    screen = QVector3D((ndcX * 0.5F + 0.5F) * float(w), (0.5F - ndcY * 0.5F) * float(h), ndcZ);
    return true;
  };

  // Subtle ground reference grid.
  {
    QPainter gridPainter(&frame);
    gridPainter.setRenderHint(QPainter::Antialiasing, true);
    QColor subtle = gridColor_;
    subtle.setAlphaF(0.35);
    gridPainter.setPen(QPen(subtle, 1.0));
    constexpr int half = 4;
    constexpr float step = 0.45F;
    const float extent = float(half) * step;
    for (int i = -half; i <= half; ++i) {
      const float c = float(i) * step;
      QVector3D a, b;
      if (project(QVector3D(-extent, groundY_, c), a) && project(QVector3D(extent, groundY_, c), b)) {
        gridPainter.drawLine(QPointF(a.x(), a.y()), QPointF(b.x(), b.y()));
      }
      if (project(QVector3D(c, groundY_, -extent), a) && project(QVector3D(c, groundY_, extent), b)) {
        gridPainter.drawLine(QPointF(a.x(), a.y()), QPointF(b.x(), b.y()));
      }
    }
  }

  if (!triangles_.empty()) {
    if (wireframe_) {
      QPainter wirePainter(&frame);
      wirePainter.setRenderHint(QPainter::Antialiasing, true);
      wirePainter.setPen(QPen(wireColor_, 1.0));
      for (const auto &tri : triangles_) {
        QVector3D s0, s1, s2;
        if (!project(tri.v0, s0) || !project(tri.v1, s1) || !project(tri.v2, s2)) { continue; }
        wirePainter.drawLine(QPointF(s0.x(), s0.y()), QPointF(s1.x(), s1.y()));
        wirePainter.drawLine(QPointF(s1.x(), s1.y()), QPointF(s2.x(), s2.y()));
        wirePainter.drawLine(QPointF(s2.x(), s2.y()), QPointF(s0.x(), s0.y()));
      }
    } else {
      std::vector<float> zbuf(size_t(w) * size_t(h), std::numeric_limits<float>::infinity());
      const QVector3D defaultBase = colorToVec(meshColor_);

      for (const auto &tri : triangles_) {
        QVector3D s0, s1, s2;
        if (!project(tri.v0, s0) || !project(tri.v1, s1) || !project(tri.v2, s2)) { continue; }
        const float area = (s1.x() - s0.x()) * (s2.y() - s0.y()) - (s2.x() - s0.x()) * (s1.y() - s0.y());
        if (std::abs(area) < 1e-4F) { continue; }
        const float invArea = 1.0F / area;

        const int minX = std::max(0, int(std::floor(std::min({s0.x(), s1.x(), s2.x()}))));
        const int maxX = std::min(w - 1, int(std::ceil(std::max({s0.x(), s1.x(), s2.x()}))));
        const int minY = std::max(0, int(std::floor(std::min({s0.y(), s1.y(), s2.y()}))));
        const int maxY = std::min(h - 1, int(std::ceil(std::max({s0.y(), s1.y(), s2.y()}))));
        if (minX > maxX || minY > maxY) { continue; }

        const QVector3D base = tri.hasMaterialColor ? tri.color : defaultBase;
        const QVector3D avgNormal = (tri.n0 + tri.n1 + tri.n2).normalized();
        const QRgb pixel = shadeColor(base, avgNormal, -viewDir);

        for (int y = minY; y <= maxY; ++y) {
          const float py = float(y) + 0.5F;
          auto *scanline = reinterpret_cast<QRgb *>(frame.scanLine(y));
          float *zRow = zbuf.data() + size_t(y) * size_t(w);
          for (int x = minX; x <= maxX; ++x) {
            const float px = float(x) + 0.5F;
            const float w0 = ((s1.x() - px) * (s2.y() - py) - (s2.x() - px) * (s1.y() - py)) * invArea;
            const float w1 = ((s2.x() - px) * (s0.y() - py) - (s0.x() - px) * (s2.y() - py)) * invArea;
            const float w2 = 1.0F - w0 - w1;
            if (w0 < -1e-4F || w1 < -1e-4F || w2 < -1e-4F) { continue; }
            const float z = w0 * s0.z() + w1 * s1.z() + w2 * s2.z();
            if (z >= -1.0F && z < zRow[x]) {
              zRow[x] = z;
              scanline[x] = pixel;
            }
          }
        }
      }
    }
  }

  return frame;
}

} // namespace nodetool::node_editor

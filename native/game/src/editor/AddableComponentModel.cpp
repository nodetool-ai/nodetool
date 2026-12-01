#include "AddableComponentModel.h"
#include "NativeGameComponents.h"
#include "NativeGameReflection.h"
#include "document/Document.h"
#include <QList>
#include <unordered_set>

namespace nodetool::game {
namespace {

QString qstringFromView(std::string_view sv) {
  return QString::fromUtf8(sv.data(), static_cast<qsizetype>(sv.size()));
}

bool isDescriptorInDimension(const schema::components::ComponentDescriptor &desc,
                             bool docIs2D) noexcept {
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  if (docIs2D) {
    return !hasFlag(desc.flags, ComponentFlags::Dim3D);
  }
  return !hasFlag(desc.flags, ComponentFlags::Dim2D);
}

QString reflectionKindString(schema::components::ReflectionTarget target) {
  using schema::components::ReflectionTarget;
  switch (target) {
  case ReflectionTarget::Struct:
    return QStringLiteral("struct");
  case ReflectionTarget::Variant:
    return QStringLiteral("variant");
  case ReflectionTarget::None:
    return QStringLiteral("none");
  }
  return QStringLiteral("none");
}

} // namespace

AddableComponentModel::AddableComponentModel(QObject *parent) : QAbstractListModel(parent) {}

int AddableComponentModel::rowCount(const QModelIndex &parent) const {
  return parent.isValid() ? 0 : static_cast<int>(rows_.size());
}

QVariant AddableComponentModel::data(const QModelIndex &index, int role) const {
  if (!index.isValid() || index.row() < 0 ||
      static_cast<std::size_t>(index.row()) >= rows_.size()) {
    return {};
  }
  const auto &row = rows_[static_cast<std::size_t>(index.row())];
  switch (role) {
  case Qt::DisplayRole:
  case DisplayNameRole:
    return row.displayName;
  case ComponentKeyRole:
    return row.componentKey;
  case ReflectionKindRole:
    return row.reflectionKind;
  case CustomWidgetRole:
    return row.customWidget;
  case RequiresEditorInputRole:
    return row.requiresEditorInput;
  case RequiresEnvironmentRole:
    return row.requiresEnvironment;
  case DefaultVariantRole:
    return row.defaultVariant;
  case VariantOptionsRole:
    return row.variantOptions;
  case HasVariantsRole:
    return row.hasVariants;
  default:
    return {};
  }
}

QHash<int, QByteArray> AddableComponentModel::roleNames() const {
  return {
      {ComponentKeyRole, QByteArrayLiteral("componentKey")},
      {DisplayNameRole, QByteArrayLiteral("displayName")},
      {ReflectionKindRole, QByteArrayLiteral("reflectionKind")},
      {CustomWidgetRole, QByteArrayLiteral("customWidget")},
      {RequiresEditorInputRole, QByteArrayLiteral("requiresEditorInput")},
      {RequiresEnvironmentRole, QByteArrayLiteral("requiresEnvironment")},
      {DefaultVariantRole, QByteArrayLiteral("defaultVariant")},
      {VariantOptionsRole, QByteArrayLiteral("variantOptions")},
      {HasVariantsRole, QByteArrayLiteral("hasVariants")},
  };
}

void AddableComponentModel::sync(const schema::NativeGameDocument *document, const QString &sceneId,
                                 const QString &entityId) {
  using schema::components::AuthoredComponentId;
  using schema::components::ComponentFlags;
  using schema::components::hasFlag;
  using schema::components::ReflectionTarget;

  std::vector<Row> next;
  if (document != nullptr && !sceneId.isEmpty() && !entityId.isEmpty()) {
    const bool docIs2D = std::holds_alternative<schema::NativeGame2dDocument>(*document);
    const std::string sceneStr = sceneId.toStdString();
    const std::string entityStr = entityId.toStdString();
    for (const auto &desc : schema::components::allAuthoredComponents()) {
      if (!isDescriptorInDimension(desc, docIs2D)) {
        continue;
      }
      if (!hasFlag(desc.flags, ComponentFlags::Removable) ||
          hasFlag(desc.flags, ComponentFlags::Required) ||
          desc.id == AuthoredComponentId::PrefabInstance) {
        continue;
      }
      if (!canAttachComponent(*document, sceneStr, entityStr, desc.id).allowed) {
        continue;
      }
      QStringList variantOptions;
      if (desc.reflectionKind == ReflectionTarget::Variant) {
        if (const auto variantMeta = schema::reflect::findVariantMeta(desc.reflectionName)) {
          for (const auto &opt : variantMeta->options) {
            for (const auto disc : opt.discriminatorValues) {
              variantOptions.push_back(qstringFromView(disc));
            }
          }
        }
      }
      next.push_back(Row{
          .componentKey = qstringFromView(desc.key),
          .displayName = qstringFromView(desc.displayName),
          .reflectionKind = reflectionKindString(desc.reflectionKind),
          .customWidget = hasFlag(desc.flags, ComponentFlags::CustomWidget),
          .requiresEditorInput = hasFlag(desc.flags, ComponentFlags::RequiresEditorInput),
          .requiresEnvironment = hasFlag(desc.flags, ComponentFlags::RequiresEnvironment),
          .defaultVariant = qstringFromView(desc.defaultVariant),
          .variantOptions = std::move(variantOptions),
          .hasVariants = (desc.reflectionKind == ReflectionTarget::Variant),
      });
    }
  }

  const int oldCount = static_cast<int>(rows_.size());

  auto emitIfChanged = [this](int rowIdx, Row &cur, const Row &target) {
    QList<int> changed;
    if (cur.displayName != target.displayName) {
      cur.displayName = target.displayName;
      changed.push_back(DisplayNameRole);
      changed.push_back(Qt::DisplayRole);
    }
    if (cur.reflectionKind != target.reflectionKind) {
      cur.reflectionKind = target.reflectionKind;
      changed.push_back(ReflectionKindRole);
    }
    if (cur.customWidget != target.customWidget) {
      cur.customWidget = target.customWidget;
      changed.push_back(CustomWidgetRole);
    }
    if (cur.requiresEditorInput != target.requiresEditorInput) {
      cur.requiresEditorInput = target.requiresEditorInput;
      changed.push_back(RequiresEditorInputRole);
    }
    if (cur.requiresEnvironment != target.requiresEnvironment) {
      cur.requiresEnvironment = target.requiresEnvironment;
      changed.push_back(RequiresEnvironmentRole);
    }
    if (cur.defaultVariant != target.defaultVariant) {
      cur.defaultVariant = target.defaultVariant;
      changed.push_back(DefaultVariantRole);
    }
    if (cur.variantOptions != target.variantOptions) {
      cur.variantOptions = target.variantOptions;
      changed.push_back(VariantOptionsRole);
    }
    if (cur.hasVariants != target.hasVariants) {
      cur.hasVariants = target.hasVariants;
      changed.push_back(HasVariantsRole);
    }
    if (!changed.isEmpty()) {
      const QModelIndex idx = index(rowIdx, 0);
      emit dataChanged(idx, idx, changed);
    }
  };

  bool sameKeys = (rows_.size() == next.size());
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      if (rows_[i].componentKey != next[i].componentKey) {
        sameKeys = false;
        break;
      }
    }
  }
  if (sameKeys) {
    for (std::size_t i = 0; i < rows_.size(); ++i) {
      emitIfChanged(static_cast<int>(i), rows_[i], next[i]);
    }
    return;
  }

  std::unordered_set<QString> nextKeys;
  nextKeys.reserve(next.size());
  for (const auto &row : next) {
    nextKeys.insert(row.componentKey);
  }
  for (int i = static_cast<int>(rows_.size()) - 1; i >= 0; --i) {
    if (!nextKeys.contains(rows_[static_cast<std::size_t>(i)].componentKey)) {
      int start = i;
      while (start > 0 &&
             !nextKeys.contains(rows_[static_cast<std::size_t>(start - 1)].componentKey)) {
        --start;
      }
      beginRemoveRows(QModelIndex(), start, i);
      rows_.erase(rows_.begin() + start, rows_.begin() + i + 1);
      endRemoveRows();
      i = start;
    }
  }

  for (std::size_t i = 0; i < next.size(); ++i) {
    const int pos = static_cast<int>(i);
    if (i < rows_.size() && rows_[i].componentKey == next[i].componentKey) {
      emitIfChanged(pos, rows_[i], next[i]);
      continue;
    }
    int existing = -1;
    for (std::size_t j = i + 1; j < rows_.size(); ++j) {
      if (rows_[j].componentKey == next[i].componentKey) {
        existing = static_cast<int>(j);
        break;
      }
    }
    if (existing >= 0) {
      beginMoveRows(QModelIndex(), existing, existing, QModelIndex(), pos);
      Row moved = std::move(rows_[static_cast<std::size_t>(existing)]);
      rows_.erase(rows_.begin() + existing);
      rows_.insert(rows_.begin() + pos, std::move(moved));
      endMoveRows();
      emitIfChanged(pos, rows_[i], next[i]);
    } else {
      beginInsertRows(QModelIndex(), pos, pos);
      rows_.insert(rows_.begin() + pos, next[i]);
      endInsertRows();
    }
  }

  if (static_cast<int>(rows_.size()) != oldCount) {
    emit countChanged();
  }
}

} // namespace nodetool::game

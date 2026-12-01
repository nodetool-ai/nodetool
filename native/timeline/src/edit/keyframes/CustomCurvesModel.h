#pragma once

#include <QAbstractListModel>
#include <QString>
#include <QStringList>
#include <QVariant>
#include <QVariantList>
#include <QtQmlIntegration/qqmlintegration.h>

#include <memory>
#include <vector>

// GUI thread only. Row-level keyframe list owned by CustomCurvesModel.
class CustomKeyframesModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    QML_UNCREATABLE("Owned by CustomCurvesModel")
    Q_PROPERTY(int count READ count NOTIFY countChanged)
public:
    enum Roles {
        TimeRole = Qt::UserRole + 1,
        TimeTextRole,
        SourceMsRole,
        ValueRole,
        ValueTextRole,
        EasingRole,
        CanDeleteRole,
    };

    struct Row {
        double t = 0.0;
        double sourceMs = 0.0;
        double value = 0.0;
        QString timeText;
        QString valueText;
        QString easing;
        bool operator==(const Row&) const = default;
    };

    explicit CustomKeyframesModel(QObject* parent = nullptr);
    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;
    int count() const { return static_cast<int>(m_rows.size()); }

    void sync(const QVariantList& keyframes, bool sourceAnchored);

signals:
    void countChanged();

private:
    std::vector<Row> m_rows;
};

// GUI thread only. Row-level custom-curve model backing KeyframeClipCustomCurves.qml.
// Replaces the two nested JS-array Repeaters so editing a keyframe notifies only the changed row.
class CustomCurvesModel : public QAbstractListModel {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QVariant custom READ custom WRITE setCustom NOTIFY customChanged)
    Q_PROPERTY(bool sourceAnchored READ sourceAnchored WRITE setSourceAnchored NOTIFY sourceAnchoredChanged)
    Q_PROPERTY(bool baked READ baked NOTIFY bakedChanged)
    Q_PROPERTY(QString validationError READ validationError NOTIFY validationErrorChanged)
    Q_PROPERTY(bool canAddCurve READ canAddCurve NOTIFY canAddCurveChanged)
    Q_PROPERTY(QStringList properties READ properties CONSTANT)
    Q_PROPERTY(QVariantList propertyOptions READ propertyOptions CONSTANT)
public:
    enum Roles {
        PropertyRole = Qt::UserRole + 1,
        KeyframesModelRole,
    };

    explicit CustomCurvesModel(QObject* parent = nullptr);
    ~CustomCurvesModel() override;

    int rowCount(const QModelIndex& parent = {}) const override;
    QVariant data(const QModelIndex& index, int role = Qt::DisplayRole) const override;
    QHash<int, QByteArray> roleNames() const override;

    QVariant custom() const { return m_custom; }
    void setCustom(const QVariant& custom);
    bool sourceAnchored() const { return m_sourceAnchored; }
    void setSourceAnchored(bool sourceAnchored);
    bool baked() const { return m_baked; }
    QString validationError() const { return m_validationError; }
    bool canAddCurve() const { return m_canAddCurve; }
    QStringList properties() const;
    QVariantList propertyOptions() const;

    Q_INVOKABLE QString curveError(const QVariant& input) const;
    Q_INVOKABLE QString firstUnusedProperty() const;

signals:
    void customChanged();
    void sourceAnchoredChanged();
    void bakedChanged();
    void validationErrorChanged();
    void canAddCurveChanged();

private:
    struct CurveEntry {
        QString property;
        std::unique_ptr<CustomKeyframesModel> keyframes;
    };

    void sync();

    QVariant m_custom;
    bool m_sourceAnchored = false;
    bool m_baked = false;
    QString m_validationError;
    bool m_canAddCurve = true;
    std::vector<CurveEntry> m_curves;
};

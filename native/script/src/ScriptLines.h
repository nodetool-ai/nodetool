#pragma once
#include <QObject>
#include <QStringList>
#include <QVariant>
#include <QtQmlIntegration/qqmlintegration.h>

class StoryWorkspace;

// Keep the full resource in C++. JavaScript numbers cannot represent every
// integer in the script's extension fields.
class ScriptLines : public QObject {
    Q_OBJECT
    Q_MOC_INCLUDE("StoryWorkspace.h")
    QML_ELEMENT
    QML_SINGLETON
public:
    using QObject::QObject;
    Q_INVOKABLE QVariantList rows(StoryWorkspace* workspace) const;
    Q_INVOKABLE bool setLineTexts(StoryWorkspace* workspace, const QStringList& lineIds, const QStringList& texts) const;
    Q_INVOKABLE bool addLine(StoryWorkspace* workspace) const;
};

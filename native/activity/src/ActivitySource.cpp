#include "ActivitySource.h"

ActivitySource::ActivitySource(QObject* parent) : QObject(parent) {}
ActivitySource::~ActivitySource() = default;
void ActivitySource::setActive(bool value) {
    if (m_active == value) { return; }
    m_active = value;
    activeUpdated(value);
    emit activeChanged();
}

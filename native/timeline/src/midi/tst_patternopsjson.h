#pragma once
// Test only: runs a step pattern op on a JSON document, for the tests that
// build their documents as JSON. The op itself runs on the typed document.
#include "midi/PatternOps.h"
#include "model/DocumentEdit.h"

#include <QJsonObject>

#include <memory>

namespace nt::midi::testing {

struct JsonOpOutcome {
    bool ok = false;
    bool mutated = false;
    QJsonObject nextDocument;  // the normalized next document, or the input when nothing changed
    QJsonObject result;
    QString error;
};

inline JsonOpOutcome runStepPatternOpJson(const QJsonObject& document, const QString& name, const QJsonObject& args) {
    const auto root = std::make_shared<const schema::Document>(app::parseAndNormalizeDocument(document));
    const auto out = runStepPatternOp(root, name, args);
    return {out.ok, static_cast<bool>(out.root), out.root ? out.root->toJson() : document, out.result, out.error};
}

}  // namespace nt::midi::testing

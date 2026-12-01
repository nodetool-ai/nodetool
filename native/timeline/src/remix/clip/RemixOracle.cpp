// A command line over the remix edits for the web conformance test: each request is
// {op: "remix" | "revert", raw, payload} and each answer is the document after it.
#include "app/EditRegistry.h"
#include "remix/clip/RemixEdit.h"

#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <cstdio>

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    if (argc != 2) { return 1; }
    QJsonArray output;
    for (const auto& item : QJsonDocument::fromJson(QByteArray(argv[1])).array()) {
        const auto request = item.toObject();
        const auto raw = request.value("raw").toObject();
        const auto payload = request.value("payload").toObject();
        const auto op = request.value("op").toString();
        if (op != "remix" && op != "revert") { return 2; }
        const auto root = std::make_shared<const nt::schema::Document>(nt::app::parseAndNormalizeDocument(raw));
        const auto result = op == "remix" ? nt::remix::typed::applyRemix(root, payload) : nt::remix::typed::revertRemix(root, payload);
        output.append(QJsonObject{{"raw", (result.root ? result.root : root)->toJson()}, {"changed", result.root != nullptr}});
    }
    std::printf("%s\n", QJsonDocument(output).toJson(QJsonDocument::Compact).constData());
}

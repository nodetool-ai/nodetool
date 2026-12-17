#include "DockConformance.h"
#include "TimelineDockPolicy.h"

#include <QCoreApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <exception>
#include <iostream>
#include <string>

// Single-request JSON bridge to the timeline dock policy for dock-conformance.mjs.
// The timeline adds workspaceNames, webWorkspaceNames and valid to the shared oracle.
namespace {

int run(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    const DockHostPolicy policy = nt::dock::makeTimelineDockPolicy();
    std::string line;
    if (!std::getline(std::cin, line)) { return 1; }
    const auto request = QJsonDocument::fromJson(QByteArray::fromStdString(line)).object();
    const auto method = request.value("method").toString();
    const auto args = request.value("args").toArray();
    QJsonObject response;
    if (method == "workspaceNames") {
        response.insert("value", QJsonArray::fromStringList(nt::dock::workspaceNames()));
    } else if (method == "webWorkspaceNames") {
        response.insert("value", QJsonArray::fromStringList(nt::dock::webWorkspaceNames()));
    } else if (method == "valid") {
        const auto parsed = parseDockLayoutJson(args.at(0));
        response.insert("value", parsed.has_value() && isValid(*parsed, policy));
    } else {
        response = dockConformanceResponse(request, policy);
    }
    std::cout << QJsonDocument(response).toJson(QJsonDocument::Compact).toStdString() << '\n';
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    try {
        return run(argc, argv);
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}

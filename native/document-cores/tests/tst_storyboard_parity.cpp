#include "storyboard/storyboard_core.h"
#include <nodetool/protocol/generated/storyboards_validators.h>
#include <exception>
#include <fstream>
#include <iostream>

int main(int argc, char** argv) try {
    if (argc != 2) { return 1; }
    std::ifstream input(argv[1]);
    const auto corpus = nlohmann::json::parse(input);
    if (corpus.at("cases").empty()) { return 1; }
    int failures = 0;
    for (const auto& test : corpus.at("cases")) {
        auto document = corpus.at("base");
        if (test.contains("document")) { document.update(test.at("document")); }
        if (test.contains("shot")) { document.at("shots").at(0).update(test.at("shot")); }
        const bool expected = test.at("valid").get<bool>();
        const auto protocol = nodetool::protocol::storyboards::validate_storyboardDocument(document);
        nodetool::document_cores::storyboard::StoryboardDocumentCore core;
        const auto result = core.init(document.dump());
        if (protocol.success != expected || result.ok != expected) {
            std::cerr << test.dump() << " protocol=" << protocol.success << " core=" << result.ok << '\n';
            ++failures;
        }
    }
    return failures == 0 ? 0 : 1;
} catch (const std::exception& error) {
    std::cerr << "Could not run storyboard parity checks. " << error.what() << '\n';
    return 1;
} catch (...) {
    return 1;
}

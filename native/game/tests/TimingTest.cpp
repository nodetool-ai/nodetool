#include "core/Session.h"
#include <cmath>
#include <iostream>
using namespace nodetool::game;
int main() {
  try {
    const Json document = {
        {"engine", "native-cpp-1"},
        {"schemaVersion", 4},
        {"dimension", "3d"},
        {"id", "timing"},
        {"title", "Timing"},
        {"initialSceneId", "scene"},
        {"scenes",
         Json::array(
             {{{"id", "scene"},
               {"entities",
                Json::array({{{"id", "player"},
                              {"behaviors",
                               Json::array({{{"id", "script"},
                                             {"scriptId", "script"}}})}}})}}})},
        {"scripts",
         Json::array({{{"id", "script"},
                       {"source", "i=>({state:{random:i.random()},commands:[{"
                                  "kind:'score',amount:1}]})"}}})}};
    Session measured(document, 123), reference(document, 123);
    measured.recordTimings(true);
    for (int tick = 0; tick < 10; ++tick) {
      if (measured.step() != reference.step()) {
        throw std::runtime_error("Timing changed committed presentation");
      }
    }
    if (measured.snapshot().at("states") != reference.snapshot().at("states") ||
        measured.snapshot().contains("timings")) {
      throw std::runtime_error("Timing leaked into simulation state");
    }
    const auto &typedMeasured = measured.timingsTyped();
    const auto &typedReference = reference.timingsTyped();
    if (!typedMeasured.recorded || typedReference.recorded) {
      throw std::runtime_error("Invalid timingsTyped().recorded contract");
    }
    const auto validMs = [](double value) {
      return std::isfinite(value) && value >= 0.0;
    };
    if (!validMs(typedMeasured.inputMs) ||
        !validMs(typedMeasured.checkpointMs) ||
        !validMs(typedMeasured.scriptsMs) ||
        !validMs(typedMeasured.commandsMs) ||
        !validMs(typedMeasured.physicsMs) ||
        !validMs(typedMeasured.spatialSyncMs) ||
        !validMs(typedMeasured.lateUpdateMs) ||
        !validMs(typedMeasured.gameplayMs) ||
        !validMs(typedMeasured.presentationMs) ||
        !validMs(typedMeasured.totalMs)) {
      throw std::runtime_error("Invalid timingsTyped() phase duration");
    }
    const Json measuredJson = measured.timings();
    const Json referenceJson = reference.timings();
    if (!referenceJson.empty() || measuredJson.size() != 10 ||
        measuredJson.at("inputMs").get<double>() != typedMeasured.inputMs ||
        measuredJson.at("checkpointMs").get<double>() !=
            typedMeasured.checkpointMs ||
        measuredJson.at("scriptsMs").get<double>() != typedMeasured.scriptsMs ||
        measuredJson.at("commandsMs").get<double>() !=
            typedMeasured.commandsMs ||
        measuredJson.at("physicsMs").get<double>() != typedMeasured.physicsMs ||
        measuredJson.at("spatialSyncMs").get<double>() !=
            typedMeasured.spatialSyncMs ||
        measuredJson.at("lateUpdateMs").get<double>() !=
            typedMeasured.lateUpdateMs ||
        measuredJson.at("gameplayMs").get<double>() !=
            typedMeasured.gameplayMs ||
        measuredJson.at("presentationMs").get<double>() !=
            typedMeasured.presentationMs ||
        measuredJson.at("totalMs").get<double>() != typedMeasured.totalMs) {
      throw std::runtime_error("Invalid opt-in timing JSON parity contract");
    }
    std::cout << "Opt-in timings preserve simulation state\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}

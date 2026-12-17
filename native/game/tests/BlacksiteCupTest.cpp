#include "server/MatchServer.h"
#include <array>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>

using namespace nodetool::game::server;

namespace {
void require(bool valid, const char *reason) {
  if (!valid) {
    throw std::runtime_error(reason);
  }
}

double number(const ServerTickOutput &frame, const std::string &id, const std::string &key) {
  for (const auto &entity : frame.authoritativeEntities) {
    if (entity.entityId == id) {
      for (const auto &prop : entity.props) {
        if (prop.prop.key == key) {
          return prop.prop.numberValue;
        }
      }
    }
  }
  throw std::runtime_error("Missing property " + id + "." + key);
}
} // namespace

int main(int argc, char **argv) {
  try {
    require(argc == 2, "Expected a BLACKSITE document");
    SessionMatchSimulation sim(MatchServer::loadDocumentFromFile(argv[1]));
    sim.onPlayerJoin(41, 0);
    sim.onPlayerJoin(42, 1);
    std::array<ServerPlayerInput, 2> inputs{};
    inputs[0].playerId = 41;
    inputs[1].playerId = 42;
    auto step = [&](bool start, bool other, bool fire = false) {
      inputs[0].actions = {{"start", start}, {"fire", fire}};
      inputs[1].actions = {{"start", other}};
      ++inputs[0].inputSeq;
      ++inputs[1].inputSeq;
      return sim.step(inputs);
    };
    step(false, true);
    auto frame = step(false, false);
    require(number(frame, "match", "phase") == 0, "Non-host started cup");
    require(number(frame, "match", "host") == 1, "Missing host");
    step(true, false);
    frame = step(false, false);
    require(number(frame, "match", "phase") == 1, "Countdown did not start");
    for (int i = 0; i < 180; ++i) {
      frame = step(false, false);
    }
    require(number(frame, "match", "phase") == 2, "Round did not start");
    step(false, false, true);
    frame = step(false, false);
    require(number(frame, "player_1", "ammo") == 17, "Shot did not consume ammo");
    require(number(frame, "player_1", "impact") == 1 &&
                std::abs(number(frame, "player_1", "endZ") + 33.5) < 0.01,
            "The opening tracer must stop at the far wall");
    for (const auto &entity : frame.authoritativeEntities) {
      if (entity.entityId == "player_1") {
        for (const auto &property : entity.props) {
          require(property.prop.key != "focus", "Undeclared bot state was published");
          if (property.prop.key == "ammo") {
            require(property.audience == nodetool::game::replication::PropAudience::Owner,
                    "Ammo must be private");
          }
        }
      }
    }
    sim.onPlayerLeave(42);
    step(false, false);
    frame = step(false, false);
    require(number(frame, "player_2", "shield") > 0, "Bot failed to take over");
    int rounds = 0;
    bool verifiedTakeoverClear = false;
    bool verifiedRoundResetClear = false;
    double prevPhase = number(frame, "match", "phase");
    for (int i = 0; i < 18000; ++i) {
      frame = step(false, false);
      if (!verifiedTakeoverClear && number(frame, "match", "phase") == 2) {
        for (int slot = 1; slot < 6; ++slot) {
          const auto id = "player_" + std::to_string(slot + 1);
          if (number(frame, id, "shot") > 0 && number(frame, id, "hit") > 0) {
            sim.onPlayerJoin(44, static_cast<std::uint16_t>(slot));
            step(false, false);
            frame = step(false, false);
            require(number(frame, "match", "phase") == 2,
                    "Match left live phase during takeover check");
            require(number(frame, id, "shot") == 0 && number(frame, id, "hit") == 0,
                    "Human takeover carried over stale shot/hit ticks");
            sim.onPlayerLeave(44);
            step(false, false);
            frame = step(false, false);
            verifiedTakeoverClear = true;
            break;
          }
        }
      }
      const auto phase = number(frame, "match", "phase");
      if (!verifiedRoundResetClear && prevPhase == 3 && phase == 1) {
        for (int j = 1; j <= 6; ++j) {
          const auto id = "player_" + std::to_string(j);
          require(number(frame, id, "shot") == 0 && number(frame, id, "hit") == 0,
                  "Round reset carried over stale shot/hit ticks");
        }
        verifiedRoundResetClear = true;
      }
      prevPhase = phase;
      if ((phase == 3 || phase == 4) && number(frame, "match", "round") > rounds) {
        ++rounds;
        int points = 0;
        int frags = 0;
        for (int j = 1; j <= 6; ++j) {
          const auto id = "player_" + std::to_string(j);
          points += static_cast<int>(number(frame, id, "points"));
          frags += static_cast<int>(number(frame, id, "frags"));
        }
        std::cout << "Round " << rounds << " tick " << frame.tick << " frags " << frags
                  << " points " << points << std::endl;
        require(points == 28 * rounds && frags > 0, "Missing awards or bot combat");
      }
      if (phase == 4) {
        break;
      }
    }
    require(verifiedTakeoverClear, "No bot landed a hit to verify takeover shot/hit reset");
    require(verifiedRoundResetClear, "Did not observe round reset to verify shot/hit reset");
    require(rounds == 3 && number(frame, "match", "phase") == 4, "No champion");
    step(true, false);
    frame = step(false, false);
    require(number(frame, "match", "phase") == 1 && number(frame, "player_1", "points") == 0,
            "Rematch did not reset");
    sim.onPlayerJoin(42, 1);
    step(false, false);
    sim.onPlayerLeave(41);
    step(false, false);
    frame = step(false, false);
    require(number(frame, "match", "host") == 2, "Host did not transfer");
    sim.onPlayerJoin(43, 0);
    step(false, false);
    frame = step(false, false);
    require(number(frame, "match", "host") == 2, "Late join displaced the host");
    return 0;
  } catch (const std::exception &e) {
    std::cerr << e.what() << '\n';
    return 1;
  }
}

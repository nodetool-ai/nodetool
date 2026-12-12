# Pure portable networking layer: zero Qt, zero GPU, zero JSON, zero game_core.
add_library(game_network STATIC
  src/network/Protocol.cpp
  src/network/InMemoryTransport.cpp
  src/network/WebSocketTransport.cpp)
target_link_libraries(game_network
  PUBLIC game_types
  PRIVATE Threads::Threads)
if(WIN32)
  target_link_libraries(game_network PRIVATE ws2_32)
endif()

# Pure portable replication, prediction, reconciliation, interpolation & client library:
# zero Qt, zero GPU, zero JSON, zero game_core, zero script VM.
add_library(game_replication STATIC
  src/replication/ReplicationCodec.cpp
  src/replication/ServerReplicator.cpp
  src/multiplayer/ClockSync.cpp
  src/multiplayer/ClientPredictor.cpp
  src/multiplayer/RemoteInterpolator.cpp
  src/multiplayer/MultiplayerClient.cpp)
target_link_libraries(game_replication
  PUBLIC game_network game_physics)

# Qt-free authoritative match host library.
add_library(game_server_lib STATIC
  src/server/MatchServer.cpp)
target_link_libraries(game_server_lib
  PUBLIC game_replication game_network game_core Threads::Threads)

# Standalone Qt-free dedicated server executable.
add_executable(game-server src/server/main.cpp)
target_link_libraries(game-server PRIVATE game_server_lib Threads::Threads)
target_compile_definitions(game-server PRIVATE GAME_BUILD_CONFIGURATION="$<CONFIG>")
install(TARGETS game-server RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})

if(BUILD_TESTING)
  add_executable(game-network-tests tests/NetworkServerTest.cpp)
  target_link_libraries(game-network-tests PRIVATE game_server_lib Threads::Threads)
  target_compile_definitions(game-network-tests PRIVATE
    GAME_PLAYGROUND_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground.json"
    GAME_ARENA2D_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-2d.json")
  add_test(NAME native-game-network COMMAND game-network-tests)
  set_tests_properties(native-game-network PROPERTIES LABELS "core;network")

  add_executable(game-replication-tests tests/ReplicationPredictionTest.cpp)
  target_link_libraries(game-replication-tests PRIVATE game_server_lib Threads::Threads)
  target_compile_definitions(game-replication-tests PRIVATE
    GAME_PLAYGROUND_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground.json"
    GAME_ARENA2D_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-2d.json")
  add_test(NAME native-game-replication COMMAND game-replication-tests)
  set_tests_properties(native-game-replication PROPERTIES LABELS "core;network;replication")
endif()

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

if(TARGET game-player)
  target_link_libraries(game-player PRIVATE game_replication)
endif()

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
  add_executable(game-blacksite-cup-tests tests/BlacksiteCupTest.cpp)
  target_link_libraries(game-blacksite-cup-tests PRIVATE game_server_lib)
  set(cup_dir "${CMAKE_CURRENT_BINARY_DIR}/blacksite-test")
  add_test(NAME native-game-blacksite-prepare COMMAND ${GAME_NODE_EXECUTABLE}
    "${CMAKE_CURRENT_SOURCE_DIR}/samples/blacksite/build.mjs" "${cup_dir}" --simulation)
  set_tests_properties(native-game-blacksite-prepare PROPERTIES FIXTURES_SETUP cup LABELS network)
  add_test(NAME native-game-blacksite-cup COMMAND game-blacksite-cup-tests "${cup_dir}/game.json")
  set_tests_properties(native-game-blacksite-cup PROPERTIES FIXTURES_REQUIRED cup LABELS network)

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

  add_executable(game-multiplayer-playground-tests
    tests/MultiplayerPlaygroundTest.cpp
    src/platform/android/AndroidInputAdapter.cpp
    src/platform/android/AndroidAudioAdapter.cpp
    src/platform/android/AndroidGraphicsHost.cpp
    src/platform/android/AndroidPlatformAdapter.cpp)
  target_link_libraries(game-multiplayer-playground-tests PRIVATE game_server_lib Threads::Threads)
  target_compile_definitions(game-multiplayer-playground-tests PRIVATE
    GAME_PLAYGROUND_FULL_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground-full.json"
    GAME_PLAYGROUND_BASELINE_FIXTURE="${CMAKE_CURRENT_SOURCE_DIR}/benchmarks/multiplayer-playground.json")
  add_test(NAME native-game-multiplayer-playground COMMAND game-multiplayer-playground-tests)
  set_tests_properties(native-game-multiplayer-playground PROPERTIES LABELS "core;network;replication;playground")
endif()

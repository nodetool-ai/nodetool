set(GAME_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/..")

add_library(game_types STATIC
  ${GAME_SOURCE_DIR}/src/core/Error.cpp
  ${GAME_SOURCE_DIR}/src/core/ScriptValue.cpp)
target_include_directories(game_types PUBLIC ${GAME_SOURCE_DIR}/src ${GAME_SOURCE_DIR}/generated)
target_compile_features(game_types PUBLIC cxx_std_20)

set(OBJECT_LAYER_BITS 32 CACHE STRING "Native game collision layer encoding" FORCE)
option(GAME_BUILD_DEPENDENCY_PROBES "Build Luau and Jolt dependency probes" ON)
include(${GAME_SOURCE_DIR}/cmake/Dependencies.cmake)

add_library(game_scene STATIC
  ${GAME_SOURCE_DIR}/src/scene/SceneRegistry.cpp
  ${GAME_SOURCE_DIR}/src/scene/ComponentRegistry.cpp)
target_link_libraries(game_scene PUBLIC game_types EnTT::EnTT)

add_library(game_boundary_json STATIC
  ${GAME_SOURCE_DIR}/generated/NativeGameTypes.cpp
  ${GAME_SOURCE_DIR}/src/boundary/RuntimeJsonCodec.cpp
  ${GAME_SOURCE_DIR}/src/document/Schema.cpp)
file(READ "${GAME_SOURCE_DIR}/generated/document.schema.json" GAME_DOCUMENT_SCHEMA)
file(READ "${GAME_SOURCE_DIR}/generated/transaction.schema.json" GAME_TRANSACTION_SCHEMA)
file(READ "${GAME_SOURCE_DIR}/generated/transaction2d.schema.json" GAME_TRANSACTION2D_SCHEMA)
configure_file(${GAME_SOURCE_DIR}/src/document/EmbeddedSchemas.h.in generated/EmbeddedSchemas.h @ONLY)
target_include_directories(game_boundary_json PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/generated")
target_link_libraries(game_boundary_json PUBLIC game_types nlohmann_json::nlohmann_json)

add_library(game_physics STATIC
  ${GAME_SOURCE_DIR}/src/physics/CharacterMotor.cpp
  ${GAME_SOURCE_DIR}/src/physics/World.cpp
  ${GAME_SOURCE_DIR}/src/physics/WorldRtti.cpp
  ${GAME_SOURCE_DIR}/src/physics/SpatialWorld.cpp
  ${GAME_SOURCE_DIR}/src/physics/World2D.cpp)
# Jolt disables C++ RTTI. Match its virtual-type interface in the owning source.
if(MSVC)
  set_source_files_properties(${GAME_SOURCE_DIR}/src/physics/World.cpp PROPERTIES COMPILE_OPTIONS /GR-)
else()
  set_source_files_properties(${GAME_SOURCE_DIR}/src/physics/World.cpp PROPERTIES COMPILE_OPTIONS -fno-rtti)
endif()
target_link_libraries(game_physics PUBLIC game_types Jolt)

add_library(game_presentation STATIC
  ${GAME_SOURCE_DIR}/src/core/VisualHierarchy3D.cpp
  ${GAME_SOURCE_DIR}/src/presentation/Particles3D.cpp)
target_link_libraries(game_presentation PUBLIC game_types)

add_library(game_document STATIC
  ${GAME_SOURCE_DIR}/src/document/Document.cpp)
target_link_libraries(game_document
  PUBLIC game_types game_boundary_json
  PRIVATE game_physics game_presentation)

include(${GAME_SOURCE_DIR}/cmake/Scripts.cmake)
include(${GAME_SOURCE_DIR}/cmake/Assets.cmake)

add_library(game_core STATIC
  ${GAME_SOURCE_DIR}/src/core/Session.cpp)
target_link_libraries(game_core PUBLIC
  game_document
  game_scene
  game_physics
  game_presentation
  game_scripts
  game_assets)

add_library(game_service STATIC ${GAME_SOURCE_DIR}/src/service/Dispatcher.cpp)
target_link_libraries(game_service PUBLIC game_core)

# Portable multiplayer wire protocol, replication codec, prediction, interpolation, and client
# (zero Qt, zero GPU, zero JSON, zero POSIX sockets, zero native threads).
add_library(game_multiplayer_client STATIC
  ${GAME_SOURCE_DIR}/src/network/Protocol.cpp
  ${GAME_SOURCE_DIR}/src/replication/ReplicationCodec.cpp
  ${GAME_SOURCE_DIR}/src/multiplayer/ClockSync.cpp
  ${GAME_SOURCE_DIR}/src/multiplayer/ClientPredictor.cpp
  ${GAME_SOURCE_DIR}/src/multiplayer/RemoteInterpolator.cpp
  ${GAME_SOURCE_DIR}/src/multiplayer/MultiplayerClient.cpp)
target_link_libraries(game_multiplayer_client PUBLIC game_types game_physics)

add_library(game_browser_bridge STATIC
  ${GAME_SOURCE_DIR}/src/browser/BinaryFrame.cpp
  ${GAME_SOURCE_DIR}/src/browser/Bridge.cpp
  ${GAME_SOURCE_DIR}/src/browser/Model.cpp)
target_link_libraries(game_browser_bridge PUBLIC game_service game_multiplayer_client)

if(BUILD_TESTING)
  add_executable(game-scene-registry-tests ${GAME_SOURCE_DIR}/tests/SceneRegistryTest.cpp)
  target_link_libraries(game-scene-registry-tests PRIVATE game_scene)
  add_test(NAME native-game-scene-registry COMMAND game-scene-registry-tests)
  set_tests_properties(native-game-scene-registry PROPERTIES LABELS "core;scene")

  add_executable(game-physics-expansion-tests ${GAME_SOURCE_DIR}/tests/PhysicsExpansionTest.cpp)
  target_link_libraries(game-physics-expansion-tests PRIVATE game_physics)
  add_test(NAME native-game-physics-expansion COMMAND game-physics-expansion-tests)
  set_tests_properties(native-game-physics-expansion PROPERTIES LABELS "core;physics")

  add_executable(game-particles3d-tests ${GAME_SOURCE_DIR}/tests/Particles3DTest.cpp)
  target_link_libraries(game-particles3d-tests PRIVATE game_presentation game_boundary_json)
  add_test(NAME native-game-particles3d COMMAND game-particles3d-tests)
  set_tests_properties(native-game-particles3d PROPERTIES LABELS "core;visual")

  if(NOT GAME_NODE_EXECUTABLE)
    find_program(GAME_NODE_EXECUTABLE NAMES node REQUIRED)
  endif()
  add_test(NAME native-game-layer-boundaries
    COMMAND ${GAME_NODE_EXECUTABLE} ${GAME_SOURCE_DIR}/scripts/check-layer-boundaries.mjs)
  set_tests_properties(native-game-layer-boundaries PROPERTIES LABELS "core;lint")
endif()

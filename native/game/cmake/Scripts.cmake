add_library(game_scripts
  ${GAME_SOURCE_DIR}/src/scripts/ScriptHost.cpp
  ${GAME_SOURCE_DIR}/src/scripts/QuickJsBackend.cpp
  ${GAME_SOURCE_DIR}/src/scripts/LuauBackend.cpp)
target_include_directories(game_scripts PUBLIC ${GAME_SOURCE_DIR}/src)
target_link_libraries(game_scripts PUBLIC game_document game_quickjs game_luau)
if(BUILD_TESTING)
  add_executable(game-script-tests tests/ScriptTest.cpp)
  target_link_libraries(game-script-tests PRIVATE game_scripts)
  add_test(NAME native-game-scripts COMMAND game-script-tests)
endif()
file(READ "${GAME_SOURCE_DIR}/generated/commands.schema.json" GAME_COMMANDS_SCHEMA)
file(READ "${GAME_SOURCE_DIR}/generated/commands2d.schema.json" GAME_COMMANDS2D_SCHEMA)
configure_file(${GAME_SOURCE_DIR}/src/scripts/EmbeddedCommands.h.in generated/EmbeddedCommands.h @ONLY)
target_include_directories(game_scripts PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/generated")

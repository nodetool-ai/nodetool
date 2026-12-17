cmake_minimum_required(VERSION 3.22)
project(NodeToolGameIOSTests VERSION 0.1.0 LANGUAGES C CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(CTest)

option(GAME_SANITIZERS "Enable AddressSanitizer and UndefinedBehaviorSanitizer" OFF)

# Force interpreter-only mode to match iOS runtime semantics.
set(GAME_LUAU_CODEGEN OFF CACHE BOOL "Disable Luau native CodeGen in iOS adapter tests" FORCE)
set(GAME_BUILD_DEPENDENCY_PROBES OFF CACHE BOOL "" FORCE)

if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

set(GAME_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/../..")

include(FetchContent)
FetchContent_Declare(
  json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
)
set(JSON_BuildTests OFF CACHE INTERNAL "")
FetchContent_MakeAvailable(json)

if(GAME_SANITIZERS)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer)
  add_link_options(-fsanitize=address,undefined)
endif()

# Temporarily disable Portable.cmake's internal unit tests to keep this runner focused.
set(_SAVED_BUILD_TESTING ${BUILD_TESTING})
set(BUILD_TESTING OFF)
include("${GAME_SOURCE_DIR}/cmake/Portable.cmake")
set(BUILD_TESTING ${_SAVED_BUILD_TESTING})

add_library(nodetool_game_ios_runtime STATIC
  "${GAME_SOURCE_DIR}/src/platform/ios/IosInputAdapter.cpp"
  "${GAME_SOURCE_DIR}/src/platform/ios/IosAudioSession.cpp"
  "${GAME_SOURCE_DIR}/src/platform/ios/IosAudioSessionBridge.mm"
  "${GAME_SOURCE_DIR}/src/platform/ios/IosMetalHost.mm"
  "${GAME_SOURCE_DIR}/src/platform/ios/IosPlatformAdapter.cpp"
)
target_include_directories(nodetool_game_ios_runtime PUBLIC
  "${GAME_SOURCE_DIR}/src"
  "${GAME_SOURCE_DIR}/generated"
)
target_compile_features(nodetool_game_ios_runtime PUBLIC cxx_std_20)
target_compile_options(nodetool_game_ios_runtime PRIVATE
  -Wall
  -Wextra
  "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>"
)
target_link_libraries(nodetool_game_ios_runtime PUBLIC game_core)
if(APPLE)
  target_link_libraries(nodetool_game_ios_runtime PUBLIC
    "-framework Foundation"
    "-framework Metal"
    "-framework QuartzCore"
  )
endif()

add_executable(game-ios-adapter-tests
  "${GAME_SOURCE_DIR}/tests/IosAdapterTest.cpp"
)
target_compile_options(game-ios-adapter-tests PRIVATE -Wall -Wextra)
target_link_libraries(game-ios-adapter-tests PRIVATE nodetool_game_ios_runtime)
target_compile_definitions(game-ios-adapter-tests PRIVATE
  GAME_IOS_BENCHMARKS_DIR="${GAME_SOURCE_DIR}/benchmarks"
)

add_test(NAME native-game-ios-adapter COMMAND game-ios-adapter-tests)

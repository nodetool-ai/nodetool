cmake_minimum_required(VERSION 3.22)
project(NodeToolGameAndroid VERSION 0.1.0 LANGUAGES C CXX)

if(NOT ANDROID)
  message(FATAL_ERROR "Configure this target with the Android NDK toolchain via Gradle externalNativeBuild.")
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

# Enforce mobile interpreter mode and exclude desktop/editor/Qt targets.
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(GAME_BUILD_DEPENDENCY_PROBES OFF CACHE BOOL "" FORCE)
set(GAME_LUAU_CODEGEN OFF CACHE BOOL "" FORCE)
set(GAME_ANDROID_HOST_TESTS OFF CACHE BOOL "" FORCE)

set(GAME_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../..")

include(FetchContent)
FetchContent_Declare(
  json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
)
set(JSON_BuildTests OFF CACHE INTERNAL "")
FetchContent_MakeAvailable(json)

include("${GAME_SOURCE_DIR}/cmake/Portable.cmake")

add_library(nodetool_game_android SHARED
  "${GAME_SOURCE_DIR}/src/platform/android/AndroidInputAdapter.cpp"
  "${GAME_SOURCE_DIR}/src/platform/android/AndroidAudioAdapter.cpp"
  "${GAME_SOURCE_DIR}/src/platform/android/AndroidGraphicsHost.cpp"
  "${GAME_SOURCE_DIR}/src/platform/android/AndroidPlatformAdapter.cpp"
  "${GAME_SOURCE_DIR}/src/platform/android/AndroidJniBridge.cpp"
)

target_include_directories(nodetool_game_android PRIVATE "${GAME_SOURCE_DIR}/src")
target_compile_features(nodetool_game_android PRIVATE cxx_std_20)
target_compile_options(nodetool_game_android PRIVATE -Wall -Wextra -fstack-protector-strong)

find_library(ANDROID_LIB android REQUIRED)
find_library(LOG_LIB log REQUIRED)
find_library(VULKAN_LIB vulkan)

target_link_libraries(nodetool_game_android
  PRIVATE
    game_core
    ${ANDROID_LIB}
    ${LOG_LIB}
)

if(VULKAN_LIB)
  target_link_libraries(nodetool_game_android PRIVATE ${VULKAN_LIB})
endif()

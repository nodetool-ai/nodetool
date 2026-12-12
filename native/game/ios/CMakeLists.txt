cmake_minimum_required(VERSION 3.22)

if(APPLE AND NOT DEFINED CMAKE_OSX_DEPLOYMENT_TARGET)
  if(CMAKE_SYSTEM_NAME STREQUAL "iOS")
    # Floating-point std::to_chars in ScriptValue.cpp requires iOS 16.3+ libc++.
    set(CMAKE_OSX_DEPLOYMENT_TARGET "16.4" CACHE STRING "Minimum iOS deployment target")
  endif()
endif()

project(NodeToolGameIOS VERSION 0.1.0 LANGUAGES C CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Exclude desktop tests, probes, editor, Qt desktop player, and Luau native CodeGen.
# Per ARCHITECTURE.md §7, iOS uses the Luau VM interpreter path exclusively.
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(GAME_BUILD_DEPENDENCY_PROBES OFF CACHE BOOL "" FORCE)
set(GAME_LUAU_CODEGEN OFF CACHE BOOL "Disable Luau native CodeGen on iOS (interpreter only)" FORCE)

if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

set(GAME_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/..")

include(FetchContent)
FetchContent_Declare(
  json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
)
set(JSON_BuildTests OFF CACHE INTERNAL "")
FetchContent_MakeAvailable(json)

# Portable C++ engine libraries only (no Qt, no desktop player/editor, no worker/bench).
include("${GAME_SOURCE_DIR}/cmake/Portable.cmake")

if(GAME_LUAU_HAS_CODEGEN)
  message(FATAL_ERROR "iOS build must keep GAME_LUAU_HAS_CODEGEN=0 (interpreter path only)")
endif()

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

target_link_libraries(nodetool_game_ios_runtime PUBLIC
  game_core
)

if(APPLE)
  target_link_libraries(nodetool_game_ios_runtime PUBLIC
    "-framework Foundation"
    "-framework Metal"
    "-framework QuartzCore"
  )
  if(IOS)
    target_link_libraries(nodetool_game_ios_runtime PUBLIC
      "-framework UIKit"
      "-framework AVFoundation"
      "-framework GameController"
    )
  endif()
endif()

option(GAME_IOS_BUILD_APP "Build the minimal iOS/iPadOS Metal host application bundle" ON)
set(GAME_IOS_BUNDLED_DOCUMENT
  "${GAME_SOURCE_DIR}/benchmarks/multiplayer-playground.json"
  CACHE FILEPATH "Game document JSON bundled inside the iOS app Resources"
)

if(IOS AND GAME_IOS_BUILD_APP)
  if(NOT EXISTS "${GAME_IOS_BUNDLED_DOCUMENT}")
    message(FATAL_ERROR "Bundled game document not found: ${GAME_IOS_BUNDLED_DOCUMENT}")
  endif()

  set(IOS_APP_RESOURCES
    "${CMAKE_CURRENT_SOURCE_DIR}/App/LaunchScreen.storyboard"
    "${GAME_IOS_BUNDLED_DOCUMENT}"
  )

  add_executable(NodeToolGameIOS MACOSX_BUNDLE
    "${CMAKE_CURRENT_SOURCE_DIR}/App/main.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/App/AppDelegate.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/App/AppDelegate.mm"
    "${CMAKE_CURRENT_SOURCE_DIR}/App/GameViewController.h"
    "${CMAKE_CURRENT_SOURCE_DIR}/App/GameViewController.mm"
    ${IOS_APP_RESOURCES}
  )

  target_compile_options(NodeToolGameIOS PRIVATE
    -Wall
    -Wextra
    "$<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>"
  )

  target_link_libraries(NodeToolGameIOS PRIVATE
    nodetool_game_ios_runtime
  )

  set_target_properties(NodeToolGameIOS PROPERTIES
    MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/App/Info.plist"
    MACOSX_BUNDLE_BUNDLE_NAME "NodeToolGameIOS"
    MACOSX_BUNDLE_GUI_IDENTIFIER "ai.nodetool.game.ios"
    MACOSX_BUNDLE_SHORT_VERSION_STRING "${PROJECT_VERSION}"
    MACOSX_BUNDLE_BUNDLE_VERSION "1"
    RESOURCE "${IOS_APP_RESOURCES}"
    XCODE_ATTRIBUTE_PRODUCT_BUNDLE_IDENTIFIER "ai.nodetool.game.ios"
    XCODE_ATTRIBUTE_TARGETED_DEVICE_FAMILY "1,2"
    XCODE_ATTRIBUTE_CLANG_ENABLE_OBJC_ARC "YES"
    XCODE_ATTRIBUTE_IPHONEOS_DEPLOYMENT_TARGET "${CMAKE_OSX_DEPLOYMENT_TARGET}"
    # Keep signing credentials outside the generated project (supply at archive time).
    XCODE_ATTRIBUTE_CODE_SIGNING_ALLOWED "NO"
    XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ""
  )
endif()

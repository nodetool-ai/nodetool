cmake_minimum_required(VERSION 3.22)
project(NodeToolGameAndroidHost VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(GAME_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/../../..")

if(POLICY CMP0135)
  cmake_policy(SET CMP0135 NEW)
endif()

option(GAME_SANITIZERS "Enable address and undefined behavior sanitizers" OFF)
option(GAME_ANDROID_HOST_TESTS "Build host-runnable Android adapter unit tests" ON)

if(NOT TARGET game_core)
  include(CTest)
  include(FetchContent)
  FetchContent_Declare(
    json
    URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
    URL_HASH SHA256=42f6e95cad6ec532fd372391373363b62a14af6d771056dbfc86160e6dfff7aa
  )
  set(JSON_BuildTests OFF CACHE INTERNAL "")
  FetchContent_MakeAvailable(json)

  if(NOT MSVC)
    add_compile_options(-Wall -Wextra -fstack-protector-strong)
    if(GAME_SANITIZERS)
      add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer)
      add_link_options(-fsanitize=address,undefined)
    endif()
  endif()

  set(GAME_BUILD_DEPENDENCY_PROBES OFF CACHE BOOL "" FORCE)
  set(GAME_LUAU_CODEGEN OFF CACHE BOOL "" FORCE)
  set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
  include("${GAME_SOURCE_DIR}/cmake/Portable.cmake")
endif()

add_library(game_platform_android STATIC
  "${CMAKE_CURRENT_LIST_DIR}/AndroidInputAdapter.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/AndroidAudioAdapter.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/AndroidGraphicsHost.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/AndroidPlatformAdapter.cpp"
  "${CMAKE_CURRENT_LIST_DIR}/AndroidJniBridge.cpp"
)
target_include_directories(game_platform_android PUBLIC "${GAME_SOURCE_DIR}/src")
target_link_libraries(game_platform_android PUBLIC game_core)
target_compile_features(game_platform_android PUBLIC cxx_std_20)
if(NOT MSVC)
  target_compile_options(game_platform_android PRIVATE -Wall -Wextra)
endif()

if(GAME_ANDROID_HOST_TESTS AND NOT ANDROID)
  enable_testing()
  add_executable(game-android-adapter-tests "${GAME_SOURCE_DIR}/tests/AndroidAdapterTest.cpp")
  target_link_libraries(game-android-adapter-tests PRIVATE game_platform_android)
  target_compile_definitions(game-android-adapter-tests PRIVATE
    GAME_PLAYGROUND_FIXTURE="${GAME_SOURCE_DIR}/benchmarks/multiplayer-playground.json"
  )
  if(NOT MSVC)
    target_compile_options(game-android-adapter-tests PRIVATE -Wall -Wextra)
  endif()
  add_test(NAME native-game-android-adapter COMMAND game-android-adapter-tests)
endif()

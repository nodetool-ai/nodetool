cmake_minimum_required(VERSION 3.28)
project(qjs_provider_host LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(Threads REQUIRED)
find_package(CURL REQUIRED)

include(FetchContent)

# Same QuickJS-ng v0.18.0 commit and nlohmann/json v3.11.3 pinned by
# native/graph-runner/CMakeLists.txt.
set(BUILD_SHARED_LIBS OFF)
set(QJS_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
set(QJS_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
FetchContent_Declare(quickjs
  GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git
  GIT_TAG d7215b0ad3fc2c562e8317fd9bca058fd4863804
  EXCLUDE_FROM_ALL)

FetchContent_Declare(nlohmann_json
  URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
  URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
  EXCLUDE_FROM_ALL)

FetchContent_MakeAvailable(quickjs nlohmann_json)

if(CMAKE_C_COMPILER_ID MATCHES "Clang")
  target_compile_options(qjs PRIVATE -fno-sanitize=function)
endif()

add_executable(qjs-provider-host
  fetch_client.cpp
  web_text_encoding.cpp
  web_url.cpp
  web_abort.cpp
  web_streams.cpp
  web_fetch.cpp
  web_crypto.cpp
  web_process.cpp
  web_loopback_http.cpp
  main.cpp)

target_link_libraries(qjs-provider-host PRIVATE
  qjs
  nlohmann_json::nlohmann_json
  CURL::libcurl
  Threads::Threads)

if(NOT MSVC)
  target_compile_options(qjs-provider-host PRIVATE -Wall -Wextra -Wpedantic)
endif()

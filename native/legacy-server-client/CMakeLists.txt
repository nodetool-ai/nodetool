cmake_minimum_required(VERSION 3.24)
project(NodeToolLegacyServerClient LANGUAGES CXX)
set(CMAKE_AUTOMOC OFF)
find_package(Qt6 REQUIRED COMPONENTS Core Network)
if(NOT TARGET nodetool_media_store)
    add_subdirectory(../media-store ${CMAKE_CURRENT_BINARY_DIR}/media-store)
endif()
add_library(nodetool_legacy_server_client STATIC
    src/LegacyAssetCache.cpp
    src/LegacyServerClient.cpp
    src/LegacyServerIdentity.cpp
)
target_compile_features(nodetool_legacy_server_client PUBLIC cxx_std_20)
target_include_directories(nodetool_legacy_server_client
    PUBLIC include
    PRIVATE ../account/qt/include
)
target_link_libraries(nodetool_legacy_server_client
    PUBLIC Qt6::Core Qt6::Network
    PRIVATE nodetool_media_store
)

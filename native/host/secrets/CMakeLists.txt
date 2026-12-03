cmake_minimum_required(VERSION 3.28)
project(NodeToolHostSecrets LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_host_core)
    add_subdirectory(../core core)
endif()
# The OS credential store (KeychainStore) and nlohmann_json come from the
# account library.
if(NOT TARGET nodetool_account)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../account ${CMAKE_CURRENT_BINARY_DIR}/account EXCLUDE_FROM_ALL)
endif()

# Host::secrets() (D28): the keychain and server backends and a memory fake.
add_library(nodetool_host_secrets STATIC src/secrets.cpp)
target_include_directories(nodetool_host_secrets PUBLIC include)
target_link_libraries(nodetool_host_secrets
    PUBLIC nodetool_host_core
    PRIVATE nodetool_account nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_host_secrets PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_executable(tst_host_secrets tests/tst_host_secrets.cpp)
    target_link_libraries(tst_host_secrets PRIVATE nodetool_host_secrets nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS local check server concurrent)
        add_test(NAME host_secrets_${case} COMMAND tst_host_secrets ${case})
        set_tests_properties(host_secrets_${case} PROPERTIES TIMEOUT 60)
    endforeach()
endif()

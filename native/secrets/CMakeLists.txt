cmake_minimum_required(VERSION 3.28)
project(NodeToolSecrets LANGUAGES CXX)
if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC OFF)

if(NOT TARGET nodetool_core)
    add_subdirectory(../core core)
endif()
# The OS credential store (KeychainStore) and nlohmann_json come from the
# account library.
if(NOT TARGET nodetool_account)
    add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../account ${CMAKE_CURRENT_BINARY_DIR}/account EXCLUDE_FROM_ALL)
endif()

# Provider secrets: the keychain and server backends and a memory fake.
add_library(nodetool_secrets STATIC src/secrets.cpp)
target_include_directories(nodetool_secrets PUBLIC include)
target_link_libraries(nodetool_secrets
    PUBLIC nodetool_core
    PRIVATE nodetool_account nlohmann_json::nlohmann_json)
if(NOT MSVC)
    target_compile_options(nodetool_secrets PRIVATE -Wall -Wextra)
endif()

if(BUILD_TESTING)
    add_executable(tst_secrets tests/tst_secrets.cpp)
    target_link_libraries(tst_secrets PRIVATE nodetool_secrets nlohmann_json::nlohmann_json)
    foreach(case IN ITEMS local check server concurrent check_outlives_destroy items_exception)
        add_test(NAME secrets_${case} COMMAND tst_secrets ${case})
        set_tests_properties(secrets_${case} PROPERTIES TIMEOUT 60)
    endforeach()
    if(CMAKE_CXX_FLAGS MATCHES "fsanitize=thread")
        set_tests_properties(secrets_check_outlives_destroy PROPERTIES
            ENVIRONMENT "TSAN_OPTIONS=ignore_noninstrumented_modules=0")
    endif()
endif()

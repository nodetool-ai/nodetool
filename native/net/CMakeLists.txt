cmake_minimum_required(VERSION 3.24)
project(NodeToolNet LANGUAGES CXX)

if(PROJECT_IS_TOP_LEVEL)
    include(CTest)
endif()

set(CMAKE_AUTOMOC OFF)
set(CMAKE_AUTOUIC OFF)
set(CMAKE_AUTORCC OFF)

if(NOT TARGET nodetool_core)
    set(_net_saved_build_testing "${BUILD_TESTING}")
    set(BUILD_TESTING OFF)
    add_subdirectory(../core core EXCLUDE_FROM_ALL)
    set(BUILD_TESTING "${_net_saved_build_testing}")
endif()

find_package(CURL REQUIRED)
find_package(Threads REQUIRED)

add_library(nodetool_net STATIC
    src/egress.cpp
    src/client.cpp)

target_include_directories(nodetool_net PUBLIC include)
target_compile_features(nodetool_net PUBLIC cxx_std_20)
target_link_libraries(nodetool_net
    PUBLIC nodetool_core
    PRIVATE CURL::libcurl Threads::Threads)

if(WIN32)
    target_link_libraries(nodetool_net PRIVATE ws2_32)
endif()

if(MSVC)
    target_compile_options(nodetool_net PRIVATE /W4)
else()
    target_compile_options(nodetool_net PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(BUILD_TESTING)
    add_executable(tst_net tests/tst_net.cpp)
    target_link_libraries(tst_net PRIVATE nodetool_net)
    if(WIN32)
        target_link_libraries(tst_net PRIVATE ws2_32)
    endif()
    if(MSVC)
        target_compile_options(tst_net PRIVATE /W4)
    else()
        target_compile_options(tst_net PRIVATE -Wall -Wextra -Wpedantic)
    endif()
    foreach(case IN ITEMS
            buffered_get_post
            timeouts
            streaming_response
            streaming_request
            backpressure
            cancel_stop_token
            cancel_task
            cancel_queued
            egress_policy
            egress_ip_table
            auth_injection
            priority_order
            shutdown_inflight
            egress_pool_isolation
            egress_same_rule_cross_origin
            egress_scheme_with_url_allowed
            redirect_cross_origin_body
            proxy_connect_headers
            keepalive_shutdown_lifetime
            self_drop_shutdown
            small_stream_buffer_bound)
        add_test(NAME net_${case} COMMAND tst_net ${case})
        set_tests_properties(net_${case} PROPERTIES TIMEOUT 30)
    endforeach()
    if(CMAKE_CXX_FLAGS MATCHES "fsanitize=thread")
        set_tests_properties(net_self_drop_shutdown PROPERTIES
            ENVIRONMENT "TSAN_OPTIONS=ignore_noninstrumented_modules=0")
    endif()
endif()

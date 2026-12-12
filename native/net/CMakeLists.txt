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
    src/client.cpp
    src/websocket.cpp)

target_include_directories(nodetool_net PUBLIC include)
target_compile_features(nodetool_net PUBLIC cxx_std_20)
target_link_libraries(nodetool_net
    PUBLIC nodetool_core
    PRIVATE CURL::libcurl Threads::Threads)

if(WIN32)
    target_compile_definitions(nodetool_net PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    target_link_libraries(nodetool_net PRIVATE ws2_32 bcrypt)
endif()

if(MSVC)
    target_compile_options(nodetool_net PRIVATE /W4)
else()
    target_compile_options(nodetool_net PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(BUILD_TESTING)
    add_executable(tst_net tests/tst_net.cpp)
    target_include_directories(tst_net PRIVATE src)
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
            small_stream_buffer_bound
            pinned_exchange_happy_path
            pinned_exchange_validation_reject
            pinned_exchange_drop_guard
            pinned_exchange_cancel
            ws_text_binary_echo
            ws_fragmented_and_limit
            ws_egress_and_auth
            ws_close_and_disconnect
            ws_cancel_stop_token
            ws_self_drop_and_callback_close
            pinned_exchange_egress_step2
            pinned_exchange_candidate_socket_close
            pinned_exchange_body_reader_abort
            ws_host_and_proxy_policy
            ws_upgrade_validation
            ws_throwing_handlers
            ws_protocol_and_utf8_validation
            ws_close_timeout_and_queue_bounds
            ws_partial_write_order
            ws_outbound_send_started_and_pong_bound
            ws_destructor_after_timed_out_shutdown
            redirect_body_max_response_bytes
            queued_deadline_expiry
            queued_long_deadline_no_busyloop
            a5r3_closure
            redirect_bounce_credentials
            ws_heartbeat_pong_timeout)
        add_test(NAME net_${case} COMMAND tst_net ${case})
        set_tests_properties(net_${case} PROPERTIES TIMEOUT 30)
    endforeach()
    if(CMAKE_CXX_FLAGS MATCHES "fsanitize=thread")
        set_tests_properties(
            net_self_drop_shutdown
            net_ws_self_drop_and_callback_close
            net_ws_throwing_handlers
            net_ws_partial_write_order
            net_a5r3_closure
            PROPERTIES
            ENVIRONMENT "TSAN_OPTIONS=ignore_noninstrumented_modules=0")
    endif()
endif()

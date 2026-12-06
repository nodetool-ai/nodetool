qt_add_executable(tst_chat_host_backend HostBackendTests.cpp
    ../src/test_app/TestAppSettings.h ../src/test_app/TestAppHost.h ../src/test_app/TestAppHost.cpp)
target_include_directories(tst_chat_host_backend PRIVATE ../src ../../providers/tests)
target_link_libraries(tst_chat_host_backend PRIVATE nodetool_chat_local Qt6::Test)
add_test(NAME tst_chat_host_backend COMMAND tst_chat_host_backend)
set_tests_properties(tst_chat_host_backend PROPERTIES TIMEOUT 60 ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")

add_test(NAME nodetool-chat-test-self-test COMMAND nodetool-chat-test --self-test --tick 1)
set_tests_properties(nodetool-chat-test-self-test PROPERTIES TIMEOUT 30 ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")

# Local mode with no Node process: one chat turn through the provider guest
# calls a host tool, and a second process reads the thread back, once with the
# datastore of the process and once with nodetool-daemon as the owner.
qt_add_executable(tst_localchat LocalChatTests.cpp ../src/test_app/TestAppSettings.h)
set_target_properties(tst_localchat PROPERTIES MACOSX_BUNDLE FALSE)
target_include_directories(tst_localchat PRIVATE ../src ../../providers/tests)
target_link_libraries(tst_localchat PRIVATE nodetool_chat_local Qt6::Gui Qt6::Test)
set(chat_local_test_env "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
# The daemon case starts the daemon that this build makes, wherever a host app ships it.
if(TARGET nodetool-daemon)
    add_dependencies(tst_localchat nodetool-daemon)
    list(APPEND chat_local_test_env "NODETOOL_DAEMON_PATH=$<TARGET_FILE:nodetool-daemon>")
endif()
add_test(NAME tst_localchat COMMAND tst_localchat)
set_tests_properties(tst_localchat PROPERTIES TIMEOUT 240 ENVIRONMENT "${chat_local_test_env}")

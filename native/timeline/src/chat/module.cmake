nt_sources(app src/chat/TimelineChatHost.h src/chat/TimelineChatHost.cpp)
function(nt_chat_host_tests)
    qt_add_executable(tst_chathost tests/tst_chathost.cpp
        src/chat/TimelineChatHost.h src/chat/TimelineChatHost.cpp
        src/app/startup/LocalDocumentSaver.h src/app/startup/LocalDocumentSaver.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_chathost PROPERTIES MACOSX_BUNDLE FALSE)
    target_link_libraries(tst_chathost PRIVATE timeline_audio nodetool_timeline_player timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    target_compile_definitions(tst_chathost PRIVATE NT_TOOL_MANIFEST="${CMAKE_CURRENT_SOURCE_DIR}/resources/chat/tool-manifest.json")
    add_test(NAME tst_chathost COMMAND tst_chathost)
    set_tests_properties(tst_chathost PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_chat_host_tests)
# Local mode with no Node process: one chat turn through the provider guest
# calls a timeline host tool, and a second process reads the thread back.
function(nt_local_chat_tests)
    qt_add_executable(tst_localchat tests/tst_localchat.cpp
        src/chat/LocalChat.h src/chat/LocalChat.cpp
        src/chat/TimelineChatHost.h src/chat/TimelineChatHost.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_localchat PROPERTIES MACOSX_BUNDLE FALSE)
    target_include_directories(tst_localchat PRIVATE ../providers/tests)
    target_link_libraries(tst_localchat PRIVATE timeline_audio nodetool_timeline_player timeline_core
        nodetool_chat_host_backend nodetool_app_host Qt6::Gui Qt6::Qml Qt6::Test)
    # The daemon case starts the daemon beside the test, as the app does.
    if(COMMAND nodetool_app_host_ship_daemon)
        nodetool_app_host_ship_daemon(tst_localchat)
    endif()
    add_test(NAME tst_localchat COMMAND tst_localchat)
    set_tests_properties(tst_localchat PROPERTIES TIMEOUT 240 ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endfunction()
nt_tests(nt_local_chat_tests)

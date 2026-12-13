nt_sources(core src/aiassist/AssistDocument.h src/aiassist/AssistDocument.cpp
    src/aiassist/StoryEdits.h src/aiassist/StoryEdits.cpp src/aiassist/TranscriptEdits.cpp)
function(nt_storyedits_tests)
    qt_add_executable(tst_storyedits src/aiassist/tst_storyedits.cpp)
    target_link_libraries(tst_storyedits PRIVATE timeline_core Qt6::Test)
    target_compile_definitions(tst_storyedits PRIVATE NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")
    add_test(NAME tst_storyedits COMMAND tst_storyedits)
endfunction()
nt_tests(nt_storyedits_tests)
nt_qml_sources(src/aiassist/AssistController.h src/aiassist/AssistController.cpp src/aiassist/AssistEdits.cpp)
function(nt_aiassist_tests)
    qt_add_executable(tst_aiassist src/aiassist/tst_aiassist.cpp src/aiassist/AssistEdits.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_aiassist PRIVATE timeline_audio timeline_core Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_aiassist COMMAND tst_aiassist)
endfunction()
nt_tests(nt_aiassist_tests)
nt_sources(core src/aiassist/LinkedWorkflow.h src/aiassist/LinkedWorkflow.cpp)
function(nt_linkedworkflow_tests)
    qt_add_executable(tst_linkedworkflow src/aiassist/tst_linkedworkflow.cpp)
    target_link_libraries(tst_linkedworkflow PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_linkedworkflow COMMAND tst_linkedworkflow)
endfunction()
nt_tests(nt_linkedworkflow_tests)
nt_sources(app src/aiassist/AssistCli.cpp)
nt_qml_sources(src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp)
function(nt_assistantsession_tests)
    qt_add_executable(tst_assistantsession src/aiassist/tst_assistantsession.cpp
        src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_assistantsession PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_assistantsession COMMAND tst_assistantsession)
    set_tests_properties(tst_assistantsession PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_assistantsession_tests)
nt_qml_sources(src/aiassist/TranscriptRequest.h src/aiassist/TranscriptRequest.cpp)
nt_sources(core src/aiassist/AgentBridge.h src/aiassist/AgentBridge.cpp)
function(nt_transcriptrequest_tests)
    qt_add_executable(tst_transcriptrequest src/aiassist/tst_transcriptrequest.cpp
        src/aiassist/TranscriptRequest.h src/aiassist/TranscriptRequest.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_transcriptrequest PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_transcriptrequest COMMAND tst_transcriptrequest)
    set_tests_properties(tst_transcriptrequest PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_transcriptrequest_tests)
function(nt_assistcontroller_tests)
    qt_add_executable(tst_assistcontroller src/aiassist/tst_assistcontroller.cpp
        src/aiassist/AssistController.h src/aiassist/AssistController.cpp src/aiassist/AssistEdits.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_assistcontroller PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_assistcontroller COMMAND tst_assistcontroller)
    set_tests_properties(tst_assistcontroller PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_assistcontroller_tests)
nt_sources(core src/aiassist/ScriptVoicingPlan.h src/aiassist/ScriptVoicingPlan.cpp)
nt_qml_sources(src/aiassist/ScriptVoicing.h src/aiassist/ScriptVoicing.cpp)
function(nt_scriptvoicing_tests)
    qt_add_executable(tst_scriptvoicing src/aiassist/tst_scriptvoicing.cpp)
    target_link_libraries(tst_scriptvoicing PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_scriptvoicing COMMAND tst_scriptvoicing)
endfunction()
nt_tests(nt_scriptvoicing_tests)
nt_sources(app src/aiassist/AssistActions.cpp)
function(nt_scriptvoicingcontroller_tests)
    qt_add_executable(tst_scriptvoicingcontroller src/aiassist/tst_scriptvoicingcontroller.cpp
        src/aiassist/ScriptVoicing.h src/aiassist/ScriptVoicing.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_scriptvoicingcontroller PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_scriptvoicingcontroller COMMAND tst_scriptvoicingcontroller)
    set_tests_properties(tst_scriptvoicingcontroller PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_scriptvoicingcontroller_tests)
nt_sources(core src/aiassist/ScriptExtraction.h src/aiassist/ScriptExtraction.cpp)
function(nt_scriptextraction_tests)
    qt_add_executable(tst_scriptextraction src/aiassist/tst_scriptextraction.cpp)
    target_link_libraries(tst_scriptextraction PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_scriptextraction COMMAND tst_scriptextraction)
endfunction()
nt_tests(nt_scriptextraction_tests)
nt_sources(core src/aiassist/StoryboardAssembly.h src/aiassist/StoryboardAssembly.cpp)
function(nt_storyboardassembly_tests)
    qt_add_executable(tst_storyboardassembly src/aiassist/tst_storyboardassembly.cpp)
    target_link_libraries(tst_storyboardassembly PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_storyboardassembly COMMAND tst_storyboardassembly)
    qt_add_executable(nt_storyboard_assembly_oracle src/aiassist/StoryboardAssemblyOracle.cpp)
    target_link_libraries(nt_storyboard_assembly_oracle PRIVATE timeline_core Qt6::Core)
    add_test(NAME storyboard_assembly_oracle COMMAND node --import tsx ${CMAKE_CURRENT_SOURCE_DIR}/src/aiassist/storyboard-assembly.test.mjs $<TARGET_FILE:nt_storyboard_assembly_oracle>)
endfunction()
nt_tests(nt_storyboardassembly_tests)
function(nt_assist_oracle)
    qt_add_executable(nt_assist_oracle src/aiassist/AssistOracle.cpp)
    target_link_libraries(nt_assist_oracle PRIVATE timeline_core Qt6::Core)
endfunction()
nt_tests(nt_assist_oracle)
nt_qml_sources(src/aiassist/CandidatePreview.h src/aiassist/CandidatePreview.cpp)
nt_sources(core src/aiassist/TranscriptBeats.h src/aiassist/TranscriptBeats.cpp)
nt_qml_sources(src/aiassist/BeatVoicing.h src/aiassist/BeatVoicing.cpp)
function(nt_transcriptbeats_tests)
    qt_add_executable(tst_transcriptbeats src/aiassist/tst_transcriptbeats.cpp)
    target_link_libraries(tst_transcriptbeats PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_transcriptbeats COMMAND tst_transcriptbeats)
    qt_add_executable(tst_beatvoicing src/aiassist/tst_beatvoicing.cpp
        src/aiassist/BeatVoicing.h src/aiassist/BeatVoicing.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_beatvoicing PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_beatvoicing COMMAND tst_beatvoicing)
    set_tests_properties(tst_beatvoicing PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_transcriptbeats_tests)
nt_sources(core src/aiassist/ShotPlan.h src/aiassist/ShotPlan.cpp)
nt_qml_sources(src/aiassist/ShotWorkflow.h src/aiassist/ShotWorkflow.cpp)
function(nt_shotplan_tests)
    qt_add_executable(tst_shotplan src/aiassist/tst_shotplan.cpp)
    target_link_libraries(tst_shotplan PRIVATE timeline_core Qt6::Test)
    add_test(NAME tst_shotplan COMMAND tst_shotplan)
endfunction()
nt_tests(nt_shotplan_tests)
nt_sources(server src/aiassist/VoicingDuration.h src/aiassist/VoicingDuration.cpp)
function(nt_voicingduration_tests)
    qt_add_executable(tst_voicingduration src/aiassist/tst_voicingduration.cpp)
    target_link_libraries(tst_voicingduration PRIVATE timeline_server Qt6::Test)
    add_test(NAME tst_voicingduration COMMAND tst_voicingduration)
endfunction()
nt_tests(nt_voicingduration_tests)
function(nt_shotworkflow_tests)
    qt_add_executable(tst_shotworkflow src/aiassist/tst_shotworkflow.cpp
        src/aiassist/ShotWorkflow.h src/aiassist/ShotWorkflow.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_shotworkflow PRIVATE timeline_audio timeline_core timeline_server Qt6::WebSockets Qt6::Qml Qt6::Gui Qt6::Test)
    add_test(NAME tst_shotworkflow COMMAND tst_shotworkflow)
    set_tests_properties(tst_shotworkflow PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    qt_add_executable(nt_shotplan_oracle src/aiassist/ShotPlanOracle.cpp)
    target_link_libraries(nt_shotplan_oracle PRIVATE timeline_core Qt6::Core)
    add_test(NAME shot_plan_oracle COMMAND node --import tsx ${CMAKE_CURRENT_SOURCE_DIR}/src/aiassist/shot-plan.test.mjs $<TARGET_FILE:nt_shotplan_oracle>)
endfunction()
nt_tests(nt_shotworkflow_tests)
nt_sources(core src/aiassist/ShotPlacement.h src/aiassist/ShotPlacement.cpp)
nt_qml_sources(src/aiassist/ProductionReview.h src/aiassist/ProductionReview.cpp)
function(nt_scriptpanel_tests)
    qt_add_executable(tst_productionreview src/aiassist/tst_productionreview.cpp
        src/aiassist/ProductionReview.h src/aiassist/ProductionReview.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    target_link_libraries(tst_productionreview PRIVATE timeline_audio timeline_core timeline_server Qt6::Gui Qt6::Qml Qt6::Test)
    add_test(NAME tst_productionreview COMMAND tst_productionreview)
    set_tests_properties(tst_productionreview PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endfunction()
nt_tests(nt_scriptpanel_tests)
nt_qml_sources(src/aiassist/AssistantCommands.h src/aiassist/AssistantCommands.cpp
    src/aiassist/AssistantCommandTable.h src/aiassist/AssistantCommandTable.cpp)
nt_sources(core src/aiassist/SharedTools.h src/aiassist/SharedTools.cpp src/aiassist/SharedTimelineTools.inc)
nt_sources(app src/aiassist/AssistantCommandsCli.cpp)
nt_qml_sources(src/aiassist/AssistantReview.h src/aiassist/AssistantReview.cpp)
function(nt_assistantreview_tests)
    qt_add_executable(tst_assistantreview src/aiassist/tst_assistantreview.cpp
        src/edit/sourceEdit/SourceKeyActions.cpp src/assets/libraryscrub/LibraryScrubActions.cpp ${NT_app})
    set_target_properties(tst_assistantreview PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_assistantreview PRIVATE ${NT_WARNINGS})
    target_link_libraries(tst_assistantreview PRIVATE timeline_core timeline_decode timeline_audio timeline_server nt_juce_bridge
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_assistantreview OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_assistantreview_qml/NodeTool/Timeline)
    add_test(NAME tst_assistantreview COMMAND tst_assistantreview)
    set_tests_properties(tst_assistantreview PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
endfunction()
nt_tests(nt_assistantreview_tests)
function(nt_assistantcommands_tests)
    qt_add_executable(tst_assistantcommands src/aiassist/tst_assistantcommands.cpp
        src/aiassist/AssistantSession.h src/aiassist/AssistantSession.cpp
        src/edit/sourceEdit/SourceKeyActions.cpp src/assets/libraryscrub/LibraryScrubActions.cpp ${NT_app})
    set_target_properties(tst_assistantcommands PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_assistantcommands PRIVATE ${NT_WARNINGS})
    target_compile_definitions(tst_assistantcommands PRIVATE NT_TIMELINE_BINARY="$<TARGET_FILE:nodetool-timeline>")
    target_link_libraries(tst_assistantcommands PRIVATE timeline_core timeline_decode timeline_audio timeline_server nt_juce_bridge
        Qt6::Gui Qt6::GuiPrivate Qt6::Qml Qt6::Quick Qt6::QuickControls2 Qt6::Test PkgConfig::FFMPEG ${NT_APP_PLATFORM_LIBS})
    nt_add_timeline_qml(tst_assistantcommands OUTPUT_DIRECTORY ${CMAKE_CURRENT_BINARY_DIR}/tst_assistantcommands_qml/NodeTool/Timeline)
    # The CLI audit uses an independently built application. Unit tests do not build its bundle.
    add_test(NAME tst_assistantcommands COMMAND tst_assistantcommands)
    set_tests_properties(tst_assistantcommands PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen;QT_QUICK_BACKEND=software")
    # Frames need a real graphics backend, like the other render tests.
    add_test(NAME assistant_capture COMMAND tst_assistantcommands readScopesAndCaptureFrame)
    set_tests_properties(assistant_capture PROPERTIES LABELS render ENVIRONMENT_MODIFICATION "QT_QUICK_BACKEND=unset:")
    # The binary's own registrations, including the ones only it compiles.
    add_test(NAME assistant_commands_audit COMMAND nodetool-timeline --audit-assistant-commands)
endfunction()
nt_tests(nt_assistantcommands_tests)

# The assistant command table (a QML source) calls the JUCE instrument edits, so
# every QML host links them from the timeline_qml archive.
nt_qml_sources(src/midi/JuceInstrumentEdits.h src/midi/JuceInstrumentEdits.cpp)

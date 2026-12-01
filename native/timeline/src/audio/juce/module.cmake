nt_qml_sources(
    src/audio/juce/JuceInstrumentEditor.h
    src/audio/juce/JuceInstrumentEditor.cpp
    src/audio/juce/FableDevices.h
    src/audio/juce/FableDevices.cpp
    src/audio/juce/FableDeviceWindow.h
    src/audio/juce/FableDeviceWindow.cpp
    src/audio/juce/FableInstrumentEditor.h
    src/audio/juce/FableInstrumentEditor.cpp
)

# The FableSynth device editors over the native bass, wavetable and drum
# instruments. Headless: windows never get a native peer.
function(nt_fable_editor_tests)
    qt_add_executable(tst_fableeditor
        src/audio/juce/tst_fableeditor.cpp
        src/audio/juce/FableDevices.h src/audio/juce/FableDevices.cpp
        src/audio/juce/FableDeviceWindow.h src/audio/juce/FableDeviceWindow.cpp
        src/audio/vst/VstRegistrations.cpp
        src/audio/automation/AutomationRecorder.h
        src/audio/automation/AutomationRecorder.cpp
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.h
        ${CMAKE_CURRENT_SOURCE_DIR}/../timeline-player/src/playback/PlaybackClock.cpp
        src/model/TimelineModel.h src/model/TimelineModel.cpp
        src/model/TrackListModel.h src/model/TrackListModel.cpp)
    set_target_properties(tst_fableeditor PROPERTIES MACOSX_BUNDLE FALSE)
    target_compile_options(tst_fableeditor PRIVATE ${NT_WARNINGS})
    target_include_directories(tst_fableeditor PRIVATE src src/model src/audio/juce)
    target_link_libraries(tst_fableeditor PRIVATE nodetool_timeline_playback_registrar timeline_core timeline_audio
        nt_juce_editor nt_fablesynth_ui Qt6::Gui Qt6::Qml Qt6::Test)
    foreach(device IN ITEMS bass wavetable drum)
        add_test(NAME fable_editor_${device} COMMAND tst_fableeditor ${device})
        set_tests_properties(fable_editor_${device} PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
    endforeach()
endfunction()
nt_tests(nt_fable_editor_tests)

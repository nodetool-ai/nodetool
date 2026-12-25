nt_sources(core
    src/edit/ChannelEdits.h
    src/edit/ChannelEdits.cpp
    src/edit/ClipOps.h
    src/edit/ClipOps.cpp
    src/edit/EditActions.h
    src/edit/EditActions.cpp
    src/edit/MusicClipEdits.h
    src/edit/MusicClipEdits.cpp
    src/edit/MusicTypedClip.h
    src/edit/MusicTypedClip.cpp
    src/edit/MusicSectionEdits.h
    src/edit/MusicSectionEdits.cpp
    src/edit/TimingEdits.h
    src/edit/TimingEdits.cpp
    src/edit/StructureEdits.h
    src/edit/StructureEdits.cpp
    src/edit/SpeechJoins.h
    src/edit/SpeechJoins.cpp
    src/edit/TypedEdits.h
    src/edit/TypedEdits.cpp
    src/edit/Keymap.h
    src/edit/Keymap.cpp
    src/edit/KeymapData.h
)
if(NOT MSVC)
    set_source_files_properties(src/edit/MusicTypedClip.cpp src/edit/MusicSectionEdits.cpp
        PROPERTIES COMPILE_OPTIONS -ffp-contract=off)
endif()
nt_sources(ops
    src/edit/OpCli.h
    src/edit/OpCli.cpp
)
nt_sources(qml
    src/edit/GestureFeedback.h
    src/edit/ClipGestureController.h
    src/edit/ClipGestureController.cpp
)

function(nt_edit_tests)
    nt_qt_test(tst_editactions LIBS timeline_core timeline_decode Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")
    nt_qt_test(tst_timingedits LIBS timeline_core Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")
    nt_qt_test(tst_channeledits LIBS timeline_core timeline_audio Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")

    nt_qt_test(tst_chromeedits LIBS timeline_core Qt6::Test
        SOURCES tests/tst_chromeedits.cpp src/app/MenuRegistry.cpp
            src/edit/clipaudio/ClipAudioEdits.cpp src/edit/clipaudio/AudioEffects.cpp
            src/edit/clipeffects/ClipEffectApply.cpp src/edit/inspectorsections/InspectorEditRegistrations.cpp
            src/edit/keyframes/KeyframeEdits.cpp src/edit/speed/SpeedRegistrations.cpp
            src/edit/transitions/TransitionRegistrations.cpp src/preview/crop/ReframeRegistrations.cpp
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")
    nt_qt_test(tst_keyframeedits LIBS timeline_core Qt6::Test
        DEFINES NT_FIXTURES_DIR="${CMAKE_CURRENT_SOURCE_DIR}/fixtures")
    find_package(Python3 COMPONENTS Interpreter)
    if(Python3_Interpreter_FOUND)
        add_test(NAME tst_timeline_ops_cli COMMAND ${Python3_EXECUTABLE}
            ${CMAKE_CURRENT_SOURCE_DIR}/tests/timeline_ops_cli.py $<TARGET_FILE:timeline-ops>)
        set_tests_properties(tst_timeline_ops_cli PROPERTIES TIMEOUT 30)
    endif()
endfunction()
nt_tests(nt_edit_tests)

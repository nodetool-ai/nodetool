# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    Source/PluginProcessor.cpp
    Source/UI/PluginEditor.cpp
)
add_library(nt_instrument_drumx STATIC ${instrument_sources})
target_include_directories(nt_instrument_drumx PRIVATE Source)
target_compile_definitions(nt_instrument_drumx PRIVATE
    createPluginFilter=nt_create_drumx
    JucePlugin_Name="DRUMX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_drumx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(DRUMX
        COMPANY_NAME "DrumX Audio"
        BUNDLE_ID "com.drumxaudio.drumx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE DmxA
        PLUGIN_CODE DrmX
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "DRUMX"
    )
    target_sources(DRUMX PRIVATE PluginEntry.cpp)
    target_link_libraries(DRUMX PRIVATE nt_instrument_drumx juce::juce_audio_utils juce::juce_dsp)
endif()

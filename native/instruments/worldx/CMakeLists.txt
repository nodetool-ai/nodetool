# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/WorldControls.cpp
    src/ui/WorldKeyboard.cpp
    src/ui/WorldLookAndFeel.cpp
)
add_library(nt_instrument_worldx STATIC ${instrument_sources})
target_include_directories(nt_instrument_worldx PRIVATE src)
target_compile_definitions(nt_instrument_worldx PRIVATE
    createPluginFilter=nt_create_worldx
    JucePlugin_Name="WORLDX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_worldx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(WorldX
        COMPANY_NAME "WorldX Audio"
        COMPANY_WEBSITE "https://worldx.audio"
        BUNDLE_ID "com.worldxaudio.worldx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE WldX
        PLUGIN_CODE Wld1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "WORLDX"
    )
    target_sources(WorldX PRIVATE PluginEntry.cpp)
    target_link_libraries(WorldX PRIVATE nt_instrument_worldx juce::juce_audio_utils juce::juce_dsp)
endif()

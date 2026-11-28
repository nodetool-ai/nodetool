# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    Source/PluginEditor.cpp
    Source/PluginProcessor.cpp
    Source/dsp/HammondEngine.cpp
    Source/dsp/LeslieSimulator.cpp
    Source/dsp/ScannerVibrato.cpp
    Source/dsp/SpringReverb.cpp
    Source/dsp/TonewheelGenerator.cpp
    Source/dsp/TubePreamp.cpp
    Source/ui/HammondLookAndFeel.cpp
)
add_library(nt_instrument_hammondx STATIC ${instrument_sources})
target_include_directories(nt_instrument_hammondx PRIVATE Source)
target_compile_definitions(nt_instrument_hammondx PRIVATE
    createPluginFilter=nt_create_hammondx
    JucePlugin_Name="HammondX B-3"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_hammondx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(HammondX
            COMPANY_NAME "HammondX Audio"
            PLUGIN_MANUFACTURER_CODE HmdX
            PLUGIN_CODE HmB3
            IS_SYNTH TRUE
            NEEDS_MIDI_INPUT TRUE
            NEEDS_MIDI_OUTPUT FALSE
            IS_MIDI_EFFECT FALSE
            EDITOR_WANTS_KEYBOARD_FOCUS TRUE
            COPY_PLUGIN_AFTER_BUILD FALSE
            FORMATS ${nt_plugin_formats}
            PRODUCT_NAME "HammondX B-3"
            BUNDLE_ID "com.hammondx.b3"
            MICROPHONE_PERMISSION_ENABLED FALSE
    )
    target_sources(HammondX PRIVATE PluginEntry.cpp)
    target_link_libraries(HammondX PRIVATE nt_instrument_hammondx juce::juce_audio_utils juce::juce_dsp)
endif()

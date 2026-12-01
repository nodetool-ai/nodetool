# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/DreadControls.cpp
    src/ui/DreadKeyboard.cpp
    src/ui/DreadLookAndFeel.cpp
)
add_library(nt_instrument_dreadx STATIC ${instrument_sources})
target_include_directories(nt_instrument_dreadx PRIVATE src)
target_compile_definitions(nt_instrument_dreadx PRIVATE
    createPluginFilter=nt_create_dreadx
    JucePlugin_Name="DREADX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_dreadx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(DreadX
        COMPANY_NAME "DreadX Audio"
        COMPANY_WEBSITE "https://dreadx.audio"
        BUNDLE_ID "com.dreadxaudio.dreadx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE DrdX
        PLUGIN_CODE Drd1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "DREADX"
    )
    target_sources(DreadX PRIVATE PluginEntry.cpp)
    target_link_libraries(DreadX PRIVATE nt_instrument_dreadx juce::juce_audio_utils juce::juce_dsp)
endif()

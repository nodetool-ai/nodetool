# Imported source. Original build recipe: CMakeLists.original.cmake.
set(instrument_sources
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/ui/ChoirControls.cpp
    src/ui/ChoirKeyboard.cpp
    src/ui/ChoirLookAndFeel.cpp
)
add_library(nt_instrument_choirx STATIC ${instrument_sources})
target_include_directories(nt_instrument_choirx PRIVATE src)
target_compile_definitions(nt_instrument_choirx PRIVATE
    createPluginFilter=nt_create_choirx
    JucePlugin_Name="CHOIRX"
    JucePlugin_WantsMidiInput=1 JucePlugin_ProducesMidiOutput=0
    JucePlugin_IsMidiEffect=0 JucePlugin_IsSynth=1)
target_link_libraries(nt_instrument_choirx PUBLIC nt_instruments_juce)
if(NT_INSTRUMENTS_PLUGIN_FORMATS)
    juce_add_plugin(ChoirX
        COMPANY_NAME "ChoirX Audio"
        COMPANY_WEBSITE "https://choirx.audio"
        BUNDLE_ID "com.choirxaudio.choirx"
        IS_SYNTH TRUE
        NEEDS_MIDI_INPUT TRUE
        NEEDS_MIDI_OUTPUT FALSE
        IS_MIDI_EFFECT FALSE
        EDITOR_WANTS_KEYBOARD_FOCUS TRUE
        COPY_PLUGIN_AFTER_BUILD FALSE
        PLUGIN_MANUFACTURER_CODE ChrX
        PLUGIN_CODE Chr1
        FORMATS ${nt_plugin_formats}
        PRODUCT_NAME "CHOIRX"
    )
    target_sources(ChoirX PRIVATE PluginEntry.cpp)
    target_link_libraries(ChoirX PRIVATE nt_instrument_choirx juce::juce_audio_utils juce::juce_dsp)
endif()

#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>
#include "PluginProcessor.h"
#include "UI/StrataLookAndFeel.h"
#include "UI/WaveformCloudView.h"
#include "UI/AtmosphereXYPad.h"
#include "UI/PulseGridView.h"
#include "UI/StrataKeyboardView.h"
#include "nt/BackgroundCache.h"

namespace strata
{
    class StrataAudioProcessorEditor : public juce::AudioProcessorEditor,
                                       private juce::Timer
    {
    public:
        explicit StrataAudioProcessorEditor(StrataAudioProcessor& proc);
        ~StrataAudioProcessorEditor() override;

        void paint(juce::Graphics& g) override;
        void resized() override;
        void timerCallback() override;
        bool keyPressed(const juce::KeyPress& key) override;
        bool keyStateChanged(bool isKeyDown) override;

        // Public hook for test snapshots
        void refreshVisuals();

    private:
        using SliderAttach = juce::AudioProcessorValueTreeState::SliderAttachment;
        using ComboAttach  = juce::AudioProcessorValueTreeState::ComboBoxAttachment;
        using ButtonAttach = juce::AudioProcessorValueTreeState::ButtonAttachment;

        void drawCardFrame(juce::Graphics& g, juce::Rectangle<int> area,
                           const juce::String& title, juce::Colour dotColour) const;
        void drawStereoMeter(juce::Graphics& g, juce::Rectangle<int> area) const;
        void openSampleFileChooser();
        void syncModeButtons();
        void selectPreset(int index);

        StrataAudioProcessor& strataProc;
        ui::StrataLookAndFeel lnf;

        // Top Bar Controls
        juce::TextButton prevPresetBtn { "<" };
        juce::ComboBox presetBox;
        juce::TextButton nextPresetBtn { ">" };

        juce::ComboBox sourceBox;
        juce::TextButton loadSampleBtn { "LOAD" };

        juce::TextButton cloudModeBtn { "CLOUD" };
        juce::TextButton pulseModeBtn { "PULSE" };
        juce::TextButton holdBtn      { "HOLD" };
        juce::TextButton auditionBtn  { "AUDITION" };
        bool auditionHeld = false;

        // Hero Center Stage
        ui::WaveformCloudView waveformView;
        ui::PulseGridView pulseGrid;
        juce::ComboBox pulseDivBox;
        ui::StrataDial pulseSwingDial { "SWING", ui::Palette::accentGold };

        ui::AtmosphereXYPad xyPad;
        juce::TextButton orbitBtn { "ORBIT" };
        ui::StrataDial orbitRateDial  { "RATE",  ui::Palette::accentCyan };
        ui::StrataDial orbitDepthDial { "DEPTH", ui::Palette::accentCyan };

        // Card 1: Grain Cloud
        ui::StrataDial posDial      { "POSITION", ui::Palette::accentGold };
        ui::StrataDial sprayDial    { "SPRAY",    ui::Palette::accentGold };
        ui::StrataDial sizeDial     { "SIZE",     ui::Palette::accentGold };
        ui::StrataDial densityDial  { "DENSITY",  ui::Palette::accentGold };
        ui::StrataDial scanDial     { "SCAN",     ui::Palette::accentGold, true };
        ui::StrataDial revDial      { "REVERSE",  ui::Palette::accentGold };
        ui::StrataDial spreadDial   { "SPREAD",   ui::Palette::accentGold };
        ui::StrataDial haloDial     { "HALO",     ui::Palette::accentCyan };
        ui::StrataDial pitchDial    { "PITCH",    ui::Palette::accentGold, true };
        ui::StrataDial pSprayDial   { "P.SPRAY",  ui::Palette::accentGold };
        juce::ComboBox windowBox;
        juce::ComboBox scaleBox;

        // Card 2: Tone & Envelope
        ui::StrataDial cutoffDial   { "CUTOFF",   ui::Palette::accentGold };
        ui::StrataDial resoDial     { "RESO",     ui::Palette::accentGold };
        ui::StrataDial driveDial    { "DRIVE",    ui::Palette::accentGold };
        ui::StrataDial fltEnvDial   { "FLT ENV",  ui::Palette::accentCyan, true };
        ui::StrataDial subLvlDial   { "SUB LVL",  ui::Palette::accentGold };
        juce::ComboBox filterModeBox;
        juce::ComboBox subOctBox;
        ui::StrataDial atkDial      { "ATK",      ui::Palette::accentCyan };
        ui::StrataDial decDial      { "DEC",      ui::Palette::accentCyan };
        ui::StrataDial susDial      { "SUS",      ui::Palette::accentCyan };
        ui::StrataDial relDial      { "REL",      ui::Palette::accentCyan };

        // Card 3: Modulation
        ui::StrataDial lfo1RateDial  { "LFO 1 RATE",  ui::Palette::accentCyan };
        ui::StrataDial lfo1DepthDial { "LFO 1 DEPTH", ui::Palette::accentCyan, true };
        juce::ComboBox lfo1ShapeBox;
        juce::ComboBox lfo1TargetBox;

        ui::StrataDial lfo2RateDial  { "LFO 2 RATE",  ui::Palette::accentCyan };
        ui::StrataDial lfo2DepthDial { "LFO 2 DEPTH", ui::Palette::accentCyan, true };
        juce::ComboBox lfo2ShapeBox;
        juce::ComboBox lfo2TargetBox;

        // Card 4: Space & Tape
        ui::StrataDial tapeDial     { "TAPE",     ui::Palette::accentGold };
        ui::StrataDial dlyMixDial   { "DLY MIX",  ui::Palette::accentCyan };
        ui::StrataDial dlyFbDial    { "DLY FB",   ui::Palette::accentCyan };
        juce::ComboBox dlyTimeBox;
        ui::StrataDial revMixDial   { "REVERB",   ui::Palette::accentCyan };
        ui::StrataDial revDecDial   { "DECAY",    ui::Palette::accentCyan };
        ui::StrataDial revDampDial  { "DAMP",     ui::Palette::accentCyan };
        ui::StrataDial shimmerDial  { "SHIMMER",  ui::Palette::accentGold };
        ui::StrataDial widthDial    { "WIDTH",    ui::Palette::accentCyan };
        ui::StrataDial masterDial   { "MASTER",   ui::Palette::textPrimary };
        juce::TextButton freezeBtn  { "FREEZE" };

        // Bottom Interactive Performance Keyboard
        ui::StrataKeyboardView keyboardView;

        // Attachments
        std::vector<std::unique_ptr<SliderAttach>> sliderAttachments;
        std::vector<std::unique_ptr<ComboAttach>>  comboAttachments;
        std::vector<std::unique_ptr<ButtonAttach>> buttonAttachments;

        // Cached layout regions for painting frames & meters
        juce::Rectangle<int> meterBounds;
        juce::Rectangle<int> xyCardBounds;
        juce::Rectangle<int> pulseMetaBounds;
        juce::Rectangle<int> grainCardBounds;
        juce::Rectangle<int> toneCardBounds;
        juce::Rectangle<int> modCardBounds;
        juce::Rectangle<int> spaceCardBounds;

        std::unique_ptr<juce::FileChooser> fileChooser;
        nt::BackgroundCache bgCache_;
        nt::NoteMask lastKeyMask_;
        float lastMeterL_ = -1.0f;
        float lastMeterR_ = -1.0f;

        JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(StrataAudioProcessorEditor)
    };
}

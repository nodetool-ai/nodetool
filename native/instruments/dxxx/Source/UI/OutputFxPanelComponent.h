#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "../PluginProcessor.h"
#include "DX7LookAndFeel.h"
#include "AlgorithmViewComponent.h"
#include <array>
#include <memory>
#include <vector>

namespace dxxx {

/**
 * Pure DX7 Output Stage, 32-Algorithm Quick-Picker & Vintage Studio FX Rack.
 * Pairs the authentic 6-operator YM21280 engine with the classic 80s studio chain:
 * BBD Stereo Chorus, Autopan Tremolo, Analog Tube EQ, and 8-Line FDN Plate Reverb.
 */
class OutputFxPanelComponent : public juce::Component {
public:
    explicit OutputFxPanelComponent(DXXXAudioProcessor& proc) : proc_(proc) {
        addAndMakeVisible(algPreview_);

        // 32 Quick-Select Algorithm Membrane Buttons (classic DX7 green/teal grid!)
        for (int i = 0; i < 32; ++i) {
            auto btn = std::make_unique<juce::TextButton>(juce::String(i + 1));
            btn->setClickingTogglesState(false);
            btn->setColour(juce::TextButton::buttonOnColourId, Colors::TealDim);
            btn->onClick = [this, i] {
                proc_.applyPatchEdit([i](DXXXPatch& p) { p.algorithm = i; });
            };
            addAndMakeVisible(*btn);
            algBtns_[i] = std::move(btn);
        }

        auto& apvts = proc_.getAPVTS();
        auto makeKnob = [&](std::unique_ptr<HardwareKnob>& k, const char* id,
                            const char* label, juce::Colour accent) {
            k = std::make_unique<HardwareKnob>(label, accent);
            addAndMakeVisible(*k);
            sliderAtts_.push_back(std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(
                apvts, id, k->slider()));
        };

        makeKnob(kStereoSpread_, "stereoSpread", "TX SPREAD",   Colors::TealAccent);
        makeKnob(kPreampDrive_,  "preampDrive",  "ANALOG DRV",  Colors::AmberAccent);
        makeKnob(kPreampBass_,   "preampBass",   "BASS EQ",     Colors::AmberAccent);
        makeKnob(kPreampTreble_, "preampTreble", "TREBLE EQ",   Colors::AmberAccent);

        cabToggle_.setButtonText("VINTAGE AMP CAB");
        addAndMakeVisible(cabToggle_);
        cabAtt_ = std::make_unique<juce::AudioProcessorValueTreeState::ButtonAttachment>(
            apvts, "cabSimEnabled", cabToggle_);

        makeKnob(kVibRate_,      "vibRate",      "TREM RATE",   Colors::AmberAccent);
        makeKnob(kVibDepth_,     "vibDepth",     "TREM DEPTH",  Colors::AmberAccent);
        makeKnob(kVibStereo_,    "vibStereo",    "AUTOPAN",     Colors::AmberAccent);

        makeKnob(kChorusRate_,   "chorusRate",   "CHORUS HZ",   Colors::TealAccent);
        makeKnob(kChorusDepth_,  "chorusDepth",  "CHORUS DEP",  Colors::TealAccent);
        makeKnob(kChorusMix_,    "chorusMix",    "CHORUS MIX",  Colors::TealAccent);

        makeKnob(kReverbSize_,   "reverbSize",   "PLATE SIZE",  Colors::TealAccent);
        makeKnob(kReverbDamp_,   "reverbDamp",   "PLATE DAMP",  Colors::TealAccent);
        makeKnob(kReverbMix_,    "reverbMix",    "PLATE MIX",   Colors::TealAccent);
    }

    void syncFromPatch(const DXXXPatch& p) {
        std::array<bool, 6> en{};
        for (int i = 0; i < 6; ++i) en[i] = p.ops[i].enabled;
        algPreview_.setAlgorithm(p.algorithm, en);
        for (int i = 0; i < 32; ++i) {
            algBtns_[i]->setToggleState(i == p.algorithm, juce::dontSendNotification);
        }
    }

    void paint(juce::Graphics& g) override {
        auto b = getLocalBounds().toFloat();
        auto leftHalf = b.removeFromLeft(b.getWidth() * 0.50f).reduced(4.0f);
        auto rightHalf = b.reduced(4.0f);

        auto drawCard = [&](juce::Rectangle<float> r, const juce::String& title, juce::Colour titleCol) {
            g.setColour(Colors::PanelSurface);
            g.fillRoundedRectangle(r, 7.0f);
            g.setColour(Colors::PanelBorder);
            g.drawRoundedRectangle(r, 7.0f, 1.0f);
            auto hdr = r.removeFromTop(24.0f).reduced(10.0f, 0.0f);
            g.setColour(titleCol);
            g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
            g.drawText(title, hdr, juce::Justification::centredLeft);
            g.setColour(Colors::PanelBorder.withAlpha(0.55f));
            g.drawHorizontalLine(static_cast<int>(r.getY()), r.getX() + 8.0f, r.getRight() - 8.0f);
        };

        drawCard(leftHalf, "DX7 32-ALGORITHM SELECTOR & ROUTING DIAGRAM", Colors::TealAccent);

        auto topRight = rightHalf.removeFromTop(rightHalf.getHeight() * 0.52f);
        rightHalf.removeFromTop(6.0f);
        drawCard(topRight, "ANALOG OUTPUT STAGE & STEREO AUTOPAN TREMOLO", Colors::AmberAccent);
        drawCard(rightHalf, "VINTAGE BBD STEREO CHORUS & STUDIO PLATE REVERB", Colors::TealAccent);
    }

    void resized() override {
        auto b = getLocalBounds();
        auto leftHalf = b.removeFromLeft(static_cast<int>(b.getWidth() * 0.50f)).reduced(4);
        auto rightHalf = b.reduced(4);

        // Left: Large Algorithm Diagram + 4x8 button grid
        leftHalf.removeFromTop(26);
        auto lInner = leftHalf.reduced(10, 8);
        algPreview_.setBounds(lInner.removeFromTop(215));
        lInner.removeFromTop(10);

        int cols = 8, rows = 4;
        int cellW = lInner.getWidth() / cols;
        int cellH = lInner.getHeight() / rows;
        for (int i = 0; i < 32; ++i) {
            int r = i / cols;
            int c = i % cols;
            algBtns_[i]->setBounds(lInner.getX() + c * cellW + 2,
                                   lInner.getY() + r * cellH + 2,
                                   cellW - 4, cellH - 4);
        }

        auto layoutRow = [](juce::Rectangle<int> row, std::initializer_list<HardwareKnob*> knobs) {
            int n = static_cast<int>(knobs.size());
            int w = row.getWidth() / std::max(1, n);
            int idx = 0;
            for (auto* k : knobs) {
                k->setBounds(row.getX() + idx * w, row.getY(), w, row.getHeight());
                ++idx;
            }
        };

        // Right Top: Analog Stage + Tremolo
        auto topRight = rightHalf.removeFromTop(static_cast<int>(rightHalf.getHeight() * 0.52f));
        rightHalf.removeFromTop(6);
        topRight.removeFromTop(26);
        auto trInner = topRight.reduced(10, 4);
        auto cabRow = trInner.removeFromBottom(24);
        cabToggle_.setBounds(cabRow.reduced(4, 2));
        trInner.removeFromBottom(2);

        int trRowH = trInner.getHeight() / 2;
        layoutRow(trInner.removeFromTop(trRowH), { kStereoSpread_.get(), kPreampDrive_.get(), kPreampBass_.get(), kPreampTreble_.get() });
        layoutRow(trInner,                       { kVibRate_.get(), kVibDepth_.get(), kVibStereo_.get() });

        // Right Bottom: Chorus + Reverb
        rightHalf.removeFromTop(26);
        auto brInner = rightHalf.reduced(10, 6);
        int brRowH = brInner.getHeight() / 2;
        layoutRow(brInner.removeFromTop(brRowH), { kChorusRate_.get(), kChorusDepth_.get(), kChorusMix_.get() });
        layoutRow(brInner,                       { kReverbSize_.get(), kReverbDamp_.get(), kReverbMix_.get() });
    }

private:
    DXXXAudioProcessor& proc_;
    AlgorithmViewComponent algPreview_;
    std::array<std::unique_ptr<juce::TextButton>, 32> algBtns_;

    std::unique_ptr<HardwareKnob> kStereoSpread_, kPreampDrive_, kPreampBass_, kPreampTreble_;
    std::unique_ptr<HardwareKnob> kVibRate_, kVibDepth_, kVibStereo_;
    std::unique_ptr<HardwareKnob> kChorusRate_, kChorusDepth_, kChorusMix_;
    std::unique_ptr<HardwareKnob> kReverbSize_, kReverbDamp_, kReverbMix_;

    juce::ToggleButton cabToggle_;
    std::unique_ptr<juce::AudioProcessorValueTreeState::ButtonAttachment> cabAtt_;
    std::vector<std::unique_ptr<juce::AudioProcessorValueTreeState::SliderAttachment>> sliderAtts_;
};

} // namespace dxxx

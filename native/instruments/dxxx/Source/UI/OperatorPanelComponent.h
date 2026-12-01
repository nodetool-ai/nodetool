#pragma once

#include <juce_gui_extra/juce_gui_extra.h>
#include "../PluginProcessor.h"
#include "DX7LookAndFeel.h"
#include "AlgorithmViewComponent.h"
#include <array>

namespace dxxx {

/**
 * Compact 4-Stage DX7 Operator Envelope Visualizer (R1-R4 / L1-L4).
 */
class DX7EnvelopeGraph : public juce::Component {
public:
    void setEnvelope(const std::array<int, 4>& r, const std::array<int, 4>& l, bool isCarrier) {
        rates_ = r;
        levels_ = l;
        isCarrier_ = isCarrier;
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto b = getLocalBounds().toFloat();
        g.setColour(juce::Colour(0xFF111115));
        g.fillRoundedRectangle(b, 3.0f);
        g.setColour(Colors::PanelBorder.withAlpha(0.6f));
        g.drawRoundedRectangle(b, 3.0f, 1.0f);

        auto plot = b.reduced(4.0f, 4.0f);
        auto segW = [&](int rate) -> float {
            float norm = 1.0f - std::clamp(static_cast<float>(rate) / 99.0f, 0.0f, 1.0f);
            return 0.08f + 0.92f * norm * norm;
        };
        float w1 = segW(rates_[0]), w2 = segW(rates_[1]), w3 = segW(rates_[2]), w4 = segW(rates_[3]);
        float wSum = w1 + w2 + w3 + 0.35f + w4;

        auto pt = [&](float xNorm, int lvl) -> juce::Point<float> {
            float x = plot.getX() + (xNorm / wSum) * plot.getWidth();
            float y = plot.getBottom() - (std::clamp(static_cast<float>(lvl), 0.0f, 99.0f) / 99.0f) * plot.getHeight();
            return { x, y };
        };

        auto p0 = pt(0.0f, levels_[3]);
        auto p1 = pt(w1, levels_[0]);
        auto p2 = pt(w1 + w2, levels_[1]);
        auto p3 = pt(w1 + w2 + w3, levels_[2]);
        auto pHold = pt(w1 + w2 + w3 + 0.35f, levels_[2]);
        auto p4 = pt(wSum, levels_[3]);

        juce::Path env;
        env.startNewSubPath(p0);
        env.lineTo(p1);
        env.lineTo(p2);
        env.lineTo(p3);
        env.lineTo(pHold);
        env.lineTo(p4);

        juce::Colour col = isCarrier_ ? Colors::TealAccent : Colors::AmberAccent;
        g.setColour(col.withAlpha(0.20f));
        juce::Path fill = env;
        fill.lineTo(p4.x, plot.getBottom());
        fill.lineTo(p0.x, plot.getBottom());
        fill.closeSubPath();
        g.fillPath(fill);

        g.setColour(col);
        g.strokePath(env, juce::PathStrokeType(1.6f));
    }

private:
    std::array<int, 4> rates_{99, 50, 35, 65};
    std::array<int, 4> levels_{99, 80, 0, 0};
    bool isCarrier_ = true;
};

/**
 * Single DX7 Operator Strip (OP 1 .. OP 6) with full FM controls and live EG plot.
 */
class OperatorStripComponent : public juce::Component {
public:
    OperatorStripComponent(int opIndex0to5, DXXXAudioProcessor& proc)
        : opIdx_(opIndex0to5), proc_(proc)
    {
        onBtn_.setButtonText("OP " + juce::String(opIdx_ + 1));
        onBtn_.setClickingTogglesState(true);
        onBtn_.onClick = [this] {
            bool on = onBtn_.getToggleState();
            proc_.applyPatchEdit([this, on](DXXXPatch& p) { p.ops[opIdx_].enabled = on; });
        };
        addAndMakeVisible(onBtn_);

        fixedBtn_.setButtonText("RATIO");
        fixedBtn_.setClickingTogglesState(true);
        fixedBtn_.onClick = [this] {
            bool fx = fixedBtn_.getToggleState();
            fixedBtn_.setButtonText(fx ? "FIXED" : "RATIO");
            proc_.applyPatchEdit([this, fx](DXXXPatch& p) { p.ops[opIdx_].fixedMode = fx; });
        };
        addAndMakeVisible(fixedBtn_);

        addAndMakeVisible(egGraph_);

        auto setupSlider = [&](juce::Slider& s, double minV, double maxV, double step,
                               std::function<void(int)> setter) {
            s.setSliderStyle(juce::Slider::LinearHorizontal);
            s.setTextBoxStyle(juce::Slider::TextBoxRight, false, 30, 16);
            s.setRange(minV, maxV, step);
            s.setColour(juce::Slider::trackColourId, Colors::TealAccent);
            s.setColour(juce::Slider::thumbColourId, Colors::TextPrimary);
            s.setColour(juce::Slider::textBoxTextColourId, Colors::LcdGlow);
            s.setColour(juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
            s.onValueChange = [setter, &s] {
                setter(static_cast<int>(std::round(s.getValue())));
            };
            addAndMakeVisible(s);
        };

        setupSlider(sLevel_,  0, 99, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].outputLevel = v; }); });
        setupSlider(sCoarse_, 0, 31, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].coarse = v; }); });
        setupSlider(sFine_,   0, 99, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].fine = v; }); });
        setupSlider(sDetune_,-7,  7, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].detune = v; }); });
        setupSlider(sVel_,    0,  7, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].velSens = v; }); });
        setupSlider(sKrs_,    0,  7, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].krs = v; }); });
        setupSlider(sAms_,    0,  3, 1, [this](int v) { proc_.applyPatchEdit([this, v](DXXXPatch& p){ p.ops[opIdx_].ams = v; }); });

        for (int i = 0; i < 4; ++i) {
            setupSlider(sRate_[i], 0, 99, 1, [this, i](int v) {
                proc_.applyPatchEdit([this, i, v](DXXXPatch& p){ p.ops[opIdx_].egRate[i] = v; });
            });
            setupSlider(sLvl_[i], 0, 99, 1, [this, i](int v) {
                proc_.applyPatchEdit([this, i, v](DXXXPatch& p){ p.ops[opIdx_].egLevel[i] = v; });
            });
        }
    }

    void syncFromPatch(const DXXXPatch& p) {
        const auto& op = p.ops[opIdx_];
        isCarrier_ = (kDX7Algorithms[p.algorithm & 31].carrierMask & (1 << opIdx_)) != 0;

        onBtn_.setToggleState(op.enabled, juce::dontSendNotification);
        onBtn_.setColour(juce::TextButton::buttonOnColourId, isCarrier_ ? Colors::TealDim : Colors::AmberDim);
        fixedBtn_.setToggleState(op.fixedMode, juce::dontSendNotification);
        fixedBtn_.setButtonText(op.fixedMode ? "FIXED" : "RATIO");

        sLevel_.setValue(op.outputLevel, juce::dontSendNotification);
        sCoarse_.setValue(op.coarse, juce::dontSendNotification);
        sFine_.setValue(op.fine, juce::dontSendNotification);
        sDetune_.setValue(op.detune, juce::dontSendNotification);
        sVel_.setValue(op.velSens, juce::dontSendNotification);
        sKrs_.setValue(op.krs, juce::dontSendNotification);
        sAms_.setValue(op.ams, juce::dontSendNotification);
        for (int i = 0; i < 4; ++i) {
            sRate_[i].setValue(op.egRate[i], juce::dontSendNotification);
            sLvl_[i].setValue(op.egLevel[i], juce::dontSendNotification);
        }
        egGraph_.setEnvelope(op.egRate, op.egLevel, isCarrier_);
        repaint();
    }

    void paint(juce::Graphics& g) override {
        auto b = getLocalBounds().toFloat();
        g.setColour(Colors::PanelSurface);
        g.fillRoundedRectangle(b, 5.0f);
        g.setColour(isCarrier_ ? Colors::TealAccent.withAlpha(0.55f) : Colors::PanelBorder);
        g.drawRoundedRectangle(b, 5.0f, 1.0f);

        // Draw mini labels alongside sliders
        g.setColour(Colors::TextSecondary);
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        for (const auto& item : labelCoords_) {
            g.drawText(item.second, item.first, juce::Justification::centredLeft);
        }
    }

    void resized() override {
        labelCoords_.clear();
        auto r = getLocalBounds().reduced(6, 5);
        auto top = r.removeFromTop(22);
        onBtn_.setBounds(top.removeFromLeft(top.getWidth() * 55 / 100).reduced(1));
        fixedBtn_.setBounds(top.reduced(1));

        r.removeFromTop(4);
        egGraph_.setBounds(r.removeFromTop(44));
        r.removeFromTop(4);

        auto addRow = [&](const juce::String& name, juce::Slider& s) {
            auto row = r.removeFromTop(17);
            auto lbl = row.removeFromLeft(32);
            labelCoords_.push_back({ lbl, name });
            s.setBounds(row);
        };

        addRow("LVL", sLevel_);
        addRow("CRS", sCoarse_);
        addRow("FIN", sFine_);
        addRow("DET", sDetune_);
        addRow("VEL", sVel_);
        addRow("KRS", sKrs_);
        addRow("AMS", sAms_);
        r.removeFromTop(3);
        addRow("R1", sRate_[0]);
        addRow("R2", sRate_[1]);
        addRow("R3", sRate_[2]);
        addRow("R4", sRate_[3]);
        r.removeFromTop(2);
        addRow("L1", sLvl_[0]);
        addRow("L2", sLvl_[1]);
        addRow("L3", sLvl_[2]);
        addRow("L4", sLvl_[3]);
    }

private:
    int opIdx_ = 0;
    DXXXAudioProcessor& proc_;
    bool isCarrier_ = false;

    juce::TextButton onBtn_, fixedBtn_;
    DX7EnvelopeGraph egGraph_;
    juce::Slider sLevel_, sCoarse_, sFine_, sDetune_, sVel_, sKrs_, sAms_;
    std::array<juce::Slider, 4> sRate_, sLvl_;
    std::vector<std::pair<juce::Rectangle<int>, juce::String>> labelCoords_;
};

/**
 * Full 6-Operator Yamaha DX7 FM Programming Matrix.
 */
class OperatorPanelComponent : public juce::Component {
public:
    OperatorPanelComponent(DXXXAudioProcessor& proc) : proc_(proc) {
        addAndMakeVisible(algView_);

        algPrev_.setButtonText("<");
        algNext_.setButtonText(">");
        algPrev_.onClick = [this] {
            proc_.applyPatchEdit([](DXXXPatch& p) { p.algorithm = (p.algorithm + 31) % 32; });
        };
        algNext_.onClick = [this] {
            proc_.applyPatchEdit([](DXXXPatch& p) { p.algorithm = (p.algorithm + 1) % 32; });
        };
        addAndMakeVisible(algPrev_);
        addAndMakeVisible(algNext_);

        auto setupGlobalKnob = [&](HardwareKnob& k, double minV, double maxV, double step,
                                   std::function<void(int)> setter) {
            k.slider().setRange(minV, maxV, step);
            k.slider().onValueChange = [setter, &k] {
                setter(static_cast<int>(std::round(k.slider().getValue())));
            };
            addAndMakeVisible(k);
        };

        setupGlobalKnob(kFeedback_,  0,  7, 1, [this](int v){ proc_.applyPatchEdit([v](DXXXPatch& p){ p.feedback = v; }); });
        setupGlobalKnob(kLfoSpeed_,  0, 99, 1, [this](int v){ proc_.applyPatchEdit([v](DXXXPatch& p){ p.lfoSpeed = v; }); });
        setupGlobalKnob(kLfoPmd_,    0, 99, 1, [this](int v){ proc_.applyPatchEdit([v](DXXXPatch& p){ p.lfoPmd = v; }); });
        setupGlobalKnob(kLfoAmd_,    0, 99, 1, [this](int v){ proc_.applyPatchEdit([v](DXXXPatch& p){ p.lfoAmd = v; }); });
        setupGlobalKnob(kTranspose_, 0, 48, 1, [this](int v){ proc_.applyPatchEdit([v](DXXXPatch& p){ p.transpose = v; }); });

        oscSyncBtn_.setButtonText("OSC SYNC");
        oscSyncBtn_.onClick = [this] {
            bool s = oscSyncBtn_.getToggleState();
            proc_.applyPatchEdit([s](DXXXPatch& p){ p.oscKeySync = s; });
        };
        addAndMakeVisible(oscSyncBtn_);

        lfoWaveBox_.addItemList({"TRI", "SAW DN", "SAW UP", "SQUARE", "SINE", "S&H"}, 1);
        lfoWaveBox_.onChange = [this] {
            int w = std::max(0, lfoWaveBox_.getSelectedItemIndex());
            proc_.applyPatchEdit([w](DXXXPatch& p){ p.lfoWave = w; });
        };
        addAndMakeVisible(lfoWaveBox_);

        for (int i = 0; i < 6; ++i) {
            opStrips_[i] = std::make_unique<OperatorStripComponent>(i, proc_);
            addAndMakeVisible(*opStrips_[i]);
        }
    }

    void syncFromPatch(const DXXXPatch& p) {
        std::array<bool, 6> en{};
        for (int i = 0; i < 6; ++i) en[i] = p.ops[i].enabled;
        algView_.setAlgorithm(p.algorithm, en);

        kFeedback_.slider().setValue(p.feedback, juce::dontSendNotification);
        kLfoSpeed_.slider().setValue(p.lfoSpeed, juce::dontSendNotification);
        kLfoPmd_.slider().setValue(p.lfoPmd, juce::dontSendNotification);
        kLfoAmd_.slider().setValue(p.lfoAmd, juce::dontSendNotification);
        kTranspose_.slider().setValue(p.transpose, juce::dontSendNotification);
        oscSyncBtn_.setToggleState(p.oscKeySync, juce::dontSendNotification);
        lfoWaveBox_.setSelectedItemIndex(std::clamp(p.lfoWave, 0, 5), juce::dontSendNotification);

        for (int i = 0; i < 6; ++i) {
            opStrips_[i]->syncFromPatch(p);
        }
    }

    void paint(juce::Graphics& g) override {
        auto topBar = getLocalBounds().removeFromTop(104).reduced(4).toFloat();
        g.setColour(Colors::PanelSurface);
        g.fillRoundedRectangle(topBar, 6.0f);
        g.setColour(Colors::PanelBorder);
        g.drawRoundedRectangle(topBar, 6.0f, 1.0f);
    }

    void resized() override {
        auto b = getLocalBounds();
        auto topBar = b.removeFromTop(104).reduced(10, 8);

        // Algorithm visualizer + prev/next
        auto algZone = topBar.removeFromLeft(250);
        auto btnCol = algZone.removeFromLeft(28);
        algPrev_.setBounds(btnCol.removeFromTop(42).reduced(2));
        algNext_.setBounds(btnCol.reduced(2));
        algView_.setBounds(algZone.reduced(2));

        topBar.removeFromLeft(12);

        // Global FM Knobs
        auto knobArea = topBar.removeFromLeft(360);
        int kw = knobArea.getWidth() / 5;
        kFeedback_.setBounds(knobArea.removeFromLeft(kw));
        kLfoSpeed_.setBounds(knobArea.removeFromLeft(kw));
        kLfoPmd_.setBounds(knobArea.removeFromLeft(kw));
        kLfoAmd_.setBounds(knobArea.removeFromLeft(kw));
        kTranspose_.setBounds(knobArea);

        topBar.removeFromLeft(12);
        auto rightControls = topBar.reduced(4, 10);
        lfoWaveBox_.setBounds(rightControls.removeFromTop(26).withWidth(130));
        rightControls.removeFromTop(8);
        oscSyncBtn_.setBounds(rightControls.removeFromTop(24).withWidth(130));

        // 6 Operator columns side-by-side
        auto opsRow = b.reduced(2, 2);
        int opW = opsRow.getWidth() / 6;
        for (int i = 0; i < 6; ++i) {
            opStrips_[i]->setBounds(opsRow.getX() + i * opW + 2, opsRow.getY(), opW - 4, opsRow.getHeight());
        }
    }

private:
    DXXXAudioProcessor& proc_;
    AlgorithmViewComponent algView_;
    juce::TextButton algPrev_, algNext_;
    HardwareKnob kFeedback_{"FEEDBACK", Colors::AmberAccent};
    HardwareKnob kLfoSpeed_{"LFO SPD",  Colors::TealAccent};
    HardwareKnob kLfoPmd_{"LFO PMD",    Colors::TealAccent};
    HardwareKnob kLfoAmd_{"LFO AMD",    Colors::TealAccent};
    HardwareKnob kTranspose_{"TRANSP",  Colors::TealAccent};
    juce::ComboBox lfoWaveBox_;
    juce::ToggleButton oscSyncBtn_;
    std::array<std::unique_ptr<OperatorStripComponent>, 6> opStrips_;
};

} // namespace dxxx

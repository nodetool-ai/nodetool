#include "PluginEditor.h"
#include <cmath>

namespace strata
{
    namespace
    {
        void populateComboFromParam(juce::ComboBox& box, juce::AudioProcessorValueTreeState& apvts, const char* id)
        {
            box.clear(juce::dontSendNotification);
            if (auto* choice = dynamic_cast<juce::AudioParameterChoice*>(apvts.getParameter(id)))
            {
                for (int i = 0; i < choice->choices.size(); ++i)
                    box.addItem(choice->choices[i], i + 1);
            }
        }
    }

    StrataAudioProcessorEditor::StrataAudioProcessorEditor(StrataAudioProcessor& proc)
        : AudioProcessorEditor(&proc),
          strataProc(proc),
          waveformView(proc),
          pulseGrid(proc),
          xyPad(proc),
          keyboardView(proc.getKeyboardState())
    {
        setLookAndFeel(&lnf);
        setWantsKeyboardFocus(true);
        auto& apvts = strataProc.getAPVTS();

        auto bindSlider = [&](ui::StrataDial& dial, const char* paramID, const juce::String& suffix = "")
        {
            if (suffix.isNotEmpty())
                dial.setValueSuffix(suffix);
            addAndMakeVisible(dial);
            sliderAttachments.push_back(std::make_unique<SliderAttach>(apvts, paramID, dial.getSlider()));
        };

        auto bindCombo = [&](juce::ComboBox& box, const char* paramID)
        {
            populateComboFromParam(box, apvts, paramID);
            addAndMakeVisible(box);
            comboAttachments.push_back(std::make_unique<ComboAttach>(apvts, paramID, box));
        };

        // ---- Top Bar ----
        addAndMakeVisible(prevPresetBtn);
        addAndMakeVisible(presetBox);
        addAndMakeVisible(nextPresetBtn);

        const auto& presets = getFactoryPresets();
        for (size_t i = 0; i < presets.size(); ++i)
            presetBox.addItem(presets[i].name + "  [" + presets[i].category + "]", static_cast<int>(i) + 1);
        presetBox.setSelectedId(strataProc.getCurrentProgram() + 1, juce::dontSendNotification);
        presetBox.onChange = [this]
        {
            const int idx = presetBox.getSelectedItemIndex();
            if (idx >= 0) selectPreset(idx);
        };
        prevPresetBtn.onClick = [this]
        {
            const int total = strataProc.getNumPrograms();
            if (total > 0) selectPreset((strataProc.getCurrentProgram() - 1 + total) % total);
        };
        nextPresetBtn.onClick = [this]
        {
            const int total = strataProc.getNumPrograms();
            if (total > 0) selectPreset((strataProc.getCurrentProgram() + 1) % total);
        };

        bindCombo(sourceBox, ParamID::sourceIndex);
        addAndMakeVisible(loadSampleBtn);
        loadSampleBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentGold);
        loadSampleBtn.onClick = [this] { openSampleFileChooser(); };

        // Mode segmented buttons
        cloudModeBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentGold);
        pulseModeBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentGold);
        addAndMakeVisible(cloudModeBtn);
        addAndMakeVisible(pulseModeBtn);
        cloudModeBtn.onClick = [this]
        {
            if (auto* p = strataProc.getAPVTS().getParameter(ParamID::engineMode))
                p->setValueNotifyingHost(0.0f);
            syncModeButtons();
        };
        pulseModeBtn.onClick = [this]
        {
            if (auto* p = strataProc.getAPVTS().getParameter(ParamID::engineMode))
                p->setValueNotifyingHost(1.0f);
            syncModeButtons();
        };

        holdBtn.setClickingTogglesState(true);
        holdBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentCyan);
        addAndMakeVisible(holdBtn);
        buttonAttachments.push_back(std::make_unique<ButtonAttach>(apvts, ParamID::holdMode, holdBtn));

        // Expressive audition pad triggers a cinematic Cm9 chord (C3, G3, D4, Eb4)
        auditionBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentGold);
        addAndMakeVisible(auditionBtn);
        auditionBtn.onStateChange = [this]
        {
            const bool down = auditionBtn.isDown();
            if (down && !auditionHeld)
            {
                auditionHeld = true;
                for (int n : { 48, 55, 62, 63 })
                    strataProc.triggerAuditionNote(n, 0.82f);
            }
            else if (!down && auditionHeld)
            {
                auditionHeld = false;
                for (int n : { 48, 55, 62, 63 })
                    strataProc.releaseAuditionNote(n);
            }
        };

        // ---- Hero Center Stage ----
        addAndMakeVisible(waveformView);
        addAndMakeVisible(pulseGrid);
        bindCombo(pulseDivBox, ParamID::pulseDivision);
        bindSlider(pulseSwingDial, ParamID::pulseSwing, "%");

        addAndMakeVisible(xyPad);
        orbitBtn.setClickingTogglesState(true);
        orbitBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentCyan);
        addAndMakeVisible(orbitBtn);
        buttonAttachments.push_back(std::make_unique<ButtonAttach>(apvts, ParamID::orbitEnable, orbitBtn));
        bindSlider(orbitRateDial, ParamID::orbitRate, "Hz");
        bindSlider(orbitDepthDial, ParamID::orbitDepth, "%");

        // ---- Card 1: Grain Cloud ----
        bindSlider(posDial,     ParamID::position,     "%");
        bindSlider(sprayDial,   ParamID::posSpray,     "%");
        bindSlider(sizeDial,    ParamID::grainSizeMs,  "ms");
        bindSlider(densityDial, ParamID::density,      "/s");
        bindSlider(scanDial,    ParamID::scanSpeed,    "x");
        bindSlider(revDial,     ParamID::reverseProb,  "%");
        bindSlider(spreadDial,  ParamID::stereoSpread, "%");
        bindSlider(haloDial,    ParamID::harmonicHalo, "%");
        bindSlider(pitchDial,   ParamID::pitchSemi,    "st");
        bindSlider(pSprayDial,  ParamID::pitchSpray,   "st");
        bindCombo(windowBox,    ParamID::windowType);
        bindCombo(scaleBox,     ParamID::pitchScale);

        // ---- Card 2: Tone & Envelope ----
        cutoffDial.setCustomFormatter([](double hz)
        {
            if (hz >= 1000.0) return juce::String(hz / 1000.0, 1) + "k";
            return juce::String(static_cast<int>(std::round(hz))) + "Hz";
        });
        bindSlider(cutoffDial,  ParamID::filterCutoff);
        bindSlider(resoDial,    ParamID::filterRes,    "%");
        bindSlider(driveDial,   ParamID::filterDrive,  "%");
        bindSlider(fltEnvDial,  ParamID::filterEnvAmt, "%");
        bindSlider(subLvlDial,  ParamID::subLevel,     "%");
        bindCombo(filterModeBox, ParamID::filterMode);
        bindCombo(subOctBox,     ParamID::subOctave);

        auto secFmt = [](double s)
        {
            if (s < 1.0) return juce::String(static_cast<int>(std::round(s * 1000.0))) + "ms";
            return juce::String(s, 1) + "s";
        };
        atkDial.setCustomFormatter(secFmt);
        decDial.setCustomFormatter(secFmt);
        relDial.setCustomFormatter(secFmt);
        bindSlider(atkDial, ParamID::envAttack);
        bindSlider(decDial, ParamID::envDecay);
        bindSlider(susDial, ParamID::envSustain, "%");
        bindSlider(relDial, ParamID::envRelease);

        // ---- Card 3: Modulation ----
        bindSlider(lfo1RateDial,  ParamID::lfo1Rate,  "Hz");
        bindSlider(lfo1DepthDial, ParamID::lfo1Depth, "%");
        bindCombo(lfo1ShapeBox,   ParamID::lfo1Shape);
        bindCombo(lfo1TargetBox,  ParamID::lfo1Target);

        bindSlider(lfo2RateDial,  ParamID::lfo2Rate,  "Hz");
        bindSlider(lfo2DepthDial, ParamID::lfo2Depth, "%");
        bindCombo(lfo2ShapeBox,   ParamID::lfo2Shape);
        bindCombo(lfo2TargetBox,  ParamID::lfo2Target);

        // ---- Card 4: Space & Tape ----
        bindSlider(tapeDial,    ParamID::tapeWarmth,    "%");
        bindSlider(dlyMixDial,  ParamID::delayMix,      "%");
        bindSlider(dlyFbDial,   ParamID::delayFeedback, "%");
        bindCombo(dlyTimeBox,   ParamID::delayTime);
        bindSlider(revMixDial,  ParamID::reverbMix,     "%");
        bindSlider(revDecDial,  ParamID::reverbDecay,   "%");
        bindSlider(revDampDial, ParamID::reverbDamp,    "%");
        bindSlider(shimmerDial, ParamID::shimmerAmount, "%");
        bindSlider(widthDial,   ParamID::stereoWidth,   "%");
        bindSlider(masterDial,  ParamID::masterGain,    "dB");

        freezeBtn.setClickingTogglesState(true);
        freezeBtn.setColour(juce::TextButton::buttonOnColourId, ui::Palette::accentCyan);
        addAndMakeVisible(freezeBtn);
        buttonAttachments.push_back(std::make_unique<ButtonAttach>(apvts, ParamID::reverbFreeze, freezeBtn));

        keyboardView.setHostHeldNotes(&proc.getHostHeldNotes());
        addAndMakeVisible(keyboardView);

        syncModeButtons();
        setOpaque(true);
        setSize(1180, 826);
        startTimerHz(30);
    }

    StrataAudioProcessorEditor::~StrataAudioProcessorEditor()
    {
        stopTimer();
        setLookAndFeel(nullptr);
    }

    void StrataAudioProcessorEditor::selectPreset(int index)
    {
        strataProc.setCurrentProgram(index);
        presetBox.setSelectedId(strataProc.getCurrentProgram() + 1, juce::dontSendNotification);
        syncModeButtons();
        repaint();
    }

    void StrataAudioProcessorEditor::syncModeButtons()
    {
        const bool isPulse = strataProc.getAPVTS().getRawParameterValue(ParamID::engineMode)->load() > 0.5f;
        if (cloudModeBtn.getToggleState() != !isPulse)
            cloudModeBtn.setToggleState(!isPulse, juce::dontSendNotification);
        if (pulseModeBtn.getToggleState() != isPulse)
            pulseModeBtn.setToggleState(isPulse, juce::dontSendNotification);
    }

    void StrataAudioProcessorEditor::openSampleFileChooser()
    {
        fileChooser = std::make_unique<juce::FileChooser>(
            "Load Audio Sample into STRATA",
            juce::File::getSpecialLocation(juce::File::userMusicDirectory),
            "*.wav;*.aif;*.aiff;*.flac;*.mp3;*.ogg");

        auto flags = juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles;
        fileChooser->launchAsync(flags, [this](const juce::FileChooser& fc)
        {
            const auto file = fc.getResult();
            if (file.existsAsFile())
            {
                juce::String err;
                if (strataProc.loadUserSampleFile(file, err))
                    waveformView.setStatusMessage("LOADED: " + file.getFileName().toUpperCase());
                else
                    waveformView.setStatusMessage("LOAD ERROR: " + err.toUpperCase());
            }
        });
    }

    void StrataAudioProcessorEditor::refreshVisuals()
    {
        const int progId = strataProc.getCurrentProgram() + 1;
        if (presetBox.getSelectedId() != progId)
            presetBox.setSelectedId(progId, juce::dontSendNotification);

        syncModeButtons();
        if (xyPad.updateTrail())
            xyPad.repaint();
        waveformView.refreshIfNeeded();
        pulseGrid.refreshIfNeeded();

        const auto& hostHeld = strataProc.getHostHeldNotes();
        const auto keyMask = nt::NoteMask::fromPredicate([&](int n) {
            return hostHeld[static_cast<size_t>(n)].load(std::memory_order_relaxed);
        });
        if (!(keyMask == lastKeyMask_))
        {
            lastKeyMask_ = keyMask;
            keyboardView.repaint();
        }

        const float rawL = strataProc.getOutputLevelL();
        const float rawR = strataProc.getOutputLevelR();
        const float lvlL = rawL < 1.0e-6f ? 0.0f : std::clamp(std::sqrt(rawL), 0.0f, 1.0f);
        const float lvlR = rawR < 1.0e-6f ? 0.0f : std::clamp(std::sqrt(rawR), 0.0f, 1.0f);
        if (nt::levelChanged(lastMeterL_, lvlL) || nt::levelChanged(lastMeterR_, lvlR))
        {
            lastMeterL_ = lvlL;
            lastMeterR_ = lvlR;
            repaint(meterBounds);
        }
    }

    bool StrataAudioProcessorEditor::keyPressed(const juce::KeyPress& key)
    {
        return keyboardView.keyPressed(key);
    }

    bool StrataAudioProcessorEditor::keyStateChanged(bool isKeyDown)
    {
        return keyboardView.keyStateChanged(isKeyDown);
    }

    void StrataAudioProcessorEditor::timerCallback()
    {
        if (!isShowing())
            return;
        refreshVisuals();
    }

    void StrataAudioProcessorEditor::drawCardFrame(juce::Graphics& g, juce::Rectangle<int> area,
                                                   const juce::String& title, juce::Colour dotColour) const
    {
        const auto rf = area.toFloat();
        g.setColour(ui::Palette::panelBg);
        g.fillRoundedRectangle(rf, 7.0f);

        // Subtle top header rule
        const auto header = area.withHeight(28);
        g.setColour(ui::Palette::borderSubtle.withAlpha(0.7f));
        g.drawHorizontalLine(header.getBottom(), rf.getX() + 10.0f, rf.getRight() - 10.0f);

        // Minimalist status dot + tracked section heading
        g.setColour(dotColour);
        g.fillEllipse(rf.getX() + 12.0f, rf.getY() + 11.5f, 5.0f, 5.0f);

        g.setFont(juce::FontOptions(10.5f).withStyle("Bold"));
        g.setColour(ui::Palette::textPrimary.withAlpha(0.88f));
        g.drawText(title, header.withTrimmedLeft(24), juce::Justification::centredLeft);

        g.setColour(ui::Palette::borderSubtle);
        g.drawRoundedRectangle(rf.reduced(0.5f), 7.0f, 1.0f);
    }

    void StrataAudioProcessorEditor::drawStereoMeter(juce::Graphics& g, juce::Rectangle<int> area) const
    {
        const auto rf = area.toFloat();
        g.setColour(ui::Palette::bgCanvas);
        g.fillRoundedRectangle(rf, 4.0f);
        g.setColour(ui::Palette::borderSubtle);
        g.drawRoundedRectangle(rf.reduced(0.5f), 4.0f, 1.0f);

        const float lvlL = std::clamp(std::sqrt(strataProc.getOutputLevelL()), 0.0f, 1.0f);
        const float lvlR = std::clamp(std::sqrt(strataProc.getOutputLevelR()), 0.0f, 1.0f);

        // Sleek horizontal dual stereo meter bars (L top, R bottom) with segmented architectural ticks
        const auto inner = rf.reduced(6.0f, 6.0f);
        const float rowH = (inner.getHeight() - 4.0f) * 0.5f;

        auto drawHBar = [&](float y, float lvl, const char* chLabel)
        {
            g.setFont(juce::FontOptions(8.0f).withStyle("Bold"));
            g.setColour(ui::Palette::textMuted);
            g.drawText(chLabel, static_cast<int>(inner.getX()), static_cast<int>(y - 1.0f), 10, static_cast<int>(rowH + 2.0f),
                       juce::Justification::centredLeft);

            const float bx = inner.getX() + 12.0f;
            const float bw = inner.getWidth() - 12.0f;
            g.setColour(ui::Palette::controlBg);
            g.fillRoundedRectangle(bx, y + 1.0f, bw, rowH - 2.0f, 2.0f);

            const float fillW = bw * lvl;
            if (fillW > 1.0f)
            {
                juce::ColourGradient grad(ui::Palette::accentCyan, bx, y,
                                          ui::Palette::accentGold, bx + bw, y, false);
                g.setGradientFill(grad);
                g.fillRoundedRectangle(bx, y + 1.0f, fillW, rowH - 2.0f, 2.0f);
            }

            // Fine vertical architectural segment hairlines
            g.setColour(ui::Palette::bgCanvas.withAlpha(0.65f));
            for (int seg = 1; seg < 10; ++seg)
            {
                const float sx = bx + bw * (static_cast<float>(seg) / 10.0f);
                g.drawLine(sx, y + 1.0f, sx, y + rowH - 1.0f, 1.0f);
            }
        };

        drawHBar(inner.getY(), lvlL, "L");
        drawHBar(inner.getY() + rowH + 4.0f, lvlR, "R");
    }

    void StrataAudioProcessorEditor::paint(juce::Graphics& g)
    {
        bgCache_.paint(g, getLocalBounds(), [&](juce::Graphics& bgG)
        {
        // Deep obsidian cinematic canvas with subtle architectural top ambient light
        juce::ColourGradient bg(juce::Colour(0xFF0E121A), 590.0f, 0.0f,
                                ui::Palette::bgCanvas, 590.0f, static_cast<float>(getHeight()), false);
        bgG.setGradientFill(bg);
        bgG.fillAll();

        // Top Header Bar
        bgG.setColour(ui::Palette::panelBg.withAlpha(0.92f));
        bgG.fillRect(0, 0, getWidth(), 56);
        bgG.setColour(ui::Palette::borderSubtle);
        bgG.drawHorizontalLine(56, 0.0f, static_cast<float>(getWidth()));

        // Brand Wordmark: STRATA
        bgG.setColour(ui::Palette::textPrimary);
        bgG.setFont(juce::FontOptions(19.0f).withStyle("Bold"));
        bgG.drawText("S T R A T A", 20, 10, 165, 22, juce::Justification::centredLeft);

        bgG.setColour(ui::Palette::accentGold.withAlpha(0.85f));
        bgG.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
        bgG.drawText("CINEMATIC GRANULAR INSTRUMENT", 21, 33, 175, 14, juce::Justification::centredLeft);

        // Header subtle captions
        bgG.setColour(ui::Palette::textMuted);
        bgG.setFont(juce::FontOptions(8.0f).withStyle("Bold"));
        bgG.drawText("PRESET", 232, 6, 120, 11, juce::Justification::centredLeft);
        bgG.drawText("SOURCE MATERIAL", 482, 6, 140, 11, juce::Justification::centredLeft);
        bgG.drawText("ENGINE", 756, 6, 120, 11, juce::Justification::centredLeft);

        // Pulse Meta Card (beside pulse step grid)
        bgG.setColour(ui::Palette::panelBg);
        bgG.fillRoundedRectangle(pulseMetaBounds.toFloat(), 6.0f);
        bgG.setColour(ui::Palette::borderSubtle);
        bgG.drawRoundedRectangle(pulseMetaBounds.toFloat().reduced(0.5f), 6.0f, 1.0f);
        bgG.setColour(ui::Palette::textMuted);
        bgG.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
        bgG.drawText("PULSE RATE", pulseMetaBounds.getX() + 10, pulseMetaBounds.getY() + 7, 86, 12,
                   juce::Justification::centredLeft);

        // Atmosphere XY Card
        drawCardFrame(bgG, xyCardBounds, "ATMOSPHERE XY", ui::Palette::accentGold);

        // Lower 4 Modular Rack Cards
        drawCardFrame(bgG, grainCardBounds, "GRAIN CLOUD",     ui::Palette::accentGold);
        drawCardFrame(bgG, toneCardBounds,  "TONE & ENVELOPE", ui::Palette::accentGold);
        drawCardFrame(bgG, modCardBounds,   "MODULATION",      ui::Palette::accentCyan);
        drawCardFrame(bgG, spaceCardBounds, "SPACE & TAPE",    ui::Palette::accentCyan);

        // Subtle inline captions for combo selectors inside cards
        bgG.setFont(juce::FontOptions(8.5f).withStyle("Bold"));
        bgG.setColour(ui::Palette::textMuted);
        bgG.drawText("WINDOW",    windowBox.getX() + 2,     windowBox.getY() - 12,     80, 11, juce::Justification::centredLeft);
        bgG.drawText("SCALE",     scaleBox.getX() + 2,      scaleBox.getY() - 12,      80, 11, juce::Justification::centredLeft);
        bgG.drawText("FILTER",    filterModeBox.getX() + 2, filterModeBox.getY() - 12, 80, 11, juce::Justification::centredLeft);
        bgG.drawText("SUB OCT",   subOctBox.getX() + 2,     subOctBox.getY() - 12,     80, 11, juce::Justification::centredLeft);
        bgG.drawText("TIME",      dlyTimeBox.getX() + 2,    dlyTimeBox.getY() - 12,    60, 11, juce::Justification::centredLeft);

        // Divider between LFO 1 and LFO 2 inside Modulation card
        const int modMidY = modCardBounds.getY() + 28 + (modCardBounds.getHeight() - 28) / 2;
        bgG.setColour(ui::Palette::borderSubtle.withAlpha(0.65f));
        bgG.drawHorizontalLine(modMidY, static_cast<float>(modCardBounds.getX() + 12),
                             static_cast<float>(modCardBounds.getRight() - 12));
        });

        // Dynamic stereo output meter (painted on top of cached chassis)
        if (g.getClipBounds().intersects(meterBounds))
            drawStereoMeter(g, meterBounds);
    }

    void StrataAudioProcessorEditor::resized()
    {
        // ---- Top Header (y: 0..56) ----
        const int ctrlY = 18;
        const int ctrlH = 26;

        prevPresetBtn.setBounds(204, ctrlY, 24, ctrlH);
        presetBox.setBounds(231, ctrlY, 206, ctrlH);
        nextPresetBtn.setBounds(440, ctrlY, 24, ctrlH);

        sourceBox.setBounds(482, ctrlY, 178, ctrlH);
        loadSampleBtn.setBounds(666, ctrlY, 64, ctrlH);

        cloudModeBtn.setBounds(752, ctrlY, 64, ctrlH);
        pulseModeBtn.setBounds(818, ctrlY, 64, ctrlH);

        holdBtn.setBounds(894, ctrlY, 54, ctrlH);
        auditionBtn.setBounds(954, ctrlY, 84, ctrlH);

        meterBounds = { 1050, 14, 112, 32 };

        // ---- Hero Center Stage (y: 68..346) ----
        waveformView.setBounds(18, 68, 840, 208);

        pulseGrid.setBounds(18, 284, 650, 62);
        pulseMetaBounds = { 676, 284, 182, 62 };
        pulseDivBox.setBounds(686, 305, 86, 26);
        pulseSwingDial.setBounds(778, 287, 74, 56);

        xyCardBounds = { 872, 68, 290, 278 };
        xyPad.setBounds(874, 96, 286, 182);
        orbitBtn.setBounds(884, 299, 76, 28);
        orbitRateDial.setBounds(970, 280, 90, 62);
        orbitDepthDial.setBounds(1062, 280, 90, 62);

        // ---- Lower 4-Card Modular Rack (y: 358..724, h = 366) ----
        const int rackY = 358;
        const int rackH = 366;

        grainCardBounds = { 18,  rackY, 344, rackH };
        toneCardBounds  = { 374, rackY, 266, rackH };
        modCardBounds   = { 652, rackY, 224, rackH };
        spaceCardBounds = { 888, rackY, 274, rackH };

        // --- Card 1: Grain Cloud (interior: 324 x 326) ---
        {
            auto inner = grainCardBounds.withTrimmedTop(32).reduced(10, 6);
            const int rowH = inner.getHeight() / 3;
            const int colW = inner.getWidth() / 4;

            auto placeDial = [&](ui::StrataDial& d, int row, int col)
            {
                d.setBounds(inner.getX() + col * colW + 2, inner.getY() + row * rowH + 4, colW - 4, rowH - 8);
            };

            placeDial(posDial,     0, 0);
            placeDial(sprayDial,   0, 1);
            placeDial(sizeDial,    0, 2);
            placeDial(densityDial, 0, 3);

            placeDial(scanDial,    1, 0);
            placeDial(revDial,     1, 1);
            placeDial(spreadDial,  1, 2);
            placeDial(haloDial,    1, 3);

            placeDial(pitchDial,   2, 0);
            placeDial(pSprayDial,  2, 1);

            const int comboX = inner.getX() + 2 * colW + 6;
            const int comboW = 2 * colW - 10;
            const int row2Y  = inner.getY() + 2 * rowH;
            windowBox.setBounds(comboX, row2Y + 18, comboW, 26);
            scaleBox.setBounds(comboX,  row2Y + 64, comboW, 26);
        }

        // --- Card 2: Tone & Envelope (interior: 246 x 326) ---
        {
            auto inner = toneCardBounds.withTrimmedTop(32).reduced(10, 6);
            const int rowH = inner.getHeight() / 3;
            const int col3 = inner.getWidth() / 3;

            cutoffDial.setBounds(inner.getX() + 0 * col3 + 2, inner.getY() + 4, col3 - 4, rowH - 8);
            resoDial.setBounds(  inner.getX() + 1 * col3 + 2, inner.getY() + 4, col3 - 4, rowH - 8);
            driveDial.setBounds( inner.getX() + 2 * col3 + 2, inner.getY() + 4, col3 - 4, rowH - 8);

            const int r1Y = inner.getY() + rowH;
            fltEnvDial.setBounds(inner.getX() + 0 * col3 + 2, r1Y + 4, col3 - 4, rowH - 8);
            subLvlDial.setBounds(inner.getX() + 1 * col3 + 2, r1Y + 4, col3 - 4, rowH - 8);

            const int cx = inner.getX() + 2 * col3 + 4;
            const int cw = col3 - 6;
            filterModeBox.setBounds(cx, r1Y + 18, cw, 24);
            subOctBox.setBounds(    cx, r1Y + 62, cw, 24);

            const int r2Y = inner.getY() + 2 * rowH;
            const int col4 = inner.getWidth() / 4;
            atkDial.setBounds(inner.getX() + 0 * col4 + 1, r2Y + 6, col4 - 2, rowH - 10);
            decDial.setBounds(inner.getX() + 1 * col4 + 1, r2Y + 6, col4 - 2, rowH - 10);
            susDial.setBounds(inner.getX() + 2 * col4 + 1, r2Y + 6, col4 - 2, rowH - 10);
            relDial.setBounds(inner.getX() + 3 * col4 + 1, r2Y + 6, col4 - 2, rowH - 10);
        }

        // --- Card 3: Modulation (interior: 204 x 326) ---
        {
            auto inner = modCardBounds.withTrimmedTop(32).reduced(10, 6);
            const int halfH = inner.getHeight() / 2;
            const int halfW = inner.getWidth() / 2;

            // LFO 1
            lfo1RateDial.setBounds( inner.getX() + 2,         inner.getY() + 6,  halfW - 4, 96);
            lfo1DepthDial.setBounds(inner.getX() + halfW + 2, inner.getY() + 6,  halfW - 4, 96);
            lfo1ShapeBox.setBounds( inner.getX() + 2,         inner.getY() + 114, halfW - 6, 26);
            lfo1TargetBox.setBounds(inner.getX() + halfW + 4, inner.getY() + 114, halfW - 6, 26);

            // LFO 2
            const int y2 = inner.getY() + halfH + 8;
            lfo2RateDial.setBounds( inner.getX() + 2,         y2 + 4,   halfW - 4, 96);
            lfo2DepthDial.setBounds(inner.getX() + halfW + 2, y2 + 4,   halfW - 4, 96);
            lfo2ShapeBox.setBounds( inner.getX() + 2,         y2 + 110, halfW - 6, 26);
            lfo2TargetBox.setBounds(inner.getX() + halfW + 4, y2 + 110, halfW - 6, 26);
        }

        // --- Card 4: Space & Tape (interior: 254 x 326) ---
        {
            auto inner = spaceCardBounds.withTrimmedTop(32).reduced(10, 6);
            const int rowH = inner.getHeight() / 3;

            // Row 1: Tape, Dly Mix, Dly FB + Time combo
            const int dW = 63;
            tapeDial.setBounds(  inner.getX() + 0 * dW, inner.getY() + 4, dW - 2, rowH - 8);
            dlyMixDial.setBounds(inner.getX() + 1 * dW, inner.getY() + 4, dW - 2, rowH - 8);
            dlyFbDial.setBounds( inner.getX() + 2 * dW, inner.getY() + 4, dW - 2, rowH - 8);
            dlyTimeBox.setBounds(inner.getX() + 3 * dW + 2, inner.getY() + 38, inner.getWidth() - 3 * dW - 2, 26);

            // Row 2: Reverb Mix, Decay, Damp
            const int r1Y = inner.getY() + rowH;
            const int col3 = inner.getWidth() / 3;
            revMixDial.setBounds( inner.getX() + 0 * col3 + 2, r1Y + 4, col3 - 4, rowH - 8);
            revDecDial.setBounds( inner.getX() + 1 * col3 + 2, r1Y + 4, col3 - 4, rowH - 8);
            revDampDial.setBounds(inner.getX() + 2 * col3 + 2, r1Y + 4, col3 - 4, rowH - 8);

            // Row 3: Shimmer, Width, Master + Freeze pill
            const int r2Y = inner.getY() + 2 * rowH;
            shimmerDial.setBounds(inner.getX() + 0 * dW, r2Y + 4, dW - 2, rowH - 8);
            widthDial.setBounds(  inner.getX() + 1 * dW, r2Y + 4, dW - 2, rowH - 8);
            masterDial.setBounds( inner.getX() + 2 * dW, r2Y + 4, dW - 2, rowH - 8);
            freezeBtn.setBounds(  inner.getX() + 3 * dW + 2, r2Y + 34, inner.getWidth() - 3 * dW - 2, 30);
        }

        // ---- Bottom Performance Keyboard Dock (y: 734..812, h = 78) ----
        keyboardView.setBounds(18, 734, 1144, 78);
    }
}

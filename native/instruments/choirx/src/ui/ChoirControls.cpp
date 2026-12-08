#include "ui/ChoirControls.h"
#include "ui/ChoirLookAndFeel.h"
#include "nt/BackgroundCache.h"

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <sstream>

namespace choirx
{

// ============================================================================
// ChoirKnob
// ============================================================================
ChoirKnob::ChoirKnob(juce::AudioProcessorValueTreeState& apvts,
                     const juce::String& paramId,
                     const juce::String& labelText,
                     juce::Colour accentColour,
                     bool bipolar,
                     std::function<juce::String(float)> formatter)
    : label(labelText), valueFormatter(std::move(formatter))
{
    slider.setSliderStyle(juce::Slider::RotaryHorizontalVerticalDrag);
    slider.setTextBoxStyle(juce::Slider::NoTextBox, false, 0, 0);
    slider.setColour(juce::Slider::rotarySliderFillColourId, accentColour);
    slider.getProperties().set("bipolar", bipolar);
    slider.onValueChange = [this] { repaint(); };
    addAndMakeVisible(slider);

    attachment = std::make_unique<juce::AudioProcessorValueTreeState::SliderAttachment>(apvts, paramId, slider);
}

void ChoirKnob::resized()
{
    auto b = getLocalBounds();
    // Top 14px: label, Middle: knob, Bottom 14px: formatted value
    const int knobTop = 13;
    const int knobBottom = b.getHeight() - 14;
    const int availH = std::max(28, knobBottom - knobTop);
    const int knobSize = std::min(b.getWidth() - 4, availH);
    slider.setBounds((b.getWidth() - knobSize) / 2,
                     knobTop + (availH - knobSize) / 2,
                     knobSize,
                     knobSize);
}

void ChoirKnob::paint(juce::Graphics& g)
{
    const auto b = getLocalBounds();

    // Top label
    g.setColour(Palette::textMuted);
    g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
    g.drawText(label, 0, 0, b.getWidth(), 13, juce::Justification::centred, false);

    // Bottom live formatted value
    const float v = static_cast<float>(slider.getValue());
    juce::String valStr;
    if (valueFormatter)
        valStr = valueFormatter(v);
    else
        valStr = juce::String(static_cast<int>(std::lround(v * 100.0f))) + "%";

    g.setColour(Palette::ivory.withAlpha(0.88f));
    g.setFont(juce::FontOptions(10.0f, juce::Font::plain));
    g.drawText(valStr, 0, b.getHeight() - 14, b.getWidth(), 14, juce::Justification::centred, false);
}

// ============================================================================
// SegmentedChoice
// ============================================================================
SegmentedChoice::SegmentedChoice(juce::AudioProcessorValueTreeState& apvts,
                                 const juce::String& paramId,
                                 const juce::StringArray& labels)
    : state(apvts), parameterId(paramId), items(labels)
{
    syncFromParam();
}

void SegmentedChoice::syncFromParam()
{
    if (auto* raw = state.getRawParameterValue(parameterId))
    {
        const int idx = std::clamp(static_cast<int>(std::lround(raw->load(std::memory_order_relaxed))),
                                   0, std::max(0, items.size() - 1));
        if (idx != selectedIdx)
        {
            selectedIdx = idx;
            repaint();
        }
    }
}

void SegmentedChoice::mouseDown(const juce::MouseEvent& e)
{
    if (items.isEmpty()) return;
    const float cellW = static_cast<float>(getWidth()) / static_cast<float>(items.size());
    const int clicked = std::clamp(static_cast<int>(e.position.x / cellW), 0, items.size() - 1);
    selectedIdx = clicked;

    if (auto* p = state.getParameter(parameterId))
        p->setValueNotifyingHost(p->convertTo0to1(static_cast<float>(clicked)));
    repaint();
}

void SegmentedChoice::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(Palette::bgWell);
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(Palette::borderSubtle);
    g.drawRoundedRectangle(r, 4.0f, 1.0f);

    if (items.isEmpty()) return;
    const float cellW = r.getWidth() / static_cast<float>(items.size());

    for (int i = 0; i < items.size(); ++i)
    {
        auto cell = juce::Rectangle<float>(r.getX() + static_cast<float>(i) * cellW, r.getY(), cellW, r.getHeight());
        const bool active = (i == selectedIdx);

        if (active)
        {
            auto pill = cell.reduced(1.5f);
            juce::ColourGradient grad(Palette::goldBright, pill.getX(), pill.getY(),
                                      Palette::gold, pill.getX(), pill.getBottom(), false);
            g.setGradientFill(grad);
            g.fillRoundedRectangle(pill, 3.0f);
            g.setColour(Palette::bgDeep);
            g.setFont(juce::FontOptions(10.0f, juce::Font::bold));
        }
        else
        {
            if (i > 0)
            {
                g.setColour(Palette::borderSubtle.withAlpha(0.55f));
                g.drawVerticalLine(static_cast<int>(cell.getX()), r.getY() + 4.0f, r.getBottom() - 4.0f);
            }
            g.setColour(Palette::textMuted);
            g.setFont(juce::FontOptions(10.0f, juce::Font::plain));
        }

        g.drawText(items[i], cell.toNearestInt(), juce::Justification::centred, false);
    }
}

// ============================================================================
// VowelMorphPad
// ============================================================================
VowelMorphPad::VowelMorphPad(juce::AudioProcessorValueTreeState& apvts)
    : state(apvts)
{
}

juce::Rectangle<float> VowelMorphPad::getPadRect() const noexcept
{
    return getLocalBounds().toFloat().reduced(1.0f);
}

void VowelMorphPad::setFromMouse(juce::Point<float> pos)
{
    const auto inner = getPadRect().reduced(16.0f, 14.0f);
    const float nx = std::clamp((pos.x - inner.getX()) / std::max(1.0f, inner.getWidth()), 0.0f, 1.0f);
    const float ny = std::clamp((pos.y - inner.getY()) / std::max(1.0f, inner.getHeight()), 0.0f, 1.0f);

    if (auto* px = state.getParameter(ParamIDs::vowelX))
        px->setValueNotifyingHost(px->convertTo0to1(nx));
    if (auto* py = state.getParameter(ParamIDs::vowelY))
        py->setValueNotifyingHost(py->convertTo0to1(ny));

    repaint();
}

void VowelMorphPad::mouseDown(const juce::MouseEvent& e) { setFromMouse(e.position); }
void VowelMorphPad::mouseDrag(const juce::MouseEvent& e) { setFromMouse(e.position); }

void VowelMorphPad::updateLivePosition(float effX, float effY)
{
    const float nextX = std::clamp(effX, 0.0f, 1.0f);
    const float nextY = std::clamp(effY, 0.0f, 1.0f);
    bool changed = !initialized
        || std::abs(nextX - liveX) > 1.0e-4f
        || std::abs(nextY - liveY) > 1.0e-4f;
    liveX = nextX;
    liveY = nextY;

    if (trail.empty() || trail.back().getDistanceFrom({ liveX, liveY }) > 0.004f)
    {
        trail.push_back({ liveX, liveY });
        if (trail.size() > 26)
            trail.pop_front();
        changed = true;
    }
    else if (trail.size() > 1)
    {
        trail.pop_front();
        changed = true;
    }
    if (!changed)
        return;
    initialized = true;
    repaint();
}

juce::String VowelMorphPad::getActiveVowelSummary() const
{
    struct Node { const char* name; float x; float y; };
    static constexpr std::array<Node, 6> kNodes {{
        { "OO", 0.0f, 0.0f }, { "MM", 0.5f, 0.0f }, { "EE", 1.0f, 0.0f },
        { "OH", 0.0f, 1.0f }, { "AH", 0.5f, 1.0f }, { "EH", 1.0f, 1.0f }
    }};

    int best = 0;
    float bestD = 1.0e9f;
    for (int i = 0; i < 6; ++i)
    {
        const float dx = liveX - kNodes[static_cast<size_t>(i)].x;
        const float dy = liveY - kNodes[static_cast<size_t>(i)].y;
        const float d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = i; }
    }
    return kNodes[static_cast<size_t>(best)].name;
}

void VowelMorphPad::paint(juce::Graphics& g)
{
    const auto r = getPadRect();
    const auto inner = r.reduced(22.0f, 18.0f);

    // Recessed dark velvet obsidian background
    juce::ColourGradient wellGrad(juce::Colour(0xFF10131C), r.getCentreX(), r.getCentreY(),
                                  juce::Colour(0xFF080A0E), r.getX(), r.getY(), true);
    g.setGradientFill(wellGrad);
    g.fillRoundedRectangle(r, 6.0f);

    // Subtle acoustic coordinate grid
    g.setColour(Palette::borderSubtle.withAlpha(0.42f));
    for (int i = 0; i <= 4; ++i)
    {
        const float fx = inner.getX() + inner.getWidth() * (static_cast<float>(i) * 0.25f);
        const float fy = inner.getY() + inner.getHeight() * (static_cast<float>(i) * 0.25f);
        g.drawVerticalLine(static_cast<int>(fx), inner.getY(), inner.getBottom());
        g.drawHorizontalLine(static_cast<int>(fy), inner.getX(), inner.getRight());
    }

    // Read base (user) coordinates
    const float baseX = state.getRawParameterValue(ParamIDs::vowelX)->load(std::memory_order_relaxed);
    const float baseY = state.getRawParameterValue(ParamIDs::vowelY)->load(std::memory_order_relaxed);

    auto toPx = [&](float nx, float ny) -> juce::Point<float> {
        return { inner.getX() + nx * inner.getWidth(),
                 inner.getY() + ny * inner.getHeight() };
    };

    const auto livePt = toPx(liveX, liveY);
    const auto basePt = toPx(baseX, baseY);

    // Warm golden ambient aura radiating from live formant crosshair
    juce::ColourGradient aura(Palette::gold.withAlpha(0.28f), livePt.x, livePt.y,
                              Palette::gold.withAlpha(0.0f), livePt.x + 84.0f, livePt.y, true);
    g.setGradientFill(aura);
    g.fillRoundedRectangle(r, 6.0f);

    // 6 Vowel Landmarks (OO, MM, EE top; OH, AH, EH bottom)
    struct Landmark { const char* name; const char* ipa; float x; float y; };
    static constexpr std::array<Landmark, 6> kLandmarks {{
        { "OO", "/u/", 0.0f, 0.0f },
        { "MM", "hum", 0.5f, 0.0f },
        { "EE", "/i/", 1.0f, 0.0f },
        { "OH", "/o/", 0.0f, 1.0f },
        { "AH", "/a/", 0.5f, 1.0f },
        { "EH", "/e/", 1.0f, 1.0f }
    }};

    for (const auto& lm : kLandmarks)
    {
        const auto pt = toPx(lm.x, lm.y);
        const float dist = std::hypot(liveX - lm.x, liveY - lm.y);
        const float prox = std::clamp(1.0f - dist * 1.45f, 0.0f, 1.0f);

        // Node dot
        g.setColour(Palette::gold.withAlpha(0.28f + 0.68f * prox));
        g.fillEllipse(pt.x - 3.5f, pt.y - 3.5f, 7.0f, 7.0f);

        // Label cleanly positioned inside pad margins
        const float labelY = (lm.y < 0.5f) ? (pt.y + 5.0f) : (pt.y - 21.0f);
        float labelX = pt.x - 16.0f;
        if (lm.x < 0.1f) labelX = pt.x - 6.0f;
        else if (lm.x > 0.9f) labelX = pt.x - 26.0f;

        g.setColour(prox > 0.35f ? Palette::goldBright : Palette::ivory.withAlpha(0.75f));
        g.setFont(juce::FontOptions(11.5f, juce::Font::bold));
        g.drawText(lm.name, static_cast<int>(labelX), static_cast<int>(labelY), 32, 16, juce::Justification::centred);
    }

    // Smooth morph trail
    if (trail.size() >= 2)
    {
        for (size_t i = 1; i < trail.size(); ++i)
        {
            const float alpha = static_cast<float>(i) / static_cast<float>(trail.size());
            const auto p0 = toPx(trail[i - 1].x, trail[i - 1].y);
            const auto p1 = toPx(trail[i].x, trail[i].y);
            g.setColour(Palette::amber.withAlpha(alpha * 0.65f));
            g.drawLine(p0.x, p0.y, p1.x, p1.y, 1.5f + alpha * 1.4f);
        }
    }

    // Tether line when Vowel Mod pulls live position away from base position
    if (basePt.getDistanceFrom(livePt) > 3.0f)
    {
        g.setColour(Palette::gold.withAlpha(0.45f));
        g.drawLine(basePt.x, basePt.y, livePt.x, livePt.y, 1.2f);
        g.setColour(Palette::gold.withAlpha(0.65f));
        g.drawEllipse(basePt.x - 4.5f, basePt.y - 4.5f, 9.0f, 9.0f, 1.2f);
    }

    // Crosshair guide lines through live point
    g.setColour(Palette::gold.withAlpha(0.22f));
    g.drawHorizontalLine(static_cast<int>(livePt.y), r.getX() + 4.0f, r.getRight() - 4.0f);
    g.drawVerticalLine(static_cast<int>(livePt.x), r.getY() + 4.0f, r.getBottom() - 4.0f);

    // Glowing live formant puck
    g.setColour(Palette::gold.withAlpha(0.32f));
    g.fillEllipse(livePt.x - 12.0f, livePt.y - 12.0f, 24.0f, 24.0f);
    g.setColour(Palette::goldBright);
    g.drawEllipse(livePt.x - 7.5f, livePt.y - 7.5f, 15.0f, 15.0f, 1.8f);
    g.setColour(Palette::crimson);
    g.fillEllipse(livePt.x - 3.5f, livePt.y - 3.5f, 7.0f, 7.0f);

    // Border frame
    g.setColour(Palette::borderGold.withAlpha(0.75f));
    g.drawRoundedRectangle(r, 6.0f, 1.2f);
}

// ============================================================================
// FormantSpectrumDisplay
// ============================================================================
void FormantSpectrumDisplay::updateData(const FormantParams& fp,
                                        const std::array<float, ChoirSynth::kScopeSize>& waveL,
                                        const std::array<float, ChoirSynth::kScopeSize>& waveR,
                                        int activeVoices,
                                        const juce::String& sectionText,
                                        float whisperAmt)
{
    bool metaChanged = (voiceCount != activeVoices)
        || (badgeText != sectionText)
        || (std::abs(whisper - whisperAmt) > 1.0e-3f);
    if (!metaChanged)
    {
        for (int i = 0; i < 5; ++i)
        {
            if (std::abs(currentFormants.freqHz[i] - fp.freqHz[i]) > 0.5f
                || std::abs(currentFormants.gainDb[i] - fp.gainDb[i]) > 0.05f)
            {
                metaChanged = true;
                break;
            }
        }
    }
    const bool silent = activeVoices == 0
        && nt::isAudioSilent(waveL.data(), static_cast<int>(waveL.size()))
        && nt::isAudioSilent(waveR.data(), static_cast<int>(waveR.size()));
    currentFormants = fp;
    scopeL = waveL;
    scopeR = waveR;
    voiceCount = activeVoices;
    badgeText = sectionText;
    whisper = whisperAmt;
    if (!metaChanged && silent && wasSilent)
        return;
    wasSilent = silent;
    repaint();
}

void FormantSpectrumDisplay::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);

    // Recessed obsidian screen
    juce::ColourGradient bg(juce::Colour(0xFF0E1119), r.getX(), r.getY(),
                            juce::Colour(0xFF080A0F), r.getX(), r.getBottom(), false);
    g.setGradientFill(bg);
    g.fillRoundedRectangle(r, 6.0f);

    const float padL = 12.0f;
    const float padR = 12.0f;
    const float padT = 22.0f;
    const float padB = 18.0f;
    const auto plot = juce::Rectangle<float>(r.getX() + padL, r.getY() + padT,
                                             r.getWidth() - padL - padR,
                                             r.getHeight() - padT - padB);

    constexpr float kMinHz = 120.0f;
    constexpr float kMaxHz = 5600.0f;
    const float logMin = std::log(kMinHz);
    const float logMax = std::log(kMaxHz);

    auto hzToX = [&](float hz) -> float {
        const float u = (std::log(std::clamp(hz, kMinHz, kMaxHz)) - logMin) / (logMax - logMin);
        return plot.getX() + u * plot.getWidth();
    };

    auto dbToY = [&](float db) -> float {
        // Range: -36 dB .. +8 dB
        const float u = std::clamp((db + 36.0f) / 44.0f, 0.0f, 1.0f);
        return plot.getBottom() - u * plot.getHeight();
    };

    // Subtle "Singer's Formant" golden highlight band (2.55 - 3.35 kHz)
    const float sfX0 = hzToX(2550.0f);
    const float sfX1 = hzToX(3350.0f);
    g.setColour(Palette::gold.withAlpha(0.06f));
    g.fillRect(sfX0, plot.getY(), sfX1 - sfX0, plot.getHeight());

    // Logarithmic frequency gridlines
    static constexpr std::array<std::pair<float, const char*>, 6> kGridHz {{
        { 200.0f, "200" }, { 400.0f, "400" }, { 800.0f, "800" },
        { 1500.0f, "1.5k" }, { 3000.0f, "3k" }, { 5000.0f, "5k" }
    }};
    g.setFont(juce::FontOptions(9.0f, juce::Font::plain));
    for (const auto& [hz, lbl] : kGridHz)
    {
        const float gx = hzToX(hz);
        g.setColour(Palette::borderSubtle.withAlpha(0.35f));
        g.drawVerticalLine(static_cast<int>(gx), plot.getY(), plot.getBottom());
        g.setColour(Palette::textDim);
        g.drawText(lbl, static_cast<int>(gx - 16.0f), static_cast<int>(plot.getBottom() + 2.0f),
                   32, 13, juce::Justification::centred);
    }

    // Horizontal dB reference lines
    for (float db : { -24.0f, -12.0f, 0.0f })
    {
        const float gy = dbToY(db);
        g.setColour(Palette::borderSubtle.withAlpha(0.28f));
        g.drawHorizontalLine(static_cast<int>(gy), plot.getX(), plot.getRight());
    }

    // 1. Live Stereo Audio Waveform Ribbon (subtle glowing golden/crimson echo behind formants)
    {
        const float waveMidY = plot.getBottom() - plot.getHeight() * 0.24f;
        const float waveAmp = plot.getHeight() * 0.30f;
        juce::Path wavePath;
        for (int i = 0; i < ChoirSynth::kScopeSize; ++i)
        {
            const float x = plot.getX() + (static_cast<float>(i) / static_cast<float>(ChoirSynth::kScopeSize - 1)) * plot.getWidth();
            const float s = 0.5f * (scopeL[static_cast<size_t>(i)] + scopeR[static_cast<size_t>(i)]);
            const float y = std::clamp(waveMidY - s * waveAmp, plot.getY() + 2.0f, plot.getBottom() - 2.0f);
            if (i == 0) wavePath.startNewSubPath(x, y);
            else wavePath.lineTo(x, y);
        }
        const juce::Colour waveCol = Palette::amber.interpolatedWith(Palette::crimson, whisper * 0.7f);
        g.setColour(waveCol.withAlpha(0.42f));
        g.strokePath(wavePath, juce::PathStrokeType(1.3f));
    }

    // 2. Live 5-Formant Vocal Tract Transfer Curve
    juce::Path curvePath;
    juce::Path fillPath;
    constexpr int kSteps = 160;
    for (int i = 0; i <= kSteps; ++i)
    {
        const float u = static_cast<float>(i) / static_cast<float>(kSteps);
        const float hz = std::exp(logMin + u * (logMax - logMin));
        const float db = VowelDatabase::evaluateResponseDb(currentFormants, hz);
        const float x = plot.getX() + u * plot.getWidth();
        const float y = dbToY(db);

        if (i == 0)
        {
            curvePath.startNewSubPath(x, y);
            fillPath.startNewSubPath(x, plot.getBottom());
            fillPath.lineTo(x, y);
        }
        else
        {
            curvePath.lineTo(x, y);
            fillPath.lineTo(x, y);
        }
    }
    fillPath.lineTo(plot.getRight(), plot.getBottom());
    fillPath.closeSubPath();

    const juce::Colour curveCol = Palette::gold.interpolatedWith(Palette::crimson, whisper * 0.55f);
    juce::ColourGradient fillGrad(curveCol.withAlpha(0.32f), plot.getX(), plot.getY(),
                                  curveCol.withAlpha(0.02f), plot.getX(), plot.getBottom(), false);
    g.setGradientFill(fillGrad);
    g.fillPath(fillPath);

    g.setColour(curveCol.brighter(0.25f));
    g.strokePath(curvePath, juce::PathStrokeType(2.0f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // 3. Labeled Formant Peak Pins (F1..F5) with anti-overlap spacing
    float lastLabelX = -100.0f;
    for (size_t f = 0; f < 5; ++f)
    {
        const float fc = currentFormants.freqHz[f];
        const float fx = hzToX(fc);
        const float db = VowelDatabase::evaluateResponseDb(currentFormants, fc);
        const float fy = dbToY(db);

        g.setColour(f >= 2 && f <= 3 ? Palette::amber : Palette::goldBright);
        g.fillEllipse(fx - 2.6f, fy - 2.6f, 5.2f, 5.2f);

        // Place concise F1..F5 tag cleanly without colliding with previous tag
        float lx = fx - 11.0f;
        if (lx < lastLabelX + 22.0f)
            lx = lastLabelX + 22.0f;
        lx = std::clamp(lx, plot.getX(), plot.getRight() - 22.0f);
        lastLabelX = lx;

        const float ly = std::max(plot.getY() - 1.0f, fy - 15.0f);
        g.setColour(Palette::ivory.withAlpha(0.85f));
        g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
        g.drawText("F" + juce::String(static_cast<int>(f + 1)),
                   static_cast<int>(lx), static_cast<int>(ly), 22, 12, juce::Justification::centred);
    }

    // Top telemetry overlay strip inside display
    g.setColour(Palette::gold.withAlpha(0.85f));
    g.setFont(juce::FontOptions(9.5f, juce::Font::bold));
    g.drawText("5-FORMANT VOCAL TRACT RESPONSE", static_cast<int>(r.getX() + 10), static_cast<int>(r.getY() + 4),
               215, 14, juce::Justification::centredLeft);

    const juce::String statusStr = badgeText + "  |  " + juce::String(voiceCount)
                                   + (voiceCount == 1 ? " VOICE" : " VOICES");
    g.setColour(voiceCount > 0 ? Palette::goldBright : Palette::textMuted);
    g.drawText(statusStr, static_cast<int>(r.getRight() - 230), static_cast<int>(r.getY() + 4),
               220, 14, juce::Justification::centredRight);

    // Outer frame
    g.setColour(Palette::borderGold.withAlpha(0.65f));
    g.drawRoundedRectangle(r, 6.0f, 1.1f);
}

// ============================================================================
// EnvelopePreview
// ============================================================================
void EnvelopePreview::updateAdsr(float a, float d, float s, float r, bool legatoOn)
{
    if (initialized && std::abs(atk - a) < 1.0e-4f && std::abs(dec - d) < 1.0e-4f
        && std::abs(sus - s) < 1.0e-4f && std::abs(rel - r) < 1.0e-4f && legato == legatoOn)
        return;
    initialized = true;
    atk = a;
    dec = d;
    sus = s;
    rel = r;
    legato = legatoOn;
    repaint();
}

void EnvelopePreview::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(Palette::bgWell);
    g.fillRoundedRectangle(r, 5.0f);

    const auto inner = r.reduced(8.0f, 7.0f);
    const float w = inner.getWidth();
    const float h = inner.getHeight();

    // Normalized visual widths
    const float aW = std::clamp(std::sqrt(atk / 3.5f), 0.06f, 0.34f) * w;
    const float dW = std::clamp(std::sqrt(dec / 3.5f), 0.08f, 0.28f) * w;
    const float rW = std::clamp(std::sqrt(rel / 5.0f), 0.10f, 0.32f) * w;
    const float sW = std::max(10.0f, w - aW - dW - rW);

    const float x0 = inner.getX();
    const float x1 = x0 + aW;
    const float x2 = x1 + dW;
    const float x3 = x2 + sW;
    const float x4 = inner.getRight();

    const float yBot = inner.getBottom();
    const float yTop = inner.getY();
    const float ySus = yBot - std::clamp(sus, 0.0f, 1.0f) * h;

    juce::Path p;
    p.startNewSubPath(x0, yBot);
    p.lineTo(x1, yTop);
    p.quadraticTo(x1 + dW * 0.35f, ySus, x2, ySus);
    p.lineTo(x3, ySus);
    p.quadraticTo(x3 + rW * 0.35f, yBot, x4, yBot);

    juce::Path fill = p;
    fill.closeSubPath();

    const juce::Colour col = legato ? Palette::amber : Palette::gold;
    juce::ColourGradient grad(col.withAlpha(0.28f), inner.getX(), yTop,
                              col.withAlpha(0.02f), inner.getX(), yBot, false);
    g.setGradientFill(grad);
    g.fillPath(fill);

    g.setColour(col);
    g.strokePath(p, juce::PathStrokeType(1.8f, juce::PathStrokeType::curved, juce::PathStrokeType::rounded));

    // Mode tag
    g.setColour(Palette::textDim);
    g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
    g.drawText(legato ? "MONO LEGATO GLIDE" : "12-VOICE POLY ADSR",
               static_cast<int>(inner.getX()), static_cast<int>(inner.getY() - 2),
               static_cast<int>(inner.getWidth()), 12, juce::Justification::centredRight);

    g.setColour(Palette::borderSubtle);
    g.drawRoundedRectangle(r, 5.0f, 1.0f);
}

// ============================================================================
// DynamicsLevelMeter
// ============================================================================
void DynamicsLevelMeter::updateLevels(float dynamicsVal, float peakL, float peakR)
{
    const float nextDyn = std::clamp(dynamicsVal, 0.0f, 1.0f);
    const float nextL = peakL < 1.0e-4f ? 0.0f : std::clamp(peakL, 0.0f, 1.0f);
    const float nextR = peakR < 1.0e-4f ? 0.0f : std::clamp(peakR, 0.0f, 1.0f);
    if (!nt::levelChanged(dyn, nextDyn) && !nt::levelChanged(lvlL, nextL) && !nt::levelChanged(lvlR, nextR))
        return;
    dyn = nextDyn;
    lvlL = nextL;
    lvlR = nextR;
    repaint();
}

void DynamicsLevelMeter::paint(juce::Graphics& g)
{
    const auto r = getLocalBounds().toFloat().reduced(0.5f);
    g.setColour(Palette::bgWell);
    g.fillRoundedRectangle(r, 4.0f);
    g.setColour(Palette::borderSubtle);
    g.drawRoundedRectangle(r, 4.0f, 1.0f);

    const float padX = 7.0f;
    const float barX = r.getX() + 34.0f;
    const float barW = r.getWidth() - 41.0f;

    auto drawBar = [&](const char* lbl, float y, float h, float val, juce::Colour col) {
        g.setColour(Palette::textMuted);
        g.setFont(juce::FontOptions(8.5f, juce::Font::bold));
        g.drawText(lbl, static_cast<int>(r.getX() + padX), static_cast<int>(y - 1.0f), 26, static_cast<int>(h + 2.0f),
                   juce::Justification::centredLeft);

        g.setColour(juce::Colour(0xFF1D222E));
        g.fillRoundedRectangle(barX, y, barW, h, 2.0f);
        const float fillW = std::max(0.0f, barW * std::clamp(val, 0.0f, 1.0f));
        if (fillW > 0.5f)
        {
            g.setColour(col);
            g.fillRoundedRectangle(barX, y, fillW, h, 2.0f);
        }
    };

    const float cy = r.getY() + 4.5f;
    drawBar("DYN", cy, 5.5f, dyn, Palette::amber);
    drawBar("L",   cy + 8.0f, 4.5f, std::sqrt(lvlL), lvlL > 0.90f ? Palette::crimson : Palette::gold);
    drawBar("R",   cy + 14.5f, 4.5f, std::sqrt(lvlR), lvlR > 0.90f ? Palette::crimson : Palette::gold);
}

} // namespace choirx

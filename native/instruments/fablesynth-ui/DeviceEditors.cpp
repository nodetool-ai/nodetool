// Derived from georgi/fablesynth (https://github.com/georgi/fablesynth). See
// DeviceEditors.h for the source files and the removed features.
// FableSynth is published under PolyForm Noncommercial 1.0.0. Its author, who
// also maintains NodeTool, contributes this code to NodeTool under NodeTool's
// licence (AGPL-3.0).
#include "DeviceEditors.h"

namespace fui {

namespace {
constexpr int kTitle = 30, kPad = 12, kGap = 10;
constexpr int kCaption = 12;

void collect(juce::Component& c, std::vector<BoundControl*>& out) {
    if (auto* bound = dynamic_cast<BoundControl*>(&c)) out.push_back(bound);
    for (auto* child : c.getChildren()) collect(*child, out);
}
} // namespace

// ======================= DevicePanel =======================
DevicePanel::DevicePanel(juce::String title, juce::Colour accent, ParameterSource source, juce::String hint)
    : title_(std::move(title)), hint_(std::move(hint)), accent_(accent), source_(std::move(source)) {}

template <typename T>
T& DevicePanel::add(std::unique_ptr<T> control, const juce::String& caption, int width, int height) {
    auto& ref = *control;
    addAndMakeVisible(ref);
    cells_.push_back({&ref, caption, width, height, row_});
    owned_.push_back(std::move(control));
    return ref;
}

Knob& DevicePanel::knob(const juce::String& id, Knob::Size size) {
    const int px = Knob::svgPx(size);
    return add(std::make_unique<Knob>(source_, id, size, accent_), {}, px + 8, px + 14);
}
Stepper& DevicePanel::stepper(const juce::String& id) {
    const auto* info = source_.info(id);
    return add(std::make_unique<Stepper>(source_, id, accent_),
               info ? juce::String(info->label).toUpperCase() : id, 112, 22);
}
PowerButton& DevicePanel::toggle(const juce::String& id) {
    const auto* info = source_.info(id);
    return add(std::make_unique<PowerButton>(source_, id, accent_),
               info ? juce::String(info->label).toUpperCase() : id, 56, 22);
}
void DevicePanel::newRow() { ++row_; }

void DevicePanel::resized() {
    int y = kTitle + 4;
    for (int row = 0; row <= row_; ++row) {
        int total = 0, height = 0, count = 0;
        for (const auto& c : cells_) {
            if (c.row != row) continue;
            total += c.width; ++count;
            height = juce::jmax(height, c.height + (c.caption.isEmpty() ? 0 : kCaption));
        }
        if (count == 0) continue;
        const int gap = count > 1 ? juce::jmax(4, (getWidth() - 2 * kPad - total) / (count - 1)) : 0;
        int x = count > 1 ? kPad : (getWidth() - total) / 2;
        for (const auto& c : cells_) {
            if (c.row != row) continue;
            const int top = y + (c.caption.isEmpty() ? 0 : kCaption);
            c.control->setBounds(x, top, c.width, c.height);
            x += c.width + gap;
        }
        y += height + 8;
    }
}

void DevicePanel::paint(juce::Graphics& g) {
    drawPanel(g, getLocalBounds().toFloat().reduced(1.0f));
    g.setFont(dispFont(11.0f));
    g.setColour(accent_);
    drawSpaced(g, title_.toUpperCase(), {kPad, 6, getWidth() - 2 * kPad, 20}, 2.0f);
    if (hint_.isNotEmpty()) {
        g.setFont(monoFont(7.5f));
        g.setColour(col::textHint);
        drawSpaced(g, hint_.toUpperCase(), {kPad, 6, getWidth() - 2 * kPad, 20}, 1.0f, juce::Justification::centredRight);
    }
    g.setFont(monoFont(7.5f));
    g.setColour(col::textDim);
    for (const auto& c : cells_) {
        if (c.caption.isEmpty()) continue;
        const auto b = c.control->getBounds();
        drawSpaced(g, c.caption, {b.getX(), b.getY() - kCaption, b.getWidth(), kCaption - 2}, 1.0f,
                   juce::Justification::centred);
    }
}

// ======================= DeviceEditor =======================
DeviceEditor::DeviceEditor(juce::String name, juce::String model, juce::Colour accent, int width, int height)
    : accent_(accent), name_(std::move(name)), model_(std::move(model)) {
    setLookAndFeel(&lnf_);
    setSize(width, height);
}
DeviceEditor::~DeviceEditor() { setLookAndFeel(nullptr); }

DevicePanel& DeviceEditor::panel(juce::String title, juce::Colour accent, ParameterSource source,
                                 juce::Rectangle<int> bounds, juce::String hint) {
    auto p = std::make_unique<DevicePanel>(std::move(title), accent, std::move(source), std::move(hint));
    p->setBounds(bounds);
    addAndMakeVisible(*p);
    panels_.push_back(std::move(p));
    return *panels_.back();
}

std::vector<BoundControl*> DeviceEditor::controls() {
    std::vector<BoundControl*> out;
    collect(*this, out);
    return out;
}

void DeviceEditor::paint(juce::Graphics& g) {
    g.fillAll(col::bg);
    const auto width = static_cast<float>(getWidth());
    g.setGradientFill(juce::ColourGradient(juce::Colour(0xff11141d), width * 0.5f, -120.0f,
                                           col::bg, width * 0.5f, static_cast<float>(getHeight()) * 0.6f, true));
    g.fillRect(getLocalBounds());
    drawPanel(g, juce::Rectangle<float>(kGap, kGap, width - 2 * kGap, kHeader - kGap));
    g.setFont(dispFont(18.0f));
    g.setColour(col::text);
    drawSpaced(g, "FABLE", {kGap + 16, kGap, 80, kHeader - kGap}, 2.0f);
    g.setColour(accent_);
    drawSpaced(g, name_, {kGap + 96, kGap, 120, kHeader - kGap}, 2.0f);
    g.setFont(monoFont(9.0f));
    g.setColour(col::textDim);
    drawSpaced(g, model_, {kGap + 220, kGap, 300, kHeader - kGap}, 1.4f);
}

// ======================= BL-1 =======================
// Rack layout after BassRack: OSC | SUB | FILTER | ENV, then ACCENT·SLIDE | OUT.
BassEditor::BassEditor(ParameterSource s) : DeviceEditor("SYNTH", "BL-1  MONO - LAST NOTE", col::acBass, 1180, 470) {
    const auto green = col::acBass;
    const int top = kHeader + kGap, h1 = 230, top2 = top + h1 + kGap, h2 = 160;
    auto& osc = panel("Osc", green, s, {kGap, top, 340, h1});
    osc.stepper("waveform"); osc.stepper("semitones"); osc.toggle("hardSync");
    osc.newRow();
    osc.knob("fine", Knob::Sm); osc.knob("pulseWidth", Knob::Sm); osc.knob("syncSemitones", Knob::Sm);
    osc.knob("analogDrift", Knob::Sm); osc.knob("oscLevel", Knob::Md);
    auto& sub = panel("Sub", col::acN, s, {kGap + 350, top, 160, h1});
    sub.stepper("subShape"); sub.newRow(); sub.stepper("subOctave"); sub.newRow(); sub.knob("subLevel");
    auto& flt = panel("Filter", col::acF, s, {kGap + 520, top, 300, h1}, "ladder 24 dB");
    flt.knob("cutoffHz", Knob::Lg); flt.knob("resonance"); flt.newRow();
    flt.knob("drive", Knob::Sm); flt.knob("filterEnvAmount", Knob::Sm); flt.knob("keyTrack", Knob::Sm);
    auto& env = panel("Env", col::acN, s, {kGap + 830, top, 330, h1}, "filter adsr - amp adsr");
    env.knob("filterAttackMs", Knob::Sm); env.knob("filterDecayMs", Knob::Sm);
    env.knob("filterSustain", Knob::Sm); env.knob("filterReleaseMs", Knob::Sm); env.newRow();
    env.knob("attackMs", Knob::Sm); env.knob("decayMs", Knob::Sm);
    env.knob("sustain", Knob::Sm); env.knob("releaseMs", Knob::Sm);
    auto& acc = panel("Accent - Slide", green, s, {kGap, top2, 760, h2}, "legato = slide");
    acc.knob("accentAmount", Knob::Lg); acc.stepper("accentVelocity"); acc.knob("slideMs"); acc.toggle("retrigger");
    auto& out = panel("Output", col::acN, s, {kGap + 770, top2, 390, h2});
    out.knob("saturation"); out.knob("gainDb");
}

// ======================= WT-1 =======================
// Device body after WtDeviceBody: OSC A | OSC B | SUB · NOISE, then
// FILTER | ENV 1 | ENV 2, then LFO | VOICE.
WavetableEditor::WavetableEditor(ParameterSource s) : DeviceEditor("SYNTH", "WT-1  WAVETABLE", col::acA, 1180, 690) {
    const int top = kHeader + kGap, h = 196;
    const auto oscPanel = [&](const juce::String& p, const juce::String& title, juce::Colour ac, int x) {
        auto& osc = panel(title, ac, s, {x, top, 440, h});
        osc.toggle(p + "On"); osc.stepper(p + "Table"); osc.stepper(p + "Octave"); osc.stepper(p + "Unison");
        osc.newRow();
        osc.knob(p + "Position", Knob::Sm); osc.knob(p + "Semitones", Knob::Xs); osc.knob(p + "Fine", Knob::Xs);
        osc.knob(p + "Detune", Knob::Xs); osc.knob(p + "Spread", Knob::Xs); osc.knob(p + "Blend", Knob::Xs);
        osc.knob(p + "Pan", Knob::Xs); osc.knob(p + "Level", Knob::Sm);
    };
    oscPanel("oscA", "Osc A", col::acA, kGap);
    oscPanel("oscB", "Osc B", col::acB, kGap + 450);
    auto& sub = panel("Sub - Noise", col::acN, s, {kGap + 900, top, 260, h});
    sub.toggle("subOn"); sub.stepper("subShape"); sub.newRow();
    sub.stepper("subOctave"); sub.knob("subLevel", Knob::Xs); sub.newRow();
    sub.toggle("noiseOn"); sub.stepper("noiseType"); sub.knob("noiseLevel", Knob::Xs);
    const int top2 = top + h + kGap;
    auto& flt = panel("Filter", col::acF, s, {kGap, top2, 440, h});
    flt.toggle("filterOn"); flt.stepper("filterType"); flt.newRow();
    flt.knob("cutoffHz", Knob::Md); flt.knob("resonance", Knob::Sm); flt.knob("drive", Knob::Sm);
    flt.knob("filterEnvAmount", Knob::Sm); flt.knob("keyTrack", Knob::Sm);
    const auto envPanel = [&](const juce::String& p, const juce::String& title, int x) {
        auto& env = panel(title, col::acN, s, {x, top2, 350, h});
        env.knob(p + "AttackMs", Knob::Sm); env.knob(p + "DecayMs", Knob::Sm);
        env.knob(p + "Sustain", Knob::Sm); env.knob(p + "ReleaseMs", Knob::Sm);
    };
    envPanel("amp", "Env 1 - Amp", kGap + 450);
    envPanel("mod", "Env 2 - Mod", kGap + 810);
    const int top3 = top2 + h + kGap;
    auto& lfo = panel("LFO", col::acA, s, {kGap, top3, 640, h}, "fixed routes");
    lfo.stepper("lfoShape"); lfo.toggle("lfoTempoSync"); lfo.stepper("lfoSyncDiv"); lfo.toggle("lfoRetrig");
    lfo.newRow();
    lfo.knob("lfoRateHz", Knob::Sm); lfo.knob("lfoRiseSec", Knob::Sm); lfo.knob("lfoPhase", Knob::Sm);
    lfo.knob("lfoToPitch", Knob::Sm); lfo.knob("lfoToPos", Knob::Sm); lfo.knob("lfoToCutoff", Knob::Sm);
    auto& voice = panel("Voice - Master", col::acN, s, {kGap + 650, top3, 510, h});
    voice.toggle("mono"); voice.toggle("legato"); voice.stepper("pitchBendRange"); voice.newRow();
    voice.knob("glideMs", Knob::Sm); voice.knob("velToAmp", Knob::Sm); voice.knob("velToCutoff", Knob::Sm);
    voice.knob("modWheel", Knob::Sm); voice.knob("masterVolume", Knob::Md);
}

// ======================= DR-1 =======================
DrumEditor::DrumEditor(ParameterSource s, std::function<juce::String(int)> padName)
    : DeviceEditor("DRUM", "DR-1  SAMPLE KIT", col::acA, 1000, 430), source_(s), padName_(std::move(padName)) {
    auto& kit = panel("Kit", col::acN, s, {kGap, kHeader + kGap, 220, 160});
    kit.stepper("kit"); kit.newRow(); kit.knob("gainDb");
    for (int i = 0; i < 16; ++i) {
        auto pad = std::make_unique<juce::TextButton>(padName_ ? padName_(i) : "PAD " + juce::String(i + 1));
        pad->setClickingTogglesState(false);
        pad->setColour(juce::TextButton::buttonOnColourId, col::acA.withAlpha(0.25f));
        pad->setColour(juce::TextButton::textColourOnId, col::acA);
        pad->setColour(juce::TextButton::textColourOffId, col::textDim);
        pad->onClick = [this, i] { selectPad(i); };
        addAndMakeVisible(*pad);
        pads_.push_back(std::move(pad));
    }
    buildStrip();
    resized();
}
DrumEditor::~DrumEditor() { strip_.reset(); }

void DrumEditor::selectPad(int pad) {
    if (pad < 0 || pad >= static_cast<int>(pads_.size()) || pad == pad_) return;
    pad_ = pad;
    buildStrip();
    resized();
}

void DrumEditor::buildStrip() {
    if (strip_) removeChildComponent(strip_.get());
    const auto name = padName_ ? padName_(pad_) : "PAD " + juce::String(pad_ + 1);
    strip_ = std::make_unique<DevicePanel>("Pad - " + name, col::acA, source_, "sample one-shot");
    const auto p = "pad" + juce::String(pad_) + ".";
    strip_->knob(p + "level"); strip_->knob(p + "pan", Knob::Sm); strip_->knob(p + "tune", Knob::Sm);
    strip_->stepper(p + "chokeGroup"); strip_->newRow();
    strip_->knob(p + "attackMs", Knob::Sm); strip_->knob(p + "holdMs", Knob::Sm);
    strip_->knob(p + "decayMs", Knob::Sm); strip_->knob(p + "curve", Knob::Sm);
    strip_->knob(p + "velocityToLevel", Knob::Sm);
    addAndMakeVisible(*strip_);
    for (std::size_t i = 0; i < pads_.size(); ++i) pads_[i]->setToggleState(static_cast<int>(i) == pad_, juce::dontSendNotification);
}

void DrumEditor::resized() {
    const int gridX = kGap + 230, gridY = kHeader + kGap, cell = 84;
    for (std::size_t i = 0; i < pads_.size(); ++i) {
        // DR-1 PadGrid: pad 1 at the bottom left.
        const int col = static_cast<int>(i) % 4, row = 3 - static_cast<int>(i) / 4;
        pads_[i]->setBounds(gridX + col * (cell + 4), gridY + row * (cell + 4), cell, cell);
    }
    if (strip_) strip_->setBounds(gridX + 4 * (cell + 4) + kGap, gridY, getWidth() - (gridX + 4 * (cell + 4) + 2 * kGap), 4 * (cell + 4) - 4);
}

std::unique_ptr<DeviceEditor> createDeviceEditor(const juce::String& type, ParameterSource source,
                                                 std::function<juce::String(int)> padName) {
    if (type == "bass") return std::make_unique<BassEditor>(std::move(source));
    if (type == "wavetable") return std::make_unique<WavetableEditor>(std::move(source));
    if (type == "drum") return std::make_unique<DrumEditor>(std::move(source), std::move(padName));
    return nullptr;
}

} // namespace fui

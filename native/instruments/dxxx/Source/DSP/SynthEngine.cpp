#include "SynthEngine.h"
#include <algorithm>
#include <cmath>
#include <limits>

namespace dxxx {

SynthEngine::SynthEngine() {
    DX7Tables::initialize();
    auto bank = PatchLibrary::createFactoryBank();
    if (!bank.empty()) {
        patch_ = bank[0]; // Default hero patch: E.PIANO 1 (ROM1A #11)
        smStereoSpread_ = std::clamp(patch_.stereoSpread, 0.0f, 1.0f);
    }
    for (auto& s : scopeBuf_) s.store(0.0f, std::memory_order_relaxed);
}

void SynthEngine::computePanGains(int midiNote, float spread, float& outPanL, float& outPanR) const noexcept {
    const float keyPan = std::clamp((static_cast<float>(midiNote) - 60.0f) / 36.0f, -1.0f, 1.0f) * spread * 0.55f;
    const float angle = (keyPan + 1.0f) * 0.78539816f;
    outPanL = std::cos(angle);
    outPanR = std::sin(angle);
}

void SynthEngine::prepare(double sampleRate, int /*maxBlockSize*/) {
    sampleRate_ = std::max(8000.0, sampleRate);
    DX7Tables::initialize();

    ctrlSmoothAlpha_   = static_cast<float>(1.0 - std::exp(-1.0 / (0.005 * sampleRate_)));
    spreadSmoothAlpha_ = static_cast<float>(1.0 - std::exp(-1.0 / (0.010 * sampleRate_)));

    globalLfo_.prepare(sampleRate_);
    fx_.prepare(sampleRate_);

    for (auto& v : voices_) {
        v.fm.prepare(sampleRate_);
        v.active = false;
        v.heldByKey = false;
        v.sustainedByPedal = false;
        v.midiNote = -1;
    }
    for (auto& s : stealPool_) {
        s.fm.prepare(sampleRate_);
        s.active = false;
        s.midiNote = -1;
    }
    stealWriteIdx_ = 0;

    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);
    reset();
}

void SynthEngine::reset() {
    for (auto& v : voices_) {
        v.fm.reset();
        v.active = false;
        v.heldByKey = false;
        v.sustainedByPedal = false;
        v.midiNote = -1;
    }
    for (auto& s : stealPool_) {
        s.fm.reset();
        s.active = false;
        s.midiNote = -1;
    }
    stealWriteIdx_ = 0;
    voiceAgeTick_ = 0;
    globalLfo_.reset();
    fx_.reset();
    sustainPedal_ = false;
    targetPitchBendSemi_ = 0.0f;
    smPitchBendSemi_ = 0.0f;
    targetModWheel_ = 0.0f;
    smModWheel_ = 0.0f;
    smStereoSpread_ = std::clamp(patch_.stereoSpread, 0.0f, 1.0f);
    activeVoices_.store(0, std::memory_order_relaxed);
    peakL_.store(0.0f, std::memory_order_relaxed);
    peakR_.store(0.0f, std::memory_order_relaxed);
    for (auto& s : scopeBuf_) s.store(0.0f, std::memory_order_relaxed);
    scopeWritePos_.store(0, std::memory_order_relaxed);
}

void SynthEngine::setPatch(const DXXXPatch& patch) {
    patch_ = patch;
    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);
}

int SynthEngine::allocateVoice(int midiNote) {
    for (int i = 0; i < kMaxVoices; ++i) {
        if (voices_[i].active && voices_[i].midiNote == midiNote) return i;
    }
    for (int i = 0; i < kMaxVoices; ++i) {
        if (!voices_[i].active) return i;
    }
    int bestIdx = 0;
    float lowestScore = std::numeric_limits<float>::max();
    for (int i = 0; i < kMaxVoices; ++i) {
        float score = voices_[i].fm.getCurrentEnvelopeEnergy() + (voices_[i].heldByKey ? 10.0f : 0.0f);
        if (score < lowestScore) {
            lowestScore = score;
            bestIdx = i;
        }
    }
    return bestIdx;
}

void SynthEngine::noteOn(int midiNote, int velocity) {
    if (velocity <= 0) {
        noteOff(midiNote);
        return;
    }
    midiNote = std::clamp(midiNote, 0, 127);
    velocity = std::clamp(velocity, 1, 127);

    int idx = allocateVoice(midiNote);
    auto& v = voices_[idx];

    // If stealing or retriggering an active voice, hand off the sounding voice to the
    // dedicated parallel fade-out pool for a smooth 4 ms cosine crossfade (zero click!).
    if (v.active && v.fm.isActive()) {
        auto& stealSlot = stealPool_[stealWriteIdx_ & (kStealPoolSize - 1u)];
        stealWriteIdx_ = (stealWriteIdx_ + 1u) & (kStealPoolSize - 1u);
        stealSlot = v;
        stealSlot.heldByKey = false;
        stealSlot.sustainedByPedal = false;
        stealSlot.active = true;
        stealSlot.fm.startStealFade(4.0);
    }

    v.midiNote = midiNote;
    v.heldByKey = true;
    v.sustainedByPedal = false;
    v.ageCounter = ++voiceAgeTick_;
    v.active = true;
    computePanGains(midiNote, smStereoSpread_, v.panL, v.panR);

    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);
    globalLfo_.triggerKeySync();
    v.fm.noteOn(midiNote, velocity, patch_);
}

void SynthEngine::noteOff(int midiNote) {
    for (auto& v : voices_) {
        if (v.active && v.midiNote == midiNote && v.heldByKey) {
            v.heldByKey = false;
            if (sustainPedal_) {
                v.sustainedByPedal = true;
            } else {
                v.fm.noteOff();
            }
        }
    }
}

void SynthEngine::setSustainPedal(bool down) {
    if (sustainPedal_ == down) return;
    sustainPedal_ = down;
    if (!sustainPedal_) {
        for (auto& v : voices_) {
            if (v.active && v.sustainedByPedal && !v.heldByKey) {
                v.sustainedByPedal = false;
                v.fm.noteOff();
            }
        }
    }
}

void SynthEngine::setPitchBend(float normalizedMinus1To1) {
    targetPitchBendSemi_ = std::clamp(normalizedMinus1To1, -1.0f, 1.0f) * 2.0f;
}

void SynthEngine::setModWheel(float normalized0To1) {
    targetModWheel_ = std::clamp(normalized0To1, 0.0f, 1.0f);
}

void SynthEngine::allNotesOff() {
    // Smooth 8 ms click-free cosine fade-out on all sounding voices
    for (auto& v : voices_) {
        if (v.active) {
            v.fm.forceQuickRelease();
        }
        v.heldByKey = false;
        v.sustainedByPedal = false;
    }
    sustainPedal_ = false;
}

void SynthEngine::processBlock(float* outL, float* outR, int numSamples) {
    if (numSamples <= 0 || outL == nullptr || outR == nullptr) return;

    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);

    float blockPeakL = 0.0f;
    float blockPeakR = 0.0f;
    int countActive = 0;
    int writePos = scopeWritePos_.load(std::memory_order_relaxed);
    const float targetSpread = std::clamp(patch_.stereoSpread, 0.0f, 1.0f);

    for (int s = 0; s < numSamples; ++s) {
        smPitchBendSemi_ += ctrlSmoothAlpha_ * (targetPitchBendSemi_ - smPitchBendSemi_);
        smModWheel_      += ctrlSmoothAlpha_ * (targetModWheel_ - smModWheel_);

        const float prevSpread = smStereoSpread_;
        smStereoSpread_ += spreadSmoothAlpha_ * (targetSpread - smStereoSpread_);
        const bool spreadMoved = (std::abs(smStereoSpread_ - prevSpread) > 1.0e-5f);

        float lfoVal = globalLfo_.process();
        float sumL = 0.0f;
        float sumR = 0.0f;
        int curActive = 0;

        for (int i = 0; i < kMaxVoices; ++i) {
            auto& v = voices_[i];
            if (!v.active) continue;

            float fmSample = v.fm.processSample(patch_, lfoVal, smPitchBendSemi_, smModWheel_);
            if (!v.fm.isActive()) {
                v.active = false;
                v.heldByKey = false;
                v.sustainedByPedal = false;
                v.midiNote = -1;
            } else {
                if (spreadMoved) {
                    computePanGains(v.midiNote, smStereoSpread_, v.panL, v.panR);
                }
                sumL += fmSample * v.panL;
                sumR += fmSample * v.panR;
                ++curActive;
            }
        }

        for (int i = 0; i < kStealPoolSize; ++i) {
            auto& st = stealPool_[i];
            if (!st.active) continue;

            float fmSample = st.fm.processSample(patch_, lfoVal, smPitchBendSemi_, smModWheel_);
            if (!st.fm.isActive()) {
                st.active = false;
                st.midiNote = -1;
            } else {
                sumL += fmSample * st.panL;
                sumR += fmSample * st.panR;
            }
        }

        fx_.processStereoSample(patch_.fx, sumL, sumR);

        outL[s] = sumL;
        outR[s] = sumR;

        blockPeakL = std::max(blockPeakL, std::abs(sumL));
        blockPeakR = std::max(blockPeakR, std::abs(sumR));
        countActive = curActive;

        scopeBuf_[static_cast<size_t>(writePos)].store(0.5f * (sumL + sumR), std::memory_order_relaxed);
        writePos = (writePos + 1) & (kScopeSize - 1);
    }

    scopeWritePos_.store(writePos, std::memory_order_relaxed);
    activeVoices_.store(countActive, std::memory_order_relaxed);

    // Exact SR- and block-size-invariant meter decay (~80 ms time constant)
    const float decay = static_cast<float>(std::exp(-static_cast<double>(numSamples) / (0.08 * sampleRate_)));
    float prevL = peakL_.load(std::memory_order_relaxed) * decay;
    float prevR = peakR_.load(std::memory_order_relaxed) * decay;
    peakL_.store(std::max(prevL, blockPeakL), std::memory_order_relaxed);
    peakR_.store(std::max(prevR, blockPeakR), std::memory_order_relaxed);
}

void SynthEngine::copyScopeBuffer(std::array<float, kScopeSize>& dest) const {
    int pos = scopeWritePos_.load(std::memory_order_relaxed);
    for (int i = 0; i < kScopeSize; ++i) {
        dest[static_cast<size_t>(i)] =
            scopeBuf_[static_cast<size_t>(static_cast<unsigned>(pos + i) & static_cast<unsigned>(kScopeSize - 1))].load(std::memory_order_relaxed);
    }
}

} // namespace dxxx

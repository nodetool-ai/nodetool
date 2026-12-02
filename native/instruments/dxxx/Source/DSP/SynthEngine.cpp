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
    }
}

void SynthEngine::prepare(double sampleRate, int /*maxBlockSize*/) {
    sampleRate_ = sampleRate;
    DX7Tables::initialize();
    globalLfo_.prepare(sampleRate);
    fx_.prepare(sampleRate);

    for (auto& v : voices_) {
        v.fm.prepare(sampleRate);
        v.active = false;
        v.heldByKey = false;
        v.sustainedByPedal = false;
        v.midiNote = -1;
    }

    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);
    scopeBuf_.fill(0.0f);
    scopeWritePos_.store(0, std::memory_order_relaxed);
}

void SynthEngine::reset() {
    for (auto& v : voices_) {
        v.fm.reset();
        v.active = false;
        v.heldByKey = false;
        v.sustainedByPedal = false;
        v.midiNote = -1;
    }
    fx_.reset();
    sustainPedal_ = false;
    pitchBendSemi_ = 0.0f;
    modWheel_ = 0.0f;
    activeVoices_.store(0, std::memory_order_relaxed);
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
    voices_[bestIdx].fm.forceQuickRelease();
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
    v.midiNote = midiNote;
    v.heldByKey = true;
    v.sustainedByPedal = false;
    v.ageCounter = ++voiceAgeTick_;
    v.active = true;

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
    pitchBendSemi_ = std::clamp(normalizedMinus1To1, -1.0f, 1.0f) * 2.0f;
}

void SynthEngine::setModWheel(float normalized0To1) {
    modWheel_ = std::clamp(normalized0To1, 0.0f, 1.0f);
}

void SynthEngine::allNotesOff() {
    // Smooth 8 ms click-free fade-out on all sounding voices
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
    globalLfo_.setParameters(patch_.lfoWave, patch_.lfoSpeed, patch_.lfoDelay,
                             patch_.lfoPmd, patch_.lfoAmd, patch_.lfoSync);

    float blockPeakL = 0.0f;
    float blockPeakR = 0.0f;
    int countActive = 0;
    int writePos = scopeWritePos_.load(std::memory_order_relaxed);
    const float spread = std::clamp(patch_.stereoSpread, 0.0f, 1.0f);

    for (int s = 0; s < numSamples; ++s) {
        float lfoVal = globalLfo_.process();
        float sumL = 0.0f;
        float sumR = 0.0f;
        int curActive = 0;

        for (int i = 0; i < kMaxVoices; ++i) {
            auto& v = voices_[i];
            if (!v.active) continue;

            float fmSample = v.fm.processSample(patch_, lfoVal, pitchBendSemi_, modWheel_);
            if (!v.fm.isActive()) {
                v.active = false;
                v.heldByKey = false;
                v.sustainedByPedal = false;
                v.midiNote = -1;
            } else {
                float keyPan = std::clamp((static_cast<float>(v.midiNote) - 60.0f) / 36.0f, -1.0f, 1.0f) * spread * 0.55f;
                float angle = (keyPan + 1.0f) * 0.78539816f;
                sumL += fmSample * std::cos(angle);
                sumR += fmSample * std::sin(angle);
                ++curActive;
            }
        }

        fx_.processStereoSample(patch_.fx, sumL, sumR);

        outL[s] = sumL;
        outR[s] = sumR;

        blockPeakL = std::max(blockPeakL, std::abs(sumL));
        blockPeakR = std::max(blockPeakR, std::abs(sumR));
        countActive = curActive;

        scopeBuf_[writePos] = 0.5f * (sumL + sumR);
        writePos = (writePos + 1) & (kScopeSize - 1);
    }

    scopeWritePos_.store(writePos, std::memory_order_relaxed);
    activeVoices_.store(countActive, std::memory_order_relaxed);

    float prevL = peakL_.load(std::memory_order_relaxed) * 0.86f;
    float prevR = peakR_.load(std::memory_order_relaxed) * 0.86f;
    peakL_.store(std::max(prevL, blockPeakL), std::memory_order_relaxed);
    peakR_.store(std::max(prevR, blockPeakR), std::memory_order_relaxed);
}

void SynthEngine::copyScopeBuffer(std::array<float, kScopeSize>& dest) const {
    int pos = scopeWritePos_.load(std::memory_order_relaxed);
    for (int i = 0; i < kScopeSize; ++i) {
        dest[i] = scopeBuf_[(pos + i) & (kScopeSize - 1)];
    }
}

} // namespace dxxx

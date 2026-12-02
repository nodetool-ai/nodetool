#pragma once
#include <juce_gui_basics/juce_gui_basics.h>

namespace strata::ui
{
    namespace Palette
    {
        inline const juce::Colour bgCanvas      { 0xFF0A0C10 };
        inline const juce::Colour panelBg       { 0xFF11151D };
        inline const juce::Colour panelElevated { 0xFF171C26 };
        inline const juce::Colour controlBg     { 0xFF1B212D };
        inline const juce::Colour borderSubtle  { 0xFF252D3C };
        inline const juce::Colour borderBright  { 0xFF354054 };

        inline const juce::Colour textPrimary   { 0xFFEAEFF7 };
        inline const juce::Colour textSecondary { 0xFF8C96AA };
        inline const juce::Colour textMuted     { 0xFF5A6376 };

        inline const juce::Colour accentGold    { 0xFFDDA968 }; // Grain energy / playhead / active
        inline const juce::Colour accentGoldDim { 0x44DDA968 };
        inline const juce::Colour accentCyan    { 0xFF6BA8CE }; // Space / shimmer / modulation
        inline const juce::Colour accentCyanDim { 0x446BA8CE };
    }

    /**
     * Minimalist architectural LookAndFeel inspired by Slate + Ash boutique instruments.
     */
    class StrataLookAndFeel : public juce::LookAndFeel_V4
    {
    public:
        StrataLookAndFeel();

        void drawRotarySlider(juce::Graphics& g, int x, int y, int width, int height,
                              float sliderPosProportional, float rotaryStartAngle,
                              float rotaryEndAngle, juce::Slider& slider) override;

        void drawButtonBackground(juce::Graphics& g, juce::Button& button,
                                  const juce::Colour& backgroundColour,
                                  bool shouldDrawButtonAsHighlighted,
                                  bool shouldDrawButtonAsDown) override;

        void drawButtonText(juce::Graphics& g, juce::TextButton& button,
                            bool shouldDrawButtonAsHighlighted,
                            bool shouldDrawButtonAsDown) override;

        void drawComboBox(juce::Graphics& g, int width, int height, bool isButtonDown,
                          int buttonX, int buttonY, int buttonW, int buttonH,
                          juce::ComboBox& box) override;

        void positionComboBoxText(juce::ComboBox& box, juce::Label& label) override;

        void drawPopupMenuBackground(juce::Graphics& g, int width, int height) override;
        void drawPopupMenuItem(juce::Graphics& g, const juce::Rectangle<int>& area,
                               bool isSeparator, bool isActive, bool isHighlighted,
                               bool isTicked, bool hasSubMenu, const juce::String& text,
                               const juce::String& shortcutKeyText, const juce::Drawable* icon,
                               const juce::Colour* textColourToUse) override;
    };

    /** Reusable labeled minimalist rotary dial with clean readout formatting. */
    class StrataDial : public juce::Component
    {
    public:
        StrataDial(const juce::String& labelText, juce::Colour accent = Palette::accentGold,
                   bool isBipolar = false);

        juce::Slider& getSlider() noexcept { return slider; }
        void setValueSuffix(const juce::String& suffix) { valueSuffix = suffix; }
        void setCustomFormatter(std::function<juce::String(double)> fn) { formatter = std::move(fn); }

        void resized() override;
        void paint(juce::Graphics& g) override;

    private:
        juce::Slider slider;
        juce::String label;
        juce::String valueSuffix;
        juce::Colour accentColour;
        bool bipolar = false;
        std::function<juce::String(double)> formatter;
    };
}

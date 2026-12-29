#include "code_inference.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::document_cores::workflow {

namespace {

constexpr std::array<std::string_view, 8> kCodeNodeOwnProperties = {
    "code",
    "script",
    "packages",
    "secrets",
    "timeout",
    "max_response_mb",
    "allow_local_network",
    "allow_host_filesystem",
};

constexpr int kMaxParseDepth = 256;

void appendUnique(std::vector<std::string>& vec, std::string value) {
    if (std::find(vec.begin(), vec.end(), value) == vec.end()) {
        vec.push_back(std::move(value));
    }
}

bool isValidUnicodeScalar(std::uint32_t cp) noexcept {
    return cp <= 0x10FFFFU && !(cp >= 0xD800U && cp <= 0xDFFFU);
}

bool appendUtf8(std::string& out, std::uint32_t cp) {
    if (!isValidUnicodeScalar(cp)) {
        return false;
    }
    if (cp <= 0x7FU) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FFU) {
        out.push_back(static_cast<char>(0xC0U | (cp >> 6U)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else if (cp <= 0xFFFFU) {
        out.push_back(static_cast<char>(0xE0U | (cp >> 12U)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else {
        out.push_back(static_cast<char>(0xF0U | (cp >> 18U)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 12U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    }
    return true;
}

bool decodeUtf8At(std::string_view s, std::size_t idx, std::uint32_t& cp, std::size_t& byteLen) noexcept {
    if (idx >= s.size()) {
        return false;
    }
    const unsigned char b0 = static_cast<unsigned char>(s[idx]);
    if (b0 < 0x80U) {
        cp = b0;
        byteLen = 1U;
        return true;
    }
    if ((b0 & 0xE0U) == 0xC0U) {
        if (idx + 1U >= s.size()) {
            return false;
        }
        const unsigned char b1 = static_cast<unsigned char>(s[idx + 1U]);
        if ((b1 & 0xC0U) != 0x80U) {
            return false;
        }
        const std::uint32_t val = (static_cast<std::uint32_t>(b0 & 0x1FU) << 6U) |
                                  static_cast<std::uint32_t>(b1 & 0x3FU);
        if (val < 0x80U) {
            return false;
        }
        cp = val;
        byteLen = 2U;
        return true;
    }
    if ((b0 & 0xF0U) == 0xE0U) {
        if (idx + 2U >= s.size()) {
            return false;
        }
        const unsigned char b1 = static_cast<unsigned char>(s[idx + 1U]);
        const unsigned char b2 = static_cast<unsigned char>(s[idx + 2U]);
        if ((b1 & 0xC0U) != 0x80U || (b2 & 0xC0U) != 0x80U) {
            return false;
        }
        const std::uint32_t val = (static_cast<std::uint32_t>(b0 & 0x0FU) << 12U) |
                                  (static_cast<std::uint32_t>(b1 & 0x3FU) << 6U) |
                                  static_cast<std::uint32_t>(b2 & 0x3FU);
        if (val < 0x800U || (val >= 0xD800U && val <= 0xDFFFU)) {
            return false;
        }
        cp = val;
        byteLen = 3U;
        return true;
    }
    if ((b0 & 0xF8U) == 0xF0U) {
        if (idx + 3U >= s.size()) {
            return false;
        }
        const unsigned char b1 = static_cast<unsigned char>(s[idx + 1U]);
        const unsigned char b2 = static_cast<unsigned char>(s[idx + 2U]);
        const unsigned char b3 = static_cast<unsigned char>(s[idx + 3U]);
        if ((b1 & 0xC0U) != 0x80U || (b2 & 0xC0U) != 0x80U || (b3 & 0xC0U) != 0x80U) {
            return false;
        }
        const std::uint32_t val = (static_cast<std::uint32_t>(b0 & 0x07U) << 18U) |
                                  (static_cast<std::uint32_t>(b1 & 0x3FU) << 12U) |
                                  (static_cast<std::uint32_t>(b2 & 0x3FU) << 6U) |
                                  static_cast<std::uint32_t>(b3 & 0x3FU);
        if (val < 0x10000U || val > 0x10FFFFU) {
            return false;
        }
        cp = val;
        byteLen = 4U;
        return true;
    }
    return false;
}

bool isEcmaLineTerminator(std::uint32_t cp) noexcept {
    return cp == 0x000AU || cp == 0x000DU || cp == 0x2028U || cp == 0x2029U;
}

bool isEcmaWhitespace(std::uint32_t cp) noexcept {
    if (cp == 0x0009U || cp == 0x000BU || cp == 0x000CU || cp == 0x0020U ||
        cp == 0x00A0U || cp == 0x1680U || cp == 0x202FU || cp == 0x205FU ||
        cp == 0x3000U || cp == 0xFEFFU) {
        return true;
    }
    return cp >= 0x2000U && cp <= 0x200AU;
}

bool isAsciiAlpha(char c) noexcept {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool isAsciiDigit(char c) noexcept {
    return c >= '0' && c <= '9';
}

// ECMAScript IdentifierStart (ASCII exact + major Unicode ID_Start blocks,
// excluding whitespace, line terminators, punctuation, symbols, digits, and surrogates).
bool isEcmaIdentStart(std::uint32_t cp) noexcept {
    if (cp < 0x80U) {
        const char c = static_cast<char>(cp);
        return isAsciiAlpha(c) || c == '_' || c == '$';
    }
    if (!isValidUnicodeScalar(cp) || isEcmaWhitespace(cp) || isEcmaLineTerminator(cp)) {
        return false;
    }
    // Common Latin-1 Supplement letters (excluding multiplication/division signs)
    if (cp >= 0x00C0U && cp <= 0x00D6U) return true;
    if (cp >= 0x00D8U && cp <= 0x00F6U) return true;
    if (cp >= 0x00F8U && cp <= 0x02FFU) return true; // Latin Ext-A/B, IPA, Spacing Modifiers
    if (cp >= 0x0370U && cp <= 0x037DU) return true; // Greek
    if (cp >= 0x037FU && cp <= 0x1FFFU) {
        // Exclude Greek/Hebrew/Arabic punctuation/controls in broad ranges?
        // Reject known non-letter punctuation in U+037F..U+1FFF
        if (cp == 0x0387U || cp == 0x1680U) return false;
        if (cp >= 0x0591U && cp <= 0x05CFU) return false; // Hebrew combining marks/punctuation
        if (cp >= 0x0600U && cp <= 0x061FU) return false; // Arabic formatting/punctuation
        if (cp >= 0x064BU && cp <= 0x066DU) return false; // Arabic combining/digits
        return true;
    }
    if (cp == 0x2071U || cp == 0x207FU || (cp >= 0x2090U && cp <= 0x209CU)) return true;
    if (cp == 0x2102U || cp == 0x2107U || (cp >= 0x210AU && cp <= 0x2113U) || cp == 0x2115U) return true;
    if ((cp >= 0x2119U && cp <= 0x211DU) || cp == 0x2124U || cp == 0x2126U || cp == 0x2128U) return true;
    if ((cp >= 0x212AU && cp <= 0x212DU) || (cp >= 0x212FU && cp <= 0x2139U) || (cp >= 0x213CU && cp <= 0x213FU)) return true;
    if ((cp >= 0x2145U && cp <= 0x2149U) || cp == 0x214EU || (cp >= 0x2183U && cp <= 0x2184U)) return true;
    if (cp >= 0x2C00U && cp <= 0x2DFFU) return true; // Glagolitic, Latin Ext-C, Coptic, Georgian, Cyrillic Ext
    if (cp >= 0x3005U && cp <= 0x3007U) return true; // CJK ideographic iteration/zero
    if (cp >= 0x3041U && cp <= 0x3096U) return true; // Hiragana
    if (cp >= 0x309DU && cp <= 0x309FU) return true;
    if (cp >= 0x30A1U && cp <= 0x30FAU) return true; // Katakana
    if (cp >= 0x30FCU && cp <= 0x30FFU) return true;
    if (cp >= 0x3400U && cp <= 0x4DBFU) return true; // CJK Ext-A
    if (cp >= 0x4E00U && cp <= 0x9FFFU) return true; // CJK Unified
    if (cp >= 0xAC00U && cp <= 0xD7A3U) return true; // Hangul Syllables
    if (cp >= 0xF900U && cp <= 0xFAD9U) return true; // CJK Compatibility Ideographs
    if (cp >= 0xFF21U && cp <= 0xFF3AU) return true; // Fullwidth A-Z
    if (cp >= 0xFF41U && cp <= 0xFF5AU) return true; // Fullwidth a-z
    if (cp >= 0xFF66U && cp <= 0xFFBEU) return true; // Halfwidth Katakana/Hangul
    if (cp >= 0x10000U && cp <= 0x1DFFFU) return true; // Historic/supplementary scripts (excl. math/emoji)
    if (cp >= 0x20000U && cp <= 0x323AFU) return true; // CJK Ext B-H
    return false;
}

bool isEcmaIdentContinue(std::uint32_t cp) noexcept {
    if (cp < 0x80U) {
        const char c = static_cast<char>(cp);
        return isAsciiAlpha(c) || isAsciiDigit(c) || c == '_' || c == '$';
    }
    if (cp == 0x200CU || cp == 0x200DU) { // ZWNJ / ZWJ
        return true;
    }
    if (isEcmaIdentStart(cp)) {
        return true;
    }
    // Combining Diacritical Marks & Extended/Supplement
    if (cp >= 0x0300U && cp <= 0x036FU) return true;
    if (cp >= 0x0591U && cp <= 0x05BDU) return true;
    if (cp >= 0x064BU && cp <= 0x0669U) return true; // Arabic marks & Arabic-Indic digits
    if (cp >= 0x06F0U && cp <= 0x06F9U) return true; // Extended Arabic-Indic digits
    if (cp >= 0xFF10U && cp <= 0xFF19U) return true; // Fullwidth digits
    if (cp >= 0x1AB0U && cp <= 0x1AFFU) return true;
    if (cp >= 0x1DC0U && cp <= 0x1DFFU) return true;
    if (cp >= 0x20D0U && cp <= 0x20FFU) return true;
    if (cp >= 0xFE20U && cp <= 0xFE2FU) return true;
    return false;
}

int hexVal(char c) noexcept {
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'a' && c <= 'f') {
        return 10 + (c - 'a');
    }
    if (c >= 'A' && c <= 'F') {
        return 10 + (c - 'A');
    }
    return -1;
}

enum class TokKind {
    Eof,
    Error,
    Ident,
    PrivateIdent,
    String,
    Number,
    Regex,
    TemplateNoSub,
    TemplateHead,
    TemplateMiddle,
    TemplateTail,
    // Punctuators
    LParen,
    RParen,
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    Dot,
    Ellipsis,
    Semicolon,
    Comma,
    Question,
    QuestionDot,
    QuestionQuestion,
    Colon,
    Arrow,
    Assign,
    CompoundAssign,
    PlusPlus,
    MinusMinus,
    BinaryOp,
    UnaryOp, // ~ !
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
};

struct Token {
    TokKind kind = TokKind::Eof;
    std::string text;
    std::size_t startPos = 0;
    bool newlineBefore = false;
    bool escaped = false; // true if identifier contained \u escape

    bool isIdent(std::string_view name) const noexcept {
        return kind == TokKind::Ident && text == name;
    }

    bool isKeyword(std::string_view name) const noexcept {
        return kind == TokKind::Ident && !escaped && text == name;
    }
};

struct LexerState {
    std::size_t pos = 0;
};

// Thread affinity: stack-local value type, single-threaded per analyzeCodeBody call.
class Lexer {
public:
    explicit Lexer(std::string_view src) noexcept : src_(src) {
        // Skip optional #! hashbang at start of file.
        if (src_.size() >= 2 && src_[0] == '#' && src_[1] == '!') {
            pos_ = 2;
            while (pos_ < src_.size() && !isLineTermAt(pos_)) {
                ++pos_;
            }
        }
    }

    LexerState save() const noexcept { return LexerState{pos_}; }
    void restore(LexerState state) noexcept { pos_ = state.pos; }

    Token next(bool allowRegex) {
        bool newlineBefore = false;
        if (!skipWhitespaceAndComments(newlineBefore)) {
            return Token{TokKind::Error, "unterminated comment", pos_, newlineBefore, false};
        }
        const std::size_t tokStart = pos_;
        if (pos_ >= src_.size()) {
            return Token{TokKind::Eof, {}, tokStart, newlineBefore, false};
        }

        const char c = src_[pos_];

        // String literal
        if (c == '\'' || c == '"') {
            return readString(c, newlineBefore, tokStart);
        }

        // Template literal start
        if (c == '`') {
            ++pos_;
            return readTemplateChunk(true, newlineBefore, tokStart);
        }

        // Regex literal or division
        if (c == '/') {
            if (allowRegex) {
                return readRegex(newlineBefore, tokStart);
            }
            if (pos_ + 1 < src_.size() && src_[pos_ + 1] == '=') {
                pos_ += 2;
                return Token{TokKind::CompoundAssign, "/=", tokStart, newlineBefore, false};
            }
            ++pos_;
            return Token{TokKind::Slash, "/", tokStart, newlineBefore, false};
        }

        // Number literal (including .5)
        if (isAsciiDigit(c) || (c == '.' && pos_ + 1 < src_.size() && isAsciiDigit(src_[pos_ + 1]))) {
            return readNumber(newlineBefore, tokStart);
        }

        // Private identifier
        if (c == '#') {
            ++pos_;
            if (pos_ < src_.size()) {
                std::uint32_t nextCp = 0;
                std::size_t nextLen = 0;
                if (src_[pos_] == '\\' ||
                    (decodeUtf8At(src_, pos_, nextCp, nextLen) && isEcmaIdentStart(nextCp))) {
                    Token ident = readIdent(newlineBefore, tokStart);
                    if (ident.kind == TokKind::Error) {
                        return ident;
                    }
                    ident.kind = TokKind::PrivateIdent;
                    return ident;
                }
            }
            return Token{TokKind::Error, "invalid private identifier", tokStart, newlineBefore, false};
        }

        // Identifier or keyword (including \u escape)
        if (c == '\\') {
            return readIdent(newlineBefore, tokStart);
        }
        {
            std::uint32_t cp = 0;
            std::size_t byteLen = 0;
            if (decodeUtf8At(src_, pos_, cp, byteLen) && isEcmaIdentStart(cp)) {
                return readIdent(newlineBefore, tokStart);
            }
            if (static_cast<unsigned char>(c) >= 0x80U) {
                return Token{TokKind::Error, "invalid non-ASCII character", tokStart, newlineBefore, false};
            }
        }

        // Punctuators
        return readPunctuator(newlineBefore, tokStart);
    }

    // Called by parser right after consuming `}` that closes a `${ ... }` template interpolation.
    Token nextTemplateContinuation() {
        return readTemplateChunk(false, false, pos_);
    }

private:
    bool isLineTermAt(std::size_t idx) const noexcept {
        std::uint32_t cp = 0;
        std::size_t len = 0;
        return decodeUtf8At(src_, idx, cp, len) && isEcmaLineTerminator(cp);
    }

    void advanceLineTerm() noexcept {
        if (pos_ >= src_.size()) {
            return;
        }
        if (src_[pos_] == '\r') {
            ++pos_;
            if (pos_ < src_.size() && src_[pos_] == '\n') {
                ++pos_;
            }
            return;
        }
        std::uint32_t cp = 0;
        std::size_t len = 0;
        if (decodeUtf8At(src_, pos_, cp, len) && isEcmaLineTerminator(cp)) {
            pos_ += len;
        }
    }

    bool skipWhitespaceAndComments(bool& sawNewline) noexcept {
        while (pos_ < src_.size()) {
            std::uint32_t cp = 0;
            std::size_t byteLen = 0;
            if (decodeUtf8At(src_, pos_, cp, byteLen)) {
                if (isEcmaLineTerminator(cp)) {
                    sawNewline = true;
                    advanceLineTerm();
                    continue;
                }
                if (isEcmaWhitespace(cp)) {
                    pos_ += byteLen;
                    continue;
                }
            }
            if (src_[pos_] == '/' && pos_ + 1 < src_.size()) {
                if (src_[pos_ + 1] == '/') {
                    pos_ += 2;
                    while (pos_ < src_.size() && !isLineTermAt(pos_)) {
                        ++pos_;
                    }
                    continue;
                }
                if (src_[pos_ + 1] == '*') {
                    pos_ += 2;
                    bool closed = false;
                    while (pos_ < src_.size()) {
                        if (src_[pos_] == '*' && pos_ + 1 < src_.size() && src_[pos_ + 1] == '/') {
                            pos_ += 2;
                            closed = true;
                            break;
                        }
                        if (isLineTermAt(pos_)) {
                            sawNewline = true;
                            advanceLineTerm();
                        } else {
                            ++pos_;
                        }
                    }
                    if (!closed) {
                        return false;
                    }
                    continue;
                }
            }
            break;
        }
        return true;
    }

    bool readUnicodeEscape(std::uint32_t& codePoint) noexcept {
        // Expects pos_ pointing right after `\u`
        if (pos_ >= src_.size()) {
            return false;
        }
        if (src_[pos_] == '{') {
            ++pos_;
            std::uint32_t val = 0;
            bool any = false;
            while (pos_ < src_.size() && src_[pos_] != '}') {
                const int d = hexVal(src_[pos_]);
                if (d < 0) {
                    return false;
                }
                any = true;
                val = (val << 4U) | static_cast<std::uint32_t>(d);
                if (val > 0x10FFFFU) {
                    return false;
                }
                ++pos_;
            }
            if (!any || pos_ >= src_.size() || src_[pos_] != '}') {
                return false;
            }
            ++pos_;
            codePoint = val;
            return true;
        }
        if (pos_ + 4 > src_.size()) {
            return false;
        }
        std::uint32_t val = 0;
        for (int i = 0; i < 4; ++i) {
            const int d = hexVal(src_[pos_ + static_cast<std::size_t>(i)]);
            if (d < 0) {
                return false;
            }
            val = (val << 4U) | static_cast<std::uint32_t>(d);
        }
        pos_ += 4;
        codePoint = val;
        return true;
    }

    bool readEscapeInto(std::string& out) {
        if (pos_ >= src_.size()) {
            return false;
        }
        if (isLineTermAt(pos_)) {
            advanceLineTerm();
            return true;
        }
        const char esc = src_[pos_++];
        switch (esc) {
            case 'n': out.push_back('\n'); return true;
            case 'r': out.push_back('\r'); return true;
            case 't': out.push_back('\t'); return true;
            case 'b': out.push_back('\b'); return true;
            case 'f': out.push_back('\f'); return true;
            case 'v': out.push_back('\v'); return true;
            case '\\': out.push_back('\\'); return true;
            case '\'': out.push_back('\''); return true;
            case '"': out.push_back('"'); return true;
            case '0': {
                if (pos_ < src_.size() && isAsciiDigit(src_[pos_])) {
                    // Legacy octal escape in non-strict mode
                    std::uint32_t val = 0;
                    for (int i = 0; i < 2 && pos_ < src_.size() && src_[pos_] >= '0' && src_[pos_] <= '7'; ++i) {
                        val = (val * 8U) + static_cast<std::uint32_t>(src_[pos_++] - '0');
                    }
                    return appendUtf8(out, val);
                }
                out.push_back('\0');
                return true;
            }
            case 'x': {
                if (pos_ + 2 > src_.size()) {
                    return false;
                }
                const int h1 = hexVal(src_[pos_]);
                const int h2 = hexVal(src_[pos_ + 1]);
                if (h1 < 0 || h2 < 0) {
                    return false;
                }
                pos_ += 2;
                return appendUtf8(out, static_cast<std::uint32_t>((h1 << 4) | h2));
            }
            case 'u': {
                std::uint32_t cp = 0;
                if (!readUnicodeEscape(cp)) {
                    return false;
                }
                // Surrogate pair combining
                if (cp >= 0xD800U && cp <= 0xDBFFU &&
                    pos_ + 2 <= src_.size() && src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
                    const std::size_t saved = pos_;
                    pos_ += 2;
                    std::uint32_t low = 0;
                    if (readUnicodeEscape(low) && low >= 0xDC00U && low <= 0xDFFFU) {
                        cp = 0x10000U + (((cp - 0xD800U) << 10U) | (low - 0xDC00U));
                    } else {
                        pos_ = saved;
                    }
                }
                return appendUtf8(out, cp);
            }
            default:
                out.push_back(esc);
                return true;
        }
    }

    Token readString(char quote, bool newlineBefore, std::size_t tokStart) {
        ++pos_; // skip opening quote
        std::string value;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c == quote) {
                ++pos_;
                return Token{TokKind::String, std::move(value), tokStart, newlineBefore, false};
            }
            if (c == '\n' || c == '\r') {
                return Token{TokKind::Error, "unterminated string literal", tokStart, newlineBefore, false};
            }
            if (c == '\\') {
                ++pos_;
                if (!readEscapeInto(value)) {
                    return Token{TokKind::Error, "invalid string escape", tokStart, newlineBefore, false};
                }
                continue;
            }
            if (static_cast<unsigned char>(c) >= 0x80U) {
                std::uint32_t cp = 0;
                std::size_t byteLen = 0;
                if (!decodeUtf8At(src_, pos_, cp, byteLen)) {
                    return Token{TokKind::Error, "invalid UTF-8 in string literal", tokStart, newlineBefore, false};
                }
                value.append(src_.substr(pos_, byteLen));
                pos_ += byteLen;
                continue;
            }
            value.push_back(c);
            ++pos_;
        }
        return Token{TokKind::Error, "unterminated string literal", tokStart, newlineBefore, false};
    }

    Token readTemplateChunk(bool isStart, bool newlineBefore, std::size_t tokStart) {
        std::string value;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c == '`') {
                ++pos_;
                return Token{
                    isStart ? TokKind::TemplateNoSub : TokKind::TemplateTail,
                    std::move(value),
                    tokStart,
                    newlineBefore,
                    false};
            }
            if (c == '$' && pos_ + 1 < src_.size() && src_[pos_ + 1] == '{') {
                pos_ += 2;
                return Token{
                    isStart ? TokKind::TemplateHead : TokKind::TemplateMiddle,
                    std::move(value),
                    tokStart,
                    newlineBefore,
                    false};
            }
            if (c == '\\') {
                ++pos_;
                if (pos_ >= src_.size()) {
                    return Token{TokKind::Error, "unterminated template literal", tokStart, newlineBefore, false};
                }
                // In tagged templates invalid escapes are allowed, but for normal
                // templates we tolerate any escape character without failing on tagged cases.
                if (src_[pos_] == 'n' || src_[pos_] == 'r' || src_[pos_] == 't' ||
                    src_[pos_] == '\\' || src_[pos_] == '`' || src_[pos_] == '$') {
                    value.push_back(src_[pos_++]);
                } else if (isLineTermAt(pos_)) {
                    advanceLineTerm();
                } else if (static_cast<unsigned char>(src_[pos_]) >= 0x80U) {
                    std::uint32_t cp = 0;
                    std::size_t byteLen = 0;
                    if (!decodeUtf8At(src_, pos_, cp, byteLen)) {
                        return Token{TokKind::Error, "invalid UTF-8 in template literal", tokStart, newlineBefore, false};
                    }
                    value.append(src_.substr(pos_, byteLen));
                    pos_ += byteLen;
                } else {
                    value.push_back(src_[pos_++]);
                }
                continue;
            }
            if (static_cast<unsigned char>(c) >= 0x80U) {
                std::uint32_t cp = 0;
                std::size_t byteLen = 0;
                if (!decodeUtf8At(src_, pos_, cp, byteLen)) {
                    return Token{TokKind::Error, "invalid UTF-8 in template literal", tokStart, newlineBefore, false};
                }
                value.append(src_.substr(pos_, byteLen));
                pos_ += byteLen;
                continue;
            }
            value.push_back(c);
            ++pos_;
        }
        return Token{TokKind::Error, "unterminated template literal", tokStart, newlineBefore, false};
    }

    Token readRegex(bool newlineBefore, std::size_t tokStart) {
        ++pos_; // skip opening '/'
        bool inClass = false;
        bool closed = false;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (isLineTermAt(pos_)) {
                return Token{TokKind::Error, "unterminated regex literal", tokStart, newlineBefore, false};
            }
            if (c == '\\') {
                ++pos_;
                if (pos_ >= src_.size() || isLineTermAt(pos_)) {
                    return Token{TokKind::Error, "unterminated regex escape", tokStart, newlineBefore, false};
                }
                ++pos_;
                continue;
            }
            if (c == '[') {
                inClass = true;
                ++pos_;
                continue;
            }
            if (c == ']' && inClass) {
                inClass = false;
                ++pos_;
                continue;
            }
            if (c == '/' && !inClass) {
                ++pos_;
                closed = true;
                break;
            }
            ++pos_;
        }
        if (!closed) {
            return Token{TokKind::Error, "unterminated regex literal", tokStart, newlineBefore, false};
        }
        std::uint8_t seenFlags = 0;
        bool hasU = false;
        bool hasV = false;
        while (pos_ < src_.size()) {
            std::uint32_t cp = 0;
            std::size_t byteLen = 0;
            if (!decodeUtf8At(src_, pos_, cp, byteLen) || !isEcmaIdentContinue(cp)) {
                break;
            }
            std::uint8_t bit = 0;
            switch (cp) {
                case 'd': bit = 1U << 0U; break;
                case 'g': bit = 1U << 1U; break;
                case 'i': bit = 1U << 2U; break;
                case 'm': bit = 1U << 3U; break;
                case 's': bit = 1U << 4U; break;
                case 'u': bit = 1U << 5U; hasU = true; break;
                case 'v': bit = 1U << 6U; hasV = true; break;
                case 'y': bit = 1U << 7U; break;
                default:
                    return Token{TokKind::Error, "invalid regex flag", tokStart, newlineBefore, false};
            }
            if ((seenFlags & bit) != 0U || (hasU && hasV)) {
                return Token{TokKind::Error, "duplicate or conflicting regex flag", tokStart, newlineBefore, false};
            }
            seenFlags |= bit;
            pos_ += byteLen;
        }
        return Token{TokKind::Regex, {}, tokStart, newlineBefore, false};
    }

    Token readNumber(bool newlineBefore, std::size_t tokStart) {
        const std::size_t start = pos_;
        if (src_[pos_] == '0' && pos_ + 1 < src_.size()) {
            const char next = src_[pos_ + 1];
            if (next == 'x' || next == 'X') {
                pos_ += 2;
                bool anyDigit = false;
                while (pos_ < src_.size() && (hexVal(src_[pos_]) >= 0 || src_[pos_] == '_')) {
                    if (hexVal(src_[pos_]) >= 0) {
                        anyDigit = true;
                    }
                    ++pos_;
                }
                if (!anyDigit) {
                    return Token{TokKind::Error, "invalid hex numeric literal", tokStart, newlineBefore, false};
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                if (pos_ < src_.size()) {
                    std::uint32_t cp = 0;
                    std::size_t len = 0;
                    if (decodeUtf8At(src_, pos_, cp, len) && isEcmaIdentStart(cp)) {
                        return Token{TokKind::Error, "invalid identifier after numeric literal", tokStart, newlineBefore, false};
                    }
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), tokStart, newlineBefore, false};
            }
            if (next == 'b' || next == 'B') {
                pos_ += 2;
                bool anyDigit = false;
                while (pos_ < src_.size() && (src_[pos_] == '0' || src_[pos_] == '1' || src_[pos_] == '_')) {
                    if (src_[pos_] == '0' || src_[pos_] == '1') {
                        anyDigit = true;
                    }
                    ++pos_;
                }
                if (!anyDigit) {
                    return Token{TokKind::Error, "invalid binary numeric literal", tokStart, newlineBefore, false};
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                if (pos_ < src_.size()) {
                    std::uint32_t cp = 0;
                    std::size_t len = 0;
                    if (decodeUtf8At(src_, pos_, cp, len) && isEcmaIdentStart(cp)) {
                        return Token{TokKind::Error, "invalid identifier after numeric literal", tokStart, newlineBefore, false};
                    }
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), tokStart, newlineBefore, false};
            }
            if (next == 'o' || next == 'O') {
                pos_ += 2;
                bool anyDigit = false;
                while (pos_ < src_.size() && ((src_[pos_] >= '0' && src_[pos_] <= '7') || src_[pos_] == '_')) {
                    if (src_[pos_] >= '0' && src_[pos_] <= '7') {
                        anyDigit = true;
                    }
                    ++pos_;
                }
                if (!anyDigit) {
                    return Token{TokKind::Error, "invalid octal numeric literal", tokStart, newlineBefore, false};
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                if (pos_ < src_.size()) {
                    std::uint32_t cp = 0;
                    std::size_t len = 0;
                    if (decodeUtf8At(src_, pos_, cp, len) && isEcmaIdentStart(cp)) {
                        return Token{TokKind::Error, "invalid identifier after numeric literal", tokStart, newlineBefore, false};
                    }
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), tokStart, newlineBefore, false};
            }
        }
        while (pos_ < src_.size() && (isAsciiDigit(src_[pos_]) || src_[pos_] == '_')) {
            ++pos_;
        }
        if (pos_ < src_.size() && src_[pos_] == '.') {
            ++pos_;
            while (pos_ < src_.size() && (isAsciiDigit(src_[pos_]) || src_[pos_] == '_')) {
                ++pos_;
            }
        }
        if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) {
                ++pos_;
            }
            bool anyExpDigit = false;
            while (pos_ < src_.size() && (isAsciiDigit(src_[pos_]) || src_[pos_] == '_')) {
                if (isAsciiDigit(src_[pos_])) {
                    anyExpDigit = true;
                }
                ++pos_;
            }
            if (!anyExpDigit) {
                return Token{TokKind::Error, "invalid numeric exponent", tokStart, newlineBefore, false};
            }
        } else if (pos_ < src_.size() && src_[pos_] == 'n') {
            ++pos_;
        }
        if (pos_ < src_.size()) {
            std::uint32_t cp = 0;
            std::size_t len = 0;
            if (decodeUtf8At(src_, pos_, cp, len) && isEcmaIdentStart(cp)) {
                return Token{TokKind::Error, "invalid identifier after numeric literal", tokStart, newlineBefore, false};
            }
        }
        return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), tokStart, newlineBefore, false};
    }

    Token readIdent(bool newlineBefore, std::size_t tokStart) {
        std::string name;
        bool escaped = false;
        bool first = true;
        while (pos_ < src_.size()) {
            if (src_[pos_] == '\\') {
                if (pos_ + 1 >= src_.size() || src_[pos_ + 1] != 'u') {
                    return Token{TokKind::Error, "invalid identifier escape", tokStart, newlineBefore, false};
                }
                pos_ += 2;
                std::uint32_t cp = 0;
                if (!readUnicodeEscape(cp)) {
                    return Token{TokKind::Error, "invalid unicode escape in identifier", tokStart, newlineBefore, false};
                }
                if (cp >= 0xD800U && cp <= 0xDBFFU &&
                    pos_ + 2 <= src_.size() && src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
                    const std::size_t saved = pos_;
                    pos_ += 2;
                    std::uint32_t low = 0;
                    if (readUnicodeEscape(low) && low >= 0xDC00U && low <= 0xDFFFU) {
                        cp = 0x10000U + (((cp - 0xD800U) << 10U) | (low - 0xDC00U));
                    } else {
                        pos_ = saved;
                    }
                }
                const bool validChar = first ? isEcmaIdentStart(cp) : isEcmaIdentContinue(cp);
                if (!validChar || !appendUtf8(name, cp)) {
                    return Token{TokKind::Error, "invalid escaped identifier character", tokStart, newlineBefore, false};
                }
                escaped = true;
                first = false;
                continue;
            }
            std::uint32_t cp = 0;
            std::size_t byteLen = 0;
            if (!decodeUtf8At(src_, pos_, cp, byteLen)) {
                break;
            }
            const bool validChar = first ? isEcmaIdentStart(cp) : isEcmaIdentContinue(cp);
            if (!validChar) {
                break;
            }
            name.append(src_.substr(pos_, byteLen));
            pos_ += byteLen;
            first = false;
        }
        if (name.empty()) {
            return Token{TokKind::Error, "empty identifier", tokStart, newlineBefore, false};
        }
        return Token{TokKind::Ident, std::move(name), tokStart, newlineBefore, escaped};
    }

    Token readPunctuator(bool newlineBefore, std::size_t tokStart) {
        const std::size_t rem = src_.size() - pos_;
        const auto startsWith = [&](std::string_view p) {
            return rem >= p.size() && src_.substr(pos_, p.size()) == p;
        };

        // 4-char punctuators
        if (startsWith(">>>=")) {
            pos_ += 4;
            return Token{TokKind::CompoundAssign, ">>>=", tokStart, newlineBefore, false};
        }
        // 3-char punctuators
        if (startsWith("...")) {
            pos_ += 3;
            return Token{TokKind::Ellipsis, "...", tokStart, newlineBefore, false};
        }
        if (startsWith("===") || startsWith("!==") || startsWith(">>>")) {
            std::string s(src_.substr(pos_, 3));
            pos_ += 3;
            return Token{TokKind::BinaryOp, std::move(s), tokStart, newlineBefore, false};
        }
        if (startsWith("<<=") || startsWith(">>=") || startsWith("**=") ||
            startsWith("&&=") || startsWith("||=") || startsWith("?" "?=")) {
            std::string s(src_.substr(pos_, 3));
            pos_ += 3;
            return Token{TokKind::CompoundAssign, std::move(s), tokStart, newlineBefore, false};
        }
        // 2-char punctuators
        if (startsWith("=>")) {
            pos_ += 2;
            return Token{TokKind::Arrow, "=>", tokStart, newlineBefore, false};
        }
        if (startsWith("?.")) {
            // `?.` followed by a digit is ternary `?` followed by `.5`, NOT optional chaining!
            if (rem >= 3 && isAsciiDigit(src_[pos_ + 2])) {
                ++pos_;
                return Token{TokKind::Question, "?", tokStart, newlineBefore, false};
            }
            pos_ += 2;
            return Token{TokKind::QuestionDot, "?.", tokStart, newlineBefore, false};
        }
        if (startsWith("??")) {
            pos_ += 2;
            return Token{TokKind::QuestionQuestion, "??", tokStart, newlineBefore, false};
        }
        if (startsWith("++")) {
            pos_ += 2;
            return Token{TokKind::PlusPlus, "++", tokStart, newlineBefore, false};
        }
        if (startsWith("--")) {
            pos_ += 2;
            return Token{TokKind::MinusMinus, "--", tokStart, newlineBefore, false};
        }
        if (startsWith("==") || startsWith("!=") || startsWith("<=") || startsWith(">=") ||
            startsWith("&&") || startsWith("||") || startsWith("<<") || startsWith(">>") ||
            startsWith("**")) {
            std::string s(src_.substr(pos_, 2));
            pos_ += 2;
            return Token{TokKind::BinaryOp, std::move(s), tokStart, newlineBefore, false};
        }
        if (startsWith("+=") || startsWith("-=") || startsWith("*=") || startsWith("%=") ||
            startsWith("&=") || startsWith("|=") || startsWith("^=")) {
            std::string s(src_.substr(pos_, 2));
            pos_ += 2;
            return Token{TokKind::CompoundAssign, std::move(s), tokStart, newlineBefore, false};
        }

        // 1-char punctuators
        const char c = src_[pos_++];
        switch (c) {
            case '(': return Token{TokKind::LParen, "(", tokStart, newlineBefore, false};
            case ')': return Token{TokKind::RParen, ")", tokStart, newlineBefore, false};
            case '{': return Token{TokKind::LBrace, "{", tokStart, newlineBefore, false};
            case '}': return Token{TokKind::RBrace, "}", tokStart, newlineBefore, false};
            case '[': return Token{TokKind::LBracket, "[", tokStart, newlineBefore, false};
            case ']': return Token{TokKind::RBracket, "]", tokStart, newlineBefore, false};
            case '.': return Token{TokKind::Dot, ".", tokStart, newlineBefore, false};
            case ';': return Token{TokKind::Semicolon, ";", tokStart, newlineBefore, false};
            case ',': return Token{TokKind::Comma, ",", tokStart, newlineBefore, false};
            case '?': return Token{TokKind::Question, "?", tokStart, newlineBefore, false};
            case ':': return Token{TokKind::Colon, ":", tokStart, newlineBefore, false};
            case '=': return Token{TokKind::Assign, "=", tokStart, newlineBefore, false};
            case '!': return Token{TokKind::UnaryOp, "!", tokStart, newlineBefore, false};
            case '~': return Token{TokKind::UnaryOp, "~", tokStart, newlineBefore, false};
            case '+': return Token{TokKind::Plus, "+", tokStart, newlineBefore, false};
            case '-': return Token{TokKind::Minus, "-", tokStart, newlineBefore, false};
            case '*': return Token{TokKind::Star, "*", tokStart, newlineBefore, false};
            case '%': return Token{TokKind::Percent, "%", tokStart, newlineBefore, false};
            case '<':
            case '>':
            case '&':
            case '|':
            case '^':
                return Token{TokKind::BinaryOp, std::string(1, c), tokStart, newlineBefore, false};
            default:
                return Token{TokKind::Error, "unexpected character", tokStart, newlineBefore, false};
        }
    }

    std::string_view src_;
    std::size_t pos_ = 0;
};

struct ExprInfo {
    std::vector<ReturnShape> shapes;
    bool isStringLiteral = false;
    std::string stringValue;
    bool isBareIdent = false;
    std::string identName;
    bool isUnconsumedInputs = false;
    bool isStreamMember = false;
    std::string streamMethod;
    // Candidate names if this expression becomes the LHS of an AssignmentExpression.
    bool isAssignablePattern = false;
    std::vector<std::string> patternNames;

    static ExprInfo makeOpaque() {
        ExprInfo info;
        ReturnShape s;
        s.opaque = true;
        info.shapes.push_back(std::move(s));
        return info;
    }

    static ExprInfo makeNotAnObject() {
        ExprInfo info;
        ReturnShape s;
        s.notAnObject = true;
        info.shapes.push_back(std::move(s));
        return info;
    }
};

// Thread affinity: stack-local value type, single-threaded per analyzeCodeBody call.
class Parser {
public:
    explicit Parser(std::string_view src) noexcept : lex_(src) {}

    CodeAnalysisResult parse() {
        while (!failed_) {
            const Token tok = peek(true);
            if (tok.kind == TokKind::Eof) {
                break;
            }
            if (tok.kind == TokKind::Error) {
                fail();
                break;
            }
            parseStatement();
        }

        CodeAnalysisResult result;
        if (failed_) {
            result.parseOk = false;
            return result;
        }

        result.parseOk = true;
        const bool shadowInputs = boundNames_.contains("inputs");
        const bool shadowStream = boundNames_.contains("stream");

        // Sort and stably deduplicate output/stream call names by source position (ASTRA-DOC-CPP-121)
        std::stable_sort(outputCallSites_.begin(), outputCallSites_.end(),
                         [](const CallSite& a, const CallSite& b) { return a.pos < b.pos; });
        for (auto& site : outputCallSites_) {
            if (!site.name.empty()) {
                appendUnique(outputCallNames_, std::move(site.name));
            }
        }
        std::stable_sort(streamCallSites_.begin(), streamCallSites_.end(),
                         [](const CallSite& a, const CallSite& b) { return a.pos < b.pos; });
        for (auto& site : streamCallSites_) {
            if (!site.name.empty()) {
                appendUnique(streamNames_, std::move(site.name));
            }
        }

        if (!shadowInputs) {
            result.inputsRead = std::move(inputsRead_);
            result.inputsOpaque = inputsOpaque_;
        }
        if (!shadowStream) {
            result.streamNames = std::move(streamNames_);
            result.streamNonLiteral = streamNonLiteral_;
            result.streamUsesAny = streamUsesAny_;
        }
        result.outputCallNames = std::move(outputCallNames_);
        result.outputCallNonLiteral = outputCallNonLiteral_;
        result.topLevelReturnShapes = std::move(topLevelReturnShapes_);

        // Compute inferredInputs matching inferredCodeInputNames()
        for (const auto& name : result.inputsRead) {
            if (isUserCodeHandleName(name)) {
                appendUnique(result.inferredInputs, name);
            }
        }
        for (const auto& name : result.streamNames) {
            if (isUserCodeHandleName(name)) {
                appendUnique(result.inferredInputs, name);
            }
        }

        // Compute inferredOutputs matching inferredCodeOutputNames()
        if (!result.outputCallNames.empty()) {
            for (const auto& name : result.outputCallNames) {
                if (isUserCodeHandleName(name)) {
                    appendUnique(result.inferredOutputs, name);
                }
            }
        } else {
            for (auto it = result.topLevelReturnShapes.rbegin();
                 it != result.topLevelReturnShapes.rend();
                 ++it) {
                if (it->size() != 1U) {
                    continue;
                }
                const auto& shape = (*it)[0];
                if (shape.opaque || shape.notAnObject || shape.keys.empty()) {
                    continue;
                }
                for (const auto& key : shape.keys) {
                    if (isUserCodeHandleName(key)) {
                        appendUnique(result.inferredOutputs, key);
                    }
                }
                break;
            }
        }

        return result;
    }

private:
    struct CallSite {
        std::size_t pos = 0;
        std::string name;
    };

    struct SavedPos {
        LexerState lexState;
        LexerState lookStartState;
        bool hasLook = false;
        bool lookAllowRegex = false;
        Token lookTok;
        std::uint64_t consumedCount = 0;
    };

    struct SavedSnapshot {
        SavedPos pos;
        bool failed = false;
        int depth = 0;
        int functionDepth = 0;
        std::unordered_set<std::string> boundNames;
        std::vector<std::string> inputsRead;
        bool inputsOpaque = false;
        std::vector<CallSite> streamCallSites;
        bool streamNonLiteral = false;
        bool streamUsesAny = false;
        std::vector<CallSite> outputCallSites;
        bool outputCallNonLiteral = false;
        std::vector<std::vector<ReturnShape>> topLevelReturnShapes;
    };

    struct DepthGuard {
        Parser& parser;
        bool active = false;
        explicit DepthGuard(Parser& p) noexcept : parser(p), active(p.enterDepth()) {}
        ~DepthGuard() noexcept {
            if (active) {
                parser.leaveDepth();
            }
        }
        DepthGuard(const DepthGuard&) = delete;
        DepthGuard& operator=(const DepthGuard&) = delete;
        explicit operator bool() const noexcept { return active; }
    };

    SavedPos savePos() const {
        return SavedPos{lex_.save(), lookStartState_, hasLook_, lookAllowRegex_, lookTok_, consumedCount_};
    }

    void restorePos(const SavedPos& saved) {
        lex_.restore(saved.lexState);
        lookStartState_ = saved.lookStartState;
        hasLook_ = saved.hasLook;
        lookAllowRegex_ = saved.lookAllowRegex;
        lookTok_ = saved.lookTok;
        consumedCount_ = saved.consumedCount;
    }

    SavedSnapshot saveSnapshot() const {
        return SavedSnapshot{
            savePos(),
            failed_,
            depth_,
            functionDepth_,
            boundNames_,
            inputsRead_,
            inputsOpaque_,
            streamCallSites_,
            streamNonLiteral_,
            streamUsesAny_,
            outputCallSites_,
            outputCallNonLiteral_,
            topLevelReturnShapes_,
        };
    }

    void restoreSnapshot(const SavedSnapshot& snap) {
        restorePos(snap.pos);
        failed_ = snap.failed;
        depth_ = snap.depth;
        functionDepth_ = snap.functionDepth;
        boundNames_ = snap.boundNames;
        inputsRead_ = snap.inputsRead;
        inputsOpaque_ = snap.inputsOpaque;
        streamCallSites_ = snap.streamCallSites;
        streamNonLiteral_ = snap.streamNonLiteral;
        streamUsesAny_ = snap.streamUsesAny;
        outputCallSites_ = snap.outputCallSites;
        outputCallNonLiteral_ = snap.outputCallNonLiteral;
        topLevelReturnShapes_ = snap.topLevelReturnShapes;
    }

    const Token& peek(bool allowRegex) {
        if (!hasLook_) {
            lookStartState_ = lex_.save();
            lookTok_ = lex_.next(allowRegex);
            lookAllowRegex_ = allowRegex;
            hasLook_ = true;
        } else if (lookAllowRegex_ != allowRegex) {
            if (lookTok_.kind == TokKind::Slash || lookTok_.kind == TokKind::CompoundAssign ||
                lookTok_.kind == TokKind::Regex) {
                lex_.restore(lookStartState_);
                lookTok_ = lex_.next(allowRegex);
                lookAllowRegex_ = allowRegex;
            }
        }
        return lookTok_;
    }

    Token consume(bool allowRegex) {
        if (hasLook_) {
            if (lookAllowRegex_ != allowRegex &&
                (lookTok_.kind == TokKind::Slash || lookTok_.kind == TokKind::CompoundAssign ||
                 lookTok_.kind == TokKind::Regex)) {
                lex_.restore(lookStartState_);
                lookTok_ = lex_.next(allowRegex);
            }
            hasLook_ = false;
            ++consumedCount_;
            Token tok = std::move(lookTok_);
            lookTok_ = Token{};
            return tok;
        }
        ++consumedCount_;
        return lex_.next(allowRegex);
    }

    bool match(TokKind kind, bool allowRegex) {
        if (peek(allowRegex).kind == kind) {
            (void)consume(allowRegex);
            return true;
        }
        return false;
    }

    bool expect(TokKind kind, bool allowRegex) {
        if (match(kind, allowRegex)) {
            return true;
        }
        fail();
        return false;
    }

    void fail() noexcept {
        failed_ = true;
    }

    bool enterDepth() noexcept {
        if (depth_ >= kMaxParseDepth) {
            fail();
            return false;
        }
        ++depth_;
        return true;
    }

    void leaveDepth() noexcept {
        --depth_;
    }

    void consumeOptionalSemicolon(bool allowWithoutNewline = false) {
        const Token& next = peek(true);
        if (next.kind == TokKind::Semicolon) {
            (void)consume(true);
            return;
        }
        if (allowWithoutNewline || next.kind == TokKind::Eof ||
            next.kind == TokKind::RBrace || next.newlineBefore) {
            return;
        }
        fail();
    }

    void finalizeUnconsumedInputs(const ExprInfo& expr) noexcept {
        if (expr.isUnconsumedInputs) {
            inputsOpaque_ = true;
        }
    }

    // ── Statements ──────────────────────────────────────────────────────────

    void parseStatement() {
        if (failed_) {
            return;
        }
        DepthGuard guard(*this);
        if (!guard) {
            return;
        }
        const Token& tok = peek(true);
        if (tok.kind == TokKind::Error) {
            fail();
            return;
        }
        if (tok.kind == TokKind::Semicolon) {
            (void)consume(true);
            return;
        }
        if (tok.kind == TokKind::LBrace) {
            parseBlock();
            return;
        }
        if (tok.isKeyword("var") || tok.isKeyword("let") || tok.isKeyword("const")) {
            parseVarDeclaration(true, false);
            return;
        }
        if (tok.isKeyword("function")) {
            parseFunction(true, false);
            return;
        }
        if (tok.isKeyword("async")) {
            const SavedPos saved = savePos();
            (void)consume(true);
            const Token& after = peek(true);
            if (!after.newlineBefore && after.isKeyword("function")) {
                parseFunction(true, true);
                return;
            }
            restorePos(saved);
        }
        if (tok.isKeyword("class")) {
            parseClass(true);
            return;
        }
        if (tok.isKeyword("return")) {
            parseReturnStatement();
            return;
        }
        if (tok.isKeyword("if")) {
            parseIfStatement();
            return;
        }
        if (tok.isKeyword("for")) {
            parseForStatement();
            return;
        }
        if (tok.isKeyword("while")) {
            (void)consume(true);
            if (expect(TokKind::LParen, true)) {
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::RParen, false);
            }
            parseStatement();
            return;
        }
        if (tok.isKeyword("do")) {
            (void)consume(true);
            parseStatement();
            if (peek(true).isKeyword("while")) {
                (void)consume(true);
                if (expect(TokKind::LParen, true)) {
                    finalizeUnconsumedInputs(parseExpression(true));
                    (void)expect(TokKind::RParen, false);
                }
            }
            consumeOptionalSemicolon(true);
            return;
        }
        if (tok.isKeyword("switch")) {
            parseSwitchStatement();
            return;
        }
        if (tok.isKeyword("try")) {
            parseTryStatement();
            return;
        }
        if (tok.isKeyword("throw")) {
            (void)consume(true);
            if (peek(true).newlineBefore) {
                fail();
            } else {
                finalizeUnconsumedInputs(parseExpression(true));
                consumeOptionalSemicolon();
            }
            return;
        }
        if (tok.isKeyword("break") || tok.isKeyword("continue")) {
            (void)consume(true);
            if (!peek(true).newlineBefore && peek(true).kind == TokKind::Ident) {
                (void)consume(true);
            }
            consumeOptionalSemicolon();
            return;
        }
        if (tok.isKeyword("debugger")) {
            (void)consume(true);
            consumeOptionalSemicolon();
            return;
        }
        if (tok.isKeyword("with")) {
            (void)consume(true);
            if (expect(TokKind::LParen, true)) {
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::RParen, false);
            }
            parseStatement();
            return;
        }
        if (tok.isKeyword("import")) {
            // Distinguish `import(...)` / `import.meta` expression from static import declaration
            const SavedPos saved = savePos();
            (void)consume(true);
            const TokKind nextKind = peek(true).kind;
            restorePos(saved);
            if (nextKind != TokKind::LParen && nextKind != TokKind::Dot) {
                parseImportDeclaration();
                return;
            }
        }
        if (tok.isKeyword("export")) {
            parseExportDeclaration();
            return;
        }

        // Labeled statement: `ident: stmt`
        if (tok.kind == TokKind::Ident) {
            const SavedPos saved = savePos();
            (void)consume(true);
            if (peek(true).kind == TokKind::Colon) {
                (void)consume(true);
                parseStatement();
                return;
            }
            restorePos(saved);
        }

        // Expression statement (ASTRA-DOC-CPP-120: track consumed token count, not raw lexer offset)
        const std::uint64_t beforeConsumed = consumedCount_;
        finalizeUnconsumedInputs(parseExpression(true));
        if (!failed_ && consumedCount_ == beforeConsumed) {
            fail();
        }
        consumeOptionalSemicolon();
    }

    void parseBlock() {
        if (!expect(TokKind::LBrace, true)) {
            return;
        }
        while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
            parseStatement();
        }
        (void)expect(TokKind::RBrace, true);
    }

    void parseReturnStatement() {
        (void)consume(true); // 'return'
        const Token& next = peek(true);
        if (next.kind == TokKind::Eof || next.kind == TokKind::Semicolon ||
            next.kind == TokKind::RBrace || next.newlineBefore) {
            if (next.kind == TokKind::Semicolon) {
                (void)consume(true);
            }
            if (functionDepth_ == 0) {
                ReturnShape s;
                s.notAnObject = true;
                topLevelReturnShapes_.push_back({std::move(s)});
            }
            return;
        }
        ExprInfo expr = parseExpression(true);
        finalizeUnconsumedInputs(expr);
        consumeOptionalSemicolon();
        if (functionDepth_ == 0 && !failed_) {
            topLevelReturnShapes_.push_back(std::move(expr.shapes));
        }
    }

    void parseIfStatement() {
        (void)consume(true); // 'if'
        if (expect(TokKind::LParen, true)) {
            finalizeUnconsumedInputs(parseExpression(true));
            (void)expect(TokKind::RParen, false);
        }
        parseStatement();
        if (peek(true).isKeyword("else")) {
            (void)consume(true);
            parseStatement();
        }
    }

    void parseForStatement() {
        (void)consume(true); // 'for'
        if (peek(true).isKeyword("await")) {
            (void)consume(true);
        }
        if (!expect(TokKind::LParen, true)) {
            return;
        }
        if (peek(true).kind == TokKind::Semicolon) {
            (void)consume(true);
            if (peek(true).kind != TokKind::Semicolon) {
                finalizeUnconsumedInputs(parseExpression(true));
            }
            (void)expect(TokKind::Semicolon, true);
            if (peek(true).kind != TokKind::RParen) {
                finalizeUnconsumedInputs(parseExpression(true));
            }
            (void)expect(TokKind::RParen, false);
            parseStatement();
            return;
        }

        if (peek(true).isKeyword("var") || peek(true).isKeyword("let") || peek(true).isKeyword("const")) {
            parseVarDeclaration(false, true);
            if (peek(false).isKeyword("in") || peek(false).isIdent("of")) {
                (void)consume(false);
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::RParen, false);
                parseStatement();
                return;
            }
            (void)expect(TokKind::Semicolon, true);
            if (peek(true).kind != TokKind::Semicolon) {
                finalizeUnconsumedInputs(parseExpression(true));
            }
            (void)expect(TokKind::Semicolon, true);
            if (peek(true).kind != TokKind::RParen) {
                finalizeUnconsumedInputs(parseExpression(true));
            }
            (void)expect(TokKind::RParen, false);
            parseStatement();
            return;
        }

        ExprInfo init = parseExpression(false); // disallow 'in' at top level of for-init
        if (peek(false).isKeyword("in") || peek(false).isIdent("of")) {
            if (init.isAssignablePattern) {
                for (const auto& name : init.patternNames) {
                    boundNames_.insert(name);
                }
            }
            (void)consume(false);
            finalizeUnconsumedInputs(parseExpression(true));
            (void)expect(TokKind::RParen, false);
            parseStatement();
            return;
        }
        finalizeUnconsumedInputs(init);
        (void)expect(TokKind::Semicolon, true);
        if (peek(true).kind != TokKind::Semicolon) {
            finalizeUnconsumedInputs(parseExpression(true));
        }
        (void)expect(TokKind::Semicolon, true);
        if (peek(true).kind != TokKind::RParen) {
            finalizeUnconsumedInputs(parseExpression(true));
        }
        (void)expect(TokKind::RParen, false);
        parseStatement();
    }

    void parseSwitchStatement() {
        (void)consume(true); // 'switch'
        if (expect(TokKind::LParen, true)) {
            finalizeUnconsumedInputs(parseExpression(true));
            (void)expect(TokKind::RParen, false);
        }
        if (!expect(TokKind::LBrace, true)) {
            return;
        }
        while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
            if (peek(true).isKeyword("case")) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::Colon, true);
            } else if (peek(true).isKeyword("default")) {
                (void)consume(true);
                (void)expect(TokKind::Colon, true);
            } else {
                parseStatement();
            }
        }
        (void)expect(TokKind::RBrace, true);
    }

    void parseTryStatement() {
        (void)consume(true); // 'try'
        parseBlock();
        bool hasCatchOrFinally = false;
        if (peek(true).isKeyword("catch")) {
            hasCatchOrFinally = true;
            (void)consume(true);
            if (peek(true).kind == TokKind::LParen) {
                (void)consume(true);
                parseBindingPattern();
                (void)expect(TokKind::RParen, true);
            }
            parseBlock();
        }
        if (peek(true).isKeyword("finally")) {
            hasCatchOrFinally = true;
            (void)consume(true);
            parseBlock();
        }
        if (!hasCatchOrFinally) {
            fail();
        }
    }

    void parseImportDeclaration() {
        (void)consume(true); // 'import'
        if (peek(true).kind == TokKind::String) {
            (void)consume(true);
            consumeOptionalSemicolon();
            return;
        }
        if (peek(true).kind == TokKind::Ident) {
            boundNames_.insert(consume(true).text);
            if (peek(true).kind == TokKind::Comma) {
                (void)consume(true);
            }
        }
        if (peek(true).kind == TokKind::Star) {
            (void)consume(true);
            if (peek(true).isIdent("as")) {
                (void)consume(true);
                if (peek(true).kind == TokKind::Ident) {
                    boundNames_.insert(consume(true).text);
                } else {
                    fail();
                }
            }
        } else if (peek(true).kind == TokKind::LBrace) {
            (void)consume(true);
            while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
                Token imported = consume(true);
                if (imported.kind != TokKind::Ident && imported.kind != TokKind::String) {
                    fail();
                    return;
                }
                if (peek(true).isIdent("as")) {
                    (void)consume(true);
                    if (peek(true).kind == TokKind::Ident) {
                        boundNames_.insert(consume(true).text);
                    } else {
                        fail();
                        return;
                    }
                } else if (imported.kind == TokKind::Ident) {
                    boundNames_.insert(imported.text);
                }
                if (!match(TokKind::Comma, true)) {
                    break;
                }
            }
            (void)expect(TokKind::RBrace, true);
        }
        if (peek(true).isIdent("from")) {
            (void)consume(true);
            if (peek(true).kind == TokKind::String) {
                (void)consume(true);
            } else {
                fail();
            }
        }
        // Optional import attributes `with { ... }` / `assert { ... }`
        if (peek(true).isIdent("with") || peek(true).isIdent("assert")) {
            (void)consume(true);
            if (peek(true).kind == TokKind::LBrace) {
                (void)parseObjectLiteral();
            }
        }
        consumeOptionalSemicolon();
    }

    void parseExportDeclaration() {
        (void)consume(true); // 'export'
        if (peek(true).isKeyword("default")) {
            (void)consume(true);
            if (peek(true).isKeyword("function")) {
                parseFunction(true, false);
            } else if (peek(true).isKeyword("async")) {
                const SavedPos saved = savePos();
                (void)consume(true);
                if (!peek(true).newlineBefore && peek(true).isKeyword("function")) {
                    parseFunction(true, true);
                    return;
                }
                restorePos(saved);
                finalizeUnconsumedInputs(parseAssignment(true));
                consumeOptionalSemicolon();
            } else if (peek(true).isKeyword("class")) {
                parseClass(true);
            } else {
                finalizeUnconsumedInputs(parseAssignment(true));
                consumeOptionalSemicolon();
            }
            return;
        }
        if (peek(true).kind == TokKind::Star) {
            (void)consume(true);
            if (peek(true).isIdent("as")) {
                (void)consume(true);
                (void)consume(true);
            }
            if (peek(true).isIdent("from")) {
                (void)consume(true);
                (void)expect(TokKind::String, true);
            }
            consumeOptionalSemicolon();
            return;
        }
        if (peek(true).kind == TokKind::LBrace) {
            (void)consume(true);
            while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
                (void)consume(true);
                if (peek(true).isIdent("as")) {
                    (void)consume(true);
                    (void)consume(true);
                }
                if (!match(TokKind::Comma, true)) {
                    break;
                }
            }
            (void)expect(TokKind::RBrace, true);
            if (peek(true).isIdent("from")) {
                (void)consume(true);
                (void)expect(TokKind::String, true);
            }
            consumeOptionalSemicolon();
            return;
        }
        parseStatement();
    }

    void parseVarDeclaration(bool allowIn, bool inForHeader) {
        const Token declTok = consume(true); // var / let / const
        const bool isConst = (declTok.text == "const");
        bool firstDeclarator = true;
        while (!failed_) {
            const bool isDestructuring = (peek(true).kind == TokKind::LBrace || peek(true).kind == TokKind::LBracket);
            parseBindingPattern();
            if (failed_) {
                return;
            }
            if (peek(false).kind == TokKind::Assign) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(allowIn));
            } else if (isConst || isDestructuring) {
                // Only allowed without initializer as the sole LHS of for-in / for-of
                const bool isForInOrOf = inForHeader && firstDeclarator &&
                                         (peek(false).isKeyword("in") || peek(false).isIdent("of"));
                if (!isForInOrOf) {
                    fail();
                    return;
                }
            }
            firstDeclarator = false;
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        if (allowIn) {
            consumeOptionalSemicolon();
        }
    }

    void parseBindingPattern() {
        if (failed_) {
            return;
        }
        DepthGuard guard(*this);
        if (!guard) {
            return;
        }
        const Token& tok = peek(true);
        if (tok.kind == TokKind::Ident) {
            boundNames_.insert(consume(true).text);
            return;
        }
        if (tok.kind == TokKind::LBrace) {
            (void)consume(true);
            while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
                if (peek(true).kind == TokKind::Ellipsis) {
                    (void)consume(true);
                    parseBindingPattern();
                    (void)match(TokKind::Comma, true);
                    break;
                }
                if (peek(true).kind == TokKind::LBracket) {
                    (void)consume(true);
                    finalizeUnconsumedInputs(parseAssignment(true));
                    (void)expect(TokKind::RBracket, true);
                    if (expect(TokKind::Colon, true)) {
                        parseBindingPattern();
                    }
                } else {
                    Token key = consume(true);
                    if (key.kind != TokKind::Ident && key.kind != TokKind::String && key.kind != TokKind::Number) {
                        fail();
                        return;
                    }
                    if (peek(true).kind == TokKind::Colon) {
                        (void)consume(true);
                        parseBindingPattern();
                    } else if (key.kind == TokKind::Ident) {
                        boundNames_.insert(key.text);
                    }
                }
                if (peek(true).kind == TokKind::Assign) {
                    (void)consume(true);
                    finalizeUnconsumedInputs(parseAssignment(true));
                }
                if (!match(TokKind::Comma, true)) {
                    break;
                }
            }
            (void)expect(TokKind::RBrace, true);
            return;
        }
        if (tok.kind == TokKind::LBracket) {
            (void)consume(true);
            while (!failed_ && peek(true).kind != TokKind::RBracket && peek(true).kind != TokKind::Eof) {
                if (peek(true).kind == TokKind::Comma) {
                    (void)consume(true);
                    continue;
                }
                if (peek(true).kind == TokKind::Ellipsis) {
                    (void)consume(true);
                    parseBindingPattern();
                    (void)match(TokKind::Comma, true);
                    break;
                }
                parseBindingPattern();
                if (peek(true).kind == TokKind::Assign) {
                    (void)consume(true);
                    finalizeUnconsumedInputs(parseAssignment(true));
                }
                if (!match(TokKind::Comma, true)) {
                    break;
                }
            }
            (void)expect(TokKind::RBracket, true);
            return;
        }
        fail();
    }

    void parseFunction(bool isDecl, bool /*isAsync*/) {
        (void)consume(true); // 'function'
        (void)match(TokKind::Star, true); // optional generator '*'
        if (peek(true).kind == TokKind::Ident) {
            boundNames_.insert(consume(true).text);
        } else if (isDecl) {
            // export default function() {} is allowed without name
        }
        parseParamListAndBody();
    }

    void parseParamListAndBody() {
        if (!expect(TokKind::LParen, true)) {
            return;
        }
        while (!failed_ && peek(true).kind != TokKind::RParen && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Ellipsis) {
                (void)consume(true);
                parseBindingPattern();
                (void)match(TokKind::Comma, true);
                break;
            }
            parseBindingPattern();
            if (peek(true).kind == TokKind::Assign) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(true));
            }
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        if (!expect(TokKind::RParen, true)) {
            return;
        }
        ++functionDepth_;
        parseBlock();
        --functionDepth_;
    }

    void parseClass(bool /*isDecl*/) {
        if (failed_) {
            return;
        }
        DepthGuard guard(*this);
        if (!guard) {
            return;
        }
        (void)consume(true); // 'class'
        if (peek(true).kind == TokKind::Ident && !peek(true).isKeyword("extends")) {
            boundNames_.insert(consume(true).text);
        }
        if (peek(true).isKeyword("extends")) {
            (void)consume(true);
            finalizeUnconsumedInputs(parseLeftHandSide());
        }
        if (!expect(TokKind::LBrace, true)) {
            return;
        }
        while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Semicolon) {
                (void)consume(true);
                continue;
            }
            if (peek(true).isIdent("static")) {
                const SavedPos saved = savePos();
                (void)consume(true);
                if (peek(true).kind == TokKind::LBrace) {
                    // Static initialization block
                    ++functionDepth_;
                    parseBlock();
                    --functionDepth_;
                    continue;
                }
                if (peek(true).kind == TokKind::LParen || peek(true).kind == TokKind::Assign ||
                    peek(true).kind == TokKind::Semicolon) {
                    restorePos(saved);
                }
            }
            // Optional async / get / set / * modifiers
            if (peek(true).isIdent("async") || peek(true).isIdent("get") || peek(true).isIdent("set")) {
                const SavedPos saved = savePos();
                (void)consume(true);
                if (peek(true).kind == TokKind::LParen || peek(true).kind == TokKind::Assign ||
                    peek(true).kind == TokKind::Semicolon || peek(true).kind == TokKind::RBrace) {
                    restorePos(saved);
                }
            }
            (void)match(TokKind::Star, true);
            // Property / method name
            if (peek(true).kind == TokKind::LBracket) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(true));
                (void)expect(TokKind::RBracket, true);
            } else {
                const Token name = consume(true);
                if (name.kind != TokKind::Ident && name.kind != TokKind::PrivateIdent &&
                    name.kind != TokKind::String && name.kind != TokKind::Number) {
                    fail();
                    return;
                }
            }
            if (peek(true).kind == TokKind::LParen) {
                parseParamListAndBody();
            } else if (peek(true).kind == TokKind::Assign) {
                (void)consume(true);
                ++functionDepth_;
                finalizeUnconsumedInputs(parseAssignment(true));
                --functionDepth_;
                consumeOptionalSemicolon();
            } else {
                consumeOptionalSemicolon();
            }
        }
        (void)expect(TokKind::RBrace, true);
    }

    // ── Expressions ─────────────────────────────────────────────────────────

    ExprInfo parseExpression(bool allowIn) {
        ExprInfo first = parseAssignment(allowIn);
        if (failed_ || peek(false).kind != TokKind::Comma) {
            return first;
        }
        finalizeUnconsumedInputs(first);
        while (!failed_ && peek(false).kind == TokKind::Comma) {
            (void)consume(true);
            finalizeUnconsumedInputs(parseAssignment(allowIn));
        }
        return ExprInfo::makeOpaque();
    }

    // Speculatively check if `(` ... `) =>` or `async (` ... `) =>` is an arrow function.
    // Uses grammar-aware formal parameter parsing with full lexer + analysis snapshot/restore (ASTRA-DOC-CPP-119).
    bool tryParseArrowFunction(bool allowIn) {
        const SavedSnapshot snap = saveSnapshot();
        if (peek(true).isKeyword("async")) {
            (void)consume(true);
            if (peek(true).newlineBefore) {
                restoreSnapshot(snap);
                return false;
            }
            if (peek(true).kind == TokKind::Ident) {
                const Token param = consume(true);
                if (!peek(false).newlineBefore && peek(false).kind == TokKind::Arrow) {
                    (void)consume(true);
                    boundNames_.insert(param.text);
                    parseArrowBody(allowIn);
                    return true;
                }
                restoreSnapshot(snap);
                return false;
            }
            if (peek(true).kind != TokKind::LParen) {
                restoreSnapshot(snap);
                return false;
            }
        } else if (peek(true).kind == TokKind::Ident) {
            const Token param = consume(true);
            if (!peek(false).newlineBefore && peek(false).kind == TokKind::Arrow) {
                (void)consume(true);
                boundNames_.insert(param.text);
                parseArrowBody(allowIn);
                return true;
            }
            restoreSnapshot(snap);
            return false;
        } else if (peek(true).kind != TokKind::LParen) {
            return false;
        }

        // Grammar-aware formal parameter parse with defaults (handles division, regex, templates).
        (void)consume(true); // '('
        while (!failed_ && peek(true).kind != TokKind::RParen && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Ellipsis) {
                (void)consume(true);
                parseBindingPattern();
                (void)match(TokKind::Comma, true);
                break;
            }
            parseBindingPattern();
            if (failed_) {
                break;
            }
            if (peek(false).kind == TokKind::Assign) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(true));
            }
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        if (failed_ || peek(true).kind != TokKind::RParen) {
            restoreSnapshot(snap);
            return false;
        }
        (void)consume(true); // ')'
        const Token& afterParen = peek(false);
        if (afterParen.newlineBefore || afterParen.kind != TokKind::Arrow) {
            restoreSnapshot(snap);
            return false;
        }
        (void)consume(true); // '=>'
        parseArrowBody(allowIn);
        return true;
    }

    void parseArrowBody(bool allowIn) {
        ++functionDepth_;
        if (peek(true).kind == TokKind::LBrace) {
            parseBlock();
        } else {
            finalizeUnconsumedInputs(parseAssignment(allowIn));
        }
        --functionDepth_;
    }

    ExprInfo parseAssignment(bool allowIn) {
        if (failed_) {
            return ExprInfo::makeOpaque();
        }
        DepthGuard guard(*this);
        if (!guard) {
            return ExprInfo::makeOpaque();
        }
        if (peek(true).isKeyword("yield")) {
            const SavedPos saved = savePos();
            (void)consume(true);
            const Token& after = peek(true);
            if (!after.newlineBefore && after.kind != TokKind::Semicolon &&
                after.kind != TokKind::RBrace && after.kind != TokKind::RParen &&
                after.kind != TokKind::RBracket && after.kind != TokKind::Comma &&
                after.kind != TokKind::Colon && after.kind != TokKind::Dot &&
                after.kind != TokKind::LParen && after.kind != TokKind::Eof) {
                (void)match(TokKind::Star, true);
                finalizeUnconsumedInputs(parseAssignment(allowIn));
                return ExprInfo::makeOpaque();
            }
            restorePos(saved);
        }

        if (tryParseArrowFunction(allowIn)) {
            return ExprInfo::makeNotAnObject();
        }

        ExprInfo left = parseConditional(allowIn);
        if (failed_) {
            return ExprInfo::makeOpaque();
        }

        const TokKind op = peek(false).kind;
        if (op == TokKind::Assign || op == TokKind::CompoundAssign) {
            if (left.isAssignablePattern) {
                for (const auto& name : left.patternNames) {
                    boundNames_.insert(name);
                }
            } else {
                finalizeUnconsumedInputs(left);
            }
            (void)consume(true);
            finalizeUnconsumedInputs(parseAssignment(allowIn));
            return ExprInfo::makeOpaque();
        }

        return left;
    }

    ExprInfo parseConditional(bool allowIn) {
        ExprInfo test = parseBinary(allowIn, 0);
        if (failed_ || peek(false).kind != TokKind::Question) {
            return test;
        }
        finalizeUnconsumedInputs(test);
        (void)consume(true); // '?'
        ExprInfo cons = parseAssignment(true);
        finalizeUnconsumedInputs(cons);
        if (!expect(TokKind::Colon, true)) {
            return ExprInfo::makeOpaque();
        }
        ExprInfo alt = parseAssignment(allowIn);
        finalizeUnconsumedInputs(alt);

        ExprInfo out;
        out.shapes.reserve(cons.shapes.size() + alt.shapes.size());
        for (auto& s : cons.shapes) {
            out.shapes.push_back(std::move(s));
        }
        for (auto& s : alt.shapes) {
            out.shapes.push_back(std::move(s));
        }
        return out;
    }

    int binaryPrecedence(const Token& tok, bool allowIn) const noexcept {
        switch (tok.kind) {
            case TokKind::QuestionQuestion: return 1;
            case TokKind::BinaryOp: {
                const std::string_view t = tok.text;
                if (t == "||") return 2;
                if (t == "&&") return 3;
                if (t == "|") return 4;
                if (t == "^") return 5;
                if (t == "&") return 6;
                if (t == "==" || t == "!=" || t == "===" || t == "!==") return 7;
                if (t == "<" || t == "<=" || t == ">" || t == ">=") return 8;
                if (t == "<<" || t == ">>" || t == ">>>") return 9;
                if (t == "**") return 12;
                return 0;
            }
            case TokKind::Ident:
                if (!tok.escaped && (tok.text == "instanceof" || (allowIn && tok.text == "in"))) {
                    return 8;
                }
                return 0;
            case TokKind::Plus:
            case TokKind::Minus:
                return 10;
            case TokKind::Star:
            case TokKind::Slash:
            case TokKind::Percent:
                return 11;
            default:
                return 0;
        }
    }

    ExprInfo parseBinary(bool allowIn, int minPrec) {
        if (failed_) {
            return ExprInfo::makeOpaque();
        }
        DepthGuard guard(*this);
        if (!guard) {
            return ExprInfo::makeOpaque();
        }
        ExprInfo left = parseUnary();
        while (!failed_) {
            const Token& tok = peek(false);
            const int prec = binaryPrecedence(tok, allowIn);
            if (prec == 0 || prec < minPrec) {
                break;
            }
            const bool rightAssoc = (tok.kind == TokKind::BinaryOp && tok.text == "**");
            finalizeUnconsumedInputs(left);
            (void)consume(false);
            ExprInfo right = parseBinary(allowIn, rightAssoc ? prec : prec + 1);
            finalizeUnconsumedInputs(right);
            left = ExprInfo::makeOpaque();
        }
        return left;
    }

    ExprInfo parseUnary() {
        // Iterative unary prefix chain with depth limit (ASTRA-DOC-CPP-8)
        int unaryCount = 0;
        while (!failed_) {
            const Token& tok = peek(true);
            if (tok.kind == TokKind::UnaryOp || tok.kind == TokKind::Plus || tok.kind == TokKind::Minus ||
                tok.kind == TokKind::PlusPlus || tok.kind == TokKind::MinusMinus ||
                tok.isKeyword("typeof") || tok.isKeyword("void") ||
                tok.isKeyword("delete") || tok.isKeyword("await")) {
                if (depth_ + unaryCount >= kMaxParseDepth) {
                    fail();
                    return ExprInfo::makeOpaque();
                }
                ++unaryCount;
                (void)consume(true);
                continue;
            }
            break;
        }
        ExprInfo expr = parseLeftHandSide();
        if (unaryCount > 0) {
            finalizeUnconsumedInputs(expr);
            return ExprInfo::makeOpaque();
        }
        if (!failed_) {
            const Token& post = peek(false);
            if (!post.newlineBefore && (post.kind == TokKind::PlusPlus || post.kind == TokKind::MinusMinus)) {
                finalizeUnconsumedInputs(expr);
                (void)consume(false);
                return ExprInfo::makeOpaque();
            }
        }
        return expr;
    }

    ExprInfo parseLeftHandSide() {
        if (failed_) {
            return ExprInfo::makeOpaque();
        }
        DepthGuard guard(*this);
        if (!guard) {
            return ExprInfo::makeOpaque();
        }
        if (peek(true).isKeyword("new")) {
            (void)consume(true);
            if (peek(false).kind == TokKind::Dot) {
                // new.target
                (void)consume(false);
                (void)consume(false);
                return parsePostfix(ExprInfo::makeOpaque());
            }
            ExprInfo callee = parseMember(false);
            finalizeUnconsumedInputs(callee);
            if (peek(false).kind == TokKind::LParen) {
                (void)parseCallArguments();
            }
            return parsePostfix(ExprInfo::makeOpaque());
        }
        return parseMember(true);
    }

    ExprInfo parseMember(bool allowCall) {
        ExprInfo expr = parsePrimary();
        return parsePostfix(std::move(expr), allowCall);
    }

    std::vector<ExprInfo> parseCallArguments() {
        std::vector<ExprInfo> args;
        (void)expect(TokKind::LParen, true);
        while (!failed_ && peek(true).kind != TokKind::RParen && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Ellipsis) {
                (void)consume(true);
                ExprInfo spread = parseAssignment(true);
                finalizeUnconsumedInputs(spread);
                args.push_back(ExprInfo::makeOpaque());
            } else {
                ExprInfo arg = parseAssignment(true);
                finalizeUnconsumedInputs(arg);
                args.push_back(std::move(arg));
            }
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        (void)expect(TokKind::RParen, false);
        return args;
    }

    ExprInfo parsePostfix(ExprInfo expr, bool allowCall = true) {
        while (!failed_) {
            const Token& tok = peek(false);
            if (tok.kind == TokKind::Dot || tok.kind == TokKind::QuestionDot) {
                const bool optional = (tok.kind == TokKind::QuestionDot);
                (void)consume(false);
                if (optional && peek(true).kind == TokKind::LBracket) {
                    // `expr?.[prop]`
                    (void)consume(true);
                    ExprInfo idx = parseExpression(true);
                    finalizeUnconsumedInputs(idx);
                    (void)expect(TokKind::RBracket, false);
                    expr = handleComputedMember(expr, idx);
                    continue;
                }
                if (optional && allowCall && peek(true).kind == TokKind::LParen) {
                    // `expr?.(args)` — record call site before parsing nested arguments (ASTRA-DOC-CPP-121)
                    const std::size_t outIdx = outputCallSites_.size();
                    const std::size_t streamIdx = streamCallSites_.size();
                    const std::size_t callPos = tok.startPos;
                    const bool isOutCall = expr.isBareIdent && (expr.identName == "emit" || expr.identName == "output");
                    const bool isStreamCall = (expr.isBareIdent && expr.identName == "stream") ||
                                              (expr.isStreamMember && (expr.streamMethod == "first" || expr.streamMethod == "open"));
                    if (isOutCall) {
                        outputCallSites_.push_back(CallSite{callPos, {}});
                    } else if (isStreamCall) {
                        streamCallSites_.push_back(CallSite{callPos, {}});
                    }
                    auto args = parseCallArguments();
                    handleCall(expr, args, outIdx, streamIdx, isOutCall, isStreamCall);
                    expr = ExprInfo::makeOpaque();
                    continue;
                }
                const Token prop = consume(false);
                if (prop.kind != TokKind::Ident && prop.kind != TokKind::PrivateIdent) {
                    fail();
                    return ExprInfo::makeOpaque();
                }
                expr = handleDotMember(expr, prop);
                continue;
            }
            if (tok.kind == TokKind::LBracket) {
                (void)consume(true);
                ExprInfo idx = parseExpression(true);
                finalizeUnconsumedInputs(idx);
                (void)expect(TokKind::RBracket, false);
                expr = handleComputedMember(expr, idx);
                continue;
            }
            if (allowCall && tok.kind == TokKind::LParen) {
                const std::size_t outIdx = outputCallSites_.size();
                const std::size_t streamIdx = streamCallSites_.size();
                const std::size_t callPos = tok.startPos;
                const bool isOutCall = expr.isBareIdent && (expr.identName == "emit" || expr.identName == "output");
                const bool isStreamCall = (expr.isBareIdent && expr.identName == "stream") ||
                                          (expr.isStreamMember && (expr.streamMethod == "first" || expr.streamMethod == "open"));
                if (isOutCall) {
                    outputCallSites_.push_back(CallSite{callPos, {}});
                } else if (isStreamCall) {
                    streamCallSites_.push_back(CallSite{callPos, {}});
                }
                auto args = parseCallArguments();
                handleCall(expr, args, outIdx, streamIdx, isOutCall, isStreamCall);
                expr = ExprInfo::makeOpaque();
                continue;
            }
            if (tok.kind == TokKind::TemplateNoSub || tok.kind == TokKind::TemplateHead) {
                // Tagged template literal: `tag`...``
                finalizeUnconsumedInputs(expr);
                (void)parseTemplateLiteral();
                expr = ExprInfo::makeOpaque();
                continue;
            }
            break;
        }
        return expr;
    }

    ExprInfo handleDotMember(const ExprInfo& obj, const Token& prop) {
        if (obj.isBareIdent && obj.identName == "inputs" && prop.kind == TokKind::Ident) {
            appendUnique(inputsRead_, prop.text);
            return ExprInfo::makeOpaque();
        }
        if (obj.isBareIdent && obj.identName == "stream" && prop.kind == TokKind::Ident) {
            ExprInfo out = ExprInfo::makeOpaque();
            out.isStreamMember = true;
            out.streamMethod = prop.text;
            return out;
        }
        finalizeUnconsumedInputs(obj);
        return ExprInfo::makeOpaque();
    }

    ExprInfo handleComputedMember(const ExprInfo& obj, const ExprInfo& idx) {
        if (obj.isBareIdent && obj.identName == "inputs") {
            if (idx.isStringLiteral) {
                appendUnique(inputsRead_, idx.stringValue);
            } else {
                inputsOpaque_ = true;
            }
            return ExprInfo::makeOpaque();
        }
        finalizeUnconsumedInputs(obj);
        return ExprInfo::makeOpaque();
    }

    void handleCall(
        const ExprInfo& callee,
        const std::vector<ExprInfo>& args,
        std::size_t outIdx,
        std::size_t streamIdx,
        bool isOutCall,
        bool isStreamCall) {
        finalizeUnconsumedInputs(callee);
        if (callee.isBareIdent) {
            if (callee.identName == "emit" || callee.identName == "output") {
                if (!args.empty() && args[0].isStringLiteral) {
                    if (isOutCall && outIdx < outputCallSites_.size()) {
                        outputCallSites_[outIdx].name = args[0].stringValue;
                    }
                } else {
                    outputCallNonLiteral_ = true;
                    if (isOutCall && outIdx < outputCallSites_.size()) {
                        outputCallSites_[outIdx].name.clear();
                    }
                }
                return;
            }
            if (callee.identName == "stream") {
                if (!args.empty() && args[0].isStringLiteral) {
                    if (isStreamCall && streamIdx < streamCallSites_.size()) {
                        streamCallSites_[streamIdx].name = args[0].stringValue;
                    }
                } else {
                    streamNonLiteral_ = true;
                    if (isStreamCall && streamIdx < streamCallSites_.size()) {
                        streamCallSites_[streamIdx].name.clear();
                    }
                }
                return;
            }
        }
        if (callee.isStreamMember) {
            if (callee.streamMethod == "any") {
                streamUsesAny_ = true;
            } else if (callee.streamMethod == "first" || callee.streamMethod == "open") {
                if (!args.empty() && args[0].isStringLiteral) {
                    if (isStreamCall && streamIdx < streamCallSites_.size()) {
                        streamCallSites_[streamIdx].name = args[0].stringValue;
                    }
                } else {
                    streamNonLiteral_ = true;
                    if (isStreamCall && streamIdx < streamCallSites_.size()) {
                        streamCallSites_[streamIdx].name.clear();
                    }
                }
            }
        }
    }

    ExprInfo parsePrimary() {
        const Token& tok = peek(true);
        if (tok.kind == TokKind::Error || tok.kind == TokKind::Eof) {
            fail();
            return ExprInfo::makeOpaque();
        }
        if (tok.kind == TokKind::String) {
            Token s = consume(true);
            ExprInfo info = ExprInfo::makeNotAnObject();
            info.isStringLiteral = true;
            info.stringValue = std::move(s.text);
            return info;
        }
        if (tok.kind == TokKind::Number || tok.kind == TokKind::Regex) {
            (void)consume(true);
            return ExprInfo::makeNotAnObject();
        }
        if (tok.kind == TokKind::TemplateNoSub || tok.kind == TokKind::TemplateHead) {
            return parseTemplateLiteral();
        }
        if (tok.isKeyword("true") || tok.isKeyword("false") || tok.isKeyword("null")) {
            (void)consume(true);
            return ExprInfo::makeNotAnObject();
        }
        if (tok.isKeyword("this") || tok.isKeyword("super")) {
            (void)consume(true);
            return ExprInfo::makeOpaque();
        }
        if (tok.isKeyword("function")) {
            parseFunction(false, false);
            return ExprInfo::makeNotAnObject();
        }
        if (tok.isKeyword("async")) {
            const SavedPos saved = savePos();
            (void)consume(true);
            if (!peek(true).newlineBefore && peek(true).isKeyword("function")) {
                parseFunction(false, true);
                return ExprInfo::makeNotAnObject();
            }
            restorePos(saved);
        }
        if (tok.isKeyword("class")) {
            parseClass(false);
            return ExprInfo::makeOpaque();
        }
        if (tok.kind == TokKind::LBrace) {
            return parseObjectLiteral();
        }
        if (tok.kind == TokKind::LBracket) {
            return parseArrayLiteral();
        }
        if (tok.kind == TokKind::LParen) {
            (void)consume(true);
            ExprInfo inner = parseExpression(true);
            (void)expect(TokKind::RParen, false);
            return inner;
        }
        if (tok.kind == TokKind::Ident || tok.kind == TokKind::PrivateIdent) {
            Token id = consume(true);
            ExprInfo info = ExprInfo::makeOpaque();
            if (id.kind == TokKind::Ident) {
                info.isBareIdent = true;
                info.identName = id.text;
                if (id.text == "inputs") {
                    info.isUnconsumedInputs = true;
                }
                info.isAssignablePattern = true;
                info.patternNames.push_back(id.text);
            }
            return info;
        }

        fail();
        return ExprInfo::makeOpaque();
    }

    ExprInfo parseTemplateLiteral() {
        Token tok = consume(true);
        if (tok.kind == TokKind::TemplateNoSub) {
            return ExprInfo::makeNotAnObject();
        }
        while (!failed_ && (tok.kind == TokKind::TemplateHead || tok.kind == TokKind::TemplateMiddle)) {
            finalizeUnconsumedInputs(parseExpression(true));
            if (peek(true).kind != TokKind::RBrace) {
                fail();
                return ExprInfo::makeNotAnObject();
            }
            (void)consume(true); // consume '}'
            tok = lex_.nextTemplateContinuation();
            if (tok.kind == TokKind::Error) {
                fail();
                return ExprInfo::makeNotAnObject();
            }
        }
        return ExprInfo::makeNotAnObject();
    }

    ExprInfo parseArrayLiteral() {
        (void)consume(true); // '['
        ExprInfo info = ExprInfo::makeNotAnObject();
        info.isAssignablePattern = true;
        while (!failed_ && peek(true).kind != TokKind::RBracket && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Comma) {
                (void)consume(true);
                continue;
            }
            if (peek(true).kind == TokKind::Ellipsis) {
                (void)consume(true);
                ExprInfo elem = parseAssignment(true);
                if (elem.isAssignablePattern) {
                    for (const auto& n : elem.patternNames) {
                        info.patternNames.push_back(n);
                    }
                }
                finalizeUnconsumedInputs(elem);
            } else {
                ExprInfo elem = parseAssignment(true);
                if (elem.isAssignablePattern) {
                    for (const auto& n : elem.patternNames) {
                        info.patternNames.push_back(n);
                    }
                }
                finalizeUnconsumedInputs(elem);
            }
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        (void)expect(TokKind::RBracket, false);
        return info;
    }

    ExprInfo parseObjectLiteral() {
        (void)consume(true); // '{'
        ReturnShape shape;
        shape.opaque = false;
        shape.notAnObject = false;
        std::vector<std::string> patternNames;
        bool canBePattern = true;

        while (!failed_ && peek(true).kind != TokKind::RBrace && peek(true).kind != TokKind::Eof) {
            if (peek(true).kind == TokKind::Ellipsis) {
                (void)consume(true);
                ExprInfo spread = parseAssignment(true);
                if (spread.isAssignablePattern) {
                    for (const auto& n : spread.patternNames) {
                        patternNames.push_back(n);
                    }
                }
                finalizeUnconsumedInputs(spread);
                shape.opaque = true;
                if (!match(TokKind::Comma, true)) {
                    break;
                }
                continue;
            }

            // Optional method modifiers: async, get, set, *
            bool isModifier = false;
            if (peek(true).isIdent("async") || peek(true).isIdent("get") || peek(true).isIdent("set")) {
                const SavedPos saved = savePos();
                (void)consume(true);
                const TokKind after = peek(true).kind;
                if (after != TokKind::Colon && after != TokKind::Comma &&
                    after != TokKind::RBrace && after != TokKind::LParen && after != TokKind::Assign) {
                    isModifier = true;
                } else {
                    restorePos(saved);
                }
            }
            if (peek(true).kind == TokKind::Star) {
                (void)consume(true);
                isModifier = true;
            }

            bool keyIsStaticIdent = false;
            bool keyIsStringLit = false;
            std::string keyName;
            bool computed = false;

            if (peek(true).kind == TokKind::LBracket) {
                computed = true;
                (void)consume(true);
                ExprInfo keyExpr = parseAssignment(true);
                finalizeUnconsumedInputs(keyExpr);
                (void)expect(TokKind::RBracket, true);
                if (keyExpr.isStringLiteral) {
                    keyIsStringLit = true;
                    keyName = keyExpr.stringValue;
                }
            } else {
                Token key = consume(true);
                if (key.kind == TokKind::Ident) {
                    keyIsStaticIdent = true;
                    keyName = std::move(key.text);
                } else if (key.kind == TokKind::String) {
                    keyIsStringLit = true;
                    keyName = std::move(key.text);
                } else if (key.kind == TokKind::Number) {
                    // Numeric key in ReturnShape -> opaque in code-analysis.ts
                } else {
                    fail();
                    return ExprInfo::makeOpaque();
                }
            }

            // Record key into ReturnShape matching code-analysis.ts `objectKeys`:
            // Identifier && !computed -> add key
            // Literal && isString -> add key (even if computed, matching code-analysis.ts line 272)
            // Otherwise -> opaque = true
            if ((keyIsStaticIdent && !computed) || keyIsStringLit) {
                appendUnique(shape.keys, keyName);
            } else {
                shape.opaque = true;
            }

            if (peek(true).kind == TokKind::LParen) {
                // Object method shorthand: `foo(x) { ... }`
                canBePattern = false;
                parseParamListAndBody();
            } else if (peek(true).kind == TokKind::Colon) {
                (void)consume(true);
                ExprInfo val = parseAssignment(true);
                if (val.isAssignablePattern) {
                    for (const auto& n : val.patternNames) {
                        patternNames.push_back(n);
                    }
                }
                finalizeUnconsumedInputs(val);
            } else if (peek(true).kind == TokKind::Assign) {
                // Destructuring default in assignment pattern: `({ a = 1 } = obj)`
                if (keyIsStaticIdent) {
                    patternNames.push_back(keyName);
                }
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(true));
            } else {
                // Shorthand property `{ foo }`
                if (isModifier || !keyIsStaticIdent) {
                    fail();
                    return ExprInfo::makeOpaque();
                }
                patternNames.push_back(keyName);
                // Shorthand `{ inputs }` reads the entire inputs object (ASTRA-DOC-CPP-122)
                if (keyName == "inputs") {
                    inputsOpaque_ = true;
                }
            }

            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        (void)expect(TokKind::RBrace, false);

        ExprInfo out;
        out.shapes.push_back(std::move(shape));
        out.isAssignablePattern = canBePattern;
        out.patternNames = std::move(patternNames);
        return out;
    }

    Lexer lex_;
    LexerState lookStartState_{};
    bool hasLook_ = false;
    bool lookAllowRegex_ = false;
    Token lookTok_;
    std::uint64_t consumedCount_ = 0;
    bool failed_ = false;
    int depth_ = 0;
    int functionDepth_ = 0;

    std::unordered_set<std::string> boundNames_;
    std::vector<std::string> inputsRead_;
    bool inputsOpaque_ = false;
    std::vector<CallSite> streamCallSites_;
    std::vector<std::string> streamNames_;
    bool streamNonLiteral_ = false;
    bool streamUsesAny_ = false;
    std::vector<CallSite> outputCallSites_;
    std::vector<std::string> outputCallNames_;
    bool outputCallNonLiteral_ = false;
    std::vector<std::vector<ReturnShape>> topLevelReturnShapes_;
};

} // namespace

bool isUserCodeHandleName(std::string_view name) noexcept {
    if (name.empty()) {
        return false;
    }
    for (const auto own : kCodeNodeOwnProperties) {
        if (name == own) {
            return false;
        }
    }
    return true;
}

CodeAnalysisResult analyzeCodeBody(std::string_view code) {
    Parser parser(code);
    return parser.parse();
}

std::vector<std::string> inferredCodeInputNames(std::string_view code) {
    return analyzeCodeBody(code).inferredInputs;
}

std::vector<std::string> inferredCodeOutputNames(std::string_view code) {
    return analyzeCodeBody(code).inferredOutputs;
}

} // namespace nodetool::document_cores::workflow

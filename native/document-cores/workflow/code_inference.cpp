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

void appendUtf8(std::string& out, std::uint32_t cp) {
    if (cp <= 0x7FU) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7FFU) {
        out.push_back(static_cast<char>(0xC0U | (cp >> 6U)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else if (cp <= 0xFFFFU) {
        out.push_back(static_cast<char>(0xE0U | (cp >> 12U)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    } else if (cp <= 0x10FFFFU) {
        out.push_back(static_cast<char>(0xF0U | (cp >> 18U)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 12U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | ((cp >> 6U) & 0x3FU)));
        out.push_back(static_cast<char>(0x80U | (cp & 0x3FU)));
    }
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

bool isAsciiAlpha(char c) noexcept {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

bool isAsciiDigit(char c) noexcept {
    return c >= '0' && c <= '9';
}

bool isIdentStartByte(unsigned char c) noexcept {
    return isAsciiAlpha(static_cast<char>(c)) || c == '_' || c == '$' || c >= 0x80U;
}

bool isIdentPartByte(unsigned char c) noexcept {
    return isIdentStartByte(c) || isAsciiDigit(static_cast<char>(c));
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
            return Token{TokKind::Error, "unterminated comment", newlineBefore, false};
        }
        if (pos_ >= src_.size()) {
            return Token{TokKind::Eof, {}, newlineBefore, false};
        }

        const char c = src_[pos_];
        const unsigned char uc = static_cast<unsigned char>(c);

        // String literal
        if (c == '\'' || c == '"') {
            return readString(c, newlineBefore);
        }

        // Template literal start
        if (c == '`') {
            ++pos_;
            return readTemplateChunk(true, newlineBefore);
        }

        // Regex literal or division
        if (c == '/') {
            if (allowRegex) {
                return readRegex(newlineBefore);
            }
            if (pos_ + 1 < src_.size() && src_[pos_ + 1] == '=') {
                pos_ += 2;
                return Token{TokKind::CompoundAssign, "/=", newlineBefore, false};
            }
            ++pos_;
            return Token{TokKind::Slash, "/", newlineBefore, false};
        }

        // Number literal (including .5)
        if (isAsciiDigit(c) || (c == '.' && pos_ + 1 < src_.size() && isAsciiDigit(src_[pos_ + 1]))) {
            return readNumber(newlineBefore);
        }

        // Private identifier
        if (c == '#') {
            ++pos_;
            if (pos_ < src_.size() && (isIdentStartByte(static_cast<unsigned char>(src_[pos_])) || src_[pos_] == '\\')) {
                Token ident = readIdent(newlineBefore);
                if (ident.kind == TokKind::Error) {
                    return ident;
                }
                ident.kind = TokKind::PrivateIdent;
                return ident;
            }
            return Token{TokKind::Error, "invalid private identifier", newlineBefore, false};
        }

        // Identifier or keyword (including \u escape)
        if (isIdentStartByte(uc) || c == '\\') {
            return readIdent(newlineBefore);
        }

        // Punctuators
        return readPunctuator(newlineBefore);
    }

    // Called by parser right after consuming `}` that closes a `${ ... }` template interpolation.
    Token nextTemplateContinuation() {
        return readTemplateChunk(false, false);
    }

private:
    bool isLineTermAt(std::size_t idx) const noexcept {
        const unsigned char c = static_cast<unsigned char>(src_[idx]);
        if (c == '\n' || c == '\r') {
            return true;
        }
        // UTF-8 U+2028 (E2 80 A8) and U+2029 (E2 80 A9)
        if (c == 0xE2U && idx + 2 < src_.size() &&
            static_cast<unsigned char>(src_[idx + 1]) == 0x80U &&
            (static_cast<unsigned char>(src_[idx + 2]) == 0xA8U ||
             static_cast<unsigned char>(src_[idx + 2]) == 0xA9U)) {
            return true;
        }
        return false;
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
        } else if (src_[pos_] == '\n') {
            ++pos_;
        } else if (static_cast<unsigned char>(src_[pos_]) == 0xE2U && pos_ + 2 < src_.size()) {
            pos_ += 3;
        }
    }

    bool skipWhitespaceAndComments(bool& sawNewline) noexcept {
        while (pos_ < src_.size()) {
            const unsigned char c = static_cast<unsigned char>(src_[pos_]);
            if (c == ' ' || c == '\t' || c == '\v' || c == '\f') {
                ++pos_;
                continue;
            }
            if (isLineTermAt(pos_)) {
                sawNewline = true;
                advanceLineTerm();
                continue;
            }
            // UTF-8 NBSP (C2 A0) or BOM (EF BB BF)
            if (c == 0xC2U && pos_ + 1 < src_.size() && static_cast<unsigned char>(src_[pos_ + 1]) == 0xA0U) {
                pos_ += 2;
                continue;
            }
            if (c == 0xEFU && pos_ + 2 < src_.size() &&
                static_cast<unsigned char>(src_[pos_ + 1]) == 0xBBU &&
                static_cast<unsigned char>(src_[pos_ + 2]) == 0xBFU) {
                pos_ += 3;
                continue;
            }
            if (c == '/' && pos_ + 1 < src_.size()) {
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
                    appendUtf8(out, val);
                    return true;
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
                appendUtf8(out, static_cast<std::uint32_t>((h1 << 4) | h2));
                return true;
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
                appendUtf8(out, cp);
                return true;
            }
            default:
                out.push_back(esc);
                return true;
        }
    }

    Token readString(char quote, bool newlineBefore) {
        ++pos_; // skip opening quote
        std::string value;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c == quote) {
                ++pos_;
                return Token{TokKind::String, std::move(value), newlineBefore, false};
            }
            if (c == '\n' || c == '\r') {
                return Token{TokKind::Error, "unterminated string literal", newlineBefore, false};
            }
            if (c == '\\') {
                ++pos_;
                if (!readEscapeInto(value)) {
                    return Token{TokKind::Error, "invalid string escape", newlineBefore, false};
                }
                continue;
            }
            value.push_back(c);
            ++pos_;
        }
        return Token{TokKind::Error, "unterminated string literal", newlineBefore, false};
    }

    Token readTemplateChunk(bool isStart, bool newlineBefore) {
        std::string value;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (c == '`') {
                ++pos_;
                return Token{
                    isStart ? TokKind::TemplateNoSub : TokKind::TemplateTail,
                    std::move(value),
                    newlineBefore,
                    false};
            }
            if (c == '$' && pos_ + 1 < src_.size() && src_[pos_ + 1] == '{') {
                pos_ += 2;
                return Token{
                    isStart ? TokKind::TemplateHead : TokKind::TemplateMiddle,
                    std::move(value),
                    newlineBefore,
                    false};
            }
            if (c == '\\') {
                ++pos_;
                if (pos_ >= src_.size()) {
                    return Token{TokKind::Error, "unterminated template literal", newlineBefore, false};
                }
                // In tagged templates invalid escapes are allowed, but for normal
                // templates we tolerate any escape character without failing on tagged cases.
                if (src_[pos_] == 'n' || src_[pos_] == 'r' || src_[pos_] == 't' ||
                    src_[pos_] == '\\' || src_[pos_] == '`' || src_[pos_] == '$') {
                    value.push_back(src_[pos_++]);
                } else if (isLineTermAt(pos_)) {
                    advanceLineTerm();
                } else {
                    value.push_back(src_[pos_++]);
                }
                continue;
            }
            value.push_back(c);
            ++pos_;
        }
        return Token{TokKind::Error, "unterminated template literal", newlineBefore, false};
    }

    Token readRegex(bool newlineBefore) {
        ++pos_; // skip opening '/'
        bool inClass = false;
        bool closed = false;
        while (pos_ < src_.size()) {
            const char c = src_[pos_];
            if (isLineTermAt(pos_)) {
                return Token{TokKind::Error, "unterminated regex literal", newlineBefore, false};
            }
            if (c == '\\') {
                ++pos_;
                if (pos_ >= src_.size() || isLineTermAt(pos_)) {
                    return Token{TokKind::Error, "unterminated regex escape", newlineBefore, false};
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
            return Token{TokKind::Error, "unterminated regex literal", newlineBefore, false};
        }
        while (pos_ < src_.size() && isIdentPartByte(static_cast<unsigned char>(src_[pos_]))) {
            ++pos_;
        }
        return Token{TokKind::Regex, {}, newlineBefore, false};
    }

    Token readNumber(bool newlineBefore) {
        const std::size_t start = pos_;
        if (src_[pos_] == '0' && pos_ + 1 < src_.size()) {
            const char next = src_[pos_ + 1];
            if (next == 'x' || next == 'X') {
                pos_ += 2;
                while (pos_ < src_.size() && (hexVal(src_[pos_]) >= 0 || src_[pos_] == '_')) {
                    ++pos_;
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), newlineBefore, false};
            }
            if (next == 'b' || next == 'B') {
                pos_ += 2;
                while (pos_ < src_.size() && (src_[pos_] == '0' || src_[pos_] == '1' || src_[pos_] == '_')) {
                    ++pos_;
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), newlineBefore, false};
            }
            if (next == 'o' || next == 'O') {
                pos_ += 2;
                while (pos_ < src_.size() && ((src_[pos_] >= '0' && src_[pos_] <= '7') || src_[pos_] == '_')) {
                    ++pos_;
                }
                if (pos_ < src_.size() && src_[pos_] == 'n') {
                    ++pos_;
                }
                return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), newlineBefore, false};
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
                return Token{TokKind::Error, "invalid numeric exponent", newlineBefore, false};
            }
        } else if (pos_ < src_.size() && src_[pos_] == 'n') {
            ++pos_;
        }
        return Token{TokKind::Number, std::string(src_.substr(start, pos_ - start)), newlineBefore, false};
    }

    Token readIdent(bool newlineBefore) {
        std::string name;
        bool escaped = false;
        while (pos_ < src_.size()) {
            const unsigned char uc = static_cast<unsigned char>(src_[pos_]);
            if (uc == '\\') {
                if (pos_ + 1 >= src_.size() || src_[pos_ + 1] != 'u') {
                    return Token{TokKind::Error, "invalid identifier escape", newlineBefore, false};
                }
                pos_ += 2;
                std::uint32_t cp = 0;
                if (!readUnicodeEscape(cp)) {
                    return Token{TokKind::Error, "invalid unicode escape in identifier", newlineBefore, false};
                }
                appendUtf8(name, cp);
                escaped = true;
                continue;
            }
            // Stop at UTF-8 line separators (U+2028/U+2029), NBSP (U+00A0), BOM (U+FEFF)
            if (uc >= 0x80U) {
                if (isLineTermAt(pos_)) {
                    break;
                }
                if (uc == 0xC2U && pos_ + 1 < src_.size() && static_cast<unsigned char>(src_[pos_ + 1]) == 0xA0U) {
                    break;
                }
                if (uc == 0xEFU && pos_ + 2 < src_.size() &&
                    static_cast<unsigned char>(src_[pos_ + 1]) == 0xBBU &&
                    static_cast<unsigned char>(src_[pos_ + 2]) == 0xBFU) {
                    break;
                }
            }
            if (!isIdentPartByte(uc)) {
                break;
            }
            name.push_back(src_[pos_++]);
        }
        if (name.empty()) {
            return Token{TokKind::Error, "empty identifier", newlineBefore, false};
        }
        return Token{TokKind::Ident, std::move(name), newlineBefore, escaped};
    }

    Token readPunctuator(bool newlineBefore) {
        const std::size_t rem = src_.size() - pos_;
        const auto startsWith = [&](std::string_view p) {
            return rem >= p.size() && src_.substr(pos_, p.size()) == p;
        };

        // 4-char punctuators
        if (startsWith(">>>=")) {
            pos_ += 4;
            return Token{TokKind::CompoundAssign, ">>>=", newlineBefore, false};
        }
        // 3-char punctuators
        if (startsWith("...")) {
            pos_ += 3;
            return Token{TokKind::Ellipsis, "...", newlineBefore, false};
        }
        if (startsWith("===") || startsWith("!==") || startsWith(">>>")) {
            std::string s(src_.substr(pos_, 3));
            pos_ += 3;
            return Token{TokKind::BinaryOp, std::move(s), newlineBefore, false};
        }
        if (startsWith("<<=") || startsWith(">>=") || startsWith("**=") ||
            startsWith("&&=") || startsWith("||=") || startsWith("?" "?=")) {
            std::string s(src_.substr(pos_, 3));
            pos_ += 3;
            return Token{TokKind::CompoundAssign, std::move(s), newlineBefore, false};
        }
        // 2-char punctuators
        if (startsWith("=>")) {
            pos_ += 2;
            return Token{TokKind::Arrow, "=>", newlineBefore, false};
        }
        if (startsWith("?.")) {
            // `?.` followed by a digit is ternary `?` followed by `.5`, NOT optional chaining!
            if (rem >= 3 && isAsciiDigit(src_[pos_ + 2])) {
                ++pos_;
                return Token{TokKind::Question, "?", newlineBefore, false};
            }
            pos_ += 2;
            return Token{TokKind::QuestionDot, "?.", newlineBefore, false};
        }
        if (startsWith("??")) {
            pos_ += 2;
            return Token{TokKind::QuestionQuestion, "??", newlineBefore, false};
        }
        if (startsWith("++")) {
            pos_ += 2;
            return Token{TokKind::PlusPlus, "++", newlineBefore, false};
        }
        if (startsWith("--")) {
            pos_ += 2;
            return Token{TokKind::MinusMinus, "--", newlineBefore, false};
        }
        if (startsWith("==") || startsWith("!=") || startsWith("<=") || startsWith(">=") ||
            startsWith("&&") || startsWith("||") || startsWith("<<") || startsWith(">>") ||
            startsWith("**")) {
            std::string s(src_.substr(pos_, 2));
            pos_ += 2;
            return Token{TokKind::BinaryOp, std::move(s), newlineBefore, false};
        }
        if (startsWith("+=") || startsWith("-=") || startsWith("*=") || startsWith("%=") ||
            startsWith("&=") || startsWith("|=") || startsWith("^=")) {
            std::string s(src_.substr(pos_, 2));
            pos_ += 2;
            return Token{TokKind::CompoundAssign, std::move(s), newlineBefore, false};
        }

        // 1-char punctuators
        const char c = src_[pos_++];
        switch (c) {
            case '(': return Token{TokKind::LParen, "(", newlineBefore, false};
            case ')': return Token{TokKind::RParen, ")", newlineBefore, false};
            case '{': return Token{TokKind::LBrace, "{", newlineBefore, false};
            case '}': return Token{TokKind::RBrace, "}", newlineBefore, false};
            case '[': return Token{TokKind::LBracket, "[", newlineBefore, false};
            case ']': return Token{TokKind::RBracket, "]", newlineBefore, false};
            case '.': return Token{TokKind::Dot, ".", newlineBefore, false};
            case ';': return Token{TokKind::Semicolon, ";", newlineBefore, false};
            case ',': return Token{TokKind::Comma, ",", newlineBefore, false};
            case '?': return Token{TokKind::Question, "?", newlineBefore, false};
            case ':': return Token{TokKind::Colon, ":", newlineBefore, false};
            case '=': return Token{TokKind::Assign, "=", newlineBefore, false};
            case '!': return Token{TokKind::UnaryOp, "!", newlineBefore, false};
            case '~': return Token{TokKind::UnaryOp, "~", newlineBefore, false};
            case '+': return Token{TokKind::Plus, "+", newlineBefore, false};
            case '-': return Token{TokKind::Minus, "-", newlineBefore, false};
            case '*': return Token{TokKind::Star, "*", newlineBefore, false};
            case '%': return Token{TokKind::Percent, "%", newlineBefore, false};
            case '<':
            case '>':
            case '&':
            case '|':
            case '^':
                return Token{TokKind::BinaryOp, std::string(1, c), newlineBefore, false};
            default:
                return Token{TokKind::Error, "unexpected character", newlineBefore, false};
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
    struct SavedPos {
        LexerState lexState;
        bool hasLook = false;
        bool lookAllowRegex = false;
        Token lookTok;
    };

    SavedPos savePos() const {
        return SavedPos{lex_.save(), hasLook_, lookAllowRegex_, lookTok_};
    }

    void restorePos(const SavedPos& saved) {
        lex_.restore(saved.lexState);
        hasLook_ = saved.hasLook;
        lookAllowRegex_ = saved.lookAllowRegex;
        lookTok_ = saved.lookTok;
    }

    const Token& peek(bool allowRegex) {
        if (!hasLook_) {
            lookTok_ = lex_.next(allowRegex);
            lookAllowRegex_ = allowRegex;
            hasLook_ = true;
        } else if (lookAllowRegex_ != allowRegex) {
            // Re-lex only if `/` disambiguation could differ
            if (lookTok_.kind == TokKind::Slash || lookTok_.kind == TokKind::CompoundAssign ||
                lookTok_.kind == TokKind::Regex) {
                // Only happens if caller peeks with wrong allowRegex first; avoid by always passing right mode.
                lookAllowRegex_ = allowRegex;
            }
        }
        return lookTok_;
    }

    Token consume(bool allowRegex) {
        if (hasLook_) {
            hasLook_ = false;
            Token tok = std::move(lookTok_);
            lookTok_ = Token{};
            return tok;
        }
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

    void consumeOptionalSemicolon() {
        if (peek(true).kind == TokKind::Semicolon) {
            (void)consume(true);
        }
    }

    void finalizeUnconsumedInputs(const ExprInfo& expr) noexcept {
        if (expr.isUnconsumedInputs) {
            inputsOpaque_ = true;
        }
    }

    // ── Statements ──────────────────────────────────────────────────────────

    void parseStatement() {
        if (failed_ || !enterDepth()) {
            return;
        }
        const Token& tok = peek(true);
        if (tok.kind == TokKind::Error) {
            fail();
            leaveDepth();
            return;
        }
        if (tok.kind == TokKind::Semicolon) {
            (void)consume(true);
            leaveDepth();
            return;
        }
        if (tok.kind == TokKind::LBrace) {
            parseBlock();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("var") || tok.isKeyword("let") || tok.isKeyword("const")) {
            parseVarDeclaration(true);
            leaveDepth();
            return;
        }
        if (tok.isKeyword("function")) {
            parseFunction(true, false);
            leaveDepth();
            return;
        }
        if (tok.isKeyword("async")) {
            const SavedPos saved = savePos();
            (void)consume(true);
            const Token& after = peek(true);
            if (!after.newlineBefore && after.isKeyword("function")) {
                parseFunction(true, true);
                leaveDepth();
                return;
            }
            restorePos(saved);
        }
        if (tok.isKeyword("class")) {
            parseClass(true);
            leaveDepth();
            return;
        }
        if (tok.isKeyword("return")) {
            parseReturnStatement();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("if")) {
            parseIfStatement();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("for")) {
            parseForStatement();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("while")) {
            (void)consume(true);
            if (expect(TokKind::LParen, true)) {
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::RParen, false);
            }
            parseStatement();
            leaveDepth();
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
            consumeOptionalSemicolon();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("switch")) {
            parseSwitchStatement();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("try")) {
            parseTryStatement();
            leaveDepth();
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
            leaveDepth();
            return;
        }
        if (tok.isKeyword("break") || tok.isKeyword("continue")) {
            (void)consume(true);
            if (!peek(true).newlineBefore && peek(true).kind == TokKind::Ident) {
                (void)consume(true);
            }
            consumeOptionalSemicolon();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("debugger")) {
            (void)consume(true);
            consumeOptionalSemicolon();
            leaveDepth();
            return;
        }
        if (tok.isKeyword("with")) {
            (void)consume(true);
            if (expect(TokKind::LParen, true)) {
                finalizeUnconsumedInputs(parseExpression(true));
                (void)expect(TokKind::RParen, false);
            }
            parseStatement();
            leaveDepth();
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
                leaveDepth();
                return;
            }
        }
        if (tok.isKeyword("export")) {
            parseExportDeclaration();
            leaveDepth();
            return;
        }

        // Labeled statement: `ident: stmt`
        if (tok.kind == TokKind::Ident) {
            const SavedPos saved = savePos();
            (void)consume(true);
            if (peek(true).kind == TokKind::Colon) {
                (void)consume(true);
                parseStatement();
                leaveDepth();
                return;
            }
            restorePos(saved);
        }

        // Expression statement
        const SavedPos beforeExpr = savePos();
        finalizeUnconsumedInputs(parseExpression(true));
        if (!failed_ && savePos().lexState.pos == beforeExpr.lexState.pos) {
            fail();
        }
        consumeOptionalSemicolon();
        leaveDepth();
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
            parseVarDeclaration(false);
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
        if (peek(true).isKeyword("catch")) {
            (void)consume(true);
            if (peek(true).kind == TokKind::LParen) {
                (void)consume(true);
                parseBindingPattern();
                (void)expect(TokKind::RParen, true);
            }
            parseBlock();
        }
        if (peek(true).isKeyword("finally")) {
            (void)consume(true);
            parseBlock();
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

    void parseVarDeclaration(bool allowIn) {
        (void)consume(true); // var / let / const
        while (!failed_) {
            parseBindingPattern();
            if (failed_) {
                return;
            }
            if (peek(false).kind == TokKind::Assign) {
                (void)consume(true);
                finalizeUnconsumedInputs(parseAssignment(allowIn));
            }
            if (!match(TokKind::Comma, true)) {
                break;
            }
        }
        if (allowIn) {
            consumeOptionalSemicolon();
        }
    }

    void parseBindingPattern() {
        if (failed_ || !enterDepth()) {
            return;
        }
        const Token& tok = peek(true);
        if (tok.kind == TokKind::Ident) {
            boundNames_.insert(consume(true).text);
            leaveDepth();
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
                        leaveDepth();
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
            leaveDepth();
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
            leaveDepth();
            return;
        }
        fail();
        leaveDepth();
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
    bool tryParseArrowFunction(bool allowIn) {
        const SavedPos saved = savePos();
        if (peek(true).isKeyword("async")) {
            (void)consume(true);
            if (peek(true).newlineBefore) {
                restorePos(saved);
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
                restorePos(saved);
                return false;
            }
            if (peek(true).kind != TokKind::LParen) {
                restorePos(saved);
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
            restorePos(saved);
            return false;
        } else if (peek(true).kind != TokKind::LParen) {
            return false;
        }

        // Speculatively scan matching `)` and check for `=>` on same line.
        (void)consume(true); // '('
        int parenDepth = 1;
        int braceDepth = 0;
        int bracketDepth = 0;
        while (parenDepth > 0) {
            const Token t = consume(true);
            if (t.kind == TokKind::Eof || t.kind == TokKind::Error) {
                restorePos(saved);
                return false;
            }
            if (t.kind == TokKind::LParen) {
                ++parenDepth;
            } else if (t.kind == TokKind::RParen) {
                --parenDepth;
            } else if (t.kind == TokKind::LBrace) {
                ++braceDepth;
            } else if (t.kind == TokKind::RBrace) {
                if (braceDepth > 0) {
                    --braceDepth;
                }
            } else if (t.kind == TokKind::LBracket) {
                ++bracketDepth;
            } else if (t.kind == TokKind::RBracket) {
                if (bracketDepth > 0) {
                    --bracketDepth;
                }
            }
            if (t.kind == TokKind::TemplateHead || t.kind == TokKind::TemplateMiddle) {
                // Skip nested template cleanly by failing speculation if too complex, or handle via brace count
                restorePos(saved);
                return false;
            }
        }
        const Token& afterParen = peek(false);
        const bool isArrow = !afterParen.newlineBefore && afterParen.kind == TokKind::Arrow;
        restorePos(saved);
        if (!isArrow) {
            return false;
        }

        // Now parse for real as arrow function parameters + body!
        if (peek(true).isKeyword("async")) {
            (void)consume(true);
        }
        (void)expect(TokKind::LParen, true);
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
        (void)expect(TokKind::RParen, false);
        if (!expect(TokKind::Arrow, true)) {
            return true;
        }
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
        if (failed_ || !enterDepth()) {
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
                leaveDepth();
                return ExprInfo::makeOpaque();
            }
            restorePos(saved);
        }

        if (tryParseArrowFunction(allowIn)) {
            leaveDepth();
            return ExprInfo::makeNotAnObject();
        }

        ExprInfo left = parseConditional(allowIn);
        if (failed_) {
            leaveDepth();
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
            leaveDepth();
            return ExprInfo::makeOpaque();
        }

        leaveDepth();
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
        const Token& tok = peek(true);
        if (tok.kind == TokKind::UnaryOp || tok.kind == TokKind::Plus || tok.kind == TokKind::Minus ||
            tok.kind == TokKind::PlusPlus || tok.kind == TokKind::MinusMinus ||
            tok.isKeyword("typeof") || tok.isKeyword("void") ||
            tok.isKeyword("delete") || tok.isKeyword("await")) {
            (void)consume(true);
            ExprInfo arg = parseUnary();
            finalizeUnconsumedInputs(arg);
            return ExprInfo::makeOpaque();
        }
        ExprInfo expr = parseLeftHandSide();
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
                    // `expr?.(args)`
                    auto args = parseCallArguments();
                    handleCall(expr, args);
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
                auto args = parseCallArguments();
                handleCall(expr, args);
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

    void handleCall(const ExprInfo& callee, const std::vector<ExprInfo>& args) {
        finalizeUnconsumedInputs(callee);
        if (callee.isBareIdent) {
            if (callee.identName == "emit" || callee.identName == "output") {
                if (!args.empty() && args[0].isStringLiteral) {
                    appendUnique(outputCallNames_, args[0].stringValue);
                } else {
                    outputCallNonLiteral_ = true;
                }
                return;
            }
            if (callee.identName == "stream") {
                if (!args.empty() && args[0].isStringLiteral) {
                    appendUnique(streamNames_, args[0].stringValue);
                } else {
                    streamNonLiteral_ = true;
                }
                return;
            }
        }
        if (callee.isStreamMember) {
            if (callee.streamMethod == "any") {
                streamUsesAny_ = true;
            } else if (callee.streamMethod == "first" || callee.streamMethod == "open") {
                if (!args.empty() && args[0].isStringLiteral) {
                    appendUnique(streamNames_, args[0].stringValue);
                } else {
                    streamNonLiteral_ = true;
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
                // Note: `{ inputs }` shorthand does NOT mark inputsOpaque in code-analysis.ts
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
    bool hasLook_ = false;
    bool lookAllowRegex_ = false;
    Token lookTok_;
    bool failed_ = false;
    int depth_ = 0;
    int functionDepth_ = 0;

    std::unordered_set<std::string> boundNames_;
    std::vector<std::string> inputsRead_;
    bool inputsOpaque_ = false;
    std::vector<std::string> streamNames_;
    bool streamNonLiteral_ = false;
    bool streamUsesAny_ = false;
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

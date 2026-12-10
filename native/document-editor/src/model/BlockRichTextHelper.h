#pragma once
// Rich-text QTextDocument bridge for one formatted Markdown block delegate.
// Parses inline/block Markdown into QTextCharFormat/QTextBlockFormat runs and
// serializes deterministically back to Markdown without calling
// QTextDocument::toMarkdown().
//
// Thread affinity: UI thread only.

#include <QColor>
#include <QObject>
#include <QPointer>
#include <QQuickTextDocument>
#include <QString>
#include <QTextDocument>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nt::document_editor {

// Typed value return for BlockRichTextHelper::splitAtCursor().
// Thread affinity: thread-safe value type.
struct SplitResult {
    Q_GADGET
    QML_VALUE_TYPE(splitResult)
    Q_PROPERTY(QString before MEMBER before)
    Q_PROPERTY(QString after MEMBER after)

public:
    QString before;
    QString after;

    bool operator==(const SplitResult &) const = default;
};

// Attaches to a block delegate's QQuickTextDocument (or a QTextDocument in
// headless unit tests) and provides lossless Markdown <-> QTextDocument
// conversion, atomic inline formatting actions, live Markdown shortcuts, and
// caret boundary queries.
// Thread affinity: UI thread only.
class BlockRichTextHelper : public QObject {
    Q_OBJECT
    QML_NAMED_ELEMENT(BlockRichTextHelper)
    Q_PROPERTY(QQuickTextDocument *document READ document WRITE setDocument NOTIFY documentChanged)
    Q_PROPERTY(QString blockKind READ blockKind WRITE setBlockKind NOTIFY blockKindChanged)
    Q_PROPERTY(int headingLevel READ headingLevel WRITE setHeadingLevel NOTIFY headingLevelChanged)
    Q_PROPERTY(QString listType READ listType WRITE setListType NOTIFY listTypeChanged)
    Q_PROPERTY(bool darkTheme READ darkTheme WRITE setDarkTheme NOTIFY styleChanged)
    Q_PROPERTY(QColor linkColor READ linkColor WRITE setLinkColor NOTIFY styleChanged)
    Q_PROPERTY(QColor codeBgColor READ codeBgColor WRITE setCodeBgColor NOTIFY styleChanged)
    Q_PROPERTY(QString codeFontFamily READ codeFontFamily WRITE setCodeFontFamily NOTIFY styleChanged)
    Q_PROPERTY(qreal baseFontSize READ baseFontSize WRITE setBaseFontSize NOTIFY styleChanged)
    Q_PROPERTY(int cursorPosition READ cursorPosition WRITE setCursorPosition NOTIFY cursorPositionChanged)
    Q_PROPERTY(int selectionStart READ selectionStart WRITE setSelectionStart NOTIFY selectionChanged)
    Q_PROPERTY(int selectionEnd READ selectionEnd WRITE setSelectionEnd NOTIFY selectionChanged)
    Q_PROPERTY(bool bold READ bold NOTIFY formatStateChanged)
    Q_PROPERTY(bool italic READ italic NOTIFY formatStateChanged)
    Q_PROPERTY(bool strikethrough READ strikethrough NOTIFY formatStateChanged)
    Q_PROPERTY(bool inlineCode READ inlineCode NOTIFY formatStateChanged)
    Q_PROPERTY(QString linkUrl READ linkUrl NOTIFY formatStateChanged)

public:
    explicit BlockRichTextHelper(QObject *parent = nullptr);
    ~BlockRichTextHelper() override;
    Q_DISABLE_COPY_MOVE(BlockRichTextHelper)

    QQuickTextDocument *document() const { return m_document; }
    void setDocument(QQuickTextDocument *document);

    // Non-QML attachment for headless unit tests operating on QTextDocument.
    QTextDocument *textDocument() const { return m_textDocument; }
    void setTextDocument(QTextDocument *textDocument);

    QString blockKind() const { return m_blockKind; }
    void setBlockKind(const QString &blockKind);

    int headingLevel() const { return m_headingLevel; }
    void setHeadingLevel(int headingLevel);

    QString listType() const { return m_listType; }
    void setListType(const QString &listType);

    bool darkTheme() const { return m_darkTheme; }
    void setDarkTheme(bool darkTheme);

    QColor linkColor() const { return m_linkColor; }
    void setLinkColor(const QColor &linkColor);

    QColor codeBgColor() const { return m_codeBgColor; }
    void setCodeBgColor(const QColor &codeBgColor);

    QString codeFontFamily() const { return m_codeFontFamily; }
    void setCodeFontFamily(const QString &codeFontFamily);

    qreal baseFontSize() const { return m_baseFontSize; }
    void setBaseFontSize(qreal baseFontSize);

    int cursorPosition() const { return m_cursorPosition; }
    void setCursorPosition(int cursorPosition);

    int selectionStart() const { return m_selectionStart; }
    void setSelectionStart(int selectionStart);

    int selectionEnd() const { return m_selectionEnd; }
    void setSelectionEnd(int selectionEnd);

    bool bold() const { return m_bold; }
    bool italic() const { return m_italic; }
    bool strikethrough() const { return m_strikethrough; }
    bool inlineCode() const { return m_inlineCode; }
    QString linkUrl() const { return m_linkUrl; }

    // Markdown <-> QTextDocument conversion.
    Q_INVOKABLE void loadFromMarkdown(const QString &blockMarkdown);
    Q_INVOKABLE QString toMarkdown() const;

    // Formatting actions (atomic QTextCursor edit blocks).
    Q_INVOKABLE void toggleBold();
    Q_INVOKABLE void toggleItalic();
    Q_INVOKABLE void toggleStrikethrough();
    Q_INVOKABLE void toggleInlineCode();
    Q_INVOKABLE void setLink(const QString &url);
    Q_INVOKABLE void removeLink();
    Q_INVOKABLE bool checkMarkdownShortcut();

    // Caret boundary & splitting queries.
    Q_INVOKABLE bool isOnFirstVisualLine() const;
    Q_INVOKABLE bool isOnLastVisualLine() const;
    Q_INVOKABLE nt::document_editor::SplitResult splitAtCursor() const;

    // List metadata inspection for QML list delegates.
    Q_INVOKABLE int lineCount() const;
    Q_INVOKABLE QString lineListMarker(int line) const;
    Q_INVOKABLE int lineListNumber(int line) const;
    Q_INVOKABLE bool lineTaskChecked(int line) const;
    Q_INVOKABLE int lineIndent(int line) const;
    Q_INVOKABLE void toggleTaskAtLine(int line);

    // Pure helper exposed for testing block-start escaping (PRD R2).
    static QString escapeParagraphBlockStart(const QString &line);

signals:
    void documentChanged();
    void blockKindChanged();
    void headingLevelChanged();
    void listTypeChanged();
    void styleChanged();
    void cursorPositionChanged();
    void selectionChanged();
    void formatStateChanged();
    void blockTransformRequested(const QString &kind, int level, const QString &payload);
    void markdownEdited(const QString &markdown);

private:
    void attachTextDocument(QTextDocument *textDocument);
    void refreshFormatState();
    void restyleDocumentFormats();
    std::pair<int, int> activeRange() const;
    std::pair<int, int> linkSpanAt(int pos) const;
    QString serializeRange(int fromPos, int toPos, bool includePrefix) const;
    QString serializeBlockLine(const QTextBlock &block, int sliceStart, int sliceEnd, int &runningNumber) const;

    QPointer<QQuickTextDocument> m_document;
    QPointer<QTextDocument> m_textDocument;
    QMetaObject::Connection m_contentsChangedConnection;

    QString m_blockKind = QStringLiteral("paragraph");
    int m_headingLevel = 0;
    QString m_listType;
    bool m_darkTheme = true;
    QColor m_linkColor = QColor(QStringLiteral("#61afef"));
    QColor m_codeBgColor = QColor(QStringLiteral("#2c313a"));
    QString m_codeFontFamily = QStringLiteral("Menlo");
    qreal m_baseFontSize = 14.0;

    int m_cursorPosition = 0;
    int m_selectionStart = 0;
    int m_selectionEnd = 0;

    bool m_bold = false;
    bool m_italic = false;
    bool m_strikethrough = false;
    bool m_inlineCode = false;
    QString m_linkUrl;

    bool m_loading = false;
    bool m_internalEdit = false;
};

}  // namespace nt::document_editor

Q_DECLARE_METATYPE(nt::document_editor::SplitResult)

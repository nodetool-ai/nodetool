#pragma once

#include <QColor>
#include <QObject>
#include <QPointer>
#include <QQuickTextDocument>
#include <QString>
#include <QSyntaxHighlighter>
#include <QTextDocument>
#include <QtQmlIntegration/qqmlintegration.h>

class CodeSyntaxHighlighter;

// UI thread only.
// Owns a syntax highlighter and provides O(log N) cursor/line queries and atomic
// QTextCursor code-editing operations for NodeTool.CodeEditor without JS string scans.
class CodeDocumentHelper : public QObject {
    Q_OBJECT
    QML_ELEMENT
    Q_PROPERTY(QQuickTextDocument *document READ document WRITE setDocument NOTIFY documentChanged)
    Q_PROPERTY(QString language READ language WRITE setLanguage NOTIFY languageChanged)
    Q_PROPERTY(bool dark READ dark WRITE setDark NOTIFY darkChanged)
    Q_PROPERTY(int cursorPosition READ cursorPosition WRITE setCursorPosition NOTIFY cursorPositionChanged)
    Q_PROPERTY(int cursorLine READ cursorLine NOTIFY cursorLineChanged)
    Q_PROPERTY(int cursorColumn READ cursorColumn NOTIFY cursorColumnChanged)
    Q_PROPERTY(int lineCount READ lineCount NOTIFY lineCountChanged)
    Q_PROPERTY(int lastSelectionStart READ lastSelectionStart NOTIFY lastSelectionChanged)
    Q_PROPERTY(int lastSelectionEnd READ lastSelectionEnd NOTIFY lastSelectionChanged)

public:
    struct Palette {
        QColor comment;
        QColor keyword;
        QColor key;
        QColor string;
        QColor number;
        QColor function;
        QColor builtin;
    };

    explicit CodeDocumentHelper(QObject *parent = nullptr);
    ~CodeDocumentHelper() override;

    QQuickTextDocument *document() const { return m_document; }
    void setDocument(QQuickTextDocument *document);

    // Non-QML attachment for unit tests operating directly on QTextDocument.
    QTextDocument *textDocument() const { return m_textDocument; }
    void setTextDocument(QTextDocument *textDocument);

    QString language() const { return m_language; }
    void setLanguage(const QString &language);

    bool dark() const { return m_dark; }
    void setDark(bool dark);

    int cursorPosition() const { return m_cursorPosition; }
    void setCursorPosition(int position);

    int cursorLine() const { return m_cursorLine; }
    int cursorColumn() const { return m_cursorColumn; }
    int lineCount() const { return m_lineCount; }

    int lastSelectionStart() const { return m_lastSelectionStart; }
    int lastSelectionEnd() const { return m_lastSelectionEnd; }

    static QString languageFamily(const QString &language);
    static Palette syntaxPalette(bool dark);

    Q_INVOKABLE int lineStartPosition(int line) const;
    // The 0-based line of a clamped character offset, O(log N).
    Q_INVOKABLE int lineOfPosition(int position) const;
    Q_INVOKABLE bool indentSelection(int selStart, int selEnd, bool outdent);
    Q_INVOKABLE bool toggleComments(int selStart, int selEnd);
    Q_INVOKABLE bool autoIndentNewline(int selStart, int selEnd);
    Q_INVOKABLE bool isOvertypeChar(int cursorPos, const QString &ch) const;
    Q_INVOKABLE bool canAutoPair(int cursorPos, const QString &ch) const;
    Q_INVOKABLE bool insertAutoPair(int selStart, int selEnd, const QString &ch);
    Q_INVOKABLE bool canDeleteEmptyPair(int cursorPos) const;
    Q_INVOKABLE bool deleteEmptyPair(int cursorPos);

signals:
    void documentChanged();
    void languageChanged();
    void darkChanged();
    void cursorPositionChanged();
    void cursorLineChanged();
    void cursorColumnChanged();
    void lineCountChanged();
    void lastSelectionChanged();

private:
    void attachTextDocument(QTextDocument *textDocument);
    void updateCursorMetrics();
    void updateLineCount();
    void setLastSelection(int start, int end);

    QPointer<QQuickTextDocument> m_document;
    QPointer<QTextDocument> m_textDocument;
    CodeSyntaxHighlighter *m_highlighter = nullptr; // Owned by this QObject parent tree.
    QMetaObject::Connection m_blockCountConnection;
    QMetaObject::Connection m_contentsChangedConnection;
    QString m_language = QStringLiteral("javascript");
    bool m_dark = true;
    int m_cursorPosition = 0;
    int m_cursorLine = 0;
    int m_cursorColumn = 0;
    int m_lineCount = 1;
    int m_lastSelectionStart = 0;
    int m_lastSelectionEnd = 0;
};

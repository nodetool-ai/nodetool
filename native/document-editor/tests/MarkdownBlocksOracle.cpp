// Runs the C++ Markdown block model and document embed helpers on a batch of
// JSON requests read from stdin and writes JSON results to stdout, for
// markdown-blocks.oracle.test.mjs.
// Request: {"requests": [{"op": "...", ...}]}.
#include "core/DocumentEmbeds.h"
#include "core/MarkdownBlocks.h"

#include <QCoreApplication>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>

namespace {
using namespace nt::document_editor;

QJsonObject blockSourceToJson(const MarkdownBlockSource& block) {
    return QJsonObject{
        {QStringLiteral("text"), block.text},
        {QStringLiteral("gap"), block.gap},
        {QStringLiteral("kind"), markdownBlockKindToString(block.kind)},
    };
}

MarkdownBlockSource blockSourceFromJson(const QJsonObject& obj) {
    MarkdownBlockSource block;
    block.text = obj.value(QStringLiteral("text")).toString();
    block.gap = obj.value(QStringLiteral("gap")).toString();
    block.kind = markdownBlockKindFromString(obj.value(QStringLiteral("kind")).toString())
                     .value_or(MarkdownBlockKind::Paragraph);
    return block;
}

QJsonObject blockToJson(const MarkdownBlock& block) {
    return QJsonObject{
        {QStringLiteral("id"), block.id},
        {QStringLiteral("text"), block.text},
        {QStringLiteral("gap"), block.gap},
        {QStringLiteral("kind"), markdownBlockKindToString(block.kind)},
    };
}

MarkdownBlock blockFromJson(const QJsonObject& obj) {
    MarkdownBlock block;
    block.id = obj.value(QStringLiteral("id")).toString();
    block.text = obj.value(QStringLiteral("text")).toString();
    block.gap = obj.value(QStringLiteral("gap")).toString();
    block.kind = markdownBlockKindFromString(obj.value(QStringLiteral("kind")).toString())
                     .value_or(MarkdownBlockKind::Paragraph);
    return block;
}

QJsonObject docToJson(const MarkdownBlockDocument& doc) {
    QJsonArray blocks;
    for (const auto& block : doc.blocks) {
        blocks.append(blockToJson(block));
    }
    return QJsonObject{
        {QStringLiteral("leading"), doc.leading},
        {QStringLiteral("blocks"), blocks},
    };
}

MarkdownBlockDocument docFromJson(const QJsonObject& obj) {
    MarkdownBlockDocument doc;
    doc.leading = obj.value(QStringLiteral("leading")).toString();
    for (const auto& item : obj.value(QStringLiteral("blocks")).toArray()) {
        doc.blocks.append(blockFromJson(item.toObject()));
    }
    return doc;
}

KnownMarkdownBlock knownFromJson(const QJsonObject& obj) {
    KnownMarkdownBlock known;
    known.id = obj.value(QStringLiteral("id")).toString();
    if (obj.contains(QStringLiteral("hash")) && obj.value(QStringLiteral("hash")).isString()) {
        known.hash = obj.value(QStringLiteral("hash")).toString();
    }
    if (obj.contains(QStringLiteral("text")) && obj.value(QStringLiteral("text")).isString()) {
        known.text = obj.value(QStringLiteral("text")).toString();
    }
    return known;
}

MarkdownBlockAuthor authorFromJson(const QJsonObject& obj) {
    MarkdownBlockAuthor author;
    author.kind = markdownBlockAuthorKindFromString(obj.value(QStringLiteral("kind")).toString())
                      .value_or(MarkdownBlockAuthorKind::Person);
    if (obj.contains(QStringLiteral("id")) && obj.value(QStringLiteral("id")).isString()) {
        author.id = obj.value(QStringLiteral("id")).toString();
    }
    return author;
}

QJsonObject authorToJson(const MarkdownBlockAuthor& author) {
    QJsonObject obj{{QStringLiteral("kind"), markdownBlockAuthorKindToString(author.kind)}};
    if (author.id.has_value()) {
        obj.insert(QStringLiteral("id"), *author.id);
    }
    return obj;
}

QJsonObject opToJson(const MarkdownBlockOp& op) {
    QJsonObject obj{
        {QStringLiteral("op"), markdownBlockOpKindToString(op.op)},
        {QStringLiteral("id"), op.id},
        {QStringLiteral("author"), authorToJson(op.author)},
    };
    switch (op.op) {
    case MarkdownBlockOpKind::Create:
        obj.insert(QStringLiteral("after"), op.after.has_value() ? QJsonValue(*op.after) : QJsonValue::Null);
        obj.insert(QStringLiteral("text"), op.text);
        obj.insert(QStringLiteral("gap"), op.gap);
        obj.insert(QStringLiteral("kind"), markdownBlockKindToString(op.kind));
        break;
    case MarkdownBlockOpKind::Delete:
        break;
    case MarkdownBlockOpKind::Move:
        obj.insert(QStringLiteral("after"), op.after.has_value() ? QJsonValue(*op.after) : QJsonValue::Null);
        break;
    case MarkdownBlockOpKind::SetContent:
        obj.insert(QStringLiteral("text"), op.text);
        obj.insert(QStringLiteral("gap"), op.gap);
        obj.insert(QStringLiteral("kind"), markdownBlockKindToString(op.kind));
        break;
    }
    return obj;
}

MarkdownBlockOp opFromJson(const QJsonObject& obj) {
    const auto kind = markdownBlockOpKindFromString(obj.value(QStringLiteral("op")).toString())
                          .value_or(MarkdownBlockOpKind::SetContent);
    const QString id = obj.value(QStringLiteral("id")).toString();
    const MarkdownBlockAuthor author = authorFromJson(obj.value(QStringLiteral("author")).toObject());
    const QJsonValue afterVal = obj.value(QStringLiteral("after"));
    const std::optional<QString> after =
        afterVal.isString() ? std::optional<QString>(afterVal.toString()) : std::nullopt;
    const QString text = obj.value(QStringLiteral("text")).toString();
    const QString gap = obj.value(QStringLiteral("gap")).toString();
    const MarkdownBlockKind blockKind =
        markdownBlockKindFromString(obj.value(QStringLiteral("kind")).toString())
            .value_or(MarkdownBlockKind::Paragraph);

    switch (kind) {
    case MarkdownBlockOpKind::Create:
        return MarkdownBlockOp::create(id, after, text, gap, blockKind, author);
    case MarkdownBlockOpKind::Delete:
        return MarkdownBlockOp::remove(id, author);
    case MarkdownBlockOpKind::Move:
        return MarkdownBlockOp::move(id, after, author);
    case MarkdownBlockOpKind::SetContent:
        return MarkdownBlockOp::setContent(id, text, gap, blockKind, author);
    }
    return MarkdownBlockOp::setContent(id, text, gap, blockKind, author);
}

QJsonObject conflictToJson(const MarkdownBlockConflict& conflict) {
    return QJsonObject{
        {QStringLiteral("blockId"), conflict.blockId},
        {QStringLiteral("reason"), markdownBlockConflictReasonToString(conflict.reason)},
        {QStringLiteral("local"), conflict.local.has_value() ? QJsonValue(*conflict.local) : QJsonValue::Null},
        {QStringLiteral("external"), conflict.external.has_value() ? QJsonValue(*conflict.external) : QJsonValue::Null},
    };
}

QJsonValue resourceEmbedToJson(const std::optional<DocumentResourceEmbed>& embed) {
    if (!embed.has_value()) {
        return QJsonValue::Null;
    }
    switch (embed->kind) {
    case DocumentResourceEmbedKind::Shot:
        return QJsonObject{
            {QStringLiteral("kind"), QStringLiteral("shot")},
            {QStringLiteral("storyboardId"), embed->storyboardId},
            {QStringLiteral("shotId"), embed->shotId},
        };
    case DocumentResourceEmbedKind::Timeline:
        return QJsonObject{
            {QStringLiteral("kind"), QStringLiteral("timeline")},
            {QStringLiteral("timelineId"), embed->timelineId},
        };
    case DocumentResourceEmbedKind::Script:
        return QJsonObject{
            {QStringLiteral("kind"), QStringLiteral("script")},
            {QStringLiteral("scriptId"), embed->scriptId},
        };
    }
    return QJsonValue::Null;
}

DocumentResourceEmbed resourceEmbedFromJson(const QJsonObject& obj) {
    const QString kind = obj.value(QStringLiteral("kind")).toString();
    if (kind == u"shot") {
        return DocumentResourceEmbed::shot(
            obj.value(QStringLiteral("storyboardId")).toString(),
            obj.value(QStringLiteral("shotId")).toString());
    }
    if (kind == u"timeline") {
        return DocumentResourceEmbed::timeline(obj.value(QStringLiteral("timelineId")).toString());
    }
    return DocumentResourceEmbed::script(obj.value(QStringLiteral("scriptId")).toString());
}

QJsonValue runRequest(const QJsonObject& req) {
    const QString op = req.value(QStringLiteral("op")).toString();

    if (op == u"splitMarkdownBlocks") {
        const auto res = splitMarkdownBlocks(req.value(QStringLiteral("source")).toString());
        QJsonArray blocks;
        for (const auto& block : res.blocks) {
            blocks.append(blockSourceToJson(block));
        }
        return QJsonObject{
            {QStringLiteral("leading"), res.leading},
            {QStringLiteral("blocks"), blocks},
        };
    }

    if (op == u"joinMarkdownBlocks") {
        QVector<MarkdownBlockSource> blocks;
        for (const auto& item : req.value(QStringLiteral("blocks")).toArray()) {
            blocks.append(blockSourceFromJson(item.toObject()));
        }
        return joinMarkdownBlocks(req.value(QStringLiteral("leading")).toString(), blocks);
    }

    if (op == u"serializeMarkdownBlocks") {
        return serializeMarkdownBlocks(docFromJson(req.value(QStringLiteral("document")).toObject()));
    }

    if (op == u"hashMarkdownBlock") {
        return hashMarkdownBlock(req.value(QStringLiteral("text")).toString());
    }

    if (op == u"markdownBlockSimilarity") {
        return markdownBlockSimilarity(
            req.value(QStringLiteral("a")).toString(),
            req.value(QStringLiteral("b")).toString());
    }

    if (op == u"identifyBlocks") {
        QVector<KnownMarkdownBlock> previous;
        for (const auto& item : req.value(QStringLiteral("previous")).toArray()) {
            previous.append(knownFromJson(item.toObject()));
        }
        QVector<MarkdownBlockSource> next;
        for (const auto& item : req.value(QStringLiteral("next")).toArray()) {
            next.append(blockSourceFromJson(item.toObject()));
        }
        const QString prefix = req.value(QStringLiteral("idPrefix")).toString(QStringLiteral("n"));
        int seq = 0;
        const auto blocks = identifyBlocks(previous, next, [&]() {
            return prefix + QString::number(++seq);
        });
        QJsonArray out;
        for (const auto& block : blocks) {
            out.append(blockToJson(block));
        }
        return out;
    }

    if (op == u"diffBlocks") {
        QVector<MarkdownBlock> base;
        for (const auto& item : req.value(QStringLiteral("base")).toArray()) {
            base.append(blockFromJson(item.toObject()));
        }
        QVector<MarkdownBlock> next;
        for (const auto& item : req.value(QStringLiteral("next")).toArray()) {
            next.append(blockFromJson(item.toObject()));
        }
        const auto ops = diffBlocks(base, next, authorFromJson(req.value(QStringLiteral("author")).toObject()));
        QJsonArray out;
        for (const auto& blockOp : ops) {
            out.append(opToJson(blockOp));
        }
        return out;
    }

    if (op == u"applyBlockOps") {
        QVector<MarkdownBlock> blocks;
        for (const auto& item : req.value(QStringLiteral("blocks")).toArray()) {
            blocks.append(blockFromJson(item.toObject()));
        }
        QVector<MarkdownBlockOp> ops;
        for (const auto& item : req.value(QStringLiteral("ops")).toArray()) {
            ops.append(opFromJson(item.toObject()));
        }
        const auto applied = applyBlockOps(blocks, ops);
        QJsonArray out;
        for (const auto& block : applied) {
            out.append(blockToJson(block));
        }
        return out;
    }

    if (op == u"convertOutsideWrite") {
        const auto base = docFromJson(req.value(QStringLiteral("base")).toObject());
        const QString source = req.value(QStringLiteral("source")).toString();
        const auto author = authorFromJson(req.value(QStringLiteral("author")).toObject());
        const QString prefix = req.value(QStringLiteral("idPrefix")).toString(QStringLiteral("n"));
        int seq = 0;
        const auto res = convertOutsideWrite(base, source, author, [&]() {
            return prefix + QString::number(++seq);
        });
        QJsonArray ops;
        for (const auto& blockOp : res.ops) {
            ops.append(opToJson(blockOp));
        }
        return QJsonObject{
            {QStringLiteral("document"), docToJson(res.document)},
            {QStringLiteral("ops"), ops},
        };
    }

    if (op == u"mergeBlockDocuments") {
        const auto base = docFromJson(req.value(QStringLiteral("base")).toObject());
        const auto local = docFromJson(req.value(QStringLiteral("local")).toObject());
        const auto remote = docFromJson(req.value(QStringLiteral("remote")).toObject());
        const auto res = mergeBlockDocuments(base, local, remote);
        QJsonArray conflicts;
        for (const auto& conflict : res.conflicts) {
            conflicts.append(conflictToJson(conflict));
        }
        return QJsonObject{
            {QStringLiteral("document"), docToJson(res.document)},
            {QStringLiteral("conflicts"), conflicts},
            {QStringLiteral("nextBase"), docToJson(res.nextBase)},
        };
    }

    if (op == u"parseResourceEmbedSrc") {
        return resourceEmbedToJson(parseResourceEmbedSrc(req.value(QStringLiteral("src")).toString()));
    }

    if (op == u"resourceEmbedSrc") {
        return resourceEmbedSrc(resourceEmbedFromJson(req.value(QStringLiteral("target")).toObject()));
    }

    if (op == u"embedKindFromContentType") {
        const QJsonValue ct = req.value(QStringLiteral("contentType"));
        const std::optional<QString> opt =
            ct.isString() ? std::optional<QString>(ct.toString()) : std::nullopt;
        const auto kind = embedKindFromContentType(opt);
        return kind.has_value() ? QJsonValue(documentEmbedKindToString(*kind)) : QJsonValue::Null;
    }

    if (op == u"embedKindFromSrc") {
        const auto kind = embedKindFromSrc(req.value(QStringLiteral("src")).toString());
        return kind.has_value() ? QJsonValue(documentEmbedKindToString(*kind)) : QJsonValue::Null;
    }

    return QJsonValue::Null;
}

}  // namespace

int main(int argc, char** argv) {
    QCoreApplication app(argc, argv);
    QFile input;
    if (!input.open(stdin, QIODevice::ReadOnly)) {
        return 2;
    }
    QJsonParseError error{};
    const QJsonObject root = QJsonDocument::fromJson(input.readAll(), &error).object();
    if (error.error != QJsonParseError::NoError) {
        return 2;
    }
    QJsonArray results;
    for (const auto& item : root.value(QStringLiteral("requests")).toArray()) {
        results.append(runRequest(item.toObject()));
    }
    QFile output;
    if (!output.open(stdout, QIODevice::WriteOnly)) {
        return 2;
    }
    const QByteArray bytes =
        QJsonDocument(QJsonObject{{QStringLiteral("results"), results}}).toJson(QJsonDocument::Compact);
    return output.write(bytes) == bytes.size() ? 0 : 2;
}

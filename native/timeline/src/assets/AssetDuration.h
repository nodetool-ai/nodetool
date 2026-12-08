#pragma once

#include <nodetool/media/media.h>

#include <QJsonObject>
#include <QString>
#include <QUrl>

#include <concepts>
#include <stop_token>

namespace nt::assets {

QJsonObject withProbedVideoDuration(nodetool::MediaStore& media, QJsonObject asset, std::stop_token stop = {});
QJsonObject withProbedVideoDurationFromRemote(const QUrl& base, const QString& token, const QString& accountKey,
                                              QJsonObject asset);

template <typename ClientLike>
    requires requires(const ClientLike& client) {
        { client.base() } -> std::convertible_to<QUrl>;
        { client.token() } -> std::convertible_to<QString>;
        { client.userKey() } -> std::convertible_to<QString>;
    }
inline QJsonObject withProbedVideoDuration(ClientLike& client, QJsonObject asset) {
    return withProbedVideoDurationFromRemote(client.base(), client.token(), client.userKey(), std::move(asset));
}

}  // namespace nt::assets

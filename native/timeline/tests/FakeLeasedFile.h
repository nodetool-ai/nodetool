#pragma once

// A file served by the fake Host, and a lease on it, for reader tests.

#include <nodetool/host/fake.h>

#include <QFile>
#include <QString>

#include <chrono>
#include <cstring>
#include <memory>
#include <optional>

// Test thread only. The lease is released before the Host shuts down.
class FakeLeasedFile {
public:
    explicit FakeLeasedFile(const QString& file, std::string id = "asset",
                            nodetool::host::MediaUse use = nodetool::host::MediaUse::Picture) {
        namespace h = nodetool::host;
        QFile source(file);
        if (!source.open(QIODevice::ReadOnly)) { return; }
        const QByteArray bytes = source.readAll();
        std::vector<std::byte> owned(static_cast<size_t>(bytes.size()));
        std::memcpy(owned.data(), bytes.constData(), owned.size());
        m_link->put({{h::MediaRef::Kind::Asset, id}, "r1", owned.size(), h::MediaVariant::Original, "application/octet-stream",
                     h::Bytes(std::move(owned)), std::nullopt});
        h::Grants grants;
        grants.readAssetMedia = true;
        m_host = h::fake::make({m_link, std::make_shared<h::Lane>(1), "test", {}}, grants);
        auto acquired = m_host->media().acquire({h::MediaRef::Kind::Asset, std::move(id)}, {use, h::Priority::Interactive}).wait();
        if (acquired) { m_lease.emplace(std::move(acquired).value()); }
    }
    FakeLeasedFile(const FakeLeasedFile&) = delete;
    FakeLeasedFile& operator=(const FakeLeasedFile&) = delete;
    ~FakeLeasedFile() {
        m_lease.reset();
        if (m_host) { (void)m_host->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }
    }
    const nodetool::host::MediaLease* lease() const { return m_lease ? &*m_lease : nullptr; }
    std::size_t lookups() const { return m_link->lookups(); }

private:
    std::shared_ptr<nodetool::host::fake::Link> m_link = std::make_shared<nodetool::host::fake::Link>();
    std::unique_ptr<nodetool::host::Host> m_host;
    std::optional<nodetool::host::MediaLease> m_lease;
};

#pragma once
// A fake MediaStore with asset and package media, for MediaResolver tests.
#include <nodetool/core/lane.h>
#include <nodetool/media/fake.h>

#include <QByteArray>

#include <chrono>
#include <cstring>
#include <memory>

namespace nodetool::node_editor::testmedia {
// The test thread owns it. The destructor shuts the store down.
struct FakeMedia {
    std::shared_ptr<nodetool::media::fake::Link> link = std::make_shared<nodetool::media::fake::Link>();
    std::shared_ptr<nodetool::Lane> lane = std::make_shared<nodetool::Lane>(1);
    std::shared_ptr<nodetool::MediaStore> store;
    FakeMedia() {
        nodetool::MediaGrants grants;
        grants.readAssetMedia = grants.readPackageMedia = true;
        store = nodetool::media::fake::make({link, lane}, grants);
    }
    FakeMedia(const FakeMedia &) = delete;
    FakeMedia &operator=(const FakeMedia &) = delete;
    ~FakeMedia() { (void)store->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)); }
    void put(nodetool::MediaRef ref, const QByteArray &data, const char *type) {
        std::vector<std::byte> owned(std::size_t(data.size()));
        std::memcpy(owned.data(), data.constData(), owned.size());
        link->put({std::move(ref), "r1", std::uint64_t(data.size()), nodetool::MediaVariant::Original, type,
                   nodetool::Bytes(std::move(owned)), {}});
    }
};
} // namespace nodetool::node_editor::testmedia

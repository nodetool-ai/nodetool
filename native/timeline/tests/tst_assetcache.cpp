// The D33 disk cache against an in-process HTTP server: versions, Range
// resume, the restart rules, and concurrent fetches of one asset.

#include "server/AssetCache.h"
#include "ui/MediaVersion.h"
#include "TestHttpServer.h"

#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QScopeGuard>
#include <QTemporaryDir>
#include <QThread>
#include <QNetworkRequest>
#include <QtTest>

#include <atomic>
#ifndef Q_OS_WIN
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#endif
#include <future>

using nt::server::AssetCache;
using nt::server::AssetCacheRoot;
using nt::server::FetchResult;
using nt::server::RemoteFile;

namespace {

QByteArray pattern(int size, char seed) {
    QByteArray b(size, Qt::Uninitialized);
    for (int i = 0; i < size; ++i) b[i] = static_cast<char>((i * 31 + seed) & 0xff);
    return b;
}

QByteArray readAll(const QString& path) {
    QFile f(path);
    return f.open(QIODevice::ReadOnly) ? f.readAll() : QByteArray();
}

}  // namespace

class TestAssetCache : public QObject {
    Q_OBJECT

private:
    // Under the build folder, never the user's cache or home folders.
    QTemporaryDir m_dir{QCoreApplication::applicationDirPath() + QStringLiteral("/test-cache-XXXXXX")};
    const AssetCacheRoot m_cacheRoot{m_dir.path()};
    std::unique_ptr<TestHttpServer> m_http;

    AssetCache cache() const { return AssetCache(m_cacheRoot, QStringLiteral("http_127.0.0.1_1"), QStringLiteral("1")); }
    RemoteFile remote(const QByteArray& path, const QString& version, qint64 size) const {
        return RemoteFile{m_http->base().resolved(QUrl(QString::fromLatin1(path))), version, size, QStringLiteral("mp4")};
    }
    // A partial file of `bytes` bytes from a dropped first download.
    void makePartial(const QByteArray& path, const QString& version, qint64 size, int bytes) {
        m_http->file(path).dropAfterBytes = bytes;
        m_http->file(path).dropCount = 1;
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote(path, version, size));
        QVERIFY2(!r.ok(), "the first download must fail");
        const QString part = cache().pathFor(QStringLiteral("a1"), QStringLiteral("original"), remote(path, version, size)) +
                             QStringLiteral(".part");
        const qint64 actual = QFileInfo(part).size();
        const auto diagnostic = QStringLiteral("partial has %1 bytes, expected %2; fetch error: %3; downloaded: %4; GET requests: %5; exists: %6")
            .arg(actual).arg(bytes).arg(r.error).arg(r.bytesDownloaded)
            .arg(m_http->countRequests("GET", path)).arg(QFileInfo::exists(part));
        QVERIFY2(actual == static_cast<qint64>(bytes), qPrintable(diagnostic));
    }

    // Writes an interrupted download to disk without a request. makePartial's real
    // dropped GET can be replayed by Qt after fetch() returns, which pollutes the
    // request count of a test that goes on to check its restart or resume.
    void seedPartial(const QByteArray& path, const QString& version, qint64 size, const QByteArray& bytes,
                     qint64 total) {
        const QString part = cache().pathFor(QStringLiteral("a1"), QStringLiteral("original"), remote(path, version, size)) +
                             QStringLiteral(".part");
        QVERIFY(QDir().mkpath(QFileInfo(part).absolutePath()));
        QFile partial(part);
        QVERIFY(partial.open(QIODevice::WriteOnly));
        QCOMPARE(partial.write(bytes), qint64(bytes.size()));
        partial.close();
        QFile totalFile(part + QStringLiteral(".total"));
        QVERIFY(totalFile.open(QIODevice::WriteOnly));
        const QByteArray text = QByteArray::number(total);
        QCOMPARE(totalFile.write(text), qint64(text.size()));
    }

private slots:
    void init() {
        QVERIFY(m_dir.isValid());
        QDir(m_dir.path()).removeRecursively();
        QDir().mkpath(m_dir.path());
        m_http = std::make_unique<TestHttpServer>();
    }

    void interruptionCancelsTricklingDownload() {
        auto slow = ServedFile{pattern(5 * 1024 * 1024, 1)};
        slow.chunkDelayMs = 10;
        m_http->setFile("/slow.mp4", slow);
        std::promise<FetchResult> fetched;
        auto pending = fetched.get_future();
        const auto root = m_cacheRoot;
        const auto file = remote("/slow.mp4", "v1", 5 * 1024 * 1024);
        auto worker = std::unique_ptr<QThread>(QThread::create([&fetched, root, file] {
            AssetCache cache(root, "server", "user", [](QNetworkRequest& request) {
                request.setTransferTimeout(500);
            });
            fetched.set_value(cache.fetch("asset", "original", file));
        }));
        worker->start();
        QVERIFY(QTest::qWaitFor([&] { return m_http->countRequests("GET", "/slow.mp4") > 0; }, 2000));
        worker->requestInterruption();
        const bool cancelled = QTest::qWaitFor([&] { return worker->isFinished(); }, 500);
        QVERIFY(QTest::qWaitFor([&] { return worker->isFinished(); }, 10000));
        worker->wait();
        QVERIFY2(cancelled, "interruption must cancel an active trickling download");
        const auto result = pending.get();
        QVERIFY(!result.ok());
        QVERIFY(!result.error.isEmpty());
    }

    void fetchRecoversAbandonedEmptyLock() {
        const QByteArray data = pattern(1000, 27);
        m_http->setFile("/abandoned-lock.mp4", ServedFile{data});
        const auto file = remote("/abandoned-lock.mp4", "v1", data.size());
        QElapsedTimer deadline;
        AssetCache cache(m_cacheRoot, "server", "user", {}, [&deadline] {
            return deadline.hasExpired(1000);
        });
        const QDir folder(QFileInfo(cache.pathFor("asset", "original", file)).absolutePath());
        QVERIFY(QDir().mkpath(folder.path()));
        QFile lock(folder.filePath(".compat.lock"));
        QVERIFY(lock.open(QIODevice::WriteOnly));
        QVERIFY(lock.setFileTime(QDateTime::currentDateTimeUtc().addDays(-1), QFileDevice::FileModificationTime));
        lock.close();

        deadline.start();
        const auto fetched = cache.fetch("asset", "original", file);
        QVERIFY2(fetched.ok(), qPrintable(fetched.error));
        QCOMPARE(readAll(fetched.path), data);
    }

    void downloadsOnceThenHits() {
        const QByteArray data = pattern(200000, 1);
        m_http->setFile("/api/storage/1/a1.mp4", ServedFile{data});
        const FetchResult first = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                                remote("/api/storage/1/a1.mp4", QStringLiteral("v1"), data.size()));
        QVERIFY2(first.ok(), qPrintable(first.error));
        QVERIFY(!first.hit);
        QCOMPARE(readAll(first.path), data);
        QVERIFY(first.path.endsWith(QStringLiteral("/http_127.0.0.1_1/1/a1/original/v1.media")));
        QFile cachedFile(first.path);
        QVERIFY(cachedFile.open(QIODevice::ReadWrite));
        QVERIFY(cachedFile.setFileTime(QDateTime::currentDateTimeUtc().addDays(-1), QFileDevice::FileModificationTime));
        cachedFile.close();
        const QString mediaVersion = nt::ui::mediaVersionKey(first.path);
        const FetchResult second = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                                 remote("/api/storage/1/a1.mp4", QStringLiteral("v1"), data.size()));
        QVERIFY(second.hit);
        QCOMPARE(nt::ui::mediaVersionKey(second.path), mediaVersion);
        QCOMPARE(m_http->countRequests("GET", "/api/storage/1/a1.mp4"), 1);
    }

    void variantsNeverShareAFile() {
        const QByteArray data = pattern(1000, 2);
        m_http->setFile("/x.mp4", ServedFile{data});
        const auto f = remote("/x.mp4", QStringLiteral("v1"), data.size());
        QVERIFY(cache().pathFor(QStringLiteral("a1"), QStringLiteral("original"), f) !=
                cache().pathFor(QStringLiteral("a1"), QStringLiteral("proxy"), f));
    }

    void changedVersionIsANewFile() {
        m_http->setFile("/a.mp4", ServedFile{pattern(5000, 3)});
        const FetchResult v1 = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote("/a.mp4", QStringLiteral("v1"), 5000));
        QVERIFY2(v1.ok(), qPrintable(v1.error));
        const QByteArray changed = pattern(7000, 4);
        m_http->setFile("/a.mp4", ServedFile{changed});
        const FetchResult v2 = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote("/a.mp4", QStringLiteral("v2"), 7000));
        QVERIFY2(v2.ok(), qPrintable(v2.error));
        QVERIFY(!v2.hit);
        QVERIFY(v2.path != v1.path);
        QCOMPARE(readAll(v2.path), changed);
        QVERIFY2(!QFileInfo::exists(v1.path), "the stale version is removed");
    }

    void resumesSameVersionWithRange() {
        const QByteArray data = pattern(300000, 5);
        m_http->setFile("/r.mp4", ServedFile{data});
        seedPartial("/r.mp4", QStringLiteral("v1"), data.size(), data.left(100000), data.size());
        if (QTest::currentTestFailed()) return;
        int rechecks = 0;
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                            remote("/r.mp4", QStringLiteral("v1"), data.size()), [&]() {
                                                ++rechecks;
                                                // The re-check runs before the Range request.
                                                if (m_http->countRequests("GET", "/r.mp4") != 0) return std::optional<RemoteFile>{};
                                                return std::optional<RemoteFile>(remote("/r.mp4", QStringLiteral("v1"), data.size()));
                                            });
        QVERIFY2(r.ok(), qPrintable(r.error));
        QCOMPARE(rechecks, 1);
        QVERIFY(r.resumed);
        QCOMPARE(r.restarts, 0);
        QCOMPARE(r.bytesDownloaded, static_cast<qint64>(data.size() - 100000));
        QCOMPARE(m_http->requests().back().headers.value("range"), QByteArray("bytes=100000-"));
        QCOMPARE(readAll(r.path), data);
    }

    void resumeWithChangedSizeRestartsFromZero() {
        const QByteArray v1 = pattern(300000, 6);
        seedPartial("/s.mp4", QStringLiteral("v1"), v1.size(), v1.left(120000), v1.size());
        if (QTest::currentTestFailed()) return;
        // The asset changed on the server: a new size, so a new version.
        const QByteArray v2 = pattern(250000, 7);
        m_http->setFile("/s.mp4", ServedFile{v2});
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                            remote("/s.mp4", QStringLiteral("v1"), v1.size()), [&]() {
                                                return std::optional<RemoteFile>(remote("/s.mp4", QStringLiteral("v2"), v2.size()));
                                            });
        QVERIFY2(r.ok(), qPrintable(r.error));
        QVERIFY(!r.resumed);
        QCOMPARE(r.restarts, 1);
        QCOMPARE(r.version, QStringLiteral("v2"));
        QCOMPARE(m_http->requests().size(), size_t(1));
        QVERIFY2(m_http->requests().front().headers.value("range").isEmpty(), "the restart sends no Range");
        QCOMPARE(readAll(r.path), v2);
        QVERIFY(QDir(QFileInfo(r.path).absolutePath()).entryList({QStringLiteral("*.part")}, QDir::Files).isEmpty());
    }

    void wrongContentRangeTotalRestartsFromZero() {
        const QByteArray data = pattern(200000, 8);
        m_http->setFile("/w.mp4", ServedFile{data});
        seedPartial("/w.mp4", QStringLiteral("v1"), data.size(), data.left(50000), data.size());
        if (QTest::currentTestFailed()) return;
        m_http->file("/w.mp4").wrongTotal = true;
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                            remote("/w.mp4", QStringLiteral("v1"), data.size()), [&]() {
                                                return std::optional<RemoteFile>(remote("/w.mp4", QStringLiteral("v1"), data.size()));
                                            });
        QVERIFY2(r.ok(), qPrintable(r.error));
        QCOMPARE(r.restarts, 1);
        QVERIFY(!r.resumed);
        const auto reqs = m_http->requests();
        QCOMPARE(reqs.size(), size_t(2));
        QCOMPARE(reqs[0].headers.value("range"), QByteArray("bytes=50000-"));
        QVERIFY(reqs[1].headers.value("range").isEmpty());
        QCOMPARE(readAll(r.path), data);
    }

    void serverIgnoringRangeReplacesThePartial() {
        const QByteArray data = pattern(150000, 9);
        m_http->setFile("/i.mp4", ServedFile{data});
        makePartial("/i.mp4", QStringLiteral("v1"), data.size(), 40000);
        if (QTest::currentTestFailed()) return;
        m_http->file("/i.mp4").ignoreRange = true;
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"),
                                            remote("/i.mp4", QStringLiteral("v1"), data.size()), [&]() {
                                                return std::optional<RemoteFile>(remote("/i.mp4", QStringLiteral("v1"), data.size()));
                                            });
        QVERIFY2(r.ok(), qPrintable(r.error));
        QVERIFY(!r.resumed);
        QCOMPARE(readAll(r.path), data);
    }

    void shortSuccessfulResponseRetainsPartial() {
        const auto data = pattern(300000, 10);
        auto first = ServedFile{data.left(100000)};
        first.closeDelimited = true;
        m_http->setFile("/short.mp4", first);
        const auto file = remote("/short.mp4", "v1", data.size());
        const auto interrupted = cache().fetch("a1", "original", file);
        QVERIFY(!interrupted.ok());
        QCOMPARE(interrupted.bytesDownloaded, qint64(100000));
        const auto part = cache().pathFor("a1", "original", file) + ".part";
        QCOMPARE(readAll(part), data.left(100000));
        m_http->setFile("/short.mp4", ServedFile{data});
        m_http->clearRequests();
        const auto resumed = cache().fetch("a1", "original", file);
        QVERIFY2(resumed.ok(), qPrintable(resumed.error));
        QVERIFY(resumed.resumed);
        QCOMPARE(m_http->requests().front().headers.value("range"), QByteArray("bytes=100000-"));
        QCOMPARE(readAll(resumed.path), data);
    }

    void droppedBodyLargerThanSocketBufferIsRetained() {
        m_http->setFile("/large.mp4", ServedFile{pattern(8 * 1024 * 1024, 10)});
        makePartial("/large.mp4", QStringLiteral("large"), -1, 4 * 1024 * 1024);
    }

    void unknownSizeResumeChecksTheFirstTotal() {
        // A proxy has no size in the API: the total of the first answer is
        // kept, and a resume must match it.
        const QByteArray data = pattern(180000, 10);
        m_http->setFile("/p.mp4", ServedFile{data});
        seedPartial("/p.mp4", QStringLiteral("pv"), -1, data.left(60000), data.size());
        if (QTest::currentTestFailed()) return;
        m_http->file("/p.mp4").wrongTotal = true;
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote("/p.mp4", QStringLiteral("pv"), -1),
                                            [&]() { return std::optional<RemoteFile>(remote("/p.mp4", QStringLiteral("pv"), -1)); });
        QVERIFY2(r.ok(), qPrintable(r.error));
        QCOMPARE(r.restarts, 1);
        QCOMPARE(readAll(r.path), data);
    }

    void sizeMismatchIsAnError() {
        m_http->setFile("/m.mp4", ServedFile{pattern(4000, 11)});
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote("/m.mp4", QStringLiteral("v1"), 3000));
        QVERIFY(!r.ok());
        QVERIFY2(r.error.contains(QStringLiteral("4000")), qPrintable(r.error));
        QVERIFY(!QFileInfo::exists(cache().pathFor(QStringLiteral("a1"), QStringLiteral("original"),
                                                   remote("/m.mp4", QStringLiteral("v1"), 3000))));
    }

    void httpErrorIsAnError() {
        const FetchResult r = cache().fetch(QStringLiteral("a1"), QStringLiteral("original"), remote("/nope.mp4", QStringLiteral("v1"), 10));
        QVERIFY(!r.ok());
        QVERIFY2(r.error.contains(QStringLiteral("404")), qPrintable(r.error));
    }

    void concurrentFetchesDownloadOnce() {
        const QByteArray data = pattern(400000, 12);
        ServedFile slow{data};
        slow.chunkDelayMs = 5;  // about 25 chunks: the fetches overlap
        m_http->setFile("/c.mp4", slow);
        const RemoteFile f = remote("/c.mp4", QStringLiteral("v1"), data.size());
        const auto root = m_cacheRoot;
        constexpr int kThreads = 4;
        std::vector<FetchResult> results(kThreads);
        // native-rules #1: raw QThread* in a vector owns the threads and deletes them by hand
        std::vector<QThread*> threads;
        std::atomic<int> done{0};
        for (int i = 0; i < kThreads; ++i) {
            threads.push_back(QThread::create([&, i]() {
                // Each thread has its own cache object, as separate processes would.
                AssetCache c(root, QStringLiteral("http_127.0.0.1_1"), QStringLiteral("1"));
                results[i] = c.fetch(QStringLiteral("a1"), QStringLiteral("original"), f);
                ++done;
            }));
            threads.back()->start();
        }
        QTRY_COMPARE_WITH_TIMEOUT(done.load(), kThreads, 20000);
        for (QThread* t : threads) {
            t->wait();
            // native-rules #2: naked delete of a QThread from QThread::create
            delete t;
        }
        int downloads = 0;
        for (const FetchResult& r : results) {
            QVERIFY2(r.ok(), qPrintable(r.error));
            QCOMPARE(r.path, results[0].path);
            if (!r.hit) ++downloads;
        }
        QCOMPARE(downloads, 1);
        QCOMPARE(m_http->countRequests("GET", "/c.mp4"), 1);
        QCOMPARE(readAll(results[0].path), data);
    }

    // Codex review F7 (D33): least recently used files go first under a size
    // budget, and files the current open uses are never evicted.
    void evictsLeastRecentlyUsedUnderBudget() {
        for (const char* name : {"/a.mp4", "/b.mp4", "/c.mp4", "/d.mp4"}) m_http->setFile(name, ServedFile{pattern(100000, 20)});
        AssetCache c = cache();
        c.setBudgetBytes(250000);
        auto get = [&](const char* id, const char* path) {
            return c.fetch(QLatin1String(id), QStringLiteral("original"), remote(path, QStringLiteral("v1"), 100000));
        };
        const FetchResult a = get("a", "/a.mp4");
        QVERIFY(a.ok());
        QTest::qWait(20);
        const FetchResult b = get("b", "/b.mp4");
        QTest::qWait(20);
        // A hit makes `a` the most recent, so `b` is now the oldest.
        QVERIFY(get("a", "/a.mp4").hit);
        QTest::qWait(20);
        const FetchResult cc = get("c", "/c.mp4");
        QVERIFY(cc.ok());
        QVERIFY2(!QFileInfo::exists(b.path), "the least recently used file goes first");
        QVERIFY(QFileInfo::exists(a.path));
        QVERIFY(QFileInfo::exists(cc.path));

        // A file in use is kept even when it is the oldest.
        c.protect(a.path);
        QTest::qWait(20);
        QVERIFY(get("c", "/c.mp4").hit);
        QTest::qWait(20);
        const FetchResult d = get("d", "/d.mp4");
        QVERIFY(d.ok());
        QVERIFY2(QFileInfo::exists(a.path), "a protected file is never evicted");
        QVERIFY(!QFileInfo::exists(cc.path));
        QVERIFY(QFileInfo::exists(d.path));
    }

    void protectedOldVersionSurvivesNewVersion() {
        m_http->setFile("/version.mp4", ServedFile{pattern(100000, 21)});
        AssetCache c = cache();
        const auto old = c.fetch("asset", "original", remote("/version.mp4", "v1", 100000));
        QVERIFY2(old.ok(), qPrintable(old.error));
        c.protect(old.path);
        AssetCache other = cache();
        const auto current = other.fetch("asset", "original", remote("/version.mp4", "v2", 100000));
        QVERIFY2(current.ok(), qPrintable(current.error));
        QVERIFY2(QFileInfo::exists(old.path), "a protected old version was deleted during stale cleanup");
        QVERIFY(QFileInfo::exists(current.path));
    }

    void protectionAcrossCacheInstancesSurvivesSmallBudget() {
        m_http->setFile("/first.mp4", ServedFile{pattern(100000, 22)});
        m_http->setFile("/second.mp4", ServedFile{pattern(100000, 23)});
        AssetCache first = cache();
        const auto held = first.fetch("first", "original", remote("/first.mp4", "v1", 100000));
        QVERIFY2(held.ok(), qPrintable(held.error));
        first.protect(held.path);
        AssetCache second = cache();
        second.setBudgetBytes(100000);
        const auto fetched = second.fetch("second", "original", remote("/second.mp4", "v1", 100000));
        QVERIFY2(fetched.ok(), qPrintable(fetched.error));
        QVERIFY2(QFileInfo::exists(held.path), "another cache instance evicted active media");
        QVERIFY(QFileInfo::exists(fetched.path));
    }

    void leaseKeepsRootStateAliveAfterOwnerDestruction() {
        m_http->setFile("/leased.mp4", ServedFile{pattern(100000, 24)});
        AssetCache::Lease lease;
        QString path;
        {
            const nt::server::AssetCacheRoot root(m_dir.path());
            AssetCache cache(root, "server", "user");
            const auto hit = cache.fetch("video", "original", remote("/leased.mp4", "v1", 100000));
            QVERIFY2(hit.ok(), qPrintable(hit.error));
            path = hit.path;
            lease = root.lease(path);
            root.evict(1, {});
            QVERIFY(QFile::exists(path));
        }
        QVERIFY(lease);
        QCOMPARE(*lease, QFileInfo(path).canonicalFilePath());
        lease.reset(); // The last reader releases after the root handle is gone.
        const AssetCacheRoot replacement(m_dir.path());
        replacement.evict(1, {});
        QVERIFY(!QFile::exists(path));
    }

#ifndef Q_OS_WIN
    // The Host cache publishes under the variant folder's .lock. The legacy
    // eviction must take the same lock, or it can unlink a file mid-publish.
    void evictionHonoursHostPublishLock() {
        m_http->setFile("/published.mp4", ServedFile{pattern(1000, 25)});
        const AssetCacheRoot root(m_dir.path());
        AssetCache cache(root, "server", "user");
        const auto fetched = cache.fetch("published", "original", remote("/published.mp4", "v1", 1000));
        QVERIFY2(fetched.ok(), qPrintable(fetched.error));
        const auto lockPath = QFileInfo(fetched.path).absolutePath() + "/.lock";
        const int lock = ::open(QFile::encodeName(lockPath).constData(), O_CREAT | O_RDWR | O_CLOEXEC, 0600);
        QVERIFY(lock >= 0);
        const auto closeLock = qScopeGuard([lock] { ::close(lock); });
        QCOMPARE(::flock(lock, LOCK_EX | LOCK_NB), 0);
        root.evict(1, {});
        QVERIFY2(QFile::exists(fetched.path), "eviction removed a file under the Host publish lock");
        ::flock(lock, LOCK_UN);
        root.evict(1, {});
        QVERIFY(!QFile::exists(fetched.path));
    }
#endif

    void emptyGuardDoesNotBlockLease() {
        const QString guardPath = m_dir.filePath(".lease-guard");
        QFile guard(guardPath);
        QVERIFY(guard.open(QIODevice::WriteOnly));
        guard.close();
        QCOMPARE(QFileInfo(guardPath).size(), 0);

        const nt::server::AssetCacheRoot root(m_dir.path());
        const auto path = m_dir.filePath("media.mp4");
        auto worker = std::unique_ptr<QThread>(QThread::create([root, path] {
            const auto lease = root.lease(path);
        }));
        worker->start();
        const bool finished = worker->wait(500);
        // Let the old implementation unwind after recording the timeout.
        if (!finished) {
            QFile::remove(guardPath);
            worker->wait();
        }
        QVERIFY2(finished, "lease() exceeded 500 ms with a zero-length guard");
        QVERIFY(QFileInfo::exists(guardPath));
        QCOMPARE(QFileInfo(guardPath).size(), 0);
    }

    void leasingWritesNoFiles_data() {
        QTest::addColumn<bool>("insideRoot");
        QTest::newRow("inside") << true;
        QTest::newRow("outside") << false;
    }

    void leasingWritesNoFiles() {
        QFETCH(bool, insideRoot);
        QTemporaryDir outside;
        QVERIFY(outside.isValid());
        const QDir folder(insideRoot ? m_dir.path() : outside.path());
        const QString path = folder.filePath("media.mp4");
        QFile media(path);
        QVERIFY(media.open(QIODevice::WriteOnly));
        media.close();
        const auto entries = [&folder] {
            return folder.entryList(QDir::AllEntries | QDir::Hidden | QDir::NoDotAndDotDot);
        };
        const auto before = entries();
        const nt::server::AssetCacheRoot root(m_dir.path());
        auto lease = root.lease(path);
        QVERIFY(lease);
        QCOMPARE(entries(), before);
        lease.reset();
        QCOMPARE(entries(), before);
    }

    void leaseAcquisitionAndReleaseStayFast() {
        const nt::server::AssetCacheRoot root(m_dir.path());
        const QString path = m_dir.filePath("media.mp4");
        QElapsedTimer timer;
        timer.start();
        for (int i = 0; i < 200; ++i) {
            const auto lease = root.lease(path);
        }
        const auto elapsed = timer.nsecsElapsed();
        qInfo() << "200 lease acquisitions and releases:" << elapsed / 1e6 << "ms";
        QVERIFY2(elapsed < 50'000'000, "200 lease acquisitions and releases exceeded 50 ms");
    }

    void releasedLeaseAllowsEviction() {
        for (const char* path : {"/held.mp4", "/new.mp4", "/later.mp4"}) {
            m_http->setFile(path, ServedFile{pattern(100000, 24)});
        }
        AssetCache c = cache();
        const auto held = c.fetch("held", "original", remote("/held.mp4", "v1", 100000));
        QVERIFY2(held.ok(), qPrintable(held.error));
        auto lease = m_cacheRoot.lease(held.path);
        c.setBudgetBytes(100000);
        QTest::qWait(20);
        const auto next = c.fetch("new", "original", remote("/new.mp4", "v1", 100000));
        QVERIFY2(next.ok(), qPrintable(next.error));
        QVERIFY(QFileInfo::exists(held.path));
        lease.reset();
        QTest::qWait(20);
        const auto later = c.fetch("later", "original", remote("/later.mp4", "v1", 100000));
        QVERIFY2(later.ok(), qPrintable(later.error));
        QVERIFY2(!QFileInfo::exists(held.path), "released media remained pinned");
    }

    void symlinkedCacheRootSharesProtectionIdentity_data() {
        QTest::addColumn<QString>("suffix");
        QTest::newRow("existing-root") << QString{};
        QTest::newRow("created-on-fetch") << QString("/new/cache");
    }

    void symlinkedCacheRootSharesProtectionIdentity() {
#ifdef Q_OS_UNIX
        QFETCH(QString, suffix);
        m_http->setFile("/alias-held.mp4", ServedFile{pattern(100000, 25)});
        m_http->setFile("/alias-new.mp4", ServedFile{pattern(100000, 26)});
        QTemporaryDir aliasParent;
        QVERIFY(aliasParent.isValid());
        const QString aliasRoot = aliasParent.filePath("cache-alias");
        QVERIFY(QFile::link(m_dir.path(), aliasRoot));
        const AssetCacheRoot root(aliasRoot + suffix);
        AssetCache writer(root, "server", "user");
        const auto held = writer.fetch("held", "original", remote("/alias-held.mp4", "v1", 100000));
        QVERIFY2(held.ok(), qPrintable(held.error));
        const auto canonicalPath = QFileInfo(held.path).canonicalFilePath();
        const auto lease = root.lease(canonicalPath);
        QCOMPARE(*lease, held.path);
        AssetCache other(root, "server", "user");
        other.setBudgetBytes(100000);
        const auto fetched = other.fetch("new", "original", remote("/alias-new.mp4", "v1", 100000));
        QVERIFY2(fetched.ok(), qPrintable(fetched.error));
        QVERIFY2(QFileInfo::exists(held.path), "symlinked path failed to protect the same cache file");
#else
        QSKIP("requires a Unix directory symlink");
#endif
    }

    void leaseDoesNotResolveSymlinksInsideCacheRoot() {
#ifdef Q_OS_UNIX
        const QString payload = m_dir.filePath("payload.mp4");
        QFile media(payload);
        QVERIFY(media.open(QIODevice::WriteOnly));
        QCOMPARE(media.write("media"), 5);
        media.close();
        const QString alias = m_dir.filePath("alias.mp4");
        QVERIFY(QFile::link(payload, alias));
        const auto lease = m_cacheRoot.lease(alias);
        QCOMPARE(*lease, alias);
        m_cacheRoot.evict(5, {});
        QVERIFY(!QFileInfo::exists(payload));
#else
        QSKIP("requires a Unix file symlink");
#endif
    }

    void contentRangeParse() {
        const auto cr = nt::server::parseContentRange("bytes 100-199/1000");
        QVERIFY(cr);
        QCOMPARE(cr->start, qint64(100));
        QCOMPARE(cr->total, qint64(1000));
        QVERIFY(!nt::server::parseContentRange("bytes 100-1000/1000"));
        QVERIFY(!nt::server::parseContentRange("bytes */1000"));
        QVERIFY(!nt::server::parseContentRange("items 1-2/3"));
    }

    void pathPartsAreSafe() {
        QCOMPARE(nt::server::safePathPart(QStringLiteral("../etc")), QStringLiteral(".._etc"));
        QCOMPARE(nt::server::safePathPart(QStringLiteral("..")), QStringLiteral("_"));
        QCOMPARE(nt::server::safePathPart(QStringLiteral("a/b")), QStringLiteral("a_b"));
    }
};

QTEST_GUILESS_MAIN(TestAssetCache)
#include "tst_assetcache.moc"

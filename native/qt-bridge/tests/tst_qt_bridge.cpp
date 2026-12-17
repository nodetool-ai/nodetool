#include "nodetool/core/lane.h"
#include "nodetool/qt/list_model_diff.h"
#include "nodetool/qt/receiver.h"

#include <QAbstractItemModelTester>
#include <QCoreApplication>
#include <QEventLoop>
#include <QObject>
#include <QSignalSpy>
#include <QString>
#include <QTest>
#include <QThread>
#include <QTimer>

#include <atomic>
#include <chrono>
#include <memory>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace {

struct TestItem {
    QString id;
    QString name;
    int value = 0;

    bool operator==(const TestItem& other) const = default;
};

// Main-thread only (QObject affinity). Test concrete model over TypedListModel<TestItem>.
class TestListModel final : public nodetool::qt::TypedListModel<TestItem> {
    Q_OBJECT
public:
    enum Role {
        IdRole = Qt::UserRole + 1,
        NameRole,
        ValueRole,
    };

    explicit TestListModel(QObject* parent = nullptr)
        : nodetool::qt::TypedListModel<TestItem>(parent) {}

    [[nodiscard]] QVariant data(const QModelIndex& index, int role) const override {
        if (!checkIndex(index, CheckIndexOption::IndexIsValid | CheckIndexOption::ParentIsInvalid)) {
            return {};
        }
        const auto& item = at(index.row());
        switch (role) {
        case IdRole:
            return item.id;
        case NameRole:
            return item.name;
        case ValueRole:
            return item.value;
        default:
            return {};
        }
    }

    [[nodiscard]] QHash<int, QByteArray> roleNames() const override {
        return {
            {IdRole, "itemId"},
            {NameRole, "name"},
            {ValueRole, "value"},
        };
    }

    nodetool::qt::ListDiffResult sync(std::vector<TestItem> next) {
        return applyDiff(std::move(next), [](const TestItem& item) { return item.id; });
    }

    nodetool::qt::ListDiffResult syncWithRoles(std::vector<TestItem> next) {
        return applyDiffWithRoles(
            std::move(next),
            [](const TestItem& item) { return item.id; },
            [](const TestItem& oldItem, const TestItem& newItem) -> std::pair<bool, QList<int>> {
                QList<int> roles;
                if (oldItem.name != newItem.name) {
                    roles.append(NameRole);
                }
                if (oldItem.value != newItem.value) {
                    roles.append(ValueRole);
                }
                return {!roles.isEmpty(), roles};
            });
    }
};

// Owning-thread only (QObject affinity). Tracks destruction with an atomic flag
// so callbacks can verify they never run after the target is destroyed.
class TrackedTarget final : public QObject {
    Q_OBJECT
public:
    explicit TrackedTarget(std::shared_ptr<std::atomic<bool>> destroyedFlag, QObject* parent = nullptr)
        : QObject(parent), m_destroyed(std::move(destroyedFlag)) {}
    TrackedTarget(const TrackedTarget&) = delete;
    TrackedTarget& operator=(const TrackedTarget&) = delete;
    TrackedTarget(TrackedTarget&&) = delete;
    TrackedTarget& operator=(TrackedTarget&&) = delete;
    ~TrackedTarget() override {
        m_destroyed->store(true, std::memory_order_release);
    }

private:
    // Shared with the test harness to detect post-destruction callback delivery.
    std::shared_ptr<std::atomic<bool>> m_destroyed;
};

} // namespace

class QtBridgeTest final : public QObject {
    Q_OBJECT

private slots:
    void opThenDeliversOnTargetThread();
    void opThenDeliversOnDedicatedQThread();
    void nullTargetSilentlyDrops();
    void targetDestroyedBeforeOpSettles();
    void targetDestroyedWhileQueuedInEventLoop();
    void receiverDestroyedWhileQueuedInEventLoop();
    void taskDestroyedSilencesDelivery();
    void callbackDestroyingTargetStopsRemainingQueuedCallbacks();
    void concurrentCompletionsRaceWithTargetDestruction();
    void concurrentCompletionsRaceWithReceiverDestruction();
    void nestedEventLoopDeliversSecondOp();
    void targetMoveToThreadRebindsAndRepostsMidDrain();
    void taskDestroyedOnMovedTargetThread();

    void listModelDiffEmptyAndNoOp();
    void listModelDiffInsertsAndRemoves();
    void listModelDiffUpdatesAndRoles();
    void listModelDiffMovesAndReorders();
    void listModelDiffCombinedOperations();
    void listModelDiffDuplicateKeysFallback();
    void listModelDiffRealisticRowCount();
    void listModelDiffStringViewKeyWithReallocation();
    void listModelDiffStringViewMovesAndRemovals();
};

void QtBridgeTest::opThenDeliversOnTargetThread() {
    QObject target;
    auto receiver = nodetool::qt::Receiver::create(&target);
    QVERIFY(receiver->isAlive());

    nodetool::Lane lane(2);

    QThread* callbackThread = nullptr;
    int receivedValue = 0;
    bool voidDelivered = false;
    nodetool::Errc errorCode = nodetool::Errc::Internal;
    int remaining = 3;
    QEventLoop loop;

    auto finishOne = [&]() {
        if (--remaining == 0) {
            loop.quit();
        }
    };

    auto intTask = lane.submit<int>(nodetool::Priority::Default, [](std::stop_token) -> nodetool::Result<int> {
        return 42;
    }).then(receiver, [&](nodetool::Result<int> result) {
        callbackThread = QThread::currentThread();
        if (result) {
            receivedValue = result.value();
        }
        finishOne();
    });

    auto voidTask = lane.submit<void>(nodetool::Priority::Default, [](std::stop_token) -> nodetool::Result<void> {
        return {};
    }).then(receiver, [&](nodetool::Result<void> result) {
        voidDelivered = result.has_value();
        finishOne();
    });

    auto errTask = lane.submit<int>(nodetool::Priority::Default, [](std::stop_token) -> nodetool::Result<int> {
        return nodetool::Error{nodetool::Errc::Offline, "offline", {}};
    }).then(receiver, [&](nodetool::Result<int> result) {
        if (!result) {
            errorCode = result.error().code;
        }
        finishOne();
    });

    QTimer::singleShot(5000, &loop, &QEventLoop::quit);
    loop.exec();

    QCOMPARE(remaining, 0);
    QCOMPARE(callbackThread, target.thread());
    QCOMPARE(receivedValue, 42);
    QVERIFY(voidDelivered);
    QCOMPARE(errorCode, nodetool::Errc::Offline);
    QVERIFY(!intTask.pending());
    QVERIFY(!voidTask.pending());
    QVERIFY(!errTask.pending());
}

void QtBridgeTest::opThenDeliversOnDedicatedQThread() {
    QThread workerQtThread;

    // A QObject moved to workerQtThread so invokeMethod runs on workerQtThread.
    auto target = std::make_unique<QObject>();
    target->moveToThread(&workerQtThread);

    nodetool::Lane lane(2);
    std::atomic<QThread*> callbackThread{nullptr};
    std::atomic<int> receivedValue{0};
    std::atomic<bool> done{false};

    std::shared_ptr<nodetool::qt::Receiver> receiver;
    std::unique_ptr<nodetool::Task> task;
    QMetaObject::invokeMethod(
        target.get(),
        [&]() {
            receiver = nodetool::qt::Receiver::create(target.get());
            task = std::make_unique<nodetool::Task>(
                lane.submit<int>(nodetool::Priority::Interactive, [](std::stop_token) -> nodetool::Result<int> {
                    return 99;
                }).then(receiver, [&](nodetool::Result<int> result) {
                    callbackThread.store(QThread::currentThread(), std::memory_order_release);
                    if (result) {
                        receivedValue.store(result.value(), std::memory_order_release);
                    }
                    // Destroy Task, Receiver, and QObject on workerQtThread before thread exit.
                    task.reset();
                    receiver.reset();
                    target.reset();
                    done.store(true, std::memory_order_release);
                }));
        },
        Qt::QueuedConnection);
    // Qt's event queue locks with a futex that ThreadSanitizer cannot see. The
    // thread starts after the post, so its creation orders the setup above and the
    // posted functor's captures before the worker reads them. The event loop
    // delivers the queued functor when it starts.
    workerQtThread.start();

    QVERIFY(QTest::qWaitFor([&] { return done.load(std::memory_order_acquire); }, 5000));

    workerQtThread.quit();
    QVERIFY(workerQtThread.wait(5000));

    QCOMPARE(callbackThread.load(std::memory_order_acquire), &workerQtThread);
    QCOMPARE(receivedValue.load(std::memory_order_acquire), 99);
}

void QtBridgeTest::nullTargetSilentlyDrops() {
    auto receiver = nodetool::qt::Receiver::create(nullptr);
    QVERIFY(!receiver->isAlive());

    nodetool::Completion<int> completion;
    int calls = 0;
    auto task = completion.operation().then(receiver, [&](nodetool::Result<int>) { ++calls; });
    completion.complete(7);
    QCoreApplication::processEvents();
    QCOMPARE(calls, 0);
}

void QtBridgeTest::targetDestroyedBeforeOpSettles() {
    auto target = std::make_unique<QObject>();
    auto receiver = nodetool::qt::Receiver::create(target.get());
    QVERIFY(receiver->isAlive());

    nodetool::Completion<int> completion;
    int calls = 0;
    auto task = completion.operation().then(receiver, [&](nodetool::Result<int>) { ++calls; });

    target.reset();
    QVERIFY(!receiver->isAlive());

    completion.complete(123);
    QCoreApplication::processEvents();
    QCOMPARE(calls, 0);
}

void QtBridgeTest::targetDestroyedWhileQueuedInEventLoop() {
    auto destroyedFlag = std::make_shared<std::atomic<bool>>(false);
    auto target = std::make_unique<TrackedTarget>(destroyedFlag);
    auto receiver = nodetool::qt::Receiver::create(target.get());

    nodetool::Completion<int> completion;
    int calls = 0;
    auto task = completion.operation().then(receiver, [&](nodetool::Result<int>) { ++calls; });

    // Settle the op first so QMetaObject::invokeMethod queues an event on target's loop.
    completion.complete(456);

    // Destroy target BEFORE the event loop dispatches the queued event.
    target.reset();
    QVERIFY(destroyedFlag->load(std::memory_order_acquire));
    QVERIFY(!receiver->isAlive());

    QCoreApplication::processEvents();
    QCOMPARE(calls, 0);
}

void QtBridgeTest::receiverDestroyedWhileQueuedInEventLoop() {
    QObject target;
    auto receiver = nodetool::qt::Receiver::create(&target);

    nodetool::Completion<int> completion;
    int calls = 0;
    auto task = completion.operation().then(receiver, [&](nodetool::Result<int>) { ++calls; });

    // Queue the delivery while receiver is alive.
    completion.complete(789);

    // Drop receiver before the event loop runs, while target stays alive.
    receiver.reset();

    QCoreApplication::processEvents();
    QCOMPARE(calls, 0);
    QVERIFY(!task.pending());
}

void QtBridgeTest::taskDestroyedSilencesDelivery() {
    QObject target;
    auto receiver = nodetool::qt::Receiver::create(&target);

    nodetool::Completion<int> completion;
    int calls = 0;
    {
        auto task = completion.operation().then(receiver, [&](nodetool::Result<int>) { ++calls; });
        completion.complete(101);
    }

    QCoreApplication::processEvents();
    QCOMPARE(calls, 0);
    QVERIFY(completion.stopToken().stop_requested());
}

void QtBridgeTest::callbackDestroyingTargetStopsRemainingQueuedCallbacks() {
    auto destroyedFlag = std::make_shared<std::atomic<bool>>(false);
    auto target = std::make_unique<TrackedTarget>(destroyedFlag);
    auto receiver = nodetool::qt::Receiver::create(target.get());

    nodetool::Completion<int> first;
    nodetool::Completion<int> second;
    int firstCalls = 0;
    int secondCalls = 0;

    auto t1 = first.operation().then(receiver, [&](nodetool::Result<int>) {
        ++firstCalls;
        // Destroys target (and child ReceiverRelay) synchronously while drain() is running.
        target.reset();
    });
    auto t2 = second.operation().then(receiver, [&](nodetool::Result<int>) {
        ++secondCalls;
    });

    first.complete(1);
    second.complete(2);
    QCoreApplication::processEvents();

    QCOMPARE(firstCalls, 1);
    QCOMPARE(secondCalls, 0);
    QVERIFY(destroyedFlag->load(std::memory_order_acquire));
    QVERIFY(!receiver->isAlive());
}

void QtBridgeTest::concurrentCompletionsRaceWithTargetDestruction() {
    nodetool::Lane lane(4);
    std::atomic<int> callbackAfterDestroy{0};

    constexpr int kIterations = 120;
    constexpr int kOpsPerIteration = 16;

    for (int iter = 0; iter < kIterations; ++iter) {
        auto destroyedFlag = std::make_shared<std::atomic<bool>>(false);
        auto target = std::make_unique<TrackedTarget>(destroyedFlag);
        auto receiver = nodetool::qt::Receiver::create(target.get());

        std::vector<nodetool::Task> tasks;
        tasks.reserve(kOpsPerIteration);
        for (int i = 0; i < kOpsPerIteration; ++i) {
            tasks.push_back(
                lane.submit<int>(
                    nodetool::Priority::Default,
                    [i](std::stop_token) -> nodetool::Result<int> {
                        if (i % 3 == 0) {
                            std::this_thread::yield();
                        }
                        return i;
                    })
                    .then(receiver, [destroyedFlag, &callbackAfterDestroy](nodetool::Result<int>) {
                        if (destroyedFlag->load(std::memory_order_acquire)) {
                            callbackAfterDestroy.fetch_add(1, std::memory_order_relaxed);
                        }
                    }));
        }

        if (iter % 2 == 0) {
            QCoreApplication::processEvents();
        }
        // Destroy target while worker threads are actively completing ops.
        target.reset();
        QCoreApplication::processEvents();
        tasks.clear();
        receiver.reset();
    }

    QCOMPARE(callbackAfterDestroy.load(std::memory_order_relaxed), 0);
}

void QtBridgeTest::concurrentCompletionsRaceWithReceiverDestruction() {
    nodetool::Lane lane(4);
    QObject target;

    constexpr int kIterations = 120;
    constexpr int kOpsPerIteration = 16;
    std::atomic<int> delivered{0};

    for (int iter = 0; iter < kIterations; ++iter) {
        auto receiver = nodetool::qt::Receiver::create(&target);
        std::vector<nodetool::Task> tasks;
        tasks.reserve(kOpsPerIteration);
        for (int i = 0; i < kOpsPerIteration; ++i) {
            tasks.push_back(
                lane.submit<int>(
                    nodetool::Priority::Default,
                    [i](std::stop_token) -> nodetool::Result<int> {
                        if (i % 2 == 0) {
                            std::this_thread::yield();
                        }
                        return i;
                    })
                    .then(receiver, [&delivered](nodetool::Result<int>) {
                        delivered.fetch_add(1, std::memory_order_relaxed);
                    }));
        }

        // Drop our Receiver handle while worker threads may hold temporary shared_ptrs
        // inside OpState::postReady(), exercising ~Receiver() from worker threads too.
        receiver.reset();
        QCoreApplication::processEvents();
        tasks.clear();
    }

    QVERIFY(delivered.load(std::memory_order_relaxed) >= 0);
}

void QtBridgeTest::nestedEventLoopDeliversSecondOp() {
    QObject target;
    auto receiver = nodetool::qt::Receiver::create(&target);
    nodetool::Lane lane(2);

    // Case 1: second Op completes from a worker thread while callback 1 is in a nested QEventLoop.
    {
        nodetool::Completion<int> first;
        nodetool::Completion<int> second;
        bool secondDelivered = false;
        int secondValue = 0;
        QEventLoop outerLoop;
        QEventLoop nestedLoop;

        auto t2 = second.operation().then(receiver, [&](nodetool::Result<int> result) {
            secondDelivered = result.has_value();
            if (result) {
                secondValue = result.value();
            }
            nestedLoop.quit();
        });

        bool secondDeliveredInNestedLoop = false;
        std::optional<nodetool::Task> workerTask;
        auto t1 = first.operation().then(receiver, [&](nodetool::Result<int>) {
            workerTask.emplace(
                lane.submit<void>(nodetool::Priority::Interactive, [&second](std::stop_token) -> nodetool::Result<void> {
                    second.complete(22);
                    return {};
                }).then(receiver, [](nodetool::Result<void>) {}));
            QTimer::singleShot(500, &nestedLoop, &QEventLoop::quit);
            nestedLoop.exec();
            secondDeliveredInNestedLoop = secondDelivered;
            outerLoop.quit();
        });

        first.complete(11);
        QTimer::singleShot(2000, &outerLoop, &QEventLoop::quit);
        outerLoop.exec();

        QVERIFY(secondDeliveredInNestedLoop);
        QCOMPARE(secondValue, 22);
    }

    // Case 2: second Op is already queued in pending when callback 1 enters a nested QEventLoop.
    {
        nodetool::Completion<int> first;
        nodetool::Completion<int> second;
        bool secondDelivered = false;
        bool secondDeliveredInNestedLoop = false;
        int secondValue = 0;
        QEventLoop outerLoop;
        QEventLoop nestedLoop;

        auto t1 = first.operation().then(receiver, [&](nodetool::Result<int>) {
            QTimer::singleShot(500, &nestedLoop, &QEventLoop::quit);
            nestedLoop.exec();
            secondDeliveredInNestedLoop = secondDelivered;
            outerLoop.quit();
        });
        auto t2 = second.operation().then(receiver, [&](nodetool::Result<int> result) {
            secondDelivered = result.has_value();
            if (result) {
                secondValue = result.value();
            }
            nestedLoop.quit();
        });

        first.complete(1);
        second.complete(33);
        QTimer::singleShot(2000, &outerLoop, &QEventLoop::quit);
        outerLoop.exec();

        QVERIFY(secondDeliveredInNestedLoop);
        QCOMPARE(secondValue, 33);
    }
}

void QtBridgeTest::targetMoveToThreadRebindsAndRepostsMidDrain() {
    QThread workerQtThread;

    auto target = std::make_unique<QObject>();
    auto receiver = nodetool::qt::Receiver::create(target.get());
    QThread* mainThread = QThread::currentThread();

    nodetool::Completion<int> first;
    nodetool::Completion<int> second;

    std::atomic<QThread*> firstThread{nullptr};
    std::atomic<QThread*> secondThread{nullptr};
    std::atomic<bool> secondIsCurrent{false};
    std::atomic<QThread*> thirdThread{nullptr};
    std::atomic<int> thirdValue{0};
    std::atomic<bool> done{false};

    nodetool::Lane lane(2);
    std::unique_ptr<nodetool::Task> thirdTask;

    auto t1 = first.operation().then(receiver, [&](nodetool::Result<int>) {
        firstThread.store(QThread::currentThread(), std::memory_order_release);
        // Move target (and parented ReceiverRelay) to workerQtThread mid-drain.
        target->moveToThread(&workerQtThread);
    });

    auto t2 = second.operation().then(receiver, [&](nodetool::Result<int>) {
        secondThread.store(QThread::currentThread(), std::memory_order_release);
        secondIsCurrent.store(receiver->isCurrentThread(), std::memory_order_release);

        // Submit a new Op from workerQtThread after the move and verify delivery + Task teardown.
        thirdTask = std::make_unique<nodetool::Task>(
            lane.submit<int>(nodetool::Priority::Interactive, [](std::stop_token) -> nodetool::Result<int> {
                return 77;
            }).then(receiver, [&](nodetool::Result<int> result) {
                thirdThread.store(QThread::currentThread(), std::memory_order_release);
                if (result) {
                    thirdValue.store(result.value(), std::memory_order_release);
                }
                thirdTask.reset();
                receiver.reset();
                target.reset();
                done.store(true, std::memory_order_release);
            }));
    });

    // Queue both before draining so callback 2 is pending when callback 1 moves target.
    first.complete(1);
    second.complete(2);

    // Run callback 1 on mainThread (which moves target + ReceiverRelay to workerQtThread
    // and reposts drain) before starting workerQtThread so pthread_create establishes
    // the happens-before edge for ReceiverRelay under TSan (Qt's queue uses an uninstrumented futex).
    QVERIFY(QTest::qWaitFor([&] { return firstThread.load(std::memory_order_acquire) != nullptr; }, 5000));
    workerQtThread.start();

    (void)QTest::qWaitFor([&] { return done.load(std::memory_order_acquire); }, 5000);

    // Ensure cleanup even on failure paths.
    if (!done.load(std::memory_order_acquire) && target) {
        std::atomic<bool> cleaned{false};
        QMetaObject::invokeMethod(
            target.get(),
            [&]() {
                thirdTask.reset();
                receiver.reset();
                target.reset();
                cleaned.store(true, std::memory_order_release);
            },
            Qt::QueuedConnection);
        (void)QTest::qWaitFor([&] { return cleaned.load(std::memory_order_acquire); }, 2000);
    }

    workerQtThread.quit();
    QVERIFY(workerQtThread.wait(5000));

    QCOMPARE(firstThread.load(std::memory_order_acquire), mainThread);
    QCOMPARE(secondThread.load(std::memory_order_acquire), &workerQtThread);
    QVERIFY(secondIsCurrent.load(std::memory_order_acquire));
    QCOMPARE(thirdThread.load(std::memory_order_acquire), &workerQtThread);
    QCOMPARE(thirdValue.load(std::memory_order_acquire), 77);
}

void QtBridgeTest::taskDestroyedOnMovedTargetThread() {
    QThread workerQtThread;

    auto target = std::make_unique<QObject>();
    auto receiver = nodetool::qt::Receiver::create(target.get());

    nodetool::Completion<int> completion;
    std::atomic<int> calls{0};
    auto task = std::make_unique<nodetool::Task>(
        completion.operation().then(receiver, [&calls](nodetool::Result<int>) {
            calls.fetch_add(1, std::memory_order_relaxed);
        }));

    // Move target from thread A (main) to thread B (workerQtThread) after then().
    target->moveToThread(&workerQtThread);

    std::atomic<bool> done{false};
    std::atomic<bool> destroyedOnWorker{false};
    QMetaObject::invokeMethod(
        target.get(),
        [&]() {
            // Destroying the Task on thread B must validate against the receiver's
            // current callbackThread() (thread B), not the stale thread A captured at then().
            task.reset();
            destroyedOnWorker.store(QThread::currentThread() == &workerQtThread, std::memory_order_release);
            receiver.reset();
            target.reset();
            done.store(true, std::memory_order_release);
        },
        Qt::QueuedConnection);
    // Start after posting so thread creation orders the setup above before the worker reads it under TSan.
    workerQtThread.start();

    QVERIFY(QTest::qWaitFor([&] { return done.load(std::memory_order_acquire); }, 5000));

    workerQtThread.quit();
    QVERIFY(workerQtThread.wait(5000));

    QVERIFY(destroyedOnWorker.load(std::memory_order_acquire));
    QVERIFY(completion.stopToken().stop_requested());
    QCOMPARE(calls.load(std::memory_order_relaxed), 0);
}

void QtBridgeTest::listModelDiffEmptyAndNoOp() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    QSignalSpy insertSpy(&model, &QAbstractItemModel::rowsInserted);
    QSignalSpy removeSpy(&model, &QAbstractItemModel::rowsRemoved);
    QSignalSpy moveSpy(&model, &QAbstractItemModel::rowsMoved);
    QSignalSpy dataSpy(&model, &QAbstractItemModel::dataChanged);
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);

    // Empty -> empty: no-op.
    auto res = model.sync({});
    QVERIFY(!res.changed());
    QCOMPARE(insertSpy.count(), 0);
    QCOMPARE(removeSpy.count(), 0);
    QCOMPARE(resetSpy.count(), 0);

    // Empty -> non-empty: single insert, zero resets.
    std::vector<TestItem> initial = {
        {"a", "Alpha", 1},
        {"b", "Beta", 2},
        {"c", "Gamma", 3},
    };
    res = model.sync(initial);
    QVERIFY(res.changed());
    QCOMPARE(res.inserted, 3);
    QVERIFY(!res.reset);
    QCOMPARE(insertSpy.count(), 1);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.count(), 3);

    // Identical -> identical: no-op.
    insertSpy.clear();
    res = model.sync(initial);
    QVERIFY(!res.changed());
    QCOMPARE(insertSpy.count(), 0);
    QCOMPARE(removeSpy.count(), 0);
    QCOMPARE(moveSpy.count(), 0);
    QCOMPARE(dataSpy.count(), 0);
    QCOMPARE(resetSpy.count(), 0);

    // Non-empty -> empty: single remove, zero resets.
    res = model.sync({});
    QVERIFY(res.changed());
    QCOMPARE(res.removed, 3);
    QVERIFY(!res.reset);
    QCOMPARE(removeSpy.count(), 1);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.count(), 0);
}

void QtBridgeTest::listModelDiffInsertsAndRemoves() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    model.sync({{"b", "B", 2}, {"d", "D", 4}});

    QSignalSpy insertSpy(&model, &QAbstractItemModel::rowsInserted);
    QSignalSpy removeSpy(&model, &QAbstractItemModel::rowsRemoved);
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);

    // Insert at front, middle, and back in one diff.
    auto res = model.sync({
        {"a", "A", 1},
        {"b", "B", 2},
        {"c", "C", 3},
        {"d", "D", 4},
        {"e", "E", 5},
        {"f", "F", 6},
    });
    QCOMPARE(res.inserted, 4);
    QCOMPARE(res.removed, 0);
    QCOMPARE(res.moved, 0);
    QCOMPARE(res.updated, 0);
    QCOMPARE(insertSpy.count(), 3); // [a], [c], [e, f]
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.count(), 6);
    QCOMPARE(model.at(0).id, QString("a"));
    QCOMPARE(model.at(2).id, QString("c"));
    QCOMPARE(model.at(5).id, QString("f"));

    // Remove contiguous and non-contiguous runs: remove [a], [c, d], [f].
    insertSpy.clear();
    res = model.sync({{"b", "B", 2}, {"e", "E", 5}});
    QCOMPARE(res.removed, 4);
    QCOMPARE(res.inserted, 0);
    QCOMPARE(removeSpy.count(), 3); // [f], [c, d], [a]
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.count(), 2);
    QCOMPARE(model.at(0).id, QString("b"));
    QCOMPARE(model.at(1).id, QString("e"));
}

void QtBridgeTest::listModelDiffUpdatesAndRoles() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    model.sync({
        {"1", "One", 10},
        {"2", "Two", 20},
        {"3", "Three", 30},
    });

    QSignalSpy insertSpy(&model, &QAbstractItemModel::rowsInserted);
    QSignalSpy removeSpy(&model, &QAbstractItemModel::rowsRemoved);
    QSignalSpy moveSpy(&model, &QAbstractItemModel::rowsMoved);
    QSignalSpy dataSpy(&model, &QAbstractItemModel::dataChanged);
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);

    auto res = model.syncWithRoles({
        {"1", "One", 10},
        {"2", "Two-Updated", 20},
        {"3", "Three", 31},
    });
    QCOMPARE(res.updated, 2);
    QCOMPARE(res.inserted, 0);
    QCOMPARE(res.removed, 0);
    QCOMPARE(res.moved, 0);
    QCOMPARE(insertSpy.count(), 0);
    QCOMPARE(removeSpy.count(), 0);
    QCOMPARE(moveSpy.count(), 0);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(dataSpy.count(), 2);

    const auto firstRoles = dataSpy.at(0).at(2).value<QList<int>>();
    QCOMPARE(dataSpy.at(0).at(0).toModelIndex().row(), 1);
    QCOMPARE(firstRoles, QList<int>{TestListModel::NameRole});

    const auto secondRoles = dataSpy.at(1).at(2).value<QList<int>>();
    QCOMPARE(dataSpy.at(1).at(0).toModelIndex().row(), 2);
    QCOMPARE(secondRoles, QList<int>{TestListModel::ValueRole});

    QCOMPARE(model.data(model.index(1), TestListModel::NameRole).toString(), QString("Two-Updated"));
    QCOMPARE(model.data(model.index(2), TestListModel::ValueRole).toInt(), 31);
}

void QtBridgeTest::listModelDiffMovesAndReorders() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    model.sync({
        {"a", "A", 1},
        {"b", "B", 2},
        {"c", "C", 3},
        {"d", "D", 4},
    });

    QSignalSpy moveSpy(&model, &QAbstractItemModel::rowsMoved);
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);

    // Block move: [a, b, c, d] -> [c, d, a, b] should emit a single block move.
    auto res = model.sync({
        {"c", "C", 3},
        {"d", "D", 4},
        {"a", "A", 1},
        {"b", "B", 2},
    });
    QCOMPARE(res.moved, 2);
    QCOMPARE(res.inserted, 0);
    QCOMPARE(res.removed, 0);
    QCOMPARE(res.updated, 0);
    QCOMPARE(moveSpy.count(), 1);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.at(0).id, QString("c"));
    QCOMPARE(model.at(1).id, QString("d"));
    QCOMPARE(model.at(2).id, QString("a"));
    QCOMPARE(model.at(3).id, QString("b"));

    // Full reversal: [c, d, a, b] -> [b, a, d, c].
    moveSpy.clear();
    res = model.sync({
        {"b", "B", 2},
        {"a", "A", 1},
        {"d", "D", 4},
        {"c", "C", 3},
    });
    QVERIFY(res.moved > 0);
    QVERIFY(moveSpy.count() > 0);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.at(0).id, QString("b"));
    QCOMPARE(model.at(1).id, QString("a"));
    QCOMPARE(model.at(2).id, QString("d"));
    QCOMPARE(model.at(3).id, QString("c"));
}

void QtBridgeTest::listModelDiffCombinedOperations() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    model.sync({
        {"1", "One", 1},
        {"2", "Two", 2},
        {"3", "Three", 3},
        {"4", "Four", 4},
        {"5", "Five", 5},
    });

    QSignalSpy insertSpy(&model, &QAbstractItemModel::rowsInserted);
    QSignalSpy removeSpy(&model, &QAbstractItemModel::rowsRemoved);
    QSignalSpy moveSpy(&model, &QAbstractItemModel::rowsMoved);
    QSignalSpy dataSpy(&model, &QAbstractItemModel::dataChanged);
    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);

    // Remove 2 and 5, insert 0 and 6, move 4 before 1, update 3.
    const std::vector<TestItem> target = {
        {"0", "Zero", 0},
        {"4", "Four", 4},
        {"1", "One", 1},
        {"3", "Three-Edited", 33},
        {"6", "Six", 6},
    };
    auto res = model.sync(target);

    QCOMPARE(res.removed, 2);
    QCOMPARE(res.inserted, 2);
    QCOMPARE(res.moved, 1);
    QCOMPARE(res.updated, 1);
    QVERIFY(!res.reset);
    QVERIFY(insertSpy.count() > 0);
    QVERIFY(removeSpy.count() > 0);
    QVERIFY(moveSpy.count() > 0);
    QCOMPARE(dataSpy.count(), 1);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(model.items(), target);
}

void QtBridgeTest::listModelDiffDuplicateKeysFallback() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    model.sync({{"a", "A", 1}, {"b", "B", 2}});

    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);
    const std::vector<TestItem> dupes = {{"a", "A1", 1}, {"a", "A2", 2}};
    auto res = model.sync(dupes);
    QVERIFY(res.reset);
    QCOMPARE(resetSpy.count(), 1);
    QCOMPARE(model.items(), dupes);
}

void QtBridgeTest::listModelDiffRealisticRowCount() {
    TestListModel model;
    QAbstractItemModelTester tester(&model, QAbstractItemModelTester::FailureReportingMode::QtTest);

    constexpr int kRows = 500;
    std::vector<TestItem> initial;
    initial.reserve(kRows);
    for (int i = 0; i < kRows; ++i) {
        initial.push_back({QString("row-%1").arg(i), QString("Name %1").arg(i), i});
    }
    model.sync(initial);

    QSignalSpy resetSpy(&model, &QAbstractItemModel::modelReset);
    QSignalSpy dataSpy(&model, &QAbstractItemModel::dataChanged);

    // Remove every 10th row, update every 7th surviving row, move last 20 to front, append 15 new.
    std::vector<TestItem> next;
    next.reserve(kRows);
    for (int i = kRows - 20; i < kRows; ++i) {
        if (i % 10 != 0) {
            next.push_back({QString("row-%1").arg(i), QString("Name %1").arg(i), i});
        }
    }
    for (int i = 0; i < kRows - 20; ++i) {
        if (i % 10 == 0) {
            continue;
        }
        int val = (i % 7 == 0) ? (i + 1000) : i;
        next.push_back({QString("row-%1").arg(i), QString("Name %1").arg(i), val});
    }
    for (int i = 0; i < 15; ++i) {
        next.push_back({QString("new-%1").arg(i), QString("New %1").arg(i), i});
    }

    auto res = model.syncWithRoles(next);
    QVERIFY(!res.reset);
    QCOMPARE(resetSpy.count(), 0);
    QCOMPARE(res.removed, 50);
    QCOMPARE(res.inserted, 15);
    QVERIFY(res.moved > 0);
    QVERIFY(res.updated > 0);
    QCOMPARE(dataSpy.count(), res.updated);
    QCOMPARE(model.items(), next);
}

void QtBridgeTest::listModelDiffStringViewKeyWithReallocation() {
    struct ViewItem {
        std::string id;
        std::string label;
        bool operator==(const ViewItem& other) const = default;
    };

    std::vector<ViewItem> current = {
        {"k0", "zero"},
        {"k1", "one"},
    };
    current.shrink_to_fit();

    // Insert enough rows to force current to reallocate while `present` holds keys.
    std::vector<ViewItem> next;
    next.reserve(40);
    for (int i = 0; i < 16; ++i) {
        next.push_back({"pre" + std::to_string(i), "pre"});
    }
    next.push_back({"k0", "zero-updated"});
    for (int i = 0; i < 16; ++i) {
        next.push_back({"mid" + std::to_string(i), "mid"});
    }
    next.push_back({"k1", "one"});

    nodetool::qt::ListModelCallbacks noopOps{
        .beginInsertRows = [](int, int) {},
        .endInsertRows = []() {},
        .beginRemoveRows = [](int, int) {},
        .endRemoveRows = []() {},
        .beginMoveRows = [](int, int, int) { return true; },
        .endMoveRows = []() {},
        .emitDataChanged = [](int, const QList<int>&) {},
        .beginResetModel = []() {},
        .endResetModel = []() {},
    };

    auto res = nodetool::qt::applyListDiff(
        current,
        next,
        [](const ViewItem& item) -> std::string_view { return item.id; },
        std::equal_to<>{},
        noopOps);

    QVERIFY(!res.reset);
    QCOMPARE(res.inserted, 32);
    QCOMPARE(res.updated, 1);
    QCOMPARE(current, next);
}

void QtBridgeTest::listModelDiffStringViewMovesAndRemovals() {
    struct Row {
        std::string id;
        int version = 0;
        bool operator==(const Row& other) const = default;
    };

    auto makeId = [](int n) {
        std::string s = "0123456789abcdef0123456789ab";
        s += std::to_string(1000 + n); // 32 chars (exceeds SSO)
        return s;
    };

    std::vector<Row> current;
    for (int i = 0; i < 12; ++i) {
        current.push_back({makeId(i), i});
    }

    // Remove 0, 5, 11; move 8..10 to front; update 3; insert 2 new rows.
    std::vector<Row> next;
    for (int i = 8; i <= 10; ++i) {
        next.push_back({makeId(i), i});
    }
    next.push_back({makeId(100), 100});
    for (int i = 1; i <= 7; ++i) {
        if (i == 5) continue;
        next.push_back({makeId(i), i == 3 ? 333 : i});
    }
    next.push_back({makeId(101), 101});

    nodetool::qt::ListModelCallbacks noopOps{
        .beginInsertRows = [](int, int) {},
        .endInsertRows = []() {},
        .beginRemoveRows = [](int, int) {},
        .endRemoveRows = []() {},
        .beginMoveRows = [](int, int, int) { return true; },
        .endMoveRows = []() {},
        .emitDataChanged = [](int, const QList<int>&) {},
        .beginResetModel = []() {},
        .endResetModel = []() {},
    };

    auto res = nodetool::qt::applyListDiff(
        current,
        next,
        [](const Row& item) -> std::string_view { return item.id; },
        std::equal_to<>{},
        noopOps);

    QVERIFY(!res.reset);
    QCOMPARE(res.removed, 3);
    QCOMPARE(res.inserted, 2);
    QCOMPARE(res.moved, 3);
    QCOMPARE(res.updated, 1);
    QCOMPARE(current, next);
}

QTEST_GUILESS_MAIN(QtBridgeTest)
#include "tst_qt_bridge.moc"

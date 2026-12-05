#include "editor/host/GameHost.h"

namespace nodetool::game {

GameHost::GameHost(PrivateTag, std::shared_ptr<nodetool::app::AppHost> app,
                   std::shared_ptr<nodetool::documents::Documents> documents,
                   std::shared_ptr<nodetool::MediaStore> media)
    : app_(std::move(app)), documents_(std::move(documents)), media_(std::move(media)) {}

GameHost::~GameHost() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

nodetool::Result<std::shared_ptr<GameHost>> GameHost::openRemote(nodetool::app::RemoteOptions options) {
  auto opened = nodetool::app::AppHost::openRemote(std::move(options));
  if (!opened) {
    return opened.error();
  }
  auto app = std::move(opened).value();
  auto documents = app->documents();
  auto media = app->media();
  return std::make_shared<GameHost>(PrivateTag{}, std::move(app), std::move(documents), std::move(media));
}

std::shared_ptr<GameHost> GameHost::adopt(std::shared_ptr<nodetool::documents::Documents> documents,
                                          std::shared_ptr<nodetool::MediaStore> media) {
  return std::make_shared<GameHost>(PrivateTag{}, nullptr, std::move(documents), std::move(media));
}

nodetool::ShutdownStatus GameHost::shutdown(std::chrono::steady_clock::time_point deadline) {
  std::lock_guard lock(shutdownMutex_);
  if (shutdownDone_) {
    return nodetool::ShutdownStatus::Complete;
  }
  shutdownDone_ = true;
  if (app_) {
    return app_->shutdown(deadline);
  }
  auto status = nodetool::ShutdownStatus::Complete;
  if (documents_) {
    status = documents_->shutdown(deadline);
  }
  if (media_ && media_->shutdown(deadline) != nodetool::ShutdownStatus::Complete) {
    status = nodetool::ShutdownStatus::TimedOut;
  }
  return status;
}

void GameHost::release(std::shared_ptr<GameHost> host) {
  if (!host) {
    return;
  }
  nodetool::app::detail::runOffUiThread([owned = std::move(host)]() mutable { owned.reset(); });
}

} // namespace nodetool::game

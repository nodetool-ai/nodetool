#include "GenerationHistory.h"
#include <QDateTime>
#include <QJsonDocument> // json-boundary: list query and output JSON I/O
#include <algorithm>
#include "../host/EditorHost.h"
#include "../host/RowJson.h"
#include <QPointer>
namespace nodetool::node_editor {
namespace {
constexpr qsizetype ItemLimit = 8 * 1024 * 1024;
constexpr qsizetype HistoryLimit = 64 * 1024 * 1024;
void collectMedia(const QJsonValue &value, QVariantList &media, int &visited, int depth=0) { // json-boundary: dynamic node output media scan
  if (++visited>1024 || depth>16) { return; }
  if (value.isArray()) { for (const auto &item:value.toArray()) { collectMedia(item,media,visited,depth+1); } return; }
  if (!value.isObject()) { return; }
  const auto object=value.toObject(); const auto type=object["type"].toString();
  if (type=="image" || type=="video" || type=="audio") { media.append(QVariantMap{{"kind",type},{"locator",object.toVariantMap()}}); return; }
  for (auto item=object.begin();item!=object.end();++item) { collectMedia(item.value(),media,visited,depth+1); }
}
}
GenerationHistory::GenerationHistory(ExecutionGenerationStore *store,QObject *parent):QObject(parent),store_(store){}
GenerationHistory::~GenerationHistory(){cancel();}
void GenerationHistory::cancel(){++epoch_;listTask_=nodetool::Task{};downloadTask_=nodetool::Task{};loading_=false;pending_refresh_=false;pending_.clear();hydrated_.clear();bytes_=0;}
void GenerationHistory::reset(){
  cancel(); if(!workflow_.isEmpty()){store_->replacePersisted(workflow_,{});} workflow_.clear();selectedNode_.clear();nodeIds_.clear();error_.clear();
  emit changed();
}
void GenerationHistory::setWorkflow(const schema::WorkflowResponse &snapshot){
  const auto &id=snapshot.id;
  if(id!=workflow_){cancel();store_->replacePersisted(workflow_,{});workflow_=id;selectedNode_.clear();error_.clear();}
  nodeIds_.clear();
  if(snapshot.graph.has_value() && snapshot.graph->value.has_value()){
    for(const auto &box:snapshot.graph->value->get().nodes){nodeIds_.insert(box.get().id);}
  }
  emit changed();
}
void GenerationHistory::setWorkflow(const QJsonObject &snapshot){ // json-boundary: legacy workflow JSON bridge
  setWorkflow(schema::WorkflowResponse::fromJson(snapshot));
}
void GenerationHistory::selectNode(const QString &id){if(selectedNode_==id){return;}selectedNode_=id;emit changed();}
void GenerationHistory::liveChanged(){emit changed();}
void GenerationHistory::fail(const QString &message){loading_=false;error_=message;pending_.clear();hydrated_.clear();emit changed();}
void GenerationHistory::expectHost(bool coming){
  hostComing_=coming;
  if(!coming){failWaiting(tr("Connect to a server to load generations."));}
}
void GenerationHistory::failWaiting(const QString &message){
  hostComing_=false;
  if(rows_ || !pending_refresh_){return;}
  cancel();fail(message);
}
void GenerationHistory::fetch(const QString &getUrl,quint64 epoch,std::function<void(QByteArray)> done){
  // A relative /api/ path or an absolute URL on the host's origin goes to the host's server with
  // its credentials. Another https:// origin, such as a signed storage URL, downloads without them
  // through the public-address policy. Plain http:// on another origin is refused.
  QUrl url(getUrl);QString path;bool external=false;
  const auto port=[](const QUrl &value){return value.port(value.scheme()=="https"?443:80);};
  if(getUrl.startsWith(QLatin1String("asset://"))){path=getUrl;}
  else if(url.isRelative() && url.path().startsWith("/api/") && !getUrl.startsWith("//")){path=url.toString(QUrl::RemoveScheme|QUrl::RemoveAuthority);}
  else if(url.isValid() && !base_.isEmpty() && url.userInfo().isEmpty() && url.scheme()==base_.scheme() && url.host()==base_.host() && port(url)==port(base_)){path=url.toString(QUrl::RemoveScheme|QUrl::RemoveAuthority|QUrl::RemoveFragment);}
  else if(url.isValid() && url.scheme()=="https" && !url.host().isEmpty() && url.userInfo().isEmpty()){path=url.toString(QUrl::RemoveFragment);external=true;}
  // A URL this client refuses, such as storage on a private address, skips that one asset
  // instead of failing the whole history.
  if(!download_){fail(tr("Generation asset has no supported download URL"));return;}
  if(path.isEmpty()){hydrateNext(epoch);return;}
  downloadTask_=download_(path,external).then(receiver_,[self=QPointer(this),epoch,done=std::move(done)](nodetool::Result<QByteArray> body){
    if(!self || epoch!=self->epoch_){return;}
    if(!body && (body.error().code==nodetool::Errc::NotGranted || body.error().code==nodetool::Errc::Invalid)){self->hydrateNext(epoch);return;}
    if(!body){self->fail(tr("Generation request failed (%1). Refresh history to retry.").arg(QString::fromStdString(body.error().message)));return;}
    if(body.value().size()>ItemLimit){self->fail(tr("Generation exceeds the lossless execution value limit"));return;}
    done(body.value());
  });
}
void GenerationHistory::refresh(){
  cancel();error_.clear();store_->replacePersisted(workflow_,{});
  if(!rows_ || workflow_.isEmpty()){pending_refresh_=!rows_ && !workflow_.isEmpty() && hostComing_;if(!pending_refresh_){error_=tr("Connect and open a saved workflow to load generations.");}emit changed();return;}
  loading_=true;emit changed();const auto epoch=epoch_;
  nodetool::rows::ListOptions options;
  options.rawQueryJson=QJsonDocument(QJsonObject{{"workflow_id",workflow_},{"page_size",10000}}).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
  listTask_=rows_->listPage(nodetool::rows::Kind::Asset,std::move(options)).then(receiver_,[self=QPointer(this),epoch](nodetool::Result<nodetool::rows::RowPage> page){
    if(!self || epoch!=self->epoch_){return;}
    if(!page){self->fail(tr("Generation history failed to load: %1").arg(QString::fromStdString(page.error().message)));return;}
    auto assets=rowjson::assets(page.value());
    if(!assets){self->fail(tr("Invalid generation history response"));return;}
    self->accept(assets.value(),page.value().hasMore || !page.value().nextCursor.empty(),epoch);
  });
}
void GenerationHistory::accept(const QJsonArray &assets,bool more,quint64 epoch){ // json-boundary: asset rows
    if(more){fail(tr("Generation history exceeds the server listing limit"));return;}
    QSet<QString> ids;
    for(const auto &value:assets){
      const auto raw=value.toObject();
      PendingAsset asset;
      asset.id=raw["id"].toString();
      asset.nodeId=raw["node_id"].toString();
      asset.workflowId=raw["workflow_id"].toString();
      asset.userId=raw["user_id"].toString();
      asset.jobId=raw["job_id"].toString();
      asset.contentType=raw["content_type"].toString();
      asset.name=raw["name"].toString();
      asset.createdAt=raw["created_at"].toString();
      asset.getUrl=raw["get_url"].toString();
      asset.offline=raw["offline"].toBool();
      asset.hasJsonMetadata=raw["metadata"].toObject()["json"].isObject();
      asset.hasSize=raw["size"].isDouble();
      asset.size=raw["size"].toDouble();
      if(asset.workflowId!=workflow_ || asset.userId!=user_ || asset.id.isEmpty() || ids.contains(asset.id)){fail(tr("Generation asset scope does not match this workflow and account"));return;}
      ids.insert(asset.id);
      if(nodeIds_.contains(asset.nodeId) && asset.contentType!="folder"){pending_.append(std::move(asset));}
    }
    hydrateNext(epoch);
}
void GenerationHistory::setHost(const std::shared_ptr<EditorHost> &host){
  if(!host){setRows(nullptr,user_);return;}
  const auto account=host->baseUrl().toString()+QLatin1Char('\n')+host->token()+QLatin1Char('\n')+host->userId();
  if(!account_.isEmpty() && account_!=account){store_->clear();}
  account_=account;
  std::weak_ptr<EditorHost> weak=host;
  setRows(host->rows(),host->userId(),[weak](const QString &target,bool external)->nodetool::Op<QByteArray>{
    auto live=weak.lock();
    if(!live){return rowjson::failedOp<QByteArray>(nodetool::Error{nodetool::Errc::Cancelled,"host closed",{}});}
    if(!external && target.startsWith(QLatin1String("asset://")) && live->media()){
      const std::string assetId=target.mid(8).toStdString();
      auto media=live->media();
      nodetool::Completion<QByteArray> completion;
      auto op=completion.operation();
      auto stopCall=std::make_shared<std::optional<std::stop_callback<std::function<void()>>>>();
      auto call=media->acquire(nodetool::MediaRef{nodetool::MediaRef::Kind::Asset,assetId},
                               {nodetool::MediaUse::Export,nodetool::Priority::Interactive})
                    .forward([completion,stopCall](nodetool::Result<nodetool::MediaLease> lease) mutable {
                      if(!lease){completion.complete(lease.error());return;}
                      auto reader=lease.value().openReader();
                      if(!reader){completion.complete(nodetool::Error{nodetool::Errc::Internal,"media lease has no reader",{}});return;}
                      const auto total=reader->size();
                      if(total>static_cast<std::uint64_t>(ItemLimit+1)){
                        completion.complete(nodetool::Error{nodetool::Errc::Unsupported,"generation exceeds size limit",{}});
                        return;
                      }
                      QByteArray bytes(static_cast<qsizetype>(total),Qt::Uninitialized);
                      std::uint64_t offset=0;
                      while(offset<total){
                        auto got=reader->read(offset,std::span<std::byte>(reinterpret_cast<std::byte *>(bytes.data())+offset,total-offset),completion.stopToken());
                        if(!got){completion.complete(got.error());return;}
                        if(got.value()==0){break;}
                        offset+=got.value();
                      }
                      bytes.resize(static_cast<qsizetype>(offset));
                      completion.complete(std::move(bytes));
                    });
      stopCall->emplace(completion.stopToken(),std::function<void()>([call]{
        if(auto state=call.lock()){state->cancel(false);}
      }));
      return op;
    }
    return external?live->rpc().fetchExternal(target,ItemLimit+1):live->rpc().rest("GET",target);
  },host->baseUrl());
}
void GenerationHistory::setRows(std::shared_ptr<nodetool::rows::Rows> rows,const QString &userId,Download download,const QUrl &base){
  // A list in flight, or asked for without a host, runs again on the new host.
  const bool again=loading_ || pending_refresh_;
  cancel();rows_=std::move(rows);download_=std::move(download);base_=base;
  if(rows_){user_=userId;}
  if(again && rows_ && !workflow_.isEmpty()){refresh();return;}
  // Without a host the list stays queued, also across repeated null hosts.
  if(again && !rows_ && !workflow_.isEmpty()){pending_refresh_=true;}
  emit changed();
}
void GenerationHistory::hydrateNext(quint64 epoch){
  if(epoch!=epoch_){return;}
  if(pending_.isEmpty()){
    for(auto &history:hydrated_){std::sort(history.begin(),history.end(),[](const auto &a,const auto &b){return a.createdAt==b.createdAt?a.id<b.id:a.createdAt<b.createdAt;});}
    store_->replacePersisted(workflow_,hydrated_);loading_=false;hydrated_.clear();emit changed();return;
  }
  const auto asset=pending_.takeFirst();
  if(asset.offline){fail(tr("A generation asset is offline. Relink it or choose another generation."));return;}
  if(asset.contentType.startsWith("text/") || (asset.contentType.contains("json") && asset.hasJsonMetadata)){
    const QString target = (base_.isEmpty() && !asset.id.isEmpty()) ? (QStringLiteral("asset://") + asset.id) : asset.getUrl;
    fetch(target,epoch,[this,asset,epoch](const QByteArray &bytes){
      if (asset.hasSize && asset.size >= 0 && asset.size != bytes.size()) { fail(tr("Generation content changed or is incomplete. Refresh history to retry.")); return; }
      QJsonObject outputs; // json-boundary: dynamic node output map
      if(asset.contentType.startsWith("text/")){
        const auto text=QString::fromUtf8(bytes);if(text.toUtf8()!=bytes){fail(tr("Generation text is not valid UTF-8"));return;}outputs={{"output",text}};
      }else{
        QJsonParseError parse;const auto document=QJsonDocument::fromJson(bytes,&parse); // json-boundary: downloaded JSON output decode
        if(parse.error!=QJsonParseError::NoError || !document.isObject()){fail(tr("Generation JSON must contain its complete output object"));return;}outputs=document.object(); // json-boundary: downloaded JSON output decode
      }
      finishAsset(asset,outputs,epoch);
    });return;
  }
  QString type;
  if(asset.contentType.contains("json")){type="json";}else if(asset.contentType.startsWith("image/")){type="image";}else if(asset.contentType.startsWith("video/")){type="video";}else if(asset.contentType.startsWith("audio/")){type="audio";}else if(asset.contentType.startsWith("model/") || asset.name.endsWith(".glb",Qt::CaseInsensitive) || asset.name.endsWith(".gltf",Qt::CaseInsensitive)){type="model_3d";}else{type="asset";}
  finishAsset(asset,{{"output",QJsonObject{{"type",type},{"asset_id",asset.id},{"uri",QStringLiteral("asset://")+asset.id}}}},epoch); // json-boundary: dynamic media ref output
}
void GenerationHistory::finishAsset(const PendingAsset &asset,const QJsonObject &outputs,quint64 epoch){ // json-boundary: dynamic node output map
  if(epoch!=epoch_){return;}bytes_+=QJsonDocument(outputs).toJson(QJsonDocument::Compact).size(); // json-boundary: dynamic output byte accounting
  if(bytes_>HistoryLimit){fail(tr("Generation history exceeds the lossless execution cache limit"));return;}
  const auto created=QDateTime::fromString(asset.createdAt,Qt::ISODateWithMs);if(!created.isValid()){fail(tr("Generation has an invalid creation time"));return;}
  hydrated_[asset.nodeId].append({asset.id,asset.jobId,created.toMSecsSinceEpoch(),outputs,{}});
  QMetaObject::invokeMethod(this,[this,epoch]{hydrateNext(epoch);},Qt::QueuedConnection);
}
bool GenerationHistory::contains(const QString &nodeId,const QString &id)const{
  const auto history=store_->generations(workflow_).value(nodeId);return std::any_of(history.cbegin(),history.cend(),[&](const auto &entry){return entry.id==id;});
}
QJsonObject GenerationHistory::outputs(const QString &nodeId,const QString &id)const{ // json-boundary: dynamic node output map
  for(const auto &entry:store_->generations(workflow_).value(nodeId)){if(entry.id==id){return entry.outputs;}}return {};
}
QVariantList GenerationHistory::rows()const{
  QVariantList rows;
  for(const auto &entry:store_->generations(workflow_).value(selectedNode_)){
    QVariantList media; int visited=0; collectMedia(entry.outputs,media,visited);
    QString text;
    if (media.isEmpty()) {
      if (entry.outputs.size()==1 && entry.outputs.begin().value().isString()) { text=entry.outputs.begin().value().toString(); }
      else { text=QString::fromUtf8(QJsonDocument(entry.outputs).toJson(QJsonDocument::Indented)); } // json-boundary: dynamic output display formatting
    }
    rows.append(QVariantMap{{"id",entry.id},{"jobId",entry.jobId},{"created",QDateTime::fromMSecsSinceEpoch(entry.createdAt).toString(Qt::ISODate)},{"text",text.left(8192)},{"truncated",text.size()>8192},{"media",media}});
  }
  return rows;
}
}

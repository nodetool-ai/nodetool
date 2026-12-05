#include "GenerationHistory.h"
#include <QDateTime>
#include <QJsonDocument> // json-boundary: HTTP tRPC and output JSON I/O
#include <QNetworkCookieJar>
#include <QNetworkReply>
#include <QUrlQuery>
#include <algorithm>
#include "nodetool/account/qt/ServerToken.h"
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
QJsonObject trpcData(const QByteArray &bytes) { // json-boundary: HTTP tRPC response decode
  auto value=QJsonDocument::fromJson(bytes).object()["result"].toObject()["data"].toObject(); // json-boundary: HTTP tRPC response decode
  return value.contains("json")?value["json"].toObject():value;
}
}
GenerationHistory::GenerationHistory(ExecutionGenerationStore *store,QObject *parent):QObject(parent),store_(store),network_(this){}
GenerationHistory::~GenerationHistory(){cancel();for(auto reply:network_.findChildren<QNetworkReply *>()){reply->disconnect(this);}}
void GenerationHistory::cancel(){++epoch_;listTask_=nodetool::Task{};for(auto reply:network_.findChildren<QNetworkReply *>()){reply->abort();}loading_=false;pending_.clear();hydrated_.clear();bytes_=0;}
void GenerationHistory::configure(const QUrl &origin,const QString &token,const QString &userId){
  if (!origin_.isEmpty() && (origin_!=origin || token_!=token || user_!=userId)) { store_->clear(); }
  cancel(); if(!workflow_.isEmpty()){store_->replacePersisted(workflow_,{});} workflow_.clear();selectedNode_.clear();nodeIds_.clear();origin_=QUrl{};token_.clear();user_.clear();error_.clear();
  network_.clearAccessCache();network_.setCookieJar(new QNetworkCookieJar(&network_));
  if(!origin.isEmpty() && (origin.scheme()=="http" || origin.scheme()=="https") && origin.userInfo().isEmpty() && !origin.hasQuery() && !origin.hasFragment() && (origin.path().isEmpty() || origin.path()=="/") && (token.isEmpty() || origin.scheme()=="https" || origin.host()=="127.0.0.1" || origin.host()=="localhost" || origin.host()=="::1")){origin_=origin;token_=token;user_=userId;}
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
void GenerationHistory::fetch(const QUrl &url,quint64 epoch,std::function<void(QByteArray)> done){
  if(!url.isValid() || (url.scheme()!="http" && url.scheme()!="https") || !url.userInfo().isEmpty() || (origin_.scheme()=="https" && url.scheme()!="https")){fail(tr("Generation asset has no supported download URL"));return;}
  QNetworkRequest request(url);request.setTransferTimeout(30000);request.setAttribute(QNetworkRequest::RedirectPolicyAttribute,QNetworkRequest::ManualRedirectPolicy);
  if (nodetool::account::qt::sameServerOrigin(url, origin_)){nodetool::account::qt::attachServerToken(request, origin_, token_);request.setRawHeader("x-user-id",user_.toUtf8());}
  auto reply=network_.get(request);
  connect(reply,&QNetworkReply::readyRead,this,[reply]{if(reply->bytesAvailable()>ItemLimit){reply->setProperty("generationTooLarge",true);reply->abort();}});
  connect(reply,&QNetworkReply::finished,this,[this,reply,epoch,done=std::move(done)]{
    if(epoch!=epoch_){reply->deleteLater();return;}
    const auto status=reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();const auto bytes=reply->readAll();const auto networkError=reply->error();const auto oversized=reply->property("generationTooLarge").toBool();reply->deleteLater();
    if(oversized){fail(tr("Generation response exceeds the lossless execution value limit"));return;}
    if(networkError!=QNetworkReply::NoError || status!=200){fail(tr("Generation request failed (HTTP %1). Refresh history to retry.").arg(status));return;}
    if(bytes.size()>ItemLimit){fail(tr("Generation exceeds the lossless execution value limit"));return;}
    done(bytes);
  });
}
void GenerationHistory::refresh(){
  cancel();error_.clear();store_->replacePersisted(workflow_,{});
  if((origin_.isEmpty() && !rows_) || workflow_.isEmpty()){error_=tr("Connect and open a saved workflow to load generations.");emit changed();return;}
  loading_=true;emit changed();const auto epoch=epoch_;
  if(rows_){
    nodetool::rows::ListOptions options;
    options.rawQueryJson=QJsonDocument(QJsonObject{{"workflow_id",workflow_},{"page_size",10000}}).toJson(QJsonDocument::Compact).toStdString(); // json-boundary: list query
    listTask_=rows_->listPage(nodetool::rows::Kind::Asset,std::move(options)).then(receiver_,[self=QPointer(this),epoch](nodetool::Result<nodetool::rows::RowPage> page){
      if(!self || epoch!=self->epoch_){return;}
      if(!page){self->fail(tr("Generation history failed to load: %1").arg(QString::fromStdString(page.error().message)));return;}
      auto assets=rowjson::assets(page.value());
      if(!assets){self->fail(tr("Invalid generation history response"));return;}
      self->accept(assets.value(),page.value().hasMore || !page.value().nextCursor.empty(),epoch);
    });
    return;
  }
  auto url=origin_.resolved(QUrl("/trpc/assets.list"));QUrlQuery query;query.addQueryItem("input",QString::fromUtf8(QJsonDocument(QJsonObject{{"workflow_id",workflow_},{"page_size",10000}}).toJson(QJsonDocument::Compact)));url.setQuery(query); // json-boundary: HTTP tRPC query input
  fetch(url,epoch,[this,epoch](const QByteArray &bytes){
    const auto result=trpcData(bytes);
    if(!result["assets"].isArray()){fail(tr("Invalid generation history response"));return;}
    accept(result["assets"].toArray(),!result["next"].isNull() && !result["next"].isUndefined() && !result["next"].toString().isEmpty(),epoch);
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
void GenerationHistory::setHost(const std::shared_ptr<EditorHost> &host){setRows(host?host->rows():nullptr,host?host->userId():QString{});}
void GenerationHistory::setRows(std::shared_ptr<nodetool::rows::Rows> rows,const QString &userId){
  const bool wasLoading=loading_;
  cancel();rows_=std::move(rows);
  if(rows_){user_=userId;}
  // A list that was in flight on the old path reloads on the new one.
  if(wasLoading && !workflow_.isEmpty() && (rows_ || !origin_.isEmpty())){refresh();return;}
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
    auto url=QUrl(asset.getUrl);if(url.isRelative() && url.path().startsWith("/api/") && !url.toString().startsWith("//")){url=origin_.resolved(url);}
    fetch(url,epoch,[this,asset,epoch](const QByteArray &bytes){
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

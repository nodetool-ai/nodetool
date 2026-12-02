// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/api-schemas/{workflows,nodes}.ts, packages/protocol/src/{messages,run-trace}.ts
// Regenerate with the root package script generate:node-editor-cpp.

#include "NodeEditorSchema.h"

namespace nodetool::node_editor::schema {

QString toJsonString(OutputKind value) {
    switch (value) {
    case OutputKind::Single: return QStringLiteral("single");
    case OutputKind::Iteration: return QStringLiteral("iteration");
    case OutputKind::Chunk: return QStringLiteral("chunk");
    case OutputKind::Forward: return QStringLiteral("forward");
    case OutputKind::Aggregate: return QStringLiteral("aggregate");
    }
    return QString();
}

std::optional<OutputKind> fromJsonString_OutputKind(const QString& value) {
    if (value == QStringLiteral("single")) return OutputKind::Single;
    if (value == QStringLiteral("iteration")) return OutputKind::Iteration;
    if (value == QStringLiteral("chunk")) return OutputKind::Chunk;
    if (value == QStringLiteral("forward")) return OutputKind::Forward;
    if (value == QStringLiteral("aggregate")) return OutputKind::Aggregate;
    return std::nullopt;
}

QString toJsonString(WorkflowInterfaceDiagnosticSeverity value) {
    switch (value) {
    case WorkflowInterfaceDiagnosticSeverity::Warning: return QStringLiteral("warning");
    case WorkflowInterfaceDiagnosticSeverity::Error: return QStringLiteral("error");
    }
    return QString();
}

std::optional<WorkflowInterfaceDiagnosticSeverity> fromJsonString_WorkflowInterfaceDiagnosticSeverity(const QString& value) {
    if (value == QStringLiteral("warning")) return WorkflowInterfaceDiagnosticSeverity::Warning;
    if (value == QStringLiteral("error")) return WorkflowInterfaceDiagnosticSeverity::Error;
    return std::nullopt;
}

QString toJsonString(AudioSink value) {
    switch (value) {
    case AudioSink::Live: return QStringLiteral("live");
    case AudioSink::Render: return QStringLiteral("render");
    }
    return QString();
}

std::optional<AudioSink> fromJsonString_AudioSink(const QString& value) {
    if (value == QStringLiteral("live")) return AudioSink::Live;
    if (value == QStringLiteral("render")) return AudioSink::Render;
    return std::nullopt;
}

QString toJsonString(ModelAdapterInfoState value) {
    switch (value) {
    case ModelAdapterInfoState::Installed: return QStringLiteral("installed");
    case ModelAdapterInfoState::MissingDependency: return QStringLiteral("missing_dependency");
    case ModelAdapterInfoState::Unknown: return QStringLiteral("unknown");
    }
    return QString();
}

std::optional<ModelAdapterInfoState> fromJsonString_ModelAdapterInfoState(const QString& value) {
    if (value == QStringLiteral("installed")) return ModelAdapterInfoState::Installed;
    if (value == QStringLiteral("missing_dependency")) return ModelAdapterInfoState::MissingDependency;
    if (value == QStringLiteral("unknown")) return ModelAdapterInfoState::Unknown;
    return std::nullopt;
}

QString toJsonString(ModelExecutionAvailabilityKind value) {
    switch (value) {
    case ModelExecutionAvailabilityKind::Local: return QStringLiteral("local");
    case ModelExecutionAvailabilityKind::Server: return QStringLiteral("server");
    case ModelExecutionAvailabilityKind::Api: return QStringLiteral("api");
    case ModelExecutionAvailabilityKind::Unavailable: return QStringLiteral("unavailable");
    }
    return QString();
}

std::optional<ModelExecutionAvailabilityKind> fromJsonString_ModelExecutionAvailabilityKind(const QString& value) {
    if (value == QStringLiteral("local")) return ModelExecutionAvailabilityKind::Local;
    if (value == QStringLiteral("server")) return ModelExecutionAvailabilityKind::Server;
    if (value == QStringLiteral("api")) return ModelExecutionAvailabilityKind::Api;
    if (value == QStringLiteral("unavailable")) return ModelExecutionAvailabilityKind::Unavailable;
    return std::nullopt;
}

QString toJsonString(ModelExecutionAvailabilityState value) {
    switch (value) {
    case ModelExecutionAvailabilityState::Ready: return QStringLiteral("ready");
    case ModelExecutionAvailabilityState::DownloadRequired: return QStringLiteral("download_required");
    case ModelExecutionAvailabilityState::Unavailable: return QStringLiteral("unavailable");
    }
    return QString();
}

std::optional<ModelExecutionAvailabilityState> fromJsonString_ModelExecutionAvailabilityState(const QString& value) {
    if (value == QStringLiteral("ready")) return ModelExecutionAvailabilityState::Ready;
    if (value == QStringLiteral("download_required")) return ModelExecutionAvailabilityState::DownloadRequired;
    if (value == QStringLiteral("unavailable")) return ModelExecutionAvailabilityState::Unavailable;
    return std::nullopt;
}

QString toJsonString(ModelExecutionAvailabilityLabel value) {
    switch (value) {
    case ModelExecutionAvailabilityLabel::Local: return QStringLiteral("Local");
    case ModelExecutionAvailabilityLabel::Server: return QStringLiteral("Server");
    case ModelExecutionAvailabilityLabel::API: return QStringLiteral("API");
    case ModelExecutionAvailabilityLabel::Unavailable: return QStringLiteral("Unavailable");
    }
    return QString();
}

std::optional<ModelExecutionAvailabilityLabel> fromJsonString_ModelExecutionAvailabilityLabel(const QString& value) {
    if (value == QStringLiteral("Local")) return ModelExecutionAvailabilityLabel::Local;
    if (value == QStringLiteral("Server")) return ModelExecutionAvailabilityLabel::Server;
    if (value == QStringLiteral("API")) return ModelExecutionAvailabilityLabel::API;
    if (value == QStringLiteral("Unavailable")) return ModelExecutionAvailabilityLabel::Unavailable;
    return std::nullopt;
}

QString toJsonString(ModelExecutionAvailabilityExecutionSite value) {
    switch (value) {
    case ModelExecutionAvailabilityExecutionSite::NodetoolHost: return QStringLiteral("nodetool_host");
    case ModelExecutionAvailabilityExecutionSite::Provider: return QStringLiteral("provider");
    }
    return QString();
}

std::optional<ModelExecutionAvailabilityExecutionSite> fromJsonString_ModelExecutionAvailabilityExecutionSite(const QString& value) {
    if (value == QStringLiteral("nodetool_host")) return ModelExecutionAvailabilityExecutionSite::NodetoolHost;
    if (value == QStringLiteral("provider")) return ModelExecutionAvailabilityExecutionSite::Provider;
    return std::nullopt;
}

QString toJsonString(InputMode value) {
    switch (value) {
    case InputMode::Buffered: return QStringLiteral("buffered");
    case InputMode::Stream: return QStringLiteral("stream");
    case InputMode::Controlled: return QStringLiteral("controlled");
    }
    return QString();
}

std::optional<InputMode> fromJsonString_InputMode(const QString& value) {
    if (value == QStringLiteral("buffered")) return InputMode::Buffered;
    if (value == QStringLiteral("stream")) return InputMode::Stream;
    if (value == QStringLiteral("controlled")) return InputMode::Controlled;
    return std::nullopt;
}

QString toJsonString(NodeEffect value) {
    switch (value) {
    case NodeEffect::Pure: return QStringLiteral("pure");
    case NodeEffect::Read: return QStringLiteral("read");
    case NodeEffect::Write: return QStringLiteral("write");
    case NodeEffect::External: return QStringLiteral("external");
    }
    return QString();
}

std::optional<NodeEffect> fromJsonString_NodeEffect(const QString& value) {
    if (value == QStringLiteral("pure")) return NodeEffect::Pure;
    if (value == QStringLiteral("read")) return NodeEffect::Read;
    if (value == QStringLiteral("write")) return NodeEffect::Write;
    if (value == QStringLiteral("external")) return NodeEffect::External;
    return std::nullopt;
}

QString toJsonString(NodePlatform value) {
    switch (value) {
    case NodePlatform::Node: return QStringLiteral("node");
    case NodePlatform::Workers: return QStringLiteral("workers");
    case NodePlatform::Edge: return QStringLiteral("edge");
    case NodePlatform::Browser: return QStringLiteral("browser");
    }
    return QString();
}

std::optional<NodePlatform> fromJsonString_NodePlatform(const QString& value) {
    if (value == QStringLiteral("node")) return NodePlatform::Node;
    if (value == QStringLiteral("workers")) return NodePlatform::Workers;
    if (value == QStringLiteral("edge")) return NodePlatform::Edge;
    if (value == QStringLiteral("browser")) return NodePlatform::Browser;
    return std::nullopt;
}

QString toJsonString(MissingRuntimeDetailsRuntimePackage value) {
    switch (value) {
    case MissingRuntimeDetailsRuntimePackage::Python: return QStringLiteral("python");
    case MissingRuntimeDetailsRuntimePackage::Nodejs: return QStringLiteral("nodejs");
    case MissingRuntimeDetailsRuntimePackage::YtDlp: return QStringLiteral("yt-dlp");
    case MissingRuntimeDetailsRuntimePackage::Rust: return QStringLiteral("rust");
    case MissingRuntimeDetailsRuntimePackage::Manimgx: return QStringLiteral("manimgx");
    case MissingRuntimeDetailsRuntimePackage::SdCpp: return QStringLiteral("sd-cpp");
    case MissingRuntimeDetailsRuntimePackage::Acestep: return QStringLiteral("acestep");
    case MissingRuntimeDetailsRuntimePackage::Wan2gp: return QStringLiteral("wan2gp");
    case MissingRuntimeDetailsRuntimePackage::Blender: return QStringLiteral("blender");
    case MissingRuntimeDetailsRuntimePackage::Chrome: return QStringLiteral("chrome");
    case MissingRuntimeDetailsRuntimePackage::TransformersJs: return QStringLiteral("transformers-js");
    case MissingRuntimeDetailsRuntimePackage::NodeLlamaCpp: return QStringLiteral("node-llama-cpp");
    case MissingRuntimeDetailsRuntimePackage::WhisperCpp: return QStringLiteral("whisper-cpp");
    case MissingRuntimeDetailsRuntimePackage::Playwright: return QStringLiteral("playwright");
    case MissingRuntimeDetailsRuntimePackage::PdfJs: return QStringLiteral("pdf-js");
    case MissingRuntimeDetailsRuntimePackage::OfficeDocuments: return QStringLiteral("office-documents");
    case MissingRuntimeDetailsRuntimePackage::TesseractOcr: return QStringLiteral("tesseract-ocr");
    case MissingRuntimeDetailsRuntimePackage::Fabric: return QStringLiteral("fabric");
    case MissingRuntimeDetailsRuntimePackage::Tokenizer: return QStringLiteral("tokenizer");
    case MissingRuntimeDetailsRuntimePackage::Imaging: return QStringLiteral("imaging");
    case MissingRuntimeDetailsRuntimePackage::Typescript: return QStringLiteral("typescript");
    case MissingRuntimeDetailsRuntimePackage::Tracing: return QStringLiteral("tracing");
    case MissingRuntimeDetailsRuntimePackage::Rapier: return QStringLiteral("rapier");
    case MissingRuntimeDetailsRuntimePackage::Esbuild: return QStringLiteral("esbuild");
    case MissingRuntimeDetailsRuntimePackage::MediaCodecs: return QStringLiteral("media-codecs");
    case MissingRuntimeDetailsRuntimePackage::Webgpu: return QStringLiteral("webgpu");
    }
    return QString();
}

std::optional<MissingRuntimeDetailsRuntimePackage> fromJsonString_MissingRuntimeDetailsRuntimePackage(const QString& value) {
    if (value == QStringLiteral("python")) return MissingRuntimeDetailsRuntimePackage::Python;
    if (value == QStringLiteral("nodejs")) return MissingRuntimeDetailsRuntimePackage::Nodejs;
    if (value == QStringLiteral("yt-dlp")) return MissingRuntimeDetailsRuntimePackage::YtDlp;
    if (value == QStringLiteral("rust")) return MissingRuntimeDetailsRuntimePackage::Rust;
    if (value == QStringLiteral("manimgx")) return MissingRuntimeDetailsRuntimePackage::Manimgx;
    if (value == QStringLiteral("sd-cpp")) return MissingRuntimeDetailsRuntimePackage::SdCpp;
    if (value == QStringLiteral("acestep")) return MissingRuntimeDetailsRuntimePackage::Acestep;
    if (value == QStringLiteral("wan2gp")) return MissingRuntimeDetailsRuntimePackage::Wan2gp;
    if (value == QStringLiteral("blender")) return MissingRuntimeDetailsRuntimePackage::Blender;
    if (value == QStringLiteral("chrome")) return MissingRuntimeDetailsRuntimePackage::Chrome;
    if (value == QStringLiteral("transformers-js")) return MissingRuntimeDetailsRuntimePackage::TransformersJs;
    if (value == QStringLiteral("node-llama-cpp")) return MissingRuntimeDetailsRuntimePackage::NodeLlamaCpp;
    if (value == QStringLiteral("whisper-cpp")) return MissingRuntimeDetailsRuntimePackage::WhisperCpp;
    if (value == QStringLiteral("playwright")) return MissingRuntimeDetailsRuntimePackage::Playwright;
    if (value == QStringLiteral("pdf-js")) return MissingRuntimeDetailsRuntimePackage::PdfJs;
    if (value == QStringLiteral("office-documents")) return MissingRuntimeDetailsRuntimePackage::OfficeDocuments;
    if (value == QStringLiteral("tesseract-ocr")) return MissingRuntimeDetailsRuntimePackage::TesseractOcr;
    if (value == QStringLiteral("fabric")) return MissingRuntimeDetailsRuntimePackage::Fabric;
    if (value == QStringLiteral("tokenizer")) return MissingRuntimeDetailsRuntimePackage::Tokenizer;
    if (value == QStringLiteral("imaging")) return MissingRuntimeDetailsRuntimePackage::Imaging;
    if (value == QStringLiteral("typescript")) return MissingRuntimeDetailsRuntimePackage::Typescript;
    if (value == QStringLiteral("tracing")) return MissingRuntimeDetailsRuntimePackage::Tracing;
    if (value == QStringLiteral("rapier")) return MissingRuntimeDetailsRuntimePackage::Rapier;
    if (value == QStringLiteral("esbuild")) return MissingRuntimeDetailsRuntimePackage::Esbuild;
    if (value == QStringLiteral("media-codecs")) return MissingRuntimeDetailsRuntimePackage::MediaCodecs;
    if (value == QStringLiteral("webgpu")) return MissingRuntimeDetailsRuntimePackage::Webgpu;
    return std::nullopt;
}

QString toJsonString(MissingRuntimeDetailsReason value) {
    switch (value) {
    case MissingRuntimeDetailsReason::Missing: return QStringLiteral("missing");
    case MissingRuntimeDetailsReason::Incompatible: return QStringLiteral("incompatible");
    case MissingRuntimeDetailsReason::Broken: return QStringLiteral("broken");
    }
    return QString();
}

std::optional<MissingRuntimeDetailsReason> fromJsonString_MissingRuntimeDetailsReason(const QString& value) {
    if (value == QStringLiteral("missing")) return MissingRuntimeDetailsReason::Missing;
    if (value == QStringLiteral("incompatible")) return MissingRuntimeDetailsReason::Incompatible;
    if (value == QStringLiteral("broken")) return MissingRuntimeDetailsReason::Broken;
    return std::nullopt;
}

QString toJsonString(OutputUpdateDisposition value) {
    switch (value) {
    case OutputUpdateDisposition::Append: return QStringLiteral("append");
    case OutputUpdateDisposition::Replace: return QStringLiteral("replace");
    }
    return QString();
}

std::optional<OutputUpdateDisposition> fromJsonString_OutputUpdateDisposition(const QString& value) {
    if (value == QStringLiteral("append")) return OutputUpdateDisposition::Append;
    if (value == QStringLiteral("replace")) return OutputUpdateDisposition::Replace;
    return std::nullopt;
}

QString toJsonString(Severity value) {
    switch (value) {
    case Severity::Info: return QStringLiteral("info");
    case Severity::Warning: return QStringLiteral("warning");
    case Severity::Error: return QStringLiteral("error");
    }
    return QString();
}

std::optional<Severity> fromJsonString_Severity(const QString& value) {
    if (value == QStringLiteral("info")) return Severity::Info;
    if (value == QStringLiteral("warning")) return Severity::Warning;
    if (value == QStringLiteral("error")) return Severity::Error;
    return std::nullopt;
}

QString toJsonString(ContentType value) {
    switch (value) {
    case ContentType::Text: return QStringLiteral("text");
    case ContentType::Audio: return QStringLiteral("audio");
    case ContentType::Image: return QStringLiteral("image");
    case ContentType::Video: return QStringLiteral("video");
    case ContentType::Document: return QStringLiteral("document");
    case ContentType::ToolCall: return QStringLiteral("tool_call");
    case ContentType::AgentStatus: return QStringLiteral("agent_status");
    }
    return QString();
}

std::optional<ContentType> fromJsonString_ContentType(const QString& value) {
    if (value == QStringLiteral("text")) return ContentType::Text;
    if (value == QStringLiteral("audio")) return ContentType::Audio;
    if (value == QStringLiteral("image")) return ContentType::Image;
    if (value == QStringLiteral("video")) return ContentType::Video;
    if (value == QStringLiteral("document")) return ContentType::Document;
    if (value == QStringLiteral("tool_call")) return ContentType::ToolCall;
    if (value == QStringLiteral("agent_status")) return ContentType::AgentStatus;
    return std::nullopt;
}

QString toJsonString(GenerationStatus value) {
    switch (value) {
    case GenerationStatus::Pending: return QStringLiteral("pending");
    case GenerationStatus::Running: return QStringLiteral("running");
    case GenerationStatus::Recovering: return QStringLiteral("recovering");
    case GenerationStatus::Completed: return QStringLiteral("completed");
    case GenerationStatus::Failed: return QStringLiteral("failed");
    case GenerationStatus::Cancelled: return QStringLiteral("cancelled");
    case GenerationStatus::NeedsAttention: return QStringLiteral("needs_attention");
    case GenerationStatus::Interrupted: return QStringLiteral("interrupted");
    }
    return QString();
}

std::optional<GenerationStatus> fromJsonString_GenerationStatus(const QString& value) {
    if (value == QStringLiteral("pending")) return GenerationStatus::Pending;
    if (value == QStringLiteral("running")) return GenerationStatus::Running;
    if (value == QStringLiteral("recovering")) return GenerationStatus::Recovering;
    if (value == QStringLiteral("completed")) return GenerationStatus::Completed;
    if (value == QStringLiteral("failed")) return GenerationStatus::Failed;
    if (value == QStringLiteral("cancelled")) return GenerationStatus::Cancelled;
    if (value == QStringLiteral("needs_attention")) return GenerationStatus::NeedsAttention;
    if (value == QStringLiteral("interrupted")) return GenerationStatus::Interrupted;
    return std::nullopt;
}

QString toJsonString(GenerationSubmissionStatus value) {
    switch (value) {
    case GenerationSubmissionStatus::Accepted: return QStringLiteral("accepted");
    case GenerationSubmissionStatus::Submitting: return QStringLiteral("submitting");
    case GenerationSubmissionStatus::Submitted: return QStringLiteral("submitted");
    case GenerationSubmissionStatus::SubmissionUnknown: return QStringLiteral("submission_unknown");
    }
    return QString();
}

std::optional<GenerationSubmissionStatus> fromJsonString_GenerationSubmissionStatus(const QString& value) {
    if (value == QStringLiteral("accepted")) return GenerationSubmissionStatus::Accepted;
    if (value == QStringLiteral("submitting")) return GenerationSubmissionStatus::Submitting;
    if (value == QStringLiteral("submitted")) return GenerationSubmissionStatus::Submitted;
    if (value == QStringLiteral("submission_unknown")) return GenerationSubmissionStatus::SubmissionUnknown;
    return std::nullopt;
}

QString toJsonString(GenerationProviderStatus value) {
    switch (value) {
    case GenerationProviderStatus::Unknown: return QStringLiteral("unknown");
    case GenerationProviderStatus::Queued: return QStringLiteral("queued");
    case GenerationProviderStatus::Running: return QStringLiteral("running");
    case GenerationProviderStatus::Succeeded: return QStringLiteral("succeeded");
    case GenerationProviderStatus::Failed: return QStringLiteral("failed");
    case GenerationProviderStatus::Cancelled: return QStringLiteral("cancelled");
    }
    return QString();
}

std::optional<GenerationProviderStatus> fromJsonString_GenerationProviderStatus(const QString& value) {
    if (value == QStringLiteral("unknown")) return GenerationProviderStatus::Unknown;
    if (value == QStringLiteral("queued")) return GenerationProviderStatus::Queued;
    if (value == QStringLiteral("running")) return GenerationProviderStatus::Running;
    if (value == QStringLiteral("succeeded")) return GenerationProviderStatus::Succeeded;
    if (value == QStringLiteral("failed")) return GenerationProviderStatus::Failed;
    if (value == QStringLiteral("cancelled")) return GenerationProviderStatus::Cancelled;
    return std::nullopt;
}

QString toJsonString(GenerationOutputStatus value) {
    switch (value) {
    case GenerationOutputStatus::Pending: return QStringLiteral("pending");
    case GenerationOutputStatus::Saving: return QStringLiteral("saving");
    case GenerationOutputStatus::Ready: return QStringLiteral("ready");
    case GenerationOutputStatus::Retrying: return QStringLiteral("retrying");
    case GenerationOutputStatus::Unavailable: return QStringLiteral("unavailable");
    }
    return QString();
}

std::optional<GenerationOutputStatus> fromJsonString_GenerationOutputStatus(const QString& value) {
    if (value == QStringLiteral("pending")) return GenerationOutputStatus::Pending;
    if (value == QStringLiteral("saving")) return GenerationOutputStatus::Saving;
    if (value == QStringLiteral("ready")) return GenerationOutputStatus::Ready;
    if (value == QStringLiteral("retrying")) return GenerationOutputStatus::Retrying;
    if (value == QStringLiteral("unavailable")) return GenerationOutputStatus::Unavailable;
    return std::nullopt;
}

QString toJsonString(GenerationAttachmentStatus value) {
    switch (value) {
    case GenerationAttachmentStatus::Pending: return QStringLiteral("pending");
    case GenerationAttachmentStatus::Attached: return QStringLiteral("attached");
    case GenerationAttachmentStatus::Superseded: return QStringLiteral("superseded");
    case GenerationAttachmentStatus::TargetDeleted: return QStringLiteral("target_deleted");
    case GenerationAttachmentStatus::Retrying: return QStringLiteral("retrying");
    }
    return QString();
}

std::optional<GenerationAttachmentStatus> fromJsonString_GenerationAttachmentStatus(const QString& value) {
    if (value == QStringLiteral("pending")) return GenerationAttachmentStatus::Pending;
    if (value == QStringLiteral("attached")) return GenerationAttachmentStatus::Attached;
    if (value == QStringLiteral("superseded")) return GenerationAttachmentStatus::Superseded;
    if (value == QStringLiteral("target_deleted")) return GenerationAttachmentStatus::TargetDeleted;
    if (value == QStringLiteral("retrying")) return GenerationAttachmentStatus::Retrying;
    return std::nullopt;
}

QString toJsonString(GenerationSurface value) {
    switch (value) {
    case GenerationSurface::Workflow: return QStringLiteral("workflow");
    case GenerationSurface::Capability: return QStringLiteral("capability");
    case GenerationSurface::Chat: return QStringLiteral("chat");
    case GenerationSurface::Rpc: return QStringLiteral("rpc");
    case GenerationSurface::Cli: return QStringLiteral("cli");
    }
    return QString();
}

std::optional<GenerationSurface> fromJsonString_GenerationSurface(const QString& value) {
    if (value == QStringLiteral("workflow")) return GenerationSurface::Workflow;
    if (value == QStringLiteral("capability")) return GenerationSurface::Capability;
    if (value == QStringLiteral("chat")) return GenerationSurface::Chat;
    if (value == QStringLiteral("rpc")) return GenerationSurface::Rpc;
    if (value == QStringLiteral("cli")) return GenerationSurface::Cli;
    return std::nullopt;
}

QString toJsonString(TraceRecordKind value) {
    switch (value) {
    case TraceRecordKind::INTERNAL: return QStringLiteral("INTERNAL");
    case TraceRecordKind::SERVER: return QStringLiteral("SERVER");
    case TraceRecordKind::CLIENT: return QStringLiteral("CLIENT");
    case TraceRecordKind::PRODUCER: return QStringLiteral("PRODUCER");
    case TraceRecordKind::CONSUMER: return QStringLiteral("CONSUMER");
    }
    return QString();
}

std::optional<TraceRecordKind> fromJsonString_TraceRecordKind(const QString& value) {
    if (value == QStringLiteral("INTERNAL")) return TraceRecordKind::INTERNAL;
    if (value == QStringLiteral("SERVER")) return TraceRecordKind::SERVER;
    if (value == QStringLiteral("CLIENT")) return TraceRecordKind::CLIENT;
    if (value == QStringLiteral("PRODUCER")) return TraceRecordKind::PRODUCER;
    if (value == QStringLiteral("CONSUMER")) return TraceRecordKind::CONSUMER;
    return std::nullopt;
}

QString toJsonString(TraceRecordStatusCode value) {
    switch (value) {
    case TraceRecordStatusCode::UNSET: return QStringLiteral("UNSET");
    case TraceRecordStatusCode::OK: return QStringLiteral("OK");
    case TraceRecordStatusCode::ERROR: return QStringLiteral("ERROR");
    }
    return QString();
}

std::optional<TraceRecordStatusCode> fromJsonString_TraceRecordStatusCode(const QString& value) {
    if (value == QStringLiteral("UNSET")) return TraceRecordStatusCode::UNSET;
    if (value == QStringLiteral("OK")) return TraceRecordStatusCode::OK;
    if (value == QStringLiteral("ERROR")) return TraceRecordStatusCode::ERROR;
    return std::nullopt;
}

QString toJsonString(RunTraceRegistrationKind value) {
    switch (value) {
    case RunTraceRegistrationKind::App: return QStringLiteral("app");
    case RunTraceRegistrationKind::Workflow: return QStringLiteral("workflow");
    case RunTraceRegistrationKind::Chat: return QStringLiteral("chat");
    }
    return QString();
}

std::optional<RunTraceRegistrationKind> fromJsonString_RunTraceRegistrationKind(const QString& value) {
    if (value == QStringLiteral("app")) return RunTraceRegistrationKind::App;
    if (value == QStringLiteral("workflow")) return RunTraceRegistrationKind::Workflow;
    if (value == QStringLiteral("chat")) return RunTraceRegistrationKind::Chat;
    return std::nullopt;
}

QString toJsonString(RunTraceRegistrationOrigin value) {
    switch (value) {
    case RunTraceRegistrationOrigin::Ui: return QStringLiteral("ui");
    case RunTraceRegistrationOrigin::Agent: return QStringLiteral("agent");
    case RunTraceRegistrationOrigin::Cli: return QStringLiteral("cli");
    case RunTraceRegistrationOrigin::Debug: return QStringLiteral("debug");
    case RunTraceRegistrationOrigin::Public: return QStringLiteral("public");
    }
    return QString();
}

std::optional<RunTraceRegistrationOrigin> fromJsonString_RunTraceRegistrationOrigin(const QString& value) {
    if (value == QStringLiteral("ui")) return RunTraceRegistrationOrigin::Ui;
    if (value == QStringLiteral("agent")) return RunTraceRegistrationOrigin::Agent;
    if (value == QStringLiteral("cli")) return RunTraceRegistrationOrigin::Cli;
    if (value == QStringLiteral("debug")) return RunTraceRegistrationOrigin::Debug;
    if (value == QStringLiteral("public")) return RunTraceRegistrationOrigin::Public;
    return std::nullopt;
}

QString toJsonString(RunTraceRegistrationStatus value) {
    switch (value) {
    case RunTraceRegistrationStatus::Running: return QStringLiteral("running");
    case RunTraceRegistrationStatus::Completed: return QStringLiteral("completed");
    case RunTraceRegistrationStatus::Failed: return QStringLiteral("failed");
    case RunTraceRegistrationStatus::Cancelled: return QStringLiteral("cancelled");
    }
    return QString();
}

std::optional<RunTraceRegistrationStatus> fromJsonString_RunTraceRegistrationStatus(const QString& value) {
    if (value == QStringLiteral("running")) return RunTraceRegistrationStatus::Running;
    if (value == QStringLiteral("completed")) return RunTraceRegistrationStatus::Completed;
    if (value == QStringLiteral("failed")) return RunTraceRegistrationStatus::Failed;
    if (value == QStringLiteral("cancelled")) return RunTraceRegistrationStatus::Cancelled;
    return std::nullopt;
}

QString toJsonString(RunTraceParentKind value) {
    switch (value) {
    case RunTraceParentKind::App: return QStringLiteral("app");
    case RunTraceParentKind::Instance: return QStringLiteral("instance");
    case RunTraceParentKind::AppRun: return QStringLiteral("app_run");
    case RunTraceParentKind::Workflow: return QStringLiteral("workflow");
    case RunTraceParentKind::Job: return QStringLiteral("job");
    case RunTraceParentKind::Thread: return QStringLiteral("thread");
    case RunTraceParentKind::Message: return QStringLiteral("message");
    }
    return QString();
}

std::optional<RunTraceParentKind> fromJsonString_RunTraceParentKind(const QString& value) {
    if (value == QStringLiteral("app")) return RunTraceParentKind::App;
    if (value == QStringLiteral("instance")) return RunTraceParentKind::Instance;
    if (value == QStringLiteral("app_run")) return RunTraceParentKind::AppRun;
    if (value == QStringLiteral("workflow")) return RunTraceParentKind::Workflow;
    if (value == QStringLiteral("job")) return RunTraceParentKind::Job;
    if (value == QStringLiteral("thread")) return RunTraceParentKind::Thread;
    if (value == QStringLiteral("message")) return RunTraceParentKind::Message;
    return std::nullopt;
}

QString toJsonString(StoredRunTraceUpdateKind value) {
    switch (value) {
    case StoredRunTraceUpdateKind::SpanStarted: return QStringLiteral("span_started");
    case StoredRunTraceUpdateKind::SpanUpdated: return QStringLiteral("span_updated");
    case StoredRunTraceUpdateKind::SpanEnded: return QStringLiteral("span_ended");
    case StoredRunTraceUpdateKind::SpanEvent: return QStringLiteral("span_event");
    }
    return QString();
}

std::optional<StoredRunTraceUpdateKind> fromJsonString_StoredRunTraceUpdateKind(const QString& value) {
    if (value == QStringLiteral("span_started")) return StoredRunTraceUpdateKind::SpanStarted;
    if (value == QStringLiteral("span_updated")) return StoredRunTraceUpdateKind::SpanUpdated;
    if (value == QStringLiteral("span_ended")) return StoredRunTraceUpdateKind::SpanEnded;
    if (value == QStringLiteral("span_event")) return StoredRunTraceUpdateKind::SpanEvent;
    return std::nullopt;
}

GraphNodePosition GraphNodePosition::fromJson(const QJsonObject& obj) {
    GraphNodePosition out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("x")) {
            if (val.isDouble()) {
                out.x = val.toDouble();
                out.setOmitted(Field::X, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("y")) {
            if (val.isDouble()) {
                out.y = val.toDouble();
                out.setOmitted(Field::Y, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GraphNodePosition::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::X)) {
        obj.insert(QStringLiteral("x"), QJsonValue(x));
    }
    if (has(Field::Y)) {
        obj.insert(QStringLiteral("y"), QJsonValue(y));
    }
    return obj;
}

GraphNodeUiProperties GraphNodeUiProperties::fromJson(const QJsonObject& obj) {
    GraphNodeUiProperties out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("position")) {
            if (val.isObject()) {
                out.position = Box<GraphNodePosition>(GraphNodePosition::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("width")) {
            if (val.isNull()) {
                out.width = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.width = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("height")) {
            if (val.isNull()) {
                out.height = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.height = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("zIndex")) {
            if (val.isNull()) {
                out.zIndex = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.zIndex = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("selectable")) {
            if (val.isNull()) {
                out.selectable = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.selectable = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("title")) {
            if (val.isNull()) {
                out.title = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.title = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("collapsed")) {
            if (val.isNull()) {
                out.collapsed = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.collapsed = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("bypassed")) {
            if (val.isNull()) {
                out.bypassed = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.bypassed = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("exposed_inputs")) {
            if (val.isNull()) {
                out.exposed_inputs = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.exposed_inputs = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("exposed_inputs_hidden")) {
            if (val.isNull()) {
                out.exposed_inputs_hidden = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.exposed_inputs_hidden = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("exposed_inputs_labeled")) {
            if (val.isNull()) {
                out.exposed_inputs_labeled = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.exposed_inputs_labeled = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("media_fit_ratio")) {
            if (val.isNull()) {
                out.media_fit_ratio = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.media_fit_ratio = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GraphNodeUiProperties::toJson() const {
    QJsonObject obj = extras;
    if (position.has_value()) {
        obj.insert(QStringLiteral("position"), QJsonValue(((position->get())).toJson()));
    }
    if (width.has_value()) {
        if (width->value.has_value()) {
            obj.insert(QStringLiteral("width"), QJsonValue(*width->value));
        } else {
            obj.insert(QStringLiteral("width"), QJsonValue(QJsonValue::Null));
        }
    }
    if (height.has_value()) {
        if (height->value.has_value()) {
            obj.insert(QStringLiteral("height"), QJsonValue(*height->value));
        } else {
            obj.insert(QStringLiteral("height"), QJsonValue(QJsonValue::Null));
        }
    }
    if (zIndex.has_value()) {
        if (zIndex->value.has_value()) {
            obj.insert(QStringLiteral("zIndex"), QJsonValue(*zIndex->value));
        } else {
            obj.insert(QStringLiteral("zIndex"), QJsonValue(QJsonValue::Null));
        }
    }
    if (selectable.has_value()) {
        if (selectable->value.has_value()) {
            obj.insert(QStringLiteral("selectable"), QJsonValue(*selectable->value));
        } else {
            obj.insert(QStringLiteral("selectable"), QJsonValue(QJsonValue::Null));
        }
    }
    if (title.has_value()) {
        if (title->value.has_value()) {
            obj.insert(QStringLiteral("title"), QJsonValue(*title->value));
        } else {
            obj.insert(QStringLiteral("title"), QJsonValue(QJsonValue::Null));
        }
    }
    if (collapsed.has_value()) {
        if (collapsed->value.has_value()) {
            obj.insert(QStringLiteral("collapsed"), QJsonValue(*collapsed->value));
        } else {
            obj.insert(QStringLiteral("collapsed"), QJsonValue(QJsonValue::Null));
        }
    }
    if (bypassed.has_value()) {
        if (bypassed->value.has_value()) {
            obj.insert(QStringLiteral("bypassed"), QJsonValue(*bypassed->value));
        } else {
            obj.insert(QStringLiteral("bypassed"), QJsonValue(QJsonValue::Null));
        }
    }
    if (exposed_inputs.has_value()) {
        if (exposed_inputs->value.has_value()) {
            obj.insert(QStringLiteral("exposed_inputs"), [&]() { QJsonArray a; for (const auto& el : (*exposed_inputs->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("exposed_inputs"), QJsonValue(QJsonValue::Null));
        }
    }
    if (exposed_inputs_hidden.has_value()) {
        if (exposed_inputs_hidden->value.has_value()) {
            obj.insert(QStringLiteral("exposed_inputs_hidden"), [&]() { QJsonArray a; for (const auto& el : (*exposed_inputs_hidden->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("exposed_inputs_hidden"), QJsonValue(QJsonValue::Null));
        }
    }
    if (exposed_inputs_labeled.has_value()) {
        if (exposed_inputs_labeled->value.has_value()) {
            obj.insert(QStringLiteral("exposed_inputs_labeled"), [&]() { QJsonArray a; for (const auto& el : (*exposed_inputs_labeled->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("exposed_inputs_labeled"), QJsonValue(QJsonValue::Null));
        }
    }
    if (media_fit_ratio.has_value()) {
        if (media_fit_ratio->value.has_value()) {
            obj.insert(QStringLiteral("media_fit_ratio"), QJsonValue(*media_fit_ratio->value));
        } else {
            obj.insert(QStringLiteral("media_fit_ratio"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

PropertyTypeMetadataValuesItem fromJson_PropertyTypeMetadataValuesItem(const QJsonValue& val) {
    if (val.isString()) { return val.toString(); }
    if (val.isDouble()) { return val.toDouble(); }
    return val;
}

QJsonValue toJson_PropertyTypeMetadataValuesItem(const PropertyTypeMetadataValuesItem& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

PropertyTypeMetadata PropertyTypeMetadata::fromJson(const QJsonObject& obj) {
    PropertyTypeMetadata out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("optional")) {
            if (val.isBool()) {
                out.optional = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("values")) {
            if (val.isNull()) {
                out.values = Nullable<List<PropertyTypeMetadataValuesItem>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.values = Nullable<List<PropertyTypeMetadataValuesItem>>{[&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<PropertyTypeMetadataValuesItem>{}; std::vector<PropertyTypeMetadataValuesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_PropertyTypeMetadataValuesItem(el)); } return List<PropertyTypeMetadataValuesItem>(v.begin(), v.end()); }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("type_args")) {
            if (val.isArray()) {
                out.type_args = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<Indirect<PropertyTypeMetadata>>{}; std::vector<Indirect<PropertyTypeMetadata>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Indirect<PropertyTypeMetadata>(PropertyTypeMetadata::fromJson(el.toObject()))); } return List<Indirect<PropertyTypeMetadata>>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type_name")) {
            if (val.isNull()) {
                out.type_name = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.type_name = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject PropertyTypeMetadata::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (optional.has_value()) {
        obj.insert(QStringLiteral("optional"), QJsonValue(*optional));
    }
    if (values.has_value()) {
        if (values->value.has_value()) {
            obj.insert(QStringLiteral("values"), [&]() { QJsonArray a; for (const auto& el : (*values->value)) { a.append(toJson_PropertyTypeMetadataValuesItem(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("values"), QJsonValue(QJsonValue::Null));
        }
    }
    if (type_args.has_value()) {
        obj.insert(QStringLiteral("type_args"), [&]() { QJsonArray a; for (const auto& el : (*type_args)) { a.append([&]() { const auto& p = (el); return p ? QJsonValue(p->toJson()) : QJsonValue(QJsonValue::Null); }()); } return QJsonValue(a); }());
    }
    if (type_name.has_value()) {
        if (type_name->value.has_value()) {
            obj.insert(QStringLiteral("type_name"), QJsonValue(*type_name->value));
        } else {
            obj.insert(QStringLiteral("type_name"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

DynamicSlotMetadata DynamicSlotMetadata::fromJson(const QJsonObject& obj) {
    DynamicSlotMetadata out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isObject()) {
                out.type = PropertyTypeMetadata::fromJson(val.toObject());
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isString()) {
                out.description = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("default")) {
            out.default_ = val;
        }
        else if (key == QStringLiteral("required")) {
            if (val.isBool()) {
                out.required = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("min")) {
            if (val.isDouble()) {
                out.min = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("max")) {
            if (val.isDouble()) {
                out.max = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject DynamicSlotMetadata::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue((type).toJson()));
    }
    if (description.has_value()) {
        obj.insert(QStringLiteral("description"), QJsonValue(*description));
    }
    if (default_.has_value()) {
        obj.insert(QStringLiteral("default"), *default_);
    }
    if (required.has_value()) {
        obj.insert(QStringLiteral("required"), QJsonValue(*required));
    }
    if (min.has_value()) {
        obj.insert(QStringLiteral("min"), QJsonValue(*min));
    }
    if (max.has_value()) {
        obj.insert(QStringLiteral("max"), QJsonValue(*max));
    }
    return obj;
}

GraphNodeDynamicInputsValue fromJson_GraphNodeDynamicInputsValue(const QJsonValue& val) {
    if (val.isString()) { return val.toString(); }
    if (val.isObject()) { return DynamicSlotMetadata::fromJson(val.toObject()); }
    return val;
}

QJsonValue toJson_GraphNodeDynamicInputsValue(const GraphNodeDynamicInputsValue& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, DynamicSlotMetadata>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

OutputCorrelation OutputCorrelation::fromJson(const QJsonObject& obj) {
    OutputCorrelation out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_OutputKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isString()) {
                out.source = val.toString();
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("group")) {
            if (val.isString()) {
                out.group = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("collapse")) {
            if ((val.isString() && val.toString() == QStringLiteral("innermost"))) {
                out.collapse = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject OutputCorrelation::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(source));
    }
    if (group.has_value()) {
        obj.insert(QStringLiteral("group"), QJsonValue(*group));
    }
    if (collapse.has_value()) {
        obj.insert(QStringLiteral("collapse"), QJsonValue(*collapse));
    }
    return obj;
}

const GraphNodeCold& GraphNodeCold::empty() {
    // Immutable after its first use; no code writes it.
    static const GraphNodeCold value{};
    return value;
}

GraphNode GraphNode::fromJson(const QJsonObject& obj) {
    GraphNode out;
    out.omittedFields_.set();
    GraphNodeCold cold;
    bool coldTouched = false;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isString()) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parent_id")) {
            if (val.isNull()) {
                out.parent_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.parent_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("data")) {
            out.data = val;
        }
        else if (key == QStringLiteral("ui_properties")) {
            if (val.isNull()) {
                out.ui_properties = Nullable<Box<GraphNodeUiProperties>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.ui_properties = Nullable<Box<GraphNodeUiProperties>>{Box<GraphNodeUiProperties>(GraphNodeUiProperties::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("dynamic_properties")) {
            coldTouched = true;
            cold.dynamic_properties = val;
        }
        else if (key == QStringLiteral("dynamic_inputs")) {
            coldTouched = true;
            if (val.isObject()) {
                cold.dynamic_inputs = [&]() { Map<GraphNodeDynamicInputsValue> m; const QJsonObject o = val.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), fromJson_GraphNodeDynamicInputsValue(mv)); } return m; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dynamic_outputs")) {
            coldTouched = true;
            if ([&]() { if (!(val).isObject()) return false; const QJsonObject mo = (val).toObject(); for (auto mit = mo.constBegin(); mit != mo.constEnd(); ++mit) { const QJsonValue mv = mit.value(); if (!(mv.isObject())) return false; } return true; }()) {
                cold.dynamic_outputs = [&]() { Map<PropertyTypeMetadata> m; const QJsonObject o = val.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), PropertyTypeMetadata::fromJson(mv.toObject())); } return m; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("dynamic_output_correlation")) {
            coldTouched = true;
            if ([&]() { if (!(val).isObject()) return false; const QJsonObject mo = (val).toObject(); for (auto mit = mo.constBegin(); mit != mo.constEnd(); ++mit) { const QJsonValue mv = mit.value(); if (!(mv.isObject())) return false; } return true; }()) {
                cold.dynamic_output_correlation = [&]() { Map<OutputCorrelation> m; const QJsonObject o = val.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), OutputCorrelation::fromJson(mv.toObject())); } return m; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    if (coldTouched) { out.cold_.assign(std::move(cold)); }
    return out;
}

QJsonObject GraphNode::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (parent_id.has_value()) {
        if (parent_id->value.has_value()) {
            obj.insert(QStringLiteral("parent_id"), QJsonValue(*parent_id->value));
        } else {
            obj.insert(QStringLiteral("parent_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (data.has_value()) {
        obj.insert(QStringLiteral("data"), *data);
    }
    if (ui_properties.has_value()) {
        if (ui_properties->value.has_value()) {
            obj.insert(QStringLiteral("ui_properties"), QJsonValue(((ui_properties->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("ui_properties"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().dynamic_properties.has_value()) {
        obj.insert(QStringLiteral("dynamic_properties"), *cold_.get().dynamic_properties);
    }
    if (cold_.get().dynamic_inputs.has_value()) {
        obj.insert(QStringLiteral("dynamic_inputs"), [&]() { QJsonObject o; for (const auto& [mk, mv] : (*cold_.get().dynamic_inputs)) { o.insert(mk, toJson_GraphNodeDynamicInputsValue(mv)); } return QJsonValue(o); }());
    }
    if (cold_.get().dynamic_outputs.has_value()) {
        obj.insert(QStringLiteral("dynamic_outputs"), [&]() { QJsonObject o; for (const auto& [mk, mv] : (*cold_.get().dynamic_outputs)) { o.insert(mk, QJsonValue((mv).toJson())); } return QJsonValue(o); }());
    }
    if (cold_.get().dynamic_output_correlation.has_value()) {
        obj.insert(QStringLiteral("dynamic_output_correlation"), [&]() { QJsonObject o; for (const auto& [mk, mv] : (*cold_.get().dynamic_output_correlation)) { o.insert(mk, QJsonValue((mv).toJson())); } return QJsonValue(o); }());
    }
    return obj;
}

GraphEdge GraphEdge::fromJson(const QJsonObject& obj) {
    GraphEdge out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isNull()) {
                out.id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isString()) {
                out.source = val.toString();
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("sourceHandle")) {
            if (val.isString()) {
                out.sourceHandle = val.toString();
                out.setOmitted(Field::SourceHandle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("target")) {
            if (val.isString()) {
                out.target = val.toString();
                out.setOmitted(Field::Target, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("targetHandle")) {
            if (val.isString()) {
                out.targetHandle = val.toString();
                out.setOmitted(Field::TargetHandle, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ui_properties")) {
            if (val.isNull()) {
                out.ui_properties = Nullable<Map<QString>>{std::nullopt};
            } else {
                if ([&]() { if (!(val).isObject()) return false; const QJsonObject mo = (val).toObject(); for (auto mit = mo.constBegin(); mit != mo.constEnd(); ++mit) { const QJsonValue mv = mit.value(); if (!(mv.isString())) return false; } return true; }()) {
                    out.ui_properties = Nullable<Map<QString>>{[&]() { Map<QString> m; const QJsonObject o = val.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), mv.toString()); } return m; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("edge_type")) {
            if (val.isString()) {
                out.edge_type = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GraphEdge::toJson() const {
    QJsonObject obj = extras;
    if (id.has_value()) {
        if (id->value.has_value()) {
            obj.insert(QStringLiteral("id"), QJsonValue(*id->value));
        } else {
            obj.insert(QStringLiteral("id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(source));
    }
    if (has(Field::SourceHandle)) {
        obj.insert(QStringLiteral("sourceHandle"), QJsonValue(sourceHandle));
    }
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), QJsonValue(target));
    }
    if (has(Field::TargetHandle)) {
        obj.insert(QStringLiteral("targetHandle"), QJsonValue(targetHandle));
    }
    if (ui_properties.has_value()) {
        if (ui_properties->value.has_value()) {
            obj.insert(QStringLiteral("ui_properties"), [&]() { QJsonObject o; for (const auto& [mk, mv] : (*ui_properties->value)) { o.insert(mk, QJsonValue(mv)); } return QJsonValue(o); }());
        } else {
            obj.insert(QStringLiteral("ui_properties"), QJsonValue(QJsonValue::Null));
        }
    }
    if (edge_type.has_value()) {
        obj.insert(QStringLiteral("edge_type"), QJsonValue(*edge_type));
    }
    return obj;
}

GraphLink GraphLink::fromJson(const QJsonObject& obj) {
    GraphLink out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source")) {
            if (val.isString()) {
                out.source = val.toString();
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("target")) {
            if (val.isString()) {
                out.target = val.toString();
                out.setOmitted(Field::Target, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("label")) {
            if (val.isNull()) {
                out.label = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.label = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isNull()) {
                out.kind = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.kind = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GraphLink::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(source));
    }
    if (has(Field::Target)) {
        obj.insert(QStringLiteral("target"), QJsonValue(target));
    }
    if (label.has_value()) {
        if (label->value.has_value()) {
            obj.insert(QStringLiteral("label"), QJsonValue(*label->value));
        } else {
            obj.insert(QStringLiteral("label"), QJsonValue(QJsonValue::Null));
        }
    }
    if (kind.has_value()) {
        if (kind->value.has_value()) {
            obj.insert(QStringLiteral("kind"), QJsonValue(*kind->value));
        } else {
            obj.insert(QStringLiteral("kind"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

Graph Graph::fromJson(const QJsonObject& obj) {
    Graph out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("nodes")) {
            if (val.isArray()) {
                out.nodes = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<GraphNode>{}; std::vector<Box<GraphNode>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<GraphNode>(GraphNode::fromJson(el.toObject()))); } return Rows<GraphNode>(v.begin(), v.end()); }();
                out.setOmitted(Field::Nodes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("edges")) {
            if (val.isArray()) {
                out.edges = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return Rows<GraphEdge>{}; std::vector<Box<GraphEdge>> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Box<GraphEdge>(GraphEdge::fromJson(el.toObject()))); } return Rows<GraphEdge>(v.begin(), v.end()); }();
                out.setOmitted(Field::Edges, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("links")) {
            if (val.isArray()) {
                out.links = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<GraphLink>{}; std::vector<GraphLink> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(GraphLink::fromJson(el.toObject())); } return List<GraphLink>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject Graph::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Nodes)) {
        obj.insert(QStringLiteral("nodes"), [&]() { QJsonArray a; for (const auto& el : (nodes)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Edges)) {
        obj.insert(QStringLiteral("edges"), [&]() { QJsonArray a; for (const auto& el : (edges)) { a.append(QJsonValue((el.get()).toJson())); } return QJsonValue(a); }());
    }
    if (links.has_value()) {
        obj.insert(QStringLiteral("links"), [&]() { QJsonArray a; for (const auto& el : (*links)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

ExampleNeeds ExampleNeeds::fromJson(const QJsonObject& obj) {
    ExampleNeeds out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("modelKinds")) {
            if (val.isArray()) {
                out.modelKinds = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::ModelKinds, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requiredSettings")) {
            if (val.isArray()) {
                out.requiredSettings = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::RequiredSettings, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ExampleNeeds::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::ModelKinds)) {
        obj.insert(QStringLiteral("modelKinds"), [&]() { QJsonArray a; for (const auto& el : (modelKinds)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (has(Field::RequiredSettings)) {
        obj.insert(QStringLiteral("requiredSettings"), [&]() { QJsonArray a; for (const auto& el : (requiredSettings)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    return obj;
}

const WorkflowResponseCold& WorkflowResponseCold::empty() {
    // Immutable after its first use; no code writes it.
    static const WorkflowResponseCold value{};
    return value;
}

WorkflowResponse WorkflowResponse::fromJson(const QJsonObject& obj) {
    WorkflowResponse out;
    out.omittedFields_.set();
    WorkflowResponseCold cold;
    bool coldTouched = false;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("project_id")) {
            coldTouched = true;
            if (val.isString()) {
                cold.project_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("access")) {
            coldTouched = true;
            if (val.isString()) {
                cold.access = val.toString();
                out.setOmitted(Field::Access, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("created_at")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.created_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    cold.created_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("updated_at")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.updated_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    cold.updated_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tool_name")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.tool_name = std::nullopt;
                out.setOmitted(Field::ToolName, false);
            } else {
                if (val.isString()) {
                    cold.tool_name = val.toString();
                    out.setOmitted(Field::ToolName, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("description")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.description = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    cold.description = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("tags")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.tags = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    cold.tags = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("thumbnail")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.thumbnail = std::nullopt;
                out.setOmitted(Field::Thumbnail, false);
            } else {
                if (val.isString()) {
                    cold.thumbnail = val.toString();
                    out.setOmitted(Field::Thumbnail, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("thumbnail_url")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.thumbnail_url = std::nullopt;
                out.setOmitted(Field::ThumbnailUrl, false);
            } else {
                if (val.isString()) {
                    cold.thumbnail_url = val.toString();
                    out.setOmitted(Field::ThumbnailUrl, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("graph")) {
            if (val.isNull()) {
                out.graph = Nullable<Box<Graph>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.graph = Nullable<Box<Graph>>{Box<Graph>(Graph::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("input_schema")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.input_schema = std::nullopt;
                out.setOmitted(Field::InputSchema, false);
            } else {
                cold.input_schema = val;
                out.setOmitted(Field::InputSchema, false);
            }
        }
        else if (key == QStringLiteral("output_schema")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.output_schema = std::nullopt;
                out.setOmitted(Field::OutputSchema, false);
            } else {
                cold.output_schema = val;
                out.setOmitted(Field::OutputSchema, false);
            }
        }
        else if (key == QStringLiteral("settings")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.settings = Nullable<QJsonValue>{std::nullopt};
            } else {
                cold.settings = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("package_name")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.package_name = std::nullopt;
                out.setOmitted(Field::PackageName, false);
            } else {
                if (val.isString()) {
                    cold.package_name = val.toString();
                    out.setOmitted(Field::PackageName, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("path")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.path = std::nullopt;
                out.setOmitted(Field::Path, false);
            } else {
                if (val.isString()) {
                    cold.path = val.toString();
                    out.setOmitted(Field::Path, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("run_mode")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.run_mode = std::nullopt;
                out.setOmitted(Field::RunMode, false);
            } else {
                if (val.isString()) {
                    cold.run_mode = val.toString();
                    out.setOmitted(Field::RunMode, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workspace_id")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.workspace_id = std::nullopt;
                out.setOmitted(Field::WorkspaceId, false);
            } else {
                if (val.isString()) {
                    cold.workspace_id = val.toString();
                    out.setOmitted(Field::WorkspaceId, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("required_providers")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.required_providers = std::nullopt;
                out.setOmitted(Field::RequiredProviders, false);
            } else {
                cold.required_providers = val;
                out.setOmitted(Field::RequiredProviders, false);
            }
        }
        else if (key == QStringLiteral("required_models")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.required_models = std::nullopt;
                out.setOmitted(Field::RequiredModels, false);
            } else {
                cold.required_models = val;
                out.setOmitted(Field::RequiredModels, false);
            }
        }
        else if (key == QStringLiteral("needs")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.needs = Nullable<Box<ExampleNeeds>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    cold.needs = Nullable<Box<ExampleNeeds>>{Box<ExampleNeeds>(ExampleNeeds::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("html_app")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.html_app = std::nullopt;
                out.setOmitted(Field::HtmlApp, false);
            } else {
                if (val.isString()) {
                    cold.html_app = val.toString();
                    out.setOmitted(Field::HtmlApp, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("app_doc")) {
            coldTouched = true;
            if (val.isNull()) {
                cold.app_doc = Nullable<QJsonValue>{std::nullopt};
            } else {
                cold.app_doc = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("etag")) {
            if (val.isNull()) {
                out.etag = std::nullopt;
                out.setOmitted(Field::Etag, false);
            } else {
                if (val.isString()) {
                    out.etag = val.toString();
                    out.setOmitted(Field::Etag, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("schema_version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.schema_version = static_cast<int64_t>(val.toInteger());
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    if (coldTouched) { out.cold_.assign(std::move(cold)); }
    return out;
}

QJsonObject WorkflowResponse::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (cold_.get().project_id.has_value()) {
        obj.insert(QStringLiteral("project_id"), QJsonValue(*cold_.get().project_id));
    }
    if (has(Field::Access)) {
        obj.insert(QStringLiteral("access"), QJsonValue(cold_.get().access));
    }
    if (cold_.get().created_at.has_value()) {
        if (cold_.get().created_at->value.has_value()) {
            obj.insert(QStringLiteral("created_at"), QJsonValue(*cold_.get().created_at->value));
        } else {
            obj.insert(QStringLiteral("created_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().updated_at.has_value()) {
        if (cold_.get().updated_at->value.has_value()) {
            obj.insert(QStringLiteral("updated_at"), QJsonValue(*cold_.get().updated_at->value));
        } else {
            obj.insert(QStringLiteral("updated_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::ToolName)) {
        if (cold_.get().tool_name.has_value()) {
            obj.insert(QStringLiteral("tool_name"), QJsonValue(*cold_.get().tool_name));
        } else {
            obj.insert(QStringLiteral("tool_name"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().description.has_value()) {
        if (cold_.get().description->value.has_value()) {
            obj.insert(QStringLiteral("description"), QJsonValue(*cold_.get().description->value));
        } else {
            obj.insert(QStringLiteral("description"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().tags.has_value()) {
        if (cold_.get().tags->value.has_value()) {
            obj.insert(QStringLiteral("tags"), [&]() { QJsonArray a; for (const auto& el : (*cold_.get().tags->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("tags"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Thumbnail)) {
        if (cold_.get().thumbnail.has_value()) {
            obj.insert(QStringLiteral("thumbnail"), QJsonValue(*cold_.get().thumbnail));
        } else {
            obj.insert(QStringLiteral("thumbnail"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::ThumbnailUrl)) {
        if (cold_.get().thumbnail_url.has_value()) {
            obj.insert(QStringLiteral("thumbnail_url"), QJsonValue(*cold_.get().thumbnail_url));
        } else {
            obj.insert(QStringLiteral("thumbnail_url"), QJsonValue(QJsonValue::Null));
        }
    }
    if (graph.has_value()) {
        if (graph->value.has_value()) {
            obj.insert(QStringLiteral("graph"), QJsonValue(((graph->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("graph"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::InputSchema)) {
        if (cold_.get().input_schema.has_value()) {
            obj.insert(QStringLiteral("input_schema"), *cold_.get().input_schema);
        } else {
            obj.insert(QStringLiteral("input_schema"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::OutputSchema)) {
        if (cold_.get().output_schema.has_value()) {
            obj.insert(QStringLiteral("output_schema"), *cold_.get().output_schema);
        } else {
            obj.insert(QStringLiteral("output_schema"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().settings.has_value()) {
        if (cold_.get().settings->value.has_value()) {
            obj.insert(QStringLiteral("settings"), *cold_.get().settings->value);
        } else {
            obj.insert(QStringLiteral("settings"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::PackageName)) {
        if (cold_.get().package_name.has_value()) {
            obj.insert(QStringLiteral("package_name"), QJsonValue(*cold_.get().package_name));
        } else {
            obj.insert(QStringLiteral("package_name"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Path)) {
        if (cold_.get().path.has_value()) {
            obj.insert(QStringLiteral("path"), QJsonValue(*cold_.get().path));
        } else {
            obj.insert(QStringLiteral("path"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::RunMode)) {
        if (cold_.get().run_mode.has_value()) {
            obj.insert(QStringLiteral("run_mode"), QJsonValue(*cold_.get().run_mode));
        } else {
            obj.insert(QStringLiteral("run_mode"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::WorkspaceId)) {
        if (cold_.get().workspace_id.has_value()) {
            obj.insert(QStringLiteral("workspace_id"), QJsonValue(*cold_.get().workspace_id));
        } else {
            obj.insert(QStringLiteral("workspace_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::RequiredProviders)) {
        if (cold_.get().required_providers.has_value()) {
            obj.insert(QStringLiteral("required_providers"), *cold_.get().required_providers);
        } else {
            obj.insert(QStringLiteral("required_providers"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::RequiredModels)) {
        if (cold_.get().required_models.has_value()) {
            obj.insert(QStringLiteral("required_models"), *cold_.get().required_models);
        } else {
            obj.insert(QStringLiteral("required_models"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().needs.has_value()) {
        if (cold_.get().needs->value.has_value()) {
            obj.insert(QStringLiteral("needs"), QJsonValue(((cold_.get().needs->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("needs"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::HtmlApp)) {
        if (cold_.get().html_app.has_value()) {
            obj.insert(QStringLiteral("html_app"), QJsonValue(*cold_.get().html_app));
        } else {
            obj.insert(QStringLiteral("html_app"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cold_.get().app_doc.has_value()) {
        if (cold_.get().app_doc->value.has_value()) {
            obj.insert(QStringLiteral("app_doc"), *cold_.get().app_doc->value);
        } else {
            obj.insert(QStringLiteral("app_doc"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Etag)) {
        if (etag.has_value()) {
            obj.insert(QStringLiteral("etag"), QJsonValue(*etag));
        } else {
            obj.insert(QStringLiteral("etag"), QJsonValue(QJsonValue::Null));
        }
    }
    if (schema_version.has_value()) {
        obj.insert(QStringLiteral("schema_version"), QJsonValue(static_cast<qint64>(*schema_version)));
    }
    return obj;
}

WorkflowInterfaceInputPin WorkflowInterfaceInputPin::fromJson(const QJsonObject& obj) {
    WorkflowInterfaceInputPin out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isString()) {
                out.description = val.toString();
                out.setOmitted(Field::Description, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isObject()) {
                out.type = PropertyTypeMetadata::fromJson(val.toObject());
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("required")) {
            if (val.isBool()) {
                out.required = val.toBool();
                out.setOmitted(Field::Required, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("default")) {
            out.default_ = val;
            out.setOmitted(Field::Default, false);
        }
        else if (key == QStringLiteral("min")) {
            if (val.isDouble()) {
                out.min = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("max")) {
            if (val.isDouble()) {
                out.max = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WorkflowInterfaceInputPin::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Description)) {
        obj.insert(QStringLiteral("description"), QJsonValue(description));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue((type).toJson()));
    }
    if (has(Field::Required)) {
        obj.insert(QStringLiteral("required"), QJsonValue(required));
    }
    if (has(Field::Default)) {
        obj.insert(QStringLiteral("default"), default_);
    }
    if (min.has_value()) {
        obj.insert(QStringLiteral("min"), QJsonValue(*min));
    }
    if (max.has_value()) {
        obj.insert(QStringLiteral("max"), QJsonValue(*max));
    }
    return obj;
}

WorkflowInterfaceOutputPin WorkflowInterfaceOutputPin::fromJson(const QJsonObject& obj) {
    WorkflowInterfaceOutputPin out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isString()) {
                out.description = val.toString();
                out.setOmitted(Field::Description, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isObject()) {
                out.type = PropertyTypeMetadata::fromJson(val.toObject());
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stream")) {
            if (val.isBool()) {
                out.stream = val.toBool();
                out.setOmitted(Field::Stream, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WorkflowInterfaceOutputPin::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Description)) {
        obj.insert(QStringLiteral("description"), QJsonValue(description));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue((type).toJson()));
    }
    if (has(Field::Stream)) {
        obj.insert(QStringLiteral("stream"), QJsonValue(stream));
    }
    return obj;
}

WorkflowInterfaceDiagnostic WorkflowInterfaceDiagnostic::fromJson(const QJsonObject& obj) {
    WorkflowInterfaceDiagnostic out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("severity")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_WorkflowInterfaceDiagnosticSeverity(val.toString())) {
                    out.severity = *parsed;
                    out.setOmitted(Field::Severity, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("code")) {
            if (val.isString()) {
                out.code = val.toString();
                out.setOmitted(Field::Code, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isString()) {
                out.message = val.toString();
                out.setOmitted(Field::Message, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("pin_name")) {
            if (val.isString()) {
                out.pin_name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WorkflowInterfaceDiagnostic::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Severity)) {
        obj.insert(QStringLiteral("severity"), QJsonValue(toJsonString(severity)));
    }
    if (has(Field::Code)) {
        obj.insert(QStringLiteral("code"), QJsonValue(code));
    }
    if (has(Field::Message)) {
        obj.insert(QStringLiteral("message"), QJsonValue(message));
    }
    if (node_id.has_value()) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(*node_id));
    }
    if (pin_name.has_value()) {
        obj.insert(QStringLiteral("pin_name"), QJsonValue(*pin_name));
    }
    return obj;
}

WorkflowInterfaceV1 WorkflowInterfaceV1::fromJson(const QJsonObject& obj) {
    WorkflowInterfaceV1 out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isString()) {
                out.workflow_id = val.toString();
                out.setOmitted(Field::WorkflowId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("etag")) {
            if (val.isNull()) {
                out.etag = std::nullopt;
                out.setOmitted(Field::Etag, false);
            } else {
                if (val.isString()) {
                    out.etag = val.toString();
                    out.setOmitted(Field::Etag, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("source")) {
            if ((val.isString() && val.toString() == QStringLiteral("server"))) {
                out.source = val.toString();
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inputs")) {
            if (val.isArray()) {
                out.inputs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<WorkflowInterfaceInputPin>{}; std::vector<WorkflowInterfaceInputPin> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(WorkflowInterfaceInputPin::fromJson(el.toObject())); } return List<WorkflowInterfaceInputPin>(v.begin(), v.end()); }();
                out.setOmitted(Field::Inputs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outputs")) {
            if (val.isArray()) {
                out.outputs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<WorkflowInterfaceOutputPin>{}; std::vector<WorkflowInterfaceOutputPin> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(WorkflowInterfaceOutputPin::fromJson(el.toObject())); } return List<WorkflowInterfaceOutputPin>(v.begin(), v.end()); }();
                out.setOmitted(Field::Outputs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("diagnostics")) {
            if (val.isArray()) {
                out.diagnostics = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<WorkflowInterfaceDiagnostic>{}; std::vector<WorkflowInterfaceDiagnostic> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(WorkflowInterfaceDiagnostic::fromJson(el.toObject())); } return List<WorkflowInterfaceDiagnostic>(v.begin(), v.end()); }();
                out.setOmitted(Field::Diagnostics, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WorkflowInterfaceV1::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(static_cast<qint64>(version)));
    }
    if (has(Field::WorkflowId)) {
        obj.insert(QStringLiteral("workflow_id"), QJsonValue(workflow_id));
    }
    if (has(Field::Etag)) {
        if (etag.has_value()) {
            obj.insert(QStringLiteral("etag"), QJsonValue(*etag));
        } else {
            obj.insert(QStringLiteral("etag"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(source));
    }
    if (has(Field::Inputs)) {
        obj.insert(QStringLiteral("inputs"), [&]() { QJsonArray a; for (const auto& el : (inputs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Outputs)) {
        obj.insert(QStringLiteral("outputs"), [&]() { QJsonArray a; for (const auto& el : (outputs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Diagnostics)) {
        obj.insert(QStringLiteral("diagnostics"), [&]() { QJsonArray a; for (const auto& el : (diagnostics)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

WorkflowVersionResponse WorkflowVersionResponse::fromJson(const QJsonObject& obj) {
    WorkflowVersionResponse out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isString()) {
                out.workflow_id = val.toString();
                out.setOmitted(Field::WorkflowId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("user_id")) {
            if (val.isString()) {
                out.user_id = val.toString();
                out.setOmitted(Field::UserId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isNull()) {
                out.name = std::nullopt;
                out.setOmitted(Field::Name, false);
            } else {
                if (val.isString()) {
                    out.name = val.toString();
                    out.setOmitted(Field::Name, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isNull()) {
                out.description = std::nullopt;
                out.setOmitted(Field::Description, false);
            } else {
                if (val.isString()) {
                    out.description = val.toString();
                    out.setOmitted(Field::Description, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("graph")) {
            if (val.isNull()) {
                out.graph = std::nullopt;
                out.setOmitted(Field::Graph, false);
            } else {
                out.graph = val;
                out.setOmitted(Field::Graph, false);
            }
        }
        else if (key == QStringLiteral("version")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.version = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("save_type")) {
            if (val.isString()) {
                out.save_type = val.toString();
                out.setOmitted(Field::SaveType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("autosave_metadata")) {
            if (val.isNull()) {
                out.autosave_metadata = std::nullopt;
                out.setOmitted(Field::AutosaveMetadata, false);
            } else {
                out.autosave_metadata = val;
                out.setOmitted(Field::AutosaveMetadata, false);
            }
        }
        else if (key == QStringLiteral("created_at")) {
            if (val.isNull()) {
                out.created_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.created_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WorkflowVersionResponse::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::WorkflowId)) {
        obj.insert(QStringLiteral("workflow_id"), QJsonValue(workflow_id));
    }
    if (has(Field::UserId)) {
        obj.insert(QStringLiteral("user_id"), QJsonValue(user_id));
    }
    if (has(Field::Name)) {
        if (name.has_value()) {
            obj.insert(QStringLiteral("name"), QJsonValue(*name));
        } else {
            obj.insert(QStringLiteral("name"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Description)) {
        if (description.has_value()) {
            obj.insert(QStringLiteral("description"), QJsonValue(*description));
        } else {
            obj.insert(QStringLiteral("description"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Graph)) {
        if (graph.has_value()) {
            obj.insert(QStringLiteral("graph"), *graph);
        } else {
            obj.insert(QStringLiteral("graph"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(static_cast<qint64>(version)));
    }
    if (has(Field::SaveType)) {
        obj.insert(QStringLiteral("save_type"), QJsonValue(save_type));
    }
    if (has(Field::AutosaveMetadata)) {
        if (autosave_metadata.has_value()) {
            obj.insert(QStringLiteral("autosave_metadata"), *autosave_metadata);
        } else {
            obj.insert(QStringLiteral("autosave_metadata"), QJsonValue(QJsonValue::Null));
        }
    }
    if (created_at.has_value()) {
        if (created_at->value.has_value()) {
            obj.insert(QStringLiteral("created_at"), QJsonValue(*created_at->value));
        } else {
            obj.insert(QStringLiteral("created_at"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

PropertyValuesItem fromJson_PropertyValuesItem(const QJsonValue& val) {
    if (val.isString()) { return val.toString(); }
    if (val.isDouble()) { return val.toDouble(); }
    return val;
}

QJsonValue toJson_PropertyValuesItem(const PropertyValuesItem& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

Property Property::fromJson(const QJsonObject& obj) {
    Property out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isObject()) {
                out.type = PropertyTypeMetadata::fromJson(val.toObject());
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("default")) {
            out.default_ = val;
        }
        else if (key == QStringLiteral("title")) {
            if (val.isNull()) {
                out.title = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.title = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isNull()) {
                out.description = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.description = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("min")) {
            if (val.isNull()) {
                out.min = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.min = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("max")) {
            if (val.isNull()) {
                out.max = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.max = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("values")) {
            if (val.isNull()) {
                out.values = Nullable<List<PropertyValuesItem>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.values = Nullable<List<PropertyValuesItem>>{[&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<PropertyValuesItem>{}; std::vector<PropertyValuesItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJson_PropertyValuesItem(el)); } return List<PropertyValuesItem>(v.begin(), v.end()); }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("json_schema_extra")) {
            if (val.isNull()) {
                out.json_schema_extra = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.json_schema_extra = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("required")) {
            if (val.isBool()) {
                out.required = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject Property::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue((type).toJson()));
    }
    if (default_.has_value()) {
        obj.insert(QStringLiteral("default"), *default_);
    }
    if (title.has_value()) {
        if (title->value.has_value()) {
            obj.insert(QStringLiteral("title"), QJsonValue(*title->value));
        } else {
            obj.insert(QStringLiteral("title"), QJsonValue(QJsonValue::Null));
        }
    }
    if (description.has_value()) {
        if (description->value.has_value()) {
            obj.insert(QStringLiteral("description"), QJsonValue(*description->value));
        } else {
            obj.insert(QStringLiteral("description"), QJsonValue(QJsonValue::Null));
        }
    }
    if (min.has_value()) {
        if (min->value.has_value()) {
            obj.insert(QStringLiteral("min"), QJsonValue(*min->value));
        } else {
            obj.insert(QStringLiteral("min"), QJsonValue(QJsonValue::Null));
        }
    }
    if (max.has_value()) {
        if (max->value.has_value()) {
            obj.insert(QStringLiteral("max"), QJsonValue(*max->value));
        } else {
            obj.insert(QStringLiteral("max"), QJsonValue(QJsonValue::Null));
        }
    }
    if (values.has_value()) {
        if (values->value.has_value()) {
            obj.insert(QStringLiteral("values"), [&]() { QJsonArray a; for (const auto& el : (*values->value)) { a.append(toJson_PropertyValuesItem(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("values"), QJsonValue(QJsonValue::Null));
        }
    }
    if (json_schema_extra.has_value()) {
        if (json_schema_extra->value.has_value()) {
            obj.insert(QStringLiteral("json_schema_extra"), *json_schema_extra->value);
        } else {
            obj.insert(QStringLiteral("json_schema_extra"), QJsonValue(QJsonValue::Null));
        }
    }
    if (required.has_value()) {
        obj.insert(QStringLiteral("required"), QJsonValue(*required));
    }
    return obj;
}

OutputSlot OutputSlot::fromJson(const QJsonObject& obj) {
    OutputSlot out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if (val.isObject()) {
                out.type = PropertyTypeMetadata::fromJson(val.toObject());
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("stream")) {
            if (val.isBool()) {
                out.stream = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject OutputSlot::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue((type).toJson()));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (stream.has_value()) {
        obj.insert(QStringLiteral("stream"), QJsonValue(*stream));
    }
    return obj;
}

ModelArtifactRef ModelArtifactRef::fromJson(const QJsonObject& obj) {
    ModelArtifactRef out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("source")) {
            if ((val.isString() && val.toString() == QStringLiteral("huggingface"))) {
                out.source = val.toString();
                out.setOmitted(Field::Source, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("repo_id")) {
            if (val.isString()) {
                out.repo_id = val.toString();
                out.setOmitted(Field::RepoId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("revision")) {
            if (val.isNull()) {
                out.revision = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.revision = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("path")) {
            if (val.isNull()) {
                out.path = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.path = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("allow_patterns")) {
            if (val.isNull()) {
                out.allow_patterns = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.allow_patterns = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("model_type")) {
            if (val.isNull()) {
                out.model_type = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.model_type = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ModelArtifactRef::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Source)) {
        obj.insert(QStringLiteral("source"), QJsonValue(source));
    }
    if (has(Field::RepoId)) {
        obj.insert(QStringLiteral("repo_id"), QJsonValue(repo_id));
    }
    if (revision.has_value()) {
        if (revision->value.has_value()) {
            obj.insert(QStringLiteral("revision"), QJsonValue(*revision->value));
        } else {
            obj.insert(QStringLiteral("revision"), QJsonValue(QJsonValue::Null));
        }
    }
    if (path.has_value()) {
        if (path->value.has_value()) {
            obj.insert(QStringLiteral("path"), QJsonValue(*path->value));
        } else {
            obj.insert(QStringLiteral("path"), QJsonValue(QJsonValue::Null));
        }
    }
    if (allow_patterns.has_value()) {
        if (allow_patterns->value.has_value()) {
            obj.insert(QStringLiteral("allow_patterns"), [&]() { QJsonArray a; for (const auto& el : (*allow_patterns->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("allow_patterns"), QJsonValue(QJsonValue::Null));
        }
    }
    if (model_type.has_value()) {
        if (model_type->value.has_value()) {
            obj.insert(QStringLiteral("model_type"), QJsonValue(*model_type->value));
        } else {
            obj.insert(QStringLiteral("model_type"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

ModelAdapterInfo ModelAdapterInfo::fromJson(const QJsonObject& obj) {
    ModelAdapterInfo out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("state")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModelAdapterInfoState(val.toString())) {
                    out.state = *parsed;
                    out.setOmitted(Field::State, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reason_code")) {
            if (val.isNull()) {
                out.reason_code = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.reason_code = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("reason")) {
            if (val.isNull()) {
                out.reason = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.reason = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("artifact_ref")) {
            if (val.isNull()) {
                out.artifact_ref = Nullable<Box<ModelArtifactRef>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.artifact_ref = Nullable<Box<ModelArtifactRef>>{Box<ModelArtifactRef>(ModelArtifactRef::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("extra_artifact_refs")) {
            if (val.isNull()) {
                out.extra_artifact_refs = Nullable<List<ModelArtifactRef>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.extra_artifact_refs = Nullable<List<ModelArtifactRef>>{[&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ModelArtifactRef>{}; std::vector<ModelArtifactRef> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ModelArtifactRef::fromJson(el.toObject())); } return List<ModelArtifactRef>(v.begin(), v.end()); }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("files_present")) {
            if (val.isNull()) {
                out.files_present = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.files_present = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ModelAdapterInfo::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::State)) {
        obj.insert(QStringLiteral("state"), QJsonValue(toJsonString(state)));
    }
    if (reason_code.has_value()) {
        if (reason_code->value.has_value()) {
            obj.insert(QStringLiteral("reason_code"), QJsonValue(*reason_code->value));
        } else {
            obj.insert(QStringLiteral("reason_code"), QJsonValue(QJsonValue::Null));
        }
    }
    if (reason.has_value()) {
        if (reason->value.has_value()) {
            obj.insert(QStringLiteral("reason"), QJsonValue(*reason->value));
        } else {
            obj.insert(QStringLiteral("reason"), QJsonValue(QJsonValue::Null));
        }
    }
    if (artifact_ref.has_value()) {
        if (artifact_ref->value.has_value()) {
            obj.insert(QStringLiteral("artifact_ref"), QJsonValue(((artifact_ref->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("artifact_ref"), QJsonValue(QJsonValue::Null));
        }
    }
    if (extra_artifact_refs.has_value()) {
        if (extra_artifact_refs->value.has_value()) {
            obj.insert(QStringLiteral("extra_artifact_refs"), [&]() { QJsonArray a; for (const auto& el : (*extra_artifact_refs->value)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("extra_artifact_refs"), QJsonValue(QJsonValue::Null));
        }
    }
    if (files_present.has_value()) {
        if (files_present->value.has_value()) {
            obj.insert(QStringLiteral("files_present"), QJsonValue(*files_present->value));
        } else {
            obj.insert(QStringLiteral("files_present"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

ModelExecutionAvailability ModelExecutionAvailability::fromJson(const QJsonObject& obj) {
    ModelExecutionAvailability out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModelExecutionAvailabilityKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("state")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModelExecutionAvailabilityState(val.toString())) {
                    out.state = *parsed;
                    out.setOmitted(Field::State, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("label")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ModelExecutionAvailabilityLabel(val.toString())) {
                    out.label = *parsed;
                    out.setOmitted(Field::Label, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reason")) {
            if (val.isNull()) {
                out.reason = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.reason = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("execution_site")) {
            if (val.isNull()) {
                out.execution_site = Nullable<ModelExecutionAvailabilityExecutionSite>{std::nullopt};
            } else {
                if (val.isString()) {
                    if (const auto parsed = fromJsonString_ModelExecutionAvailabilityExecutionSite(val.toString())) {
                        out.execution_site = Nullable<ModelExecutionAvailabilityExecutionSite>{*parsed};
                    } else {
                        out.extras.insert(key, val);
                    }
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("runtime_name")) {
            if (val.isNull()) {
                out.runtime_name = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.runtime_name = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ModelExecutionAvailability::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::State)) {
        obj.insert(QStringLiteral("state"), QJsonValue(toJsonString(state)));
    }
    if (has(Field::Label)) {
        obj.insert(QStringLiteral("label"), QJsonValue(toJsonString(label)));
    }
    if (reason.has_value()) {
        if (reason->value.has_value()) {
            obj.insert(QStringLiteral("reason"), QJsonValue(*reason->value));
        } else {
            obj.insert(QStringLiteral("reason"), QJsonValue(QJsonValue::Null));
        }
    }
    if (execution_site.has_value()) {
        if (execution_site->value.has_value()) {
            obj.insert(QStringLiteral("execution_site"), QJsonValue(toJsonString(*execution_site->value)));
        } else {
            obj.insert(QStringLiteral("execution_site"), QJsonValue(QJsonValue::Null));
        }
    }
    if (runtime_name.has_value()) {
        if (runtime_name->value.has_value()) {
            obj.insert(QStringLiteral("runtime_name"), QJsonValue(*runtime_name->value));
        } else {
            obj.insert(QStringLiteral("runtime_name"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

UnifiedModel UnifiedModel::fromJson(const QJsonObject& obj) {
    UnifiedModel out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isNull()) {
                out.provider = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.provider = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("type")) {
            if (val.isNull()) {
                out.type = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.type = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("repo_id")) {
            if (val.isNull()) {
                out.repo_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.repo_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("path")) {
            if (val.isNull()) {
                out.path = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.path = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("artifact_family")) {
            if (val.isNull()) {
                out.artifact_family = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.artifact_family = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("artifact_component")) {
            if (val.isNull()) {
                out.artifact_component = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.artifact_component = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("artifact_confidence")) {
            if (val.isNull()) {
                out.artifact_confidence = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.artifact_confidence = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("artifact_evidence")) {
            if (val.isNull()) {
                out.artifact_evidence = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.artifact_evidence = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("cache_path")) {
            if (val.isNull()) {
                out.cache_path = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.cache_path = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("allow_patterns")) {
            if (val.isNull()) {
                out.allow_patterns = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.allow_patterns = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("ignore_patterns")) {
            if (val.isNull()) {
                out.ignore_patterns = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.ignore_patterns = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isNull()) {
                out.description = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.description = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("readme")) {
            if (val.isNull()) {
                out.readme = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.readme = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("downloaded")) {
            if (val.isNull()) {
                out.downloaded = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.downloaded = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("size_on_disk")) {
            if (val.isNull()) {
                out.size_on_disk = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.size_on_disk = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("pipeline_tag")) {
            if (val.isNull()) {
                out.pipeline_tag = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.pipeline_tag = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("tags")) {
            if (val.isNull()) {
                out.tags = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.tags = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("has_model_index")) {
            if (val.isNull()) {
                out.has_model_index = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.has_model_index = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("downloads")) {
            if (val.isNull()) {
                out.downloads = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.downloads = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("likes")) {
            if (val.isNull()) {
                out.likes = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.likes = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("supported_tasks")) {
            if (val.isNull()) {
                out.supported_tasks = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.supported_tasks = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("trending_score")) {
            if (val.isNull()) {
                out.trending_score = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.trending_score = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("image")) {
            if (val.isNull()) {
                out.image = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.image = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("supports_tools")) {
            if (val.isNull()) {
                out.supports_tools = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.supports_tools = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("voices")) {
            if (val.isNull()) {
                out.voices = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.voices = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("capabilities")) {
            if (val.isNull()) {
                out.capabilities = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.capabilities = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("languages")) {
            if (val.isNull()) {
                out.languages = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.languages = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("sample_rate")) {
            if (val.isNull()) {
                out.sample_rate = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.sample_rate = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("requires_reference_text")) {
            if (val.isNull()) {
                out.requires_reference_text = Nullable<bool>{std::nullopt};
            } else {
                if (val.isBool()) {
                    out.requires_reference_text = Nullable<bool>{val.toBool()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("adapter")) {
            if (val.isNull()) {
                out.adapter = Nullable<Box<ModelAdapterInfo>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.adapter = Nullable<Box<ModelAdapterInfo>>{Box<ModelAdapterInfo>(ModelAdapterInfo::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("execution")) {
            if (val.isNull()) {
                out.execution = Nullable<Box<ModelExecutionAvailability>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.execution = Nullable<Box<ModelExecutionAvailability>>{Box<ModelExecutionAvailability>(ModelExecutionAvailability::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("durations")) {
            if (val.isNull()) {
                out.durations = Nullable<std::vector<double>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.durations = Nullable<std::vector<double>>{[&]() { std::vector<double> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toDouble()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("resolutions")) {
            if (val.isNull()) {
                out.resolutions = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.resolutions = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("aspect_ratios")) {
            if (val.isNull()) {
                out.aspect_ratios = Nullable<std::vector<QString>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.aspect_ratios = Nullable<std::vector<QString>>{[&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject UnifiedModel::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (provider.has_value()) {
        if (provider->value.has_value()) {
            obj.insert(QStringLiteral("provider"), QJsonValue(*provider->value));
        } else {
            obj.insert(QStringLiteral("provider"), QJsonValue(QJsonValue::Null));
        }
    }
    if (type.has_value()) {
        if (type->value.has_value()) {
            obj.insert(QStringLiteral("type"), QJsonValue(*type->value));
        } else {
            obj.insert(QStringLiteral("type"), QJsonValue(QJsonValue::Null));
        }
    }
    if (repo_id.has_value()) {
        if (repo_id->value.has_value()) {
            obj.insert(QStringLiteral("repo_id"), QJsonValue(*repo_id->value));
        } else {
            obj.insert(QStringLiteral("repo_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (path.has_value()) {
        if (path->value.has_value()) {
            obj.insert(QStringLiteral("path"), QJsonValue(*path->value));
        } else {
            obj.insert(QStringLiteral("path"), QJsonValue(QJsonValue::Null));
        }
    }
    if (artifact_family.has_value()) {
        if (artifact_family->value.has_value()) {
            obj.insert(QStringLiteral("artifact_family"), QJsonValue(*artifact_family->value));
        } else {
            obj.insert(QStringLiteral("artifact_family"), QJsonValue(QJsonValue::Null));
        }
    }
    if (artifact_component.has_value()) {
        if (artifact_component->value.has_value()) {
            obj.insert(QStringLiteral("artifact_component"), QJsonValue(*artifact_component->value));
        } else {
            obj.insert(QStringLiteral("artifact_component"), QJsonValue(QJsonValue::Null));
        }
    }
    if (artifact_confidence.has_value()) {
        if (artifact_confidence->value.has_value()) {
            obj.insert(QStringLiteral("artifact_confidence"), QJsonValue(*artifact_confidence->value));
        } else {
            obj.insert(QStringLiteral("artifact_confidence"), QJsonValue(QJsonValue::Null));
        }
    }
    if (artifact_evidence.has_value()) {
        if (artifact_evidence->value.has_value()) {
            obj.insert(QStringLiteral("artifact_evidence"), [&]() { QJsonArray a; for (const auto& el : (*artifact_evidence->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("artifact_evidence"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cache_path.has_value()) {
        if (cache_path->value.has_value()) {
            obj.insert(QStringLiteral("cache_path"), QJsonValue(*cache_path->value));
        } else {
            obj.insert(QStringLiteral("cache_path"), QJsonValue(QJsonValue::Null));
        }
    }
    if (allow_patterns.has_value()) {
        if (allow_patterns->value.has_value()) {
            obj.insert(QStringLiteral("allow_patterns"), [&]() { QJsonArray a; for (const auto& el : (*allow_patterns->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("allow_patterns"), QJsonValue(QJsonValue::Null));
        }
    }
    if (ignore_patterns.has_value()) {
        if (ignore_patterns->value.has_value()) {
            obj.insert(QStringLiteral("ignore_patterns"), [&]() { QJsonArray a; for (const auto& el : (*ignore_patterns->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("ignore_patterns"), QJsonValue(QJsonValue::Null));
        }
    }
    if (description.has_value()) {
        if (description->value.has_value()) {
            obj.insert(QStringLiteral("description"), QJsonValue(*description->value));
        } else {
            obj.insert(QStringLiteral("description"), QJsonValue(QJsonValue::Null));
        }
    }
    if (readme.has_value()) {
        if (readme->value.has_value()) {
            obj.insert(QStringLiteral("readme"), QJsonValue(*readme->value));
        } else {
            obj.insert(QStringLiteral("readme"), QJsonValue(QJsonValue::Null));
        }
    }
    if (downloaded.has_value()) {
        if (downloaded->value.has_value()) {
            obj.insert(QStringLiteral("downloaded"), QJsonValue(*downloaded->value));
        } else {
            obj.insert(QStringLiteral("downloaded"), QJsonValue(QJsonValue::Null));
        }
    }
    if (size_on_disk.has_value()) {
        if (size_on_disk->value.has_value()) {
            obj.insert(QStringLiteral("size_on_disk"), QJsonValue(*size_on_disk->value));
        } else {
            obj.insert(QStringLiteral("size_on_disk"), QJsonValue(QJsonValue::Null));
        }
    }
    if (pipeline_tag.has_value()) {
        if (pipeline_tag->value.has_value()) {
            obj.insert(QStringLiteral("pipeline_tag"), QJsonValue(*pipeline_tag->value));
        } else {
            obj.insert(QStringLiteral("pipeline_tag"), QJsonValue(QJsonValue::Null));
        }
    }
    if (tags.has_value()) {
        if (tags->value.has_value()) {
            obj.insert(QStringLiteral("tags"), [&]() { QJsonArray a; for (const auto& el : (*tags->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("tags"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has_model_index.has_value()) {
        if (has_model_index->value.has_value()) {
            obj.insert(QStringLiteral("has_model_index"), QJsonValue(*has_model_index->value));
        } else {
            obj.insert(QStringLiteral("has_model_index"), QJsonValue(QJsonValue::Null));
        }
    }
    if (downloads.has_value()) {
        if (downloads->value.has_value()) {
            obj.insert(QStringLiteral("downloads"), QJsonValue(*downloads->value));
        } else {
            obj.insert(QStringLiteral("downloads"), QJsonValue(QJsonValue::Null));
        }
    }
    if (likes.has_value()) {
        if (likes->value.has_value()) {
            obj.insert(QStringLiteral("likes"), QJsonValue(*likes->value));
        } else {
            obj.insert(QStringLiteral("likes"), QJsonValue(QJsonValue::Null));
        }
    }
    if (supported_tasks.has_value()) {
        if (supported_tasks->value.has_value()) {
            obj.insert(QStringLiteral("supported_tasks"), [&]() { QJsonArray a; for (const auto& el : (*supported_tasks->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("supported_tasks"), QJsonValue(QJsonValue::Null));
        }
    }
    if (trending_score.has_value()) {
        if (trending_score->value.has_value()) {
            obj.insert(QStringLiteral("trending_score"), QJsonValue(*trending_score->value));
        } else {
            obj.insert(QStringLiteral("trending_score"), QJsonValue(QJsonValue::Null));
        }
    }
    if (image.has_value()) {
        if (image->value.has_value()) {
            obj.insert(QStringLiteral("image"), QJsonValue(*image->value));
        } else {
            obj.insert(QStringLiteral("image"), QJsonValue(QJsonValue::Null));
        }
    }
    if (supports_tools.has_value()) {
        if (supports_tools->value.has_value()) {
            obj.insert(QStringLiteral("supports_tools"), QJsonValue(*supports_tools->value));
        } else {
            obj.insert(QStringLiteral("supports_tools"), QJsonValue(QJsonValue::Null));
        }
    }
    if (voices.has_value()) {
        if (voices->value.has_value()) {
            obj.insert(QStringLiteral("voices"), [&]() { QJsonArray a; for (const auto& el : (*voices->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("voices"), QJsonValue(QJsonValue::Null));
        }
    }
    if (capabilities.has_value()) {
        if (capabilities->value.has_value()) {
            obj.insert(QStringLiteral("capabilities"), [&]() { QJsonArray a; for (const auto& el : (*capabilities->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("capabilities"), QJsonValue(QJsonValue::Null));
        }
    }
    if (languages.has_value()) {
        if (languages->value.has_value()) {
            obj.insert(QStringLiteral("languages"), [&]() { QJsonArray a; for (const auto& el : (*languages->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("languages"), QJsonValue(QJsonValue::Null));
        }
    }
    if (sample_rate.has_value()) {
        if (sample_rate->value.has_value()) {
            obj.insert(QStringLiteral("sample_rate"), QJsonValue(*sample_rate->value));
        } else {
            obj.insert(QStringLiteral("sample_rate"), QJsonValue(QJsonValue::Null));
        }
    }
    if (requires_reference_text.has_value()) {
        if (requires_reference_text->value.has_value()) {
            obj.insert(QStringLiteral("requires_reference_text"), QJsonValue(*requires_reference_text->value));
        } else {
            obj.insert(QStringLiteral("requires_reference_text"), QJsonValue(QJsonValue::Null));
        }
    }
    if (adapter.has_value()) {
        if (adapter->value.has_value()) {
            obj.insert(QStringLiteral("adapter"), QJsonValue(((adapter->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("adapter"), QJsonValue(QJsonValue::Null));
        }
    }
    if (execution.has_value()) {
        if (execution->value.has_value()) {
            obj.insert(QStringLiteral("execution"), QJsonValue(((execution->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("execution"), QJsonValue(QJsonValue::Null));
        }
    }
    if (durations.has_value()) {
        if (durations->value.has_value()) {
            obj.insert(QStringLiteral("durations"), [&]() { QJsonArray a; for (const auto& el : (*durations->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("durations"), QJsonValue(QJsonValue::Null));
        }
    }
    if (resolutions.has_value()) {
        if (resolutions->value.has_value()) {
            obj.insert(QStringLiteral("resolutions"), [&]() { QJsonArray a; for (const auto& el : (*resolutions->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("resolutions"), QJsonValue(QJsonValue::Null));
        }
    }
    if (aspect_ratios.has_value()) {
        if (aspect_ratios->value.has_value()) {
            obj.insert(QStringLiteral("aspect_ratios"), [&]() { QJsonArray a; for (const auto& el : (*aspect_ratios->value)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("aspect_ratios"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

NodeMetadataCacheTtl fromJson_NodeMetadataCacheTtl(const QJsonValue& val) {
    if (val.isDouble()) { return val.toDouble(); }
    if ((val.isString() && val.toString() == QStringLiteral("forever"))) { return val.toString(); }
    return val;
}

QJsonValue toJson_NodeMetadataCacheTtl(const NodeMetadataCacheTtl& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QString>) {
            return QJsonValue(item);
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

ModelPack ModelPack::fromJson(const QJsonObject& obj) {
    ModelPack out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("title")) {
            if (val.isString()) {
                out.title = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isString()) {
                out.description = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("category")) {
            if (val.isString()) {
                out.category = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("tags")) {
            if (val.isArray()) {
                out.tags = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("models")) {
            if (val.isArray()) {
                out.models = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<UnifiedModel>{}; std::vector<UnifiedModel> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(UnifiedModel::fromJson(el.toObject())); } return List<UnifiedModel>(v.begin(), v.end()); }();
                out.setOmitted(Field::Models, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("total_size")) {
            if (val.isNull()) {
                out.total_size = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.total_size = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ModelPack::toJson() const {
    QJsonObject obj = extras;
    if (id.has_value()) {
        obj.insert(QStringLiteral("id"), QJsonValue(*id));
    }
    if (name.has_value()) {
        obj.insert(QStringLiteral("name"), QJsonValue(*name));
    }
    if (title.has_value()) {
        obj.insert(QStringLiteral("title"), QJsonValue(*title));
    }
    if (description.has_value()) {
        obj.insert(QStringLiteral("description"), QJsonValue(*description));
    }
    if (category.has_value()) {
        obj.insert(QStringLiteral("category"), QJsonValue(*category));
    }
    if (tags.has_value()) {
        obj.insert(QStringLiteral("tags"), [&]() { QJsonArray a; for (const auto& el : (*tags)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (has(Field::Models)) {
        obj.insert(QStringLiteral("models"), [&]() { QJsonArray a; for (const auto& el : (models)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (total_size.has_value()) {
        if (total_size->value.has_value()) {
            obj.insert(QStringLiteral("total_size"), QJsonValue(*total_size->value));
        } else {
            obj.insert(QStringLiteral("total_size"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

FalUnitPricing FalUnitPricing::fromJson(const QJsonObject& obj) {
    FalUnitPricing out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("endpoint_id")) {
            if (val.isString()) {
                out.endpoint_id = val.toString();
                out.setOmitted(Field::EndpointId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("unit_price")) {
            if (val.isDouble()) {
                out.unit_price = val.toDouble();
                out.setOmitted(Field::UnitPrice, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("billing_unit")) {
            if (val.isString()) {
                out.billing_unit = val.toString();
                out.setOmitted(Field::BillingUnit, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("currency")) {
            if (val.isString()) {
                out.currency = val.toString();
                out.setOmitted(Field::Currency, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject FalUnitPricing::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::EndpointId)) {
        obj.insert(QStringLiteral("endpoint_id"), QJsonValue(endpoint_id));
    }
    if (has(Field::UnitPrice)) {
        obj.insert(QStringLiteral("unit_price"), QJsonValue(unit_price));
    }
    if (has(Field::BillingUnit)) {
        obj.insert(QStringLiteral("billing_unit"), QJsonValue(billing_unit));
    }
    if (has(Field::Currency)) {
        obj.insert(QStringLiteral("currency"), QJsonValue(currency));
    }
    return obj;
}

NodeMetadata NodeMetadata::fromJson(const QJsonObject& obj) {
    NodeMetadata out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("audio_sink")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_AudioSink(val.toString())) {
                    out.audio_sink = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("title")) {
            if (val.isString()) {
                out.title = val.toString();
                out.setOmitted(Field::Title, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("description")) {
            if (val.isString()) {
                out.description = val.toString();
                out.setOmitted(Field::Description, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("namespace")) {
            if (val.isString()) {
                out.namespace_ = val.toString();
                out.setOmitted(Field::Namespace, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_type")) {
            if (val.isString()) {
                out.node_type = val.toString();
                out.setOmitted(Field::NodeType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("layout")) {
            if (val.isString()) {
                out.layout = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("body")) {
            if (val.isString()) {
                out.body = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("properties")) {
            if (val.isArray()) {
                out.properties = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<Property>{}; std::vector<Property> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(Property::fromJson(el.toObject())); } return List<Property>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outputs")) {
            if (val.isArray()) {
                out.outputs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<OutputSlot>{}; std::vector<OutputSlot> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(OutputSlot::fromJson(el.toObject())); } return List<OutputSlot>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("primary_output")) {
            if (val.isString()) {
                out.primary_output = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("auto_save_asset")) {
            if (val.isBool()) {
                out.auto_save_asset = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("recommended_models")) {
            if (val.isArray()) {
                out.recommended_models = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<UnifiedModel>{}; std::vector<UnifiedModel> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(UnifiedModel::fromJson(el.toObject())); } return List<UnifiedModel>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("inline_fields")) {
            if (val.isArray()) {
                out.inline_fields = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("input_fields")) {
            if (val.isArray()) {
                out.input_fields = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("required_settings")) {
            if (val.isArray()) {
                out.required_settings = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("supports_dynamic_inputs")) {
            if (val.isBool()) {
                out.supports_dynamic_inputs = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("is_streaming_output")) {
            if (val.isBool()) {
                out.is_streaming_output = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("input_mode")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_InputMode(val.toString())) {
                    out.input_mode = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("output_correlation")) {
            if ([&]() { if (!(val).isObject()) return false; const QJsonObject mo = (val).toObject(); for (auto mit = mo.constBegin(); mit != mo.constEnd(); ++mit) { const QJsonValue mv = mit.value(); if (!(mv.isObject())) return false; } return true; }()) {
                out.output_correlation = [&]() { Map<OutputCorrelation> m; const QJsonObject o = val.toObject(); for (auto mit = o.constBegin(); mit != o.constEnd(); ++mit) { const QJsonValue mv = mit.value(); m.emplace(mit.key(), OutputCorrelation::fromJson(mv.toObject())); } return m; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("supports_dynamic_outputs")) {
            if (val.isBool()) {
                out.supports_dynamic_outputs = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("allowed_dynamic_slot_types")) {
            if (val.isArray()) {
                out.allowed_dynamic_slot_types = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<PropertyTypeMetadata>{}; std::vector<PropertyTypeMetadata> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(PropertyTypeMetadata::fromJson(el.toObject())); } return List<PropertyTypeMetadata>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cache_ttl")) {
            out.cache_ttl = Box<NodeMetadataCacheTtl>(fromJson_NodeMetadataCacheTtl(val));
        }
        else if (key == QStringLiteral("effect")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_NodeEffect(val.toString())) {
                    out.effect = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("retry_safe")) {
            if (val.isBool()) {
                out.retry_safe = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("append_static_inputs")) {
            if (val.isArray()) {
                out.append_static_inputs = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model_packs")) {
            if (val.isArray()) {
                out.model_packs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ModelPack>{}; std::vector<ModelPack> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ModelPack::fromJson(el.toObject())); } return List<ModelPack>(v.begin(), v.end()); }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("fal_unit_pricing")) {
            if (val.isNull()) {
                out.fal_unit_pricing = Nullable<Box<FalUnitPricing>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.fal_unit_pricing = Nullable<Box<FalUnitPricing>>{Box<FalUnitPricing>(FalUnitPricing::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("deprecated")) {
            if (val.isBool()) {
                out.deprecated = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("hidden")) {
            if (val.isBool()) {
                out.hidden = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("replaced_by")) {
            if (val.isString()) {
                out.replaced_by = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("platforms")) {
            if (val.isArray()) {
                out.platforms = [&]() { std::vector<NodePlatform> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(fromJsonString_NodePlatform(el.toString()).value_or(NodePlatform{})); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject NodeMetadata::toJson() const {
    QJsonObject obj = extras;
    if (audio_sink.has_value()) {
        obj.insert(QStringLiteral("audio_sink"), QJsonValue(toJsonString(*audio_sink)));
    }
    if (has(Field::Title)) {
        obj.insert(QStringLiteral("title"), QJsonValue(title));
    }
    if (has(Field::Description)) {
        obj.insert(QStringLiteral("description"), QJsonValue(description));
    }
    if (has(Field::Namespace)) {
        obj.insert(QStringLiteral("namespace"), QJsonValue(namespace_));
    }
    if (has(Field::NodeType)) {
        obj.insert(QStringLiteral("node_type"), QJsonValue(node_type));
    }
    if (layout.has_value()) {
        obj.insert(QStringLiteral("layout"), QJsonValue(*layout));
    }
    if (body.has_value()) {
        obj.insert(QStringLiteral("body"), QJsonValue(*body));
    }
    if (properties.has_value()) {
        obj.insert(QStringLiteral("properties"), [&]() { QJsonArray a; for (const auto& el : (*properties)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (outputs.has_value()) {
        obj.insert(QStringLiteral("outputs"), [&]() { QJsonArray a; for (const auto& el : (*outputs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (primary_output.has_value()) {
        obj.insert(QStringLiteral("primary_output"), QJsonValue(*primary_output));
    }
    if (auto_save_asset.has_value()) {
        obj.insert(QStringLiteral("auto_save_asset"), QJsonValue(*auto_save_asset));
    }
    if (recommended_models.has_value()) {
        obj.insert(QStringLiteral("recommended_models"), [&]() { QJsonArray a; for (const auto& el : (*recommended_models)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (inline_fields.has_value()) {
        obj.insert(QStringLiteral("inline_fields"), [&]() { QJsonArray a; for (const auto& el : (*inline_fields)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (input_fields.has_value()) {
        obj.insert(QStringLiteral("input_fields"), [&]() { QJsonArray a; for (const auto& el : (*input_fields)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (required_settings.has_value()) {
        obj.insert(QStringLiteral("required_settings"), [&]() { QJsonArray a; for (const auto& el : (*required_settings)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (supports_dynamic_inputs.has_value()) {
        obj.insert(QStringLiteral("supports_dynamic_inputs"), QJsonValue(*supports_dynamic_inputs));
    }
    if (is_streaming_output.has_value()) {
        obj.insert(QStringLiteral("is_streaming_output"), QJsonValue(*is_streaming_output));
    }
    if (input_mode.has_value()) {
        obj.insert(QStringLiteral("input_mode"), QJsonValue(toJsonString(*input_mode)));
    }
    if (output_correlation.has_value()) {
        obj.insert(QStringLiteral("output_correlation"), [&]() { QJsonObject o; for (const auto& [mk, mv] : (*output_correlation)) { o.insert(mk, QJsonValue((mv).toJson())); } return QJsonValue(o); }());
    }
    if (supports_dynamic_outputs.has_value()) {
        obj.insert(QStringLiteral("supports_dynamic_outputs"), QJsonValue(*supports_dynamic_outputs));
    }
    if (allowed_dynamic_slot_types.has_value()) {
        obj.insert(QStringLiteral("allowed_dynamic_slot_types"), [&]() { QJsonArray a; for (const auto& el : (*allowed_dynamic_slot_types)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (cache_ttl.has_value()) {
        obj.insert(QStringLiteral("cache_ttl"), toJson_NodeMetadataCacheTtl((cache_ttl->get())));
    }
    if (effect.has_value()) {
        obj.insert(QStringLiteral("effect"), QJsonValue(toJsonString(*effect)));
    }
    if (retry_safe.has_value()) {
        obj.insert(QStringLiteral("retry_safe"), QJsonValue(*retry_safe));
    }
    if (append_static_inputs.has_value()) {
        obj.insert(QStringLiteral("append_static_inputs"), [&]() { QJsonArray a; for (const auto& el : (*append_static_inputs)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (model_packs.has_value()) {
        obj.insert(QStringLiteral("model_packs"), [&]() { QJsonArray a; for (const auto& el : (*model_packs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (fal_unit_pricing.has_value()) {
        if (fal_unit_pricing->value.has_value()) {
            obj.insert(QStringLiteral("fal_unit_pricing"), QJsonValue(((fal_unit_pricing->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("fal_unit_pricing"), QJsonValue(QJsonValue::Null));
        }
    }
    if (deprecated.has_value()) {
        obj.insert(QStringLiteral("deprecated"), QJsonValue(*deprecated));
    }
    if (hidden.has_value()) {
        obj.insert(QStringLiteral("hidden"), QJsonValue(*hidden));
    }
    if (replaced_by.has_value()) {
        obj.insert(QStringLiteral("replaced_by"), QJsonValue(*replaced_by));
    }
    if (platforms.has_value()) {
        obj.insert(QStringLiteral("platforms"), [&]() { QJsonArray a; for (const auto& el : (*platforms)) { a.append(QJsonValue(toJsonString(el))); } return QJsonValue(a); }());
    }
    return obj;
}

ValidationIssue ValidationIssue::fromJson(const QJsonObject& obj) {
    ValidationIssue out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_type")) {
            if (val.isNull()) {
                out.node_type = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.node_type = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("property")) {
            if (val.isString()) {
                out.property = val.toString();
                out.setOmitted(Field::Property, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isString()) {
                out.message = val.toString();
                out.setOmitted(Field::Message, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ValidationIssue::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (node_type.has_value()) {
        if (node_type->value.has_value()) {
            obj.insert(QStringLiteral("node_type"), QJsonValue(*node_type->value));
        } else {
            obj.insert(QStringLiteral("node_type"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Property)) {
        obj.insert(QStringLiteral("property"), QJsonValue(property));
    }
    if (has(Field::Message)) {
        obj.insert(QStringLiteral("message"), QJsonValue(message));
    }
    return obj;
}

MissingPackDetailsPacksItem MissingPackDetailsPacksItem::fromJson(const QJsonObject& obj) {
    MissingPackDetailsPacksItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("npm")) {
            if (val.isString()) {
                out.npm = val.toString();
                out.setOmitted(Field::Npm, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("version")) {
            if (val.isString()) {
                out.version = val.toString();
                out.setOmitted(Field::Version, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("installBytes")) {
            if (val.isDouble()) {
                out.installBytes = val.toDouble();
                out.setOmitted(Field::InstallBytes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("requires")) {
            if (val.isArray()) {
                out.requires_ = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::Requires, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MissingPackDetailsPacksItem::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::Npm)) {
        obj.insert(QStringLiteral("npm"), QJsonValue(npm));
    }
    if (has(Field::Version)) {
        obj.insert(QStringLiteral("version"), QJsonValue(version));
    }
    if (has(Field::InstallBytes)) {
        obj.insert(QStringLiteral("installBytes"), QJsonValue(installBytes));
    }
    if (has(Field::Requires)) {
        obj.insert(QStringLiteral("requires"), [&]() { QJsonArray a; for (const auto& el : (requires_)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    return obj;
}

MissingPackInstallTrue MissingPackInstallTrue::fromJson(const QJsonObject& obj) {
    MissingPackInstallTrue out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("supported")) {
            if ((val.isBool() && val.toBool() == true)) {
                out.supported = val.toBool();
                out.setOmitted(Field::Supported, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reason")) {
            if (val.isNull()) {
                out.reason = nullptr;
                out.setOmitted(Field::Reason, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("command")) {
            if (val.isNull()) {
                out.command = std::nullopt;
                out.setOmitted(Field::Command, false);
            } else {
                if (val.isString()) {
                    out.command = val.toString();
                    out.setOmitted(Field::Command, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MissingPackInstallTrue::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Supported)) {
        obj.insert(QStringLiteral("supported"), QJsonValue(supported));
    }
    if (has(Field::Reason)) {
        obj.insert(QStringLiteral("reason"), QJsonValue(QJsonValue::Null));
    }
    if (has(Field::Command)) {
        if (command.has_value()) {
            obj.insert(QStringLiteral("command"), QJsonValue(*command));
        } else {
            obj.insert(QStringLiteral("command"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

MissingPackInstallFalse MissingPackInstallFalse::fromJson(const QJsonObject& obj) {
    MissingPackInstallFalse out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("supported")) {
            if ((val.isBool() && val.toBool() == false)) {
                out.supported = val.toBool();
                out.setOmitted(Field::Supported, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reason")) {
            if (val.isString()) {
                out.reason = val.toString();
                out.setOmitted(Field::Reason, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("command")) {
            if (val.isNull()) {
                out.command = nullptr;
                out.setOmitted(Field::Command, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MissingPackInstallFalse::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Supported)) {
        obj.insert(QStringLiteral("supported"), QJsonValue(supported));
    }
    if (has(Field::Reason)) {
        obj.insert(QStringLiteral("reason"), QJsonValue(reason));
    }
    if (has(Field::Command)) {
        obj.insert(QStringLiteral("command"), QJsonValue(QJsonValue::Null));
    }
    return obj;
}

MissingPackInstall fromJson_MissingPackInstall(const QJsonValue& val) {
    if (val.isObject()) {
        const QJsonObject obj = val.toObject();
        const QJsonValue disc = obj.value(QStringLiteral("supported"));
        if (disc.isBool() && disc.toBool() == true) {
            return MissingPackInstallTrue::fromJson(val.toObject());
        }
        if (disc.isBool() && disc.toBool() == false) {
            return MissingPackInstallFalse::fromJson(val.toObject());
        }
    }
    return val;
}

QJsonValue toJson_MissingPackInstall(const MissingPackInstall& val) {
    return std::visit([](const auto& item) -> QJsonValue {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, MissingPackInstallTrue>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, MissingPackInstallFalse>) {
            return QJsonValue((item).toJson());
        }
        else if constexpr (std::is_same_v<T, QJsonValue>) {
            return item;
        }
        return QJsonValue();
    }, val);
}

MissingPackDetails MissingPackDetails::fromJson(const QJsonObject& obj) {
    MissingPackDetails out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("error")) {
            if ((val.isString() && val.toString() == QStringLiteral("missing_pack"))) {
                out.error = val.toString();
                out.setOmitted(Field::Error, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("packs")) {
            if (val.isArray()) {
                out.packs = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<MissingPackDetailsPacksItem>{}; std::vector<MissingPackDetailsPacksItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(MissingPackDetailsPacksItem::fromJson(el.toObject())); } return List<MissingPackDetailsPacksItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Packs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("runtimeLibraries")) {
            if (val.isArray()) {
                out.runtimeLibraries = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::RuntimeLibraries, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("nodeTypes")) {
            if (val.isArray()) {
                out.nodeTypes = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
                out.setOmitted(Field::NodeTypes, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("install")) {
            out.install = fromJson_MissingPackInstall(val);
            out.setOmitted(Field::Install, false);
        }
        else if (key == QStringLiteral("restartRequired")) {
            if (val.isBool()) {
                out.restartRequired = val.toBool();
                out.setOmitted(Field::RestartRequired, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MissingPackDetails::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Error)) {
        obj.insert(QStringLiteral("error"), QJsonValue(error));
    }
    if (has(Field::Packs)) {
        obj.insert(QStringLiteral("packs"), [&]() { QJsonArray a; for (const auto& el : (packs)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::RuntimeLibraries)) {
        obj.insert(QStringLiteral("runtimeLibraries"), [&]() { QJsonArray a; for (const auto& el : (runtimeLibraries)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (has(Field::NodeTypes)) {
        obj.insert(QStringLiteral("nodeTypes"), [&]() { QJsonArray a; for (const auto& el : (nodeTypes)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (has(Field::Install)) {
        obj.insert(QStringLiteral("install"), toJson_MissingPackInstall(install));
    }
    if (has(Field::RestartRequired)) {
        obj.insert(QStringLiteral("restartRequired"), QJsonValue(restartRequired));
    }
    return obj;
}

JobUpdate JobUpdate::fromJson(const QJsonObject& obj) {
    JobUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("job_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                out.status = val.toString();
                out.setOmitted(Field::Status, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isNull()) {
                out.message = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.message = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("result")) {
            if (val.isNull()) {
                out.result = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.result = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("error")) {
            if (val.isNull()) {
                out.error = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.error = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("traceback")) {
            if (val.isNull()) {
                out.traceback = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.traceback = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("duration")) {
            if (val.isNull()) {
                out.duration = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.duration = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("queue_position")) {
            if (val.isNull()) {
                out.queue_position = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.queue_position = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("validation_issues")) {
            if (val.isNull()) {
                out.validation_issues = Nullable<List<ValidationIssue>>{std::nullopt};
            } else {
                if (val.isArray()) {
                    out.validation_issues = Nullable<List<ValidationIssue>>{[&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<ValidationIssue>{}; std::vector<ValidationIssue> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(ValidationIssue::fromJson(el.toObject())); } return List<ValidationIssue>(v.begin(), v.end()); }()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("error_code")) {
            if (val.isNull()) {
                out.error_code = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.error_code = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("missing_pack")) {
            if (val.isNull()) {
                out.missing_pack = Nullable<Box<MissingPackDetails>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.missing_pack = Nullable<Box<MissingPackDetails>>{Box<MissingPackDetails>(MissingPackDetails::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject JobUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(status));
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (message.has_value()) {
        if (message->value.has_value()) {
            obj.insert(QStringLiteral("message"), QJsonValue(*message->value));
        } else {
            obj.insert(QStringLiteral("message"), QJsonValue(QJsonValue::Null));
        }
    }
    if (result.has_value()) {
        if (result->value.has_value()) {
            obj.insert(QStringLiteral("result"), *result->value);
        } else {
            obj.insert(QStringLiteral("result"), QJsonValue(QJsonValue::Null));
        }
    }
    if (error.has_value()) {
        if (error->value.has_value()) {
            obj.insert(QStringLiteral("error"), QJsonValue(*error->value));
        } else {
            obj.insert(QStringLiteral("error"), QJsonValue(QJsonValue::Null));
        }
    }
    if (traceback.has_value()) {
        if (traceback->value.has_value()) {
            obj.insert(QStringLiteral("traceback"), QJsonValue(*traceback->value));
        } else {
            obj.insert(QStringLiteral("traceback"), QJsonValue(QJsonValue::Null));
        }
    }
    if (duration.has_value()) {
        if (duration->value.has_value()) {
            obj.insert(QStringLiteral("duration"), QJsonValue(*duration->value));
        } else {
            obj.insert(QStringLiteral("duration"), QJsonValue(QJsonValue::Null));
        }
    }
    if (queue_position.has_value()) {
        if (queue_position->value.has_value()) {
            obj.insert(QStringLiteral("queue_position"), QJsonValue(*queue_position->value));
        } else {
            obj.insert(QStringLiteral("queue_position"), QJsonValue(QJsonValue::Null));
        }
    }
    if (validation_issues.has_value()) {
        if (validation_issues->value.has_value()) {
            obj.insert(QStringLiteral("validation_issues"), [&]() { QJsonArray a; for (const auto& el : (*validation_issues->value)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
        } else {
            obj.insert(QStringLiteral("validation_issues"), QJsonValue(QJsonValue::Null));
        }
    }
    if (error_code.has_value()) {
        if (error_code->value.has_value()) {
            obj.insert(QStringLiteral("error_code"), QJsonValue(*error_code->value));
        } else {
            obj.insert(QStringLiteral("error_code"), QJsonValue(QJsonValue::Null));
        }
    }
    if (missing_pack.has_value()) {
        if (missing_pack->value.has_value()) {
            obj.insert(QStringLiteral("missing_pack"), QJsonValue(((missing_pack->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("missing_pack"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

MissingRuntimeDetails MissingRuntimeDetails::fromJson(const QJsonObject& obj) {
    MissingRuntimeDetails out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("runtimePackage")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MissingRuntimeDetailsRuntimePackage(val.toString())) {
                    out.runtimePackage = *parsed;
                    out.setOmitted(Field::RuntimePackage, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("missing")) {
            if (val.isString()) {
                out.missing = val.toString();
                out.setOmitted(Field::Missing, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("reason")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_MissingRuntimeDetailsReason(val.toString())) {
                    out.reason = *parsed;
                    out.setOmitted(Field::Reason, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("managed")) {
            if (val.isNull()) {
                out.managed = std::nullopt;
                out.setOmitted(Field::Managed, false);
            } else {
                if (val.isString()) {
                    out.managed = val.toString();
                    out.setOmitted(Field::Managed, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("bringYourOwn")) {
            if (val.isNull()) {
                out.bringYourOwn = std::nullopt;
                out.setOmitted(Field::BringYourOwn, false);
            } else {
                if (val.isString()) {
                    out.bringYourOwn = val.toString();
                    out.setOmitted(Field::BringYourOwn, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("restart")) {
            if (val.isNull()) {
                out.restart = std::nullopt;
                out.setOmitted(Field::Restart, false);
            } else {
                if (val.isString()) {
                    out.restart = val.toString();
                    out.setOmitted(Field::Restart, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject MissingRuntimeDetails::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::RuntimePackage)) {
        obj.insert(QStringLiteral("runtimePackage"), QJsonValue(toJsonString(runtimePackage)));
    }
    if (has(Field::Missing)) {
        obj.insert(QStringLiteral("missing"), QJsonValue(missing));
    }
    if (has(Field::Reason)) {
        obj.insert(QStringLiteral("reason"), QJsonValue(toJsonString(reason)));
    }
    if (has(Field::Managed)) {
        if (managed.has_value()) {
            obj.insert(QStringLiteral("managed"), QJsonValue(*managed));
        } else {
            obj.insert(QStringLiteral("managed"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::BringYourOwn)) {
        if (bringYourOwn.has_value()) {
            obj.insert(QStringLiteral("bringYourOwn"), QJsonValue(*bringYourOwn));
        } else {
            obj.insert(QStringLiteral("bringYourOwn"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Restart)) {
        if (restart.has_value()) {
            obj.insert(QStringLiteral("restart"), QJsonValue(*restart));
        } else {
            obj.insert(QStringLiteral("restart"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

NodeErrorDetail NodeErrorDetail::fromJson(const QJsonObject& obj) {
    NodeErrorDetail out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("code")) {
            if (val.isString()) {
                out.code = val.toString();
                out.setOmitted(Field::Code, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("runtime_package")) {
            if (val.isNull()) {
                out.runtime_package = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.runtime_package = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("missing_runtime")) {
            if (val.isNull()) {
                out.missing_runtime = Nullable<Box<MissingRuntimeDetails>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.missing_runtime = Nullable<Box<MissingRuntimeDetails>>{Box<MissingRuntimeDetails>(MissingRuntimeDetails::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("missing_pack")) {
            if (val.isNull()) {
                out.missing_pack = Nullable<Box<MissingPackDetails>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.missing_pack = Nullable<Box<MissingPackDetails>>{Box<MissingPackDetails>(MissingPackDetails::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isNull()) {
                out.provider = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.provider = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("secret_key")) {
            if (val.isNull()) {
                out.secret_key = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.secret_key = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject NodeErrorDetail::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Code)) {
        obj.insert(QStringLiteral("code"), QJsonValue(code));
    }
    if (runtime_package.has_value()) {
        if (runtime_package->value.has_value()) {
            obj.insert(QStringLiteral("runtime_package"), QJsonValue(*runtime_package->value));
        } else {
            obj.insert(QStringLiteral("runtime_package"), QJsonValue(QJsonValue::Null));
        }
    }
    if (missing_runtime.has_value()) {
        if (missing_runtime->value.has_value()) {
            obj.insert(QStringLiteral("missing_runtime"), QJsonValue(((missing_runtime->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("missing_runtime"), QJsonValue(QJsonValue::Null));
        }
    }
    if (missing_pack.has_value()) {
        if (missing_pack->value.has_value()) {
            obj.insert(QStringLiteral("missing_pack"), QJsonValue(((missing_pack->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("missing_pack"), QJsonValue(QJsonValue::Null));
        }
    }
    if (provider.has_value()) {
        if (provider->value.has_value()) {
            obj.insert(QStringLiteral("provider"), QJsonValue(*provider->value));
        } else {
            obj.insert(QStringLiteral("provider"), QJsonValue(QJsonValue::Null));
        }
    }
    if (secret_key.has_value()) {
        if (secret_key->value.has_value()) {
            obj.insert(QStringLiteral("secret_key"), QJsonValue(*secret_key->value));
        } else {
            obj.insert(QStringLiteral("secret_key"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

ProviderCost ProviderCost::fromJson(const QJsonObject& obj) {
    ProviderCost out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("unit")) {
            if (val.isString()) {
                out.unit = val.toString();
                out.setOmitted(Field::Unit, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isNull()) {
                out.model = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.model = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("billing_unit")) {
            if (val.isNull()) {
                out.billing_unit = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.billing_unit = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("quantity")) {
            if (val.isNull()) {
                out.quantity = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.quantity = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("unit_price")) {
            if (val.isNull()) {
                out.unit_price = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.unit_price = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("currency")) {
            if (val.isNull()) {
                out.currency = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.currency = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("input_tokens")) {
            if (val.isNull()) {
                out.input_tokens = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.input_tokens = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("output_tokens")) {
            if (val.isNull()) {
                out.output_tokens = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.output_tokens = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("cached_tokens")) {
            if (val.isNull()) {
                out.cached_tokens = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.cached_tokens = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("provider_request_id")) {
            if (val.isNull()) {
                out.provider_request_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.provider_request_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProviderCost::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (has(Field::Unit)) {
        obj.insert(QStringLiteral("unit"), QJsonValue(unit));
    }
    if (model.has_value()) {
        if (model->value.has_value()) {
            obj.insert(QStringLiteral("model"), QJsonValue(*model->value));
        } else {
            obj.insert(QStringLiteral("model"), QJsonValue(QJsonValue::Null));
        }
    }
    if (billing_unit.has_value()) {
        if (billing_unit->value.has_value()) {
            obj.insert(QStringLiteral("billing_unit"), QJsonValue(*billing_unit->value));
        } else {
            obj.insert(QStringLiteral("billing_unit"), QJsonValue(QJsonValue::Null));
        }
    }
    if (quantity.has_value()) {
        if (quantity->value.has_value()) {
            obj.insert(QStringLiteral("quantity"), QJsonValue(*quantity->value));
        } else {
            obj.insert(QStringLiteral("quantity"), QJsonValue(QJsonValue::Null));
        }
    }
    if (unit_price.has_value()) {
        if (unit_price->value.has_value()) {
            obj.insert(QStringLiteral("unit_price"), QJsonValue(*unit_price->value));
        } else {
            obj.insert(QStringLiteral("unit_price"), QJsonValue(QJsonValue::Null));
        }
    }
    if (currency.has_value()) {
        if (currency->value.has_value()) {
            obj.insert(QStringLiteral("currency"), QJsonValue(*currency->value));
        } else {
            obj.insert(QStringLiteral("currency"), QJsonValue(QJsonValue::Null));
        }
    }
    if (input_tokens.has_value()) {
        if (input_tokens->value.has_value()) {
            obj.insert(QStringLiteral("input_tokens"), QJsonValue(*input_tokens->value));
        } else {
            obj.insert(QStringLiteral("input_tokens"), QJsonValue(QJsonValue::Null));
        }
    }
    if (output_tokens.has_value()) {
        if (output_tokens->value.has_value()) {
            obj.insert(QStringLiteral("output_tokens"), QJsonValue(*output_tokens->value));
        } else {
            obj.insert(QStringLiteral("output_tokens"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cached_tokens.has_value()) {
        if (cached_tokens->value.has_value()) {
            obj.insert(QStringLiteral("cached_tokens"), QJsonValue(*cached_tokens->value));
        } else {
            obj.insert(QStringLiteral("cached_tokens"), QJsonValue(QJsonValue::Null));
        }
    }
    if (provider_request_id.has_value()) {
        if (provider_request_id->value.has_value()) {
            obj.insert(QStringLiteral("provider_request_id"), QJsonValue(*provider_request_id->value));
        } else {
            obj.insert(QStringLiteral("provider_request_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

NodeUpdate NodeUpdate::fromJson(const QJsonObject& obj) {
    NodeUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("node_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_name")) {
            if (val.isString()) {
                out.node_name = val.toString();
                out.setOmitted(Field::NodeName, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_type")) {
            if (val.isString()) {
                out.node_type = val.toString();
                out.setOmitted(Field::NodeType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                out.status = val.toString();
                out.setOmitted(Field::Status, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("error")) {
            if (val.isNull()) {
                out.error = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.error = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("error_detail")) {
            if (val.isNull()) {
                out.error_detail = Nullable<Box<NodeErrorDetail>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.error_detail = Nullable<Box<NodeErrorDetail>>{Box<NodeErrorDetail>(NodeErrorDetail::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("result")) {
            if (val.isNull()) {
                out.result = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.result = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("properties")) {
            if (val.isNull()) {
                out.properties = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.properties = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("provider_cost")) {
            if (val.isNull()) {
                out.provider_cost = Nullable<Box<ProviderCost>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.provider_cost = Nullable<Box<ProviderCost>>{Box<ProviderCost>(ProviderCost::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject NodeUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::NodeName)) {
        obj.insert(QStringLiteral("node_name"), QJsonValue(node_name));
    }
    if (has(Field::NodeType)) {
        obj.insert(QStringLiteral("node_type"), QJsonValue(node_type));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(status));
    }
    if (error.has_value()) {
        if (error->value.has_value()) {
            obj.insert(QStringLiteral("error"), QJsonValue(*error->value));
        } else {
            obj.insert(QStringLiteral("error"), QJsonValue(QJsonValue::Null));
        }
    }
    if (error_detail.has_value()) {
        if (error_detail->value.has_value()) {
            obj.insert(QStringLiteral("error_detail"), QJsonValue(((error_detail->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("error_detail"), QJsonValue(QJsonValue::Null));
        }
    }
    if (result.has_value()) {
        if (result->value.has_value()) {
            obj.insert(QStringLiteral("result"), *result->value);
        } else {
            obj.insert(QStringLiteral("result"), QJsonValue(QJsonValue::Null));
        }
    }
    if (properties.has_value()) {
        if (properties->value.has_value()) {
            obj.insert(QStringLiteral("properties"), *properties->value);
        } else {
            obj.insert(QStringLiteral("properties"), QJsonValue(QJsonValue::Null));
        }
    }
    if (provider_cost.has_value()) {
        if (provider_cost->value.has_value()) {
            obj.insert(QStringLiteral("provider_cost"), QJsonValue(((provider_cost->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("provider_cost"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

EdgeUpdate EdgeUpdate::fromJson(const QJsonObject& obj) {
    EdgeUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("edge_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("edge_id")) {
            if (val.isString()) {
                out.edge_id = val.toString();
                out.setOmitted(Field::EdgeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                out.status = val.toString();
                out.setOmitted(Field::Status, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("counter")) {
            if (val.isNull()) {
                out.counter = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.counter = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject EdgeUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::EdgeId)) {
        obj.insert(QStringLiteral("edge_id"), QJsonValue(edge_id));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(status));
    }
    if (counter.has_value()) {
        if (counter->value.has_value()) {
            obj.insert(QStringLiteral("counter"), QJsonValue(*counter->value));
        } else {
            obj.insert(QStringLiteral("counter"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

NodeProgress NodeProgress::fromJson(const QJsonObject& obj) {
    NodeProgress out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("node_progress"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("progress")) {
            if (val.isDouble()) {
                out.progress = val.toDouble();
                out.setOmitted(Field::Progress, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("total")) {
            if (val.isDouble()) {
                out.total = val.toDouble();
                out.setOmitted(Field::Total, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("chunk")) {
            if (val.isString()) {
                out.chunk = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject NodeProgress::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::Progress)) {
        obj.insert(QStringLiteral("progress"), QJsonValue(progress));
    }
    if (has(Field::Total)) {
        obj.insert(QStringLiteral("total"), QJsonValue(total));
    }
    if (chunk.has_value()) {
        obj.insert(QStringLiteral("chunk"), QJsonValue(*chunk));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

OutputUpdate OutputUpdate::fromJson(const QJsonObject& obj) {
    OutputUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("output_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_name")) {
            if (val.isString()) {
                out.node_name = val.toString();
                out.setOmitted(Field::NodeName, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("output_name")) {
            if (val.isString()) {
                out.output_name = val.toString();
                out.setOmitted(Field::OutputName, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            out.value = val;
            out.setOmitted(Field::Value, false);
        }
        else if (key == QStringLiteral("output_type")) {
            if (val.isString()) {
                out.output_type = val.toString();
                out.setOmitted(Field::OutputType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("metadata")) {
            out.metadata = val;
            out.setOmitted(Field::Metadata, false);
        }
        else if (key == QStringLiteral("disposition")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_OutputUpdateDisposition(val.toString())) {
                    out.disposition = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("done")) {
            if (val.isBool()) {
                out.done = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject OutputUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::NodeName)) {
        obj.insert(QStringLiteral("node_name"), QJsonValue(node_name));
    }
    if (has(Field::OutputName)) {
        obj.insert(QStringLiteral("output_name"), QJsonValue(output_name));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), value);
    }
    if (has(Field::OutputType)) {
        obj.insert(QStringLiteral("output_type"), QJsonValue(output_type));
    }
    if (has(Field::Metadata)) {
        obj.insert(QStringLiteral("metadata"), metadata);
    }
    if (disposition.has_value()) {
        obj.insert(QStringLiteral("disposition"), QJsonValue(toJsonString(*disposition)));
    }
    if (done.has_value()) {
        obj.insert(QStringLiteral("done"), QJsonValue(*done));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

SaveUpdate SaveUpdate::fromJson(const QJsonObject& obj) {
    SaveUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("save_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("value")) {
            out.value = val;
            out.setOmitted(Field::Value, false);
        }
        else if (key == QStringLiteral("output_type")) {
            if (val.isString()) {
                out.output_type = val.toString();
                out.setOmitted(Field::OutputType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("metadata")) {
            out.metadata = val;
            out.setOmitted(Field::Metadata, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject SaveUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Value)) {
        obj.insert(QStringLiteral("value"), value);
    }
    if (has(Field::OutputType)) {
        obj.insert(QStringLiteral("output_type"), QJsonValue(output_type));
    }
    if (has(Field::Metadata)) {
        obj.insert(QStringLiteral("metadata"), metadata);
    }
    return obj;
}

GenerationComplete GenerationComplete::fromJson(const QJsonObject& obj) {
    GenerationComplete out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("generation_complete"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_name")) {
            if (val.isString()) {
                out.node_name = val.toString();
                out.setOmitted(Field::NodeName, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_type")) {
            if (val.isString()) {
                out.node_type = val.toString();
                out.setOmitted(Field::NodeType, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("index")) {
            if (val.isDouble()) {
                out.index = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("outputs")) {
            out.outputs = val;
            out.setOmitted(Field::Outputs, false);
        }
        else if (key == QStringLiteral("properties")) {
            if (val.isNull()) {
                out.properties = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.properties = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GenerationComplete::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::NodeName)) {
        obj.insert(QStringLiteral("node_name"), QJsonValue(node_name));
    }
    if (has(Field::NodeType)) {
        obj.insert(QStringLiteral("node_type"), QJsonValue(node_type));
    }
    if (index.has_value()) {
        obj.insert(QStringLiteral("index"), QJsonValue(*index));
    }
    if (has(Field::Outputs)) {
        obj.insert(QStringLiteral("outputs"), outputs);
    }
    if (properties.has_value()) {
        if (properties->value.has_value()) {
            obj.insert(QStringLiteral("properties"), *properties->value);
        } else {
            obj.insert(QStringLiteral("properties"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

LogUpdate LogUpdate::fromJson(const QJsonObject& obj) {
    LogUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("log_update"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_name")) {
            if (val.isString()) {
                out.node_name = val.toString();
                out.setOmitted(Field::NodeName, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("content")) {
            if (val.isString()) {
                out.content = val.toString();
                out.setOmitted(Field::Content, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("severity")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_Severity(val.toString())) {
                    out.severity = *parsed;
                    out.setOmitted(Field::Severity, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject LogUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::NodeName)) {
        obj.insert(QStringLiteral("node_name"), QJsonValue(node_name));
    }
    if (has(Field::Content)) {
        obj.insert(QStringLiteral("content"), QJsonValue(content));
    }
    if (has(Field::Severity)) {
        obj.insert(QStringLiteral("severity"), QJsonValue(toJsonString(severity)));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

Notification Notification::fromJson(const QJsonObject& obj) {
    Notification out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("notification"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("content")) {
            if (val.isString()) {
                out.content = val.toString();
                out.setOmitted(Field::Content, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("severity")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_Severity(val.toString())) {
                    out.severity = *parsed;
                    out.setOmitted(Field::Severity, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject Notification::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (has(Field::Content)) {
        obj.insert(QStringLiteral("content"), QJsonValue(content));
    }
    if (has(Field::Severity)) {
        obj.insert(QStringLiteral("severity"), QJsonValue(toJsonString(severity)));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

ErrorMessage ErrorMessage::fromJson(const QJsonObject& obj) {
    ErrorMessage out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("error"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isString()) {
                out.message = val.toString();
                out.setOmitted(Field::Message, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("thread_id")) {
            if (val.isNull()) {
                out.thread_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.thread_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ErrorMessage::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Message)) {
        obj.insert(QStringLiteral("message"), QJsonValue(message));
    }
    if (thread_id.has_value()) {
        if (thread_id->value.has_value()) {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(*thread_id->value));
        } else {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

WireChunkContentMetadata WireChunkContentMetadata::fromJson(const QJsonObject& obj) {
    WireChunkContentMetadata out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("sample_rate")) {
            if (val.isDouble()) {
                out.sample_rate = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("channels")) {
            if (val.isDouble()) {
                out.channels = val.toDouble();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("encoding")) {
            if (val.isString()) {
                out.encoding = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WireChunkContentMetadata::toJson() const {
    QJsonObject obj = extras;
    if (sample_rate.has_value()) {
        obj.insert(QStringLiteral("sample_rate"), QJsonValue(*sample_rate));
    }
    if (channels.has_value()) {
        obj.insert(QStringLiteral("channels"), QJsonValue(*channels));
    }
    if (encoding.has_value()) {
        obj.insert(QStringLiteral("encoding"), QJsonValue(*encoding));
    }
    return obj;
}

WireChunk WireChunk::fromJson(const QJsonObject& obj) {
    WireChunk out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("chunk"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isNull()) {
                out.node_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.node_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("thread_id")) {
            if (val.isNull()) {
                out.thread_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.thread_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("content_type")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_ContentType(val.toString())) {
                    out.content_type = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("content")) {
            if (val.isString()) {
                out.content = val.toString();
                out.setOmitted(Field::Content, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("content_metadata")) {
            if (val.isObject()) {
                out.content_metadata = Box<WireChunkContentMetadata>(WireChunkContentMetadata::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("done")) {
            if (val.isBool()) {
                out.done = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("thinking")) {
            if (val.isBool()) {
                out.thinking = val.toBool();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parent_tool_call_id")) {
            if (val.isNull()) {
                out.parent_tool_call_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.parent_tool_call_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("subtask_depth")) {
            if (val.isNull()) {
                out.subtask_depth = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.subtask_depth = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject WireChunk::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (node_id.has_value()) {
        if (node_id->value.has_value()) {
            obj.insert(QStringLiteral("node_id"), QJsonValue(*node_id->value));
        } else {
            obj.insert(QStringLiteral("node_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (thread_id.has_value()) {
        if (thread_id->value.has_value()) {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(*thread_id->value));
        } else {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (content_type.has_value()) {
        obj.insert(QStringLiteral("content_type"), QJsonValue(toJsonString(*content_type)));
    }
    if (has(Field::Content)) {
        obj.insert(QStringLiteral("content"), QJsonValue(content));
    }
    if (content_metadata.has_value()) {
        obj.insert(QStringLiteral("content_metadata"), QJsonValue(((content_metadata->get())).toJson()));
    }
    if (done.has_value()) {
        obj.insert(QStringLiteral("done"), QJsonValue(*done));
    }
    if (thinking.has_value()) {
        obj.insert(QStringLiteral("thinking"), QJsonValue(*thinking));
    }
    if (parent_tool_call_id.has_value()) {
        if (parent_tool_call_id->value.has_value()) {
            obj.insert(QStringLiteral("parent_tool_call_id"), QJsonValue(*parent_tool_call_id->value));
        } else {
            obj.insert(QStringLiteral("parent_tool_call_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (subtask_depth.has_value()) {
        if (subtask_depth->value.has_value()) {
            obj.insert(QStringLiteral("subtask_depth"), QJsonValue(*subtask_depth->value));
        } else {
            obj.insert(QStringLiteral("subtask_depth"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

GenerationOrigin GenerationOrigin::fromJson(const QJsonObject& obj) {
    GenerationOrigin out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("surface")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationSurface(val.toString())) {
                    out.surface = *parsed;
                    out.setOmitted(Field::Surface, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("thread_id")) {
            if (val.isNull()) {
                out.thread_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.thread_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("tool_call_id")) {
            if (val.isNull()) {
                out.tool_call_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.tool_call_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isNull()) {
                out.node_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.node_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("request_id")) {
            if (val.isNull()) {
                out.request_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.request_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GenerationOrigin::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Surface)) {
        obj.insert(QStringLiteral("surface"), QJsonValue(toJsonString(surface)));
    }
    if (thread_id.has_value()) {
        if (thread_id->value.has_value()) {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(*thread_id->value));
        } else {
            obj.insert(QStringLiteral("thread_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (tool_call_id.has_value()) {
        if (tool_call_id->value.has_value()) {
            obj.insert(QStringLiteral("tool_call_id"), QJsonValue(*tool_call_id->value));
        } else {
            obj.insert(QStringLiteral("tool_call_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (node_id.has_value()) {
        if (node_id->value.has_value()) {
            obj.insert(QStringLiteral("node_id"), QJsonValue(*node_id->value));
        } else {
            obj.insert(QStringLiteral("node_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (request_id.has_value()) {
        if (request_id->value.has_value()) {
            obj.insert(QStringLiteral("request_id"), QJsonValue(*request_id->value));
        } else {
            obj.insert(QStringLiteral("request_id"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

GenerationReceiptCost GenerationReceiptCost::fromJson(const QJsonObject& obj) {
    GenerationReceiptCost out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("amount")) {
            if (val.isDouble()) {
                out.amount = val.toDouble();
                out.setOmitted(Field::Amount, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("currency")) {
            if (val.isNull()) {
                out.currency = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.currency = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("billing_unit")) {
            if (val.isNull()) {
                out.billing_unit = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.billing_unit = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("quantity")) {
            if (val.isNull()) {
                out.quantity = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.quantity = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("unit_price")) {
            if (val.isNull()) {
                out.unit_price = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.unit_price = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GenerationReceiptCost::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Amount)) {
        obj.insert(QStringLiteral("amount"), QJsonValue(amount));
    }
    if (currency.has_value()) {
        if (currency->value.has_value()) {
            obj.insert(QStringLiteral("currency"), QJsonValue(*currency->value));
        } else {
            obj.insert(QStringLiteral("currency"), QJsonValue(QJsonValue::Null));
        }
    }
    if (billing_unit.has_value()) {
        if (billing_unit->value.has_value()) {
            obj.insert(QStringLiteral("billing_unit"), QJsonValue(*billing_unit->value));
        } else {
            obj.insert(QStringLiteral("billing_unit"), QJsonValue(QJsonValue::Null));
        }
    }
    if (quantity.has_value()) {
        if (quantity->value.has_value()) {
            obj.insert(QStringLiteral("quantity"), QJsonValue(*quantity->value));
        } else {
            obj.insert(QStringLiteral("quantity"), QJsonValue(QJsonValue::Null));
        }
    }
    if (unit_price.has_value()) {
        if (unit_price->value.has_value()) {
            obj.insert(QStringLiteral("unit_price"), QJsonValue(*unit_price->value));
        } else {
            obj.insert(QStringLiteral("unit_price"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

GenerationReceipt GenerationReceipt::fromJson(const QJsonObject& obj) {
    GenerationReceipt out;
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("provider_request_id")) {
            if (val.isNull()) {
                out.provider_request_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.provider_request_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("cost")) {
            if (val.isNull()) {
                out.cost = Nullable<Box<GenerationReceiptCost>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.cost = Nullable<Box<GenerationReceiptCost>>{Box<GenerationReceiptCost>(GenerationReceiptCost::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject GenerationReceipt::toJson() const {
    QJsonObject obj = extras;
    if (provider_request_id.has_value()) {
        if (provider_request_id->value.has_value()) {
            obj.insert(QStringLiteral("provider_request_id"), QJsonValue(*provider_request_id->value));
        } else {
            obj.insert(QStringLiteral("provider_request_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cost.has_value()) {
        if (cost->value.has_value()) {
            obj.insert(QStringLiteral("cost"), QJsonValue(((cost->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("cost"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

Prediction Prediction::fromJson(const QJsonObject& obj) {
    Prediction out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("prediction"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("user_id")) {
            if (val.isString()) {
                out.user_id = val.toString();
                out.setOmitted(Field::UserId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("node_id")) {
            if (val.isString()) {
                out.node_id = val.toString();
                out.setOmitted(Field::NodeId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isNull()) {
                out.provider = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.provider = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isNull()) {
                out.model = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.model = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("capability")) {
            if (val.isNull()) {
                out.capability = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.capability = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("version")) {
            if (val.isNull()) {
                out.version = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.version = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("node_type")) {
            if (val.isNull()) {
                out.node_type = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.node_type = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("submission_status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationSubmissionStatus(val.toString())) {
                    out.submission_status = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider_status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationProviderStatus(val.toString())) {
                    out.provider_status = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("output_status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationOutputStatus(val.toString())) {
                    out.output_status = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attachment_status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_GenerationAttachmentStatus(val.toString())) {
                    out.attachment_status = *parsed;
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("params")) {
            out.params = val;
        }
        else if (key == QStringLiteral("data")) {
            if (val.isNull()) {
                out.data = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.data = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("cost")) {
            if (val.isNull()) {
                out.cost = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.cost = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("logs")) {
            if (val.isNull()) {
                out.logs = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.logs = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("error")) {
            if (val.isNull()) {
                out.error = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.error = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("duration")) {
            if (val.isNull()) {
                out.duration = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.duration = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("created_at")) {
            if (val.isNull()) {
                out.created_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.created_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("started_at")) {
            if (val.isNull()) {
                out.started_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.started_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("completed_at")) {
            if (val.isNull()) {
                out.completed_at = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.completed_at = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("origin")) {
            if (val.isObject()) {
                out.origin = Box<GenerationOrigin>(GenerationOrigin::fromJson(val.toObject()));
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("asset_ids")) {
            if (val.isArray()) {
                out.asset_ids = [&]() { std::vector<QString> v; const QJsonArray a = val.toArray(); v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(el.toString()); } return v; }();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("receipt")) {
            if (val.isNull()) {
                out.receipt = Nullable<Box<GenerationReceipt>>{std::nullopt};
            } else {
                if (val.isObject()) {
                    out.receipt = Nullable<Box<GenerationReceipt>>{Box<GenerationReceipt>(GenerationReceipt::fromJson(val.toObject()))};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject Prediction::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::UserId)) {
        obj.insert(QStringLiteral("user_id"), QJsonValue(user_id));
    }
    if (has(Field::NodeId)) {
        obj.insert(QStringLiteral("node_id"), QJsonValue(node_id));
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (provider.has_value()) {
        if (provider->value.has_value()) {
            obj.insert(QStringLiteral("provider"), QJsonValue(*provider->value));
        } else {
            obj.insert(QStringLiteral("provider"), QJsonValue(QJsonValue::Null));
        }
    }
    if (model.has_value()) {
        if (model->value.has_value()) {
            obj.insert(QStringLiteral("model"), QJsonValue(*model->value));
        } else {
            obj.insert(QStringLiteral("model"), QJsonValue(QJsonValue::Null));
        }
    }
    if (capability.has_value()) {
        if (capability->value.has_value()) {
            obj.insert(QStringLiteral("capability"), QJsonValue(*capability->value));
        } else {
            obj.insert(QStringLiteral("capability"), QJsonValue(QJsonValue::Null));
        }
    }
    if (version.has_value()) {
        if (version->value.has_value()) {
            obj.insert(QStringLiteral("version"), QJsonValue(*version->value));
        } else {
            obj.insert(QStringLiteral("version"), QJsonValue(QJsonValue::Null));
        }
    }
    if (node_type.has_value()) {
        if (node_type->value.has_value()) {
            obj.insert(QStringLiteral("node_type"), QJsonValue(*node_type->value));
        } else {
            obj.insert(QStringLiteral("node_type"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (submission_status.has_value()) {
        obj.insert(QStringLiteral("submission_status"), QJsonValue(toJsonString(*submission_status)));
    }
    if (provider_status.has_value()) {
        obj.insert(QStringLiteral("provider_status"), QJsonValue(toJsonString(*provider_status)));
    }
    if (output_status.has_value()) {
        obj.insert(QStringLiteral("output_status"), QJsonValue(toJsonString(*output_status)));
    }
    if (attachment_status.has_value()) {
        obj.insert(QStringLiteral("attachment_status"), QJsonValue(toJsonString(*attachment_status)));
    }
    if (params.has_value()) {
        obj.insert(QStringLiteral("params"), *params);
    }
    if (data.has_value()) {
        if (data->value.has_value()) {
            obj.insert(QStringLiteral("data"), *data->value);
        } else {
            obj.insert(QStringLiteral("data"), QJsonValue(QJsonValue::Null));
        }
    }
    if (cost.has_value()) {
        if (cost->value.has_value()) {
            obj.insert(QStringLiteral("cost"), QJsonValue(*cost->value));
        } else {
            obj.insert(QStringLiteral("cost"), QJsonValue(QJsonValue::Null));
        }
    }
    if (logs.has_value()) {
        if (logs->value.has_value()) {
            obj.insert(QStringLiteral("logs"), QJsonValue(*logs->value));
        } else {
            obj.insert(QStringLiteral("logs"), QJsonValue(QJsonValue::Null));
        }
    }
    if (error.has_value()) {
        if (error->value.has_value()) {
            obj.insert(QStringLiteral("error"), QJsonValue(*error->value));
        } else {
            obj.insert(QStringLiteral("error"), QJsonValue(QJsonValue::Null));
        }
    }
    if (duration.has_value()) {
        if (duration->value.has_value()) {
            obj.insert(QStringLiteral("duration"), QJsonValue(*duration->value));
        } else {
            obj.insert(QStringLiteral("duration"), QJsonValue(QJsonValue::Null));
        }
    }
    if (created_at.has_value()) {
        if (created_at->value.has_value()) {
            obj.insert(QStringLiteral("created_at"), QJsonValue(*created_at->value));
        } else {
            obj.insert(QStringLiteral("created_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (started_at.has_value()) {
        if (started_at->value.has_value()) {
            obj.insert(QStringLiteral("started_at"), QJsonValue(*started_at->value));
        } else {
            obj.insert(QStringLiteral("started_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (completed_at.has_value()) {
        if (completed_at->value.has_value()) {
            obj.insert(QStringLiteral("completed_at"), QJsonValue(*completed_at->value));
        } else {
            obj.insert(QStringLiteral("completed_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (origin.has_value()) {
        obj.insert(QStringLiteral("origin"), QJsonValue(((origin->get())).toJson()));
    }
    if (asset_ids.has_value()) {
        obj.insert(QStringLiteral("asset_ids"), [&]() { QJsonArray a; for (const auto& el : (*asset_ids)) { a.append(QJsonValue(el)); } return QJsonValue(a); }());
    }
    if (receipt.has_value()) {
        if (receipt->value.has_value()) {
            obj.insert(QStringLiteral("receipt"), QJsonValue(((receipt->value->get())).toJson()));
        } else {
            obj.insert(QStringLiteral("receipt"), QJsonValue(QJsonValue::Null));
        }
    }
    return obj;
}

ProviderCallFailed ProviderCallFailed::fromJson(const QJsonObject& obj) {
    ProviderCallFailed out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("type")) {
            if ((val.isString() && val.toString() == QStringLiteral("provider_call_failed"))) {
                out.type = val.toString();
                out.setOmitted(Field::Type, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("provider")) {
            if (val.isString()) {
                out.provider = val.toString();
                out.setOmitted(Field::Provider, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("model")) {
            if (val.isNull()) {
                out.model = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.model = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("operation")) {
            if (val.isString()) {
                out.operation = val.toString();
                out.setOmitted(Field::Operation, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                out.kind = val.toString();
                out.setOmitted(Field::Kind, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isNull()) {
                out.status = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.status = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isString()) {
                out.message = val.toString();
                out.setOmitted(Field::Message, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("error_name")) {
            if (val.isNull()) {
                out.error_name = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.error_name = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("request_id")) {
            if (val.isNull()) {
                out.request_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.request_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("duration_ms")) {
            if (val.isNull()) {
                out.duration_ms = Nullable<double>{std::nullopt};
            } else {
                if (val.isDouble()) {
                    out.duration_ms = Nullable<double>{val.toDouble()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("request_source")) {
            if (val.isNull()) {
                out.request_source = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.request_source = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("request")) {
            if (val.isNull()) {
                out.request = Nullable<QJsonValue>{std::nullopt};
            } else {
                out.request = Nullable<QJsonValue>{val};
            }
        }
        else if (key == QStringLiteral("workflow_id")) {
            if (val.isNull()) {
                out.workflow_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.workflow_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("job_id")) {
            if (val.isNull()) {
                out.job_id = Nullable<QString>{std::nullopt};
            } else {
                if (val.isString()) {
                    out.job_id = Nullable<QString>{val.toString()};
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("timestamp")) {
            if (val.isString()) {
                out.timestamp = val.toString();
                out.setOmitted(Field::Timestamp, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject ProviderCallFailed::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Type)) {
        obj.insert(QStringLiteral("type"), QJsonValue(type));
    }
    if (has(Field::Provider)) {
        obj.insert(QStringLiteral("provider"), QJsonValue(provider));
    }
    if (model.has_value()) {
        if (model->value.has_value()) {
            obj.insert(QStringLiteral("model"), QJsonValue(*model->value));
        } else {
            obj.insert(QStringLiteral("model"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Operation)) {
        obj.insert(QStringLiteral("operation"), QJsonValue(operation));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(kind));
    }
    if (status.has_value()) {
        if (status->value.has_value()) {
            obj.insert(QStringLiteral("status"), QJsonValue(*status->value));
        } else {
            obj.insert(QStringLiteral("status"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Message)) {
        obj.insert(QStringLiteral("message"), QJsonValue(message));
    }
    if (error_name.has_value()) {
        if (error_name->value.has_value()) {
            obj.insert(QStringLiteral("error_name"), QJsonValue(*error_name->value));
        } else {
            obj.insert(QStringLiteral("error_name"), QJsonValue(QJsonValue::Null));
        }
    }
    if (request_id.has_value()) {
        if (request_id->value.has_value()) {
            obj.insert(QStringLiteral("request_id"), QJsonValue(*request_id->value));
        } else {
            obj.insert(QStringLiteral("request_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (duration_ms.has_value()) {
        if (duration_ms->value.has_value()) {
            obj.insert(QStringLiteral("duration_ms"), QJsonValue(*duration_ms->value));
        } else {
            obj.insert(QStringLiteral("duration_ms"), QJsonValue(QJsonValue::Null));
        }
    }
    if (request_source.has_value()) {
        if (request_source->value.has_value()) {
            obj.insert(QStringLiteral("request_source"), QJsonValue(*request_source->value));
        } else {
            obj.insert(QStringLiteral("request_source"), QJsonValue(QJsonValue::Null));
        }
    }
    if (request.has_value()) {
        if (request->value.has_value()) {
            obj.insert(QStringLiteral("request"), *request->value);
        } else {
            obj.insert(QStringLiteral("request"), QJsonValue(QJsonValue::Null));
        }
    }
    if (workflow_id.has_value()) {
        if (workflow_id->value.has_value()) {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(*workflow_id->value));
        } else {
            obj.insert(QStringLiteral("workflow_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (job_id.has_value()) {
        if (job_id->value.has_value()) {
            obj.insert(QStringLiteral("job_id"), QJsonValue(*job_id->value));
        } else {
            obj.insert(QStringLiteral("job_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Timestamp)) {
        obj.insert(QStringLiteral("timestamp"), QJsonValue(timestamp));
    }
    return obj;
}

TraceRecordStatus TraceRecordStatus::fromJson(const QJsonObject& obj) {
    TraceRecordStatus out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("code")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TraceRecordStatusCode(val.toString())) {
                    out.code = *parsed;
                    out.setOmitted(Field::Code, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("message")) {
            if (val.isString()) {
                out.message = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TraceRecordStatus::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Code)) {
        obj.insert(QStringLiteral("code"), QJsonValue(toJsonString(code)));
    }
    if (message.has_value()) {
        obj.insert(QStringLiteral("message"), QJsonValue(*message));
    }
    return obj;
}

TraceRecordEventsItem TraceRecordEventsItem::fromJson(const QJsonObject& obj) {
    TraceRecordEventsItem out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("time_ms")) {
            if (val.isDouble()) {
                out.time_ms = val.toDouble();
                out.setOmitted(Field::TimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attributes")) {
            out.attributes = val;
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TraceRecordEventsItem::toJson() const {
    QJsonObject obj = extras;
    if (id.has_value()) {
        obj.insert(QStringLiteral("id"), QJsonValue(*id));
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::TimeMs)) {
        obj.insert(QStringLiteral("time_ms"), QJsonValue(time_ms));
    }
    if (attributes.has_value()) {
        obj.insert(QStringLiteral("attributes"), *attributes);
    }
    return obj;
}

TraceRecord TraceRecord::fromJson(const QJsonObject& obj) {
    TraceRecord out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("trace_id")) {
            if (val.isString()) {
                out.trace_id = val.toString();
                out.setOmitted(Field::TraceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("span_id")) {
            if (val.isString()) {
                out.span_id = val.toString();
                out.setOmitted(Field::SpanId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parent_span_id")) {
            if (val.isNull()) {
                out.parent_span_id = std::nullopt;
                out.setOmitted(Field::ParentSpanId, false);
            } else {
                if (val.isString()) {
                    out.parent_span_id = val.toString();
                    out.setOmitted(Field::ParentSpanId, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("name")) {
            if (val.isString()) {
                out.name = val.toString();
                out.setOmitted(Field::Name, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_TraceRecordKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("start_time_ms")) {
            if (val.isDouble()) {
                out.start_time_ms = val.toDouble();
                out.setOmitted(Field::StartTimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("end_time_ms")) {
            if (val.isDouble()) {
                out.end_time_ms = val.toDouble();
                out.setOmitted(Field::EndTimeMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("duration_ms")) {
            if (val.isDouble()) {
                out.duration_ms = val.toDouble();
                out.setOmitted(Field::DurationMs, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isObject()) {
                out.status = TraceRecordStatus::fromJson(val.toObject());
                out.setOmitted(Field::Status, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("attributes")) {
            out.attributes = val;
            out.setOmitted(Field::Attributes, false);
        }
        else if (key == QStringLiteral("events")) {
            if (val.isArray()) {
                out.events = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<TraceRecordEventsItem>{}; std::vector<TraceRecordEventsItem> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(TraceRecordEventsItem::fromJson(el.toObject())); } return List<TraceRecordEventsItem>(v.begin(), v.end()); }();
                out.setOmitted(Field::Events, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("resource")) {
            out.resource = val;
            out.setOmitted(Field::Resource, false);
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject TraceRecord::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::TraceId)) {
        obj.insert(QStringLiteral("trace_id"), QJsonValue(trace_id));
    }
    if (has(Field::SpanId)) {
        obj.insert(QStringLiteral("span_id"), QJsonValue(span_id));
    }
    if (has(Field::ParentSpanId)) {
        if (parent_span_id.has_value()) {
            obj.insert(QStringLiteral("parent_span_id"), QJsonValue(*parent_span_id));
        } else {
            obj.insert(QStringLiteral("parent_span_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Name)) {
        obj.insert(QStringLiteral("name"), QJsonValue(name));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::StartTimeMs)) {
        obj.insert(QStringLiteral("start_time_ms"), QJsonValue(start_time_ms));
    }
    if (has(Field::EndTimeMs)) {
        obj.insert(QStringLiteral("end_time_ms"), QJsonValue(end_time_ms));
    }
    if (has(Field::DurationMs)) {
        obj.insert(QStringLiteral("duration_ms"), QJsonValue(duration_ms));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue((status).toJson()));
    }
    if (has(Field::Attributes)) {
        obj.insert(QStringLiteral("attributes"), attributes);
    }
    if (has(Field::Events)) {
        obj.insert(QStringLiteral("events"), [&]() { QJsonArray a; for (const auto& el : (events)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    if (has(Field::Resource)) {
        obj.insert(QStringLiteral("resource"), resource);
    }
    return obj;
}

RunTraceParent RunTraceParent::fromJson(const QJsonObject& obj) {
    RunTraceParent out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_RunTraceParentKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject RunTraceParent::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    return obj;
}

RunTraceRegistration RunTraceRegistration::fromJson(const QJsonObject& obj) {
    RunTraceRegistration out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("id")) {
            if (val.isString()) {
                out.id = val.toString();
                out.setOmitted(Field::Id, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("user_id")) {
            if (val.isString()) {
                out.user_id = val.toString();
                out.setOmitted(Field::UserId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_RunTraceRegistrationKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("source_id")) {
            if (val.isString()) {
                out.source_id = val.toString();
                out.setOmitted(Field::SourceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parent_run_id")) {
            if (val.isNull()) {
                out.parent_run_id = std::nullopt;
                out.setOmitted(Field::ParentRunId, false);
            } else {
                if (val.isString()) {
                    out.parent_run_id = val.toString();
                    out.setOmitted(Field::ParentRunId, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("trace_id")) {
            if (val.isString()) {
                out.trace_id = val.toString();
                out.setOmitted(Field::TraceId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("root_span_id")) {
            if (val.isNull()) {
                out.root_span_id = std::nullopt;
                out.setOmitted(Field::RootSpanId, false);
            } else {
                if (val.isString()) {
                    out.root_span_id = val.toString();
                    out.setOmitted(Field::RootSpanId, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("origin")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_RunTraceRegistrationOrigin(val.toString())) {
                    out.origin = *parsed;
                    out.setOmitted(Field::Origin, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("status")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_RunTraceRegistrationStatus(val.toString())) {
                    out.status = *parsed;
                    out.setOmitted(Field::Status, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("started_at")) {
            if (val.isString()) {
                out.started_at = val.toString();
                out.setOmitted(Field::StartedAt, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("ended_at")) {
            if (val.isNull()) {
                out.ended_at = std::nullopt;
                out.setOmitted(Field::EndedAt, false);
            } else {
                if (val.isString()) {
                    out.ended_at = val.toString();
                    out.setOmitted(Field::EndedAt, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("cost_usd")) {
            if (val.isNull()) {
                out.cost_usd = std::nullopt;
                out.setOmitted(Field::CostUsd, false);
            } else {
                if (val.isDouble()) {
                    out.cost_usd = val.toDouble();
                    out.setOmitted(Field::CostUsd, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("error")) {
            if (val.isNull()) {
                out.error = std::nullopt;
                out.setOmitted(Field::Error, false);
            } else {
                if (val.isString()) {
                    out.error = val.toString();
                    out.setOmitted(Field::Error, false);
                } else {
                    out.extras.insert(key, val);
                }
            }
        }
        else if (key == QStringLiteral("content_expired")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.content_expired = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::ContentExpired, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("truncated")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.truncated = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Truncated, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("incomplete")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.incomplete = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Incomplete, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("parents")) {
            if (val.isArray()) {
                out.parents = [&]() { const QJsonArray a = val.toArray(); if (a.isEmpty()) return List<RunTraceParent>{}; std::vector<RunTraceParent> v; v.reserve(static_cast<size_t>(a.size())); for (const QJsonValue& el : a) { v.push_back(RunTraceParent::fromJson(el.toObject())); } return List<RunTraceParent>(v.begin(), v.end()); }();
                out.setOmitted(Field::Parents, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject RunTraceRegistration::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Id)) {
        obj.insert(QStringLiteral("id"), QJsonValue(id));
    }
    if (has(Field::UserId)) {
        obj.insert(QStringLiteral("user_id"), QJsonValue(user_id));
    }
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::SourceId)) {
        obj.insert(QStringLiteral("source_id"), QJsonValue(source_id));
    }
    if (has(Field::ParentRunId)) {
        if (parent_run_id.has_value()) {
            obj.insert(QStringLiteral("parent_run_id"), QJsonValue(*parent_run_id));
        } else {
            obj.insert(QStringLiteral("parent_run_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::TraceId)) {
        obj.insert(QStringLiteral("trace_id"), QJsonValue(trace_id));
    }
    if (has(Field::RootSpanId)) {
        if (root_span_id.has_value()) {
            obj.insert(QStringLiteral("root_span_id"), QJsonValue(*root_span_id));
        } else {
            obj.insert(QStringLiteral("root_span_id"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Origin)) {
        obj.insert(QStringLiteral("origin"), QJsonValue(toJsonString(origin)));
    }
    if (has(Field::Status)) {
        obj.insert(QStringLiteral("status"), QJsonValue(toJsonString(status)));
    }
    if (has(Field::StartedAt)) {
        obj.insert(QStringLiteral("started_at"), QJsonValue(started_at));
    }
    if (has(Field::EndedAt)) {
        if (ended_at.has_value()) {
            obj.insert(QStringLiteral("ended_at"), QJsonValue(*ended_at));
        } else {
            obj.insert(QStringLiteral("ended_at"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::CostUsd)) {
        if (cost_usd.has_value()) {
            obj.insert(QStringLiteral("cost_usd"), QJsonValue(*cost_usd));
        } else {
            obj.insert(QStringLiteral("cost_usd"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::Error)) {
        if (error.has_value()) {
            obj.insert(QStringLiteral("error"), QJsonValue(*error));
        } else {
            obj.insert(QStringLiteral("error"), QJsonValue(QJsonValue::Null));
        }
    }
    if (has(Field::ContentExpired)) {
        obj.insert(QStringLiteral("content_expired"), QJsonValue(static_cast<qint64>(content_expired)));
    }
    if (has(Field::Truncated)) {
        obj.insert(QStringLiteral("truncated"), QJsonValue(static_cast<qint64>(truncated)));
    }
    if (has(Field::Incomplete)) {
        obj.insert(QStringLiteral("incomplete"), QJsonValue(static_cast<qint64>(incomplete)));
    }
    if (has(Field::Parents)) {
        obj.insert(QStringLiteral("parents"), [&]() { QJsonArray a; for (const auto& el : (parents)) { a.append(QJsonValue((el).toJson())); } return QJsonValue(a); }());
    }
    return obj;
}

StoredRunTraceUpdate StoredRunTraceUpdate::fromJson(const QJsonObject& obj) {
    StoredRunTraceUpdate out;
    out.omittedFields_.set();
    for (auto it = obj.constBegin(); it != obj.constEnd(); ++it) {
        const QString& key = it.key();
        const QJsonValue& val = it.value();
        if (key == QStringLiteral("kind")) {
            if (val.isString()) {
                if (const auto parsed = fromJsonString_StoredRunTraceUpdateKind(val.toString())) {
                    out.kind = *parsed;
                    out.setOmitted(Field::Kind, false);
                } else {
                    out.extras.insert(key, val);
                }
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("record")) {
            if (val.isObject()) {
                out.record = TraceRecord::fromJson(val.toObject());
                out.setOmitted(Field::Record, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("run_id")) {
            if (val.isString()) {
                out.run_id = val.toString();
                out.setOmitted(Field::RunId, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("cursor")) {
            if ((val.isDouble() && val.toDouble() == static_cast<double>(val.toInteger()))) {
                out.cursor = static_cast<int64_t>(val.toInteger());
                out.setOmitted(Field::Cursor, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("content_expired")) {
            if (val.isBool()) {
                out.content_expired = val.toBool();
                out.setOmitted(Field::ContentExpired, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("truncated")) {
            if (val.isBool()) {
                out.truncated = val.toBool();
                out.setOmitted(Field::Truncated, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else if (key == QStringLiteral("incomplete")) {
            if (val.isBool()) {
                out.incomplete = val.toBool();
                out.setOmitted(Field::Incomplete, false);
            } else {
                out.extras.insert(key, val);
            }
        }
        else {
            out.extras.insert(key, val);
        }
    }
    return out;
}

QJsonObject StoredRunTraceUpdate::toJson() const {
    QJsonObject obj = extras;
    if (has(Field::Kind)) {
        obj.insert(QStringLiteral("kind"), QJsonValue(toJsonString(kind)));
    }
    if (has(Field::Record)) {
        obj.insert(QStringLiteral("record"), QJsonValue((record).toJson()));
    }
    if (has(Field::RunId)) {
        obj.insert(QStringLiteral("run_id"), QJsonValue(run_id));
    }
    if (has(Field::Cursor)) {
        obj.insert(QStringLiteral("cursor"), QJsonValue(static_cast<qint64>(cursor)));
    }
    if (has(Field::ContentExpired)) {
        obj.insert(QStringLiteral("content_expired"), QJsonValue(content_expired));
    }
    if (has(Field::Truncated)) {
        obj.insert(QStringLiteral("truncated"), QJsonValue(truncated));
    }
    if (has(Field::Incomplete)) {
        obj.insert(QStringLiteral("incomplete"), QJsonValue(incomplete));
    }
    return obj;
}

}  // namespace nodetool::node_editor::schema

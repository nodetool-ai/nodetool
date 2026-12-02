// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/api-schemas/{workflows,nodes}.ts, packages/protocol/src/{messages,run-trace}.ts
// Regenerate with the root package script generate:node-editor-cpp.

// Skipped refinements (validation-only; server remains validator): 2
//   1. TraceRecord.trace_id ((anon), def=string): refine#1
//   2. TraceRecord.span_id ((anon), def=string): refine#1

#pragma once

#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QString>

#include <immer/box.hpp>
#include <immer/flex_vector.hpp>
#include <immer/heap/cpp_heap.hpp>
#include <immer/heap/heap_policy.hpp>
#include <immer/memory_policy.hpp>
#include <immer/refcount/refcount_policy.hpp>

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <tuple>
#include <type_traits>
#include <utility>
#include <variant>
#include <vector>

namespace nodetool::node_editor::schema {

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

// Value-comparing shared indirection for recursive schema structs.
template <typename T>
class Indirect {
public:
    Indirect() = default;
    explicit Indirect(std::shared_ptr<const T> ptr) : ptr_(std::move(ptr)) {}
    explicit Indirect(T value) : ptr_(std::make_shared<const T>(std::move(value))) {}
    explicit operator bool() const noexcept { return static_cast<bool>(ptr_); }
    const T& operator*() const { return *ptr_; }
    const T* operator->() const noexcept { return ptr_.get(); }
    const T* get() const noexcept { return ptr_.get(); }
    bool operator==(const Indirect& other) const {
        if (ptr_ == other.ptr_) { return true; }
        if (!ptr_ || !other.ptr_) { return false; }
        return *ptr_ == *other.ptr_;
    }

private:
    std::shared_ptr<const T> ptr_;
};

// Plain heap, atomic reference counts, no transience across threads.
using Memory = immer::memory_policy<
    immer::heap_policy<immer::cpp_heap>,
    immer::refcount_policy,
    immer::spinlock_policy>;

template <typename T> using Box = immer::box<T, Memory>;

// The immer B and BL bits of the containers of one element type (D27).
template <typename T>
struct ListBits {
    static constexpr immer::detail::rbts::bits_t branch = immer::default_bits;
    static constexpr immer::detail::rbts::bits_t leaf = immer::detail::rbts::derive_bits_leaf<T, Memory, branch>;
};
template <typename T> using List = immer::flex_vector<T, Memory, ListBits<T>::branch, ListBits<T>::leaf>;
template <typename T> using Rows = List<Box<T>>;
template <typename T> using Map = std::map<QString, T>;

// The shared part of a split struct (D26): the fields that edits seldom write.
// A copy of the owner shares the part with one reference count. The part is
// absent while every field holds its default, so it allocates nothing then.
// Thread-safe for reads like `Box<T>`. `edit()` writes in place only when this
// owner holds the only reference, through the move overload of `Box::update`.
template <typename T>
class ColdPart {
public:
    const T& get() const { return box_.has_value() ? box_->get() : T::empty(); }
    template <typename Fn>
    void edit(Fn&& fn) {
        if (!box_.has_value()) {
            T value = T::empty();
            fn(value);
            box_ = Box<T>(std::move(value));
            return;
        }
        box_ = std::move(*box_).update([&fn](T value) {
            fn(value);
            return value;
        });
    }
    void assign(T value) { box_ = Box<T>(std::move(value)); }
    bool operator==(const ColdPart& other) const { return &get() == &other.get() || get() == other.get(); }

private:
    std::optional<Box<T>> box_;
};

// Edit-time normalization helper for Zod `.trim()` string fields (marked `// zod: .trim()`).
// `fromJson()` intentionally preserves exact wire values without normalization;
// apply `normalizeTrimmed()` only when a value is edited.
inline QString normalizeTrimmed(const QString& value) {
    return value.trimmed();
}

// Removes a key from `extras` and rebuilds the object. QJsonObject::remove
// keeps the removed value's bytes in the shared container, so a copy alone
// would keep a large malformed value alive.
inline void dropExtrasKey(QJsonObject& extras, const QString& key) {
    if (!extras.contains(key)) { return; }
    QJsonObject rebuilt;
    for (auto it = extras.constBegin(); it != extras.constEnd(); ++it) {
        if (it.key() != key) { rebuilt.insert(it.key(), it.value()); }
    }
    extras = std::move(rebuilt);
}

struct GraphNodePosition;
struct GraphNodeUiProperties;
struct PropertyTypeMetadata;
struct DynamicSlotMetadata;
struct OutputCorrelation;
struct GraphNode;
struct GraphEdge;
struct GraphLink;
struct Graph;
struct ExampleNeeds;
struct WorkflowResponse;
struct WorkflowInterfaceInputPin;
struct WorkflowInterfaceOutputPin;
struct WorkflowInterfaceDiagnostic;
struct WorkflowInterfaceV1;
struct WorkflowVersionResponse;
struct Property;
struct OutputSlot;
struct ModelArtifactRef;
struct ModelAdapterInfo;
struct ModelExecutionAvailability;
struct UnifiedModel;
struct ModelPack;
struct FalUnitPricing;
struct NodeMetadata;
struct ValidationIssue;
struct MissingPackDetailsPacksItem;
struct MissingPackInstallTrue;
struct MissingPackInstallFalse;
struct MissingPackDetails;
struct JobUpdate;
struct MissingRuntimeDetails;
struct NodeErrorDetail;
struct ProviderCost;
struct NodeUpdate;
struct EdgeUpdate;
struct NodeProgress;
struct OutputUpdate;
struct SaveUpdate;
struct GenerationComplete;
struct LogUpdate;
struct Notification;
struct ErrorMessage;
struct WireChunkContentMetadata;
struct WireChunk;
struct GenerationOrigin;
struct GenerationReceiptCost;
struct GenerationReceipt;
struct Prediction;
struct ProviderCallFailed;
struct TraceRecordStatus;
struct TraceRecordEventsItem;
struct TraceRecord;
struct RunTraceParent;
struct RunTraceRegistration;
struct StoredRunTraceUpdate;

enum class OutputKind {
    Single,
    Iteration,
    Chunk,
    Forward,
    Aggregate,
};
QString toJsonString(OutputKind value);
std::optional<OutputKind> fromJsonString_OutputKind(const QString& value);

enum class WorkflowInterfaceDiagnosticSeverity {
    Warning,
    Error,
};
QString toJsonString(WorkflowInterfaceDiagnosticSeverity value);
std::optional<WorkflowInterfaceDiagnosticSeverity> fromJsonString_WorkflowInterfaceDiagnosticSeverity(const QString& value);

enum class AudioSink {
    Live,
    Render,
};
QString toJsonString(AudioSink value);
std::optional<AudioSink> fromJsonString_AudioSink(const QString& value);

enum class ModelAdapterInfoState {
    Installed,
    MissingDependency,
    Unknown,
};
QString toJsonString(ModelAdapterInfoState value);
std::optional<ModelAdapterInfoState> fromJsonString_ModelAdapterInfoState(const QString& value);

enum class ModelExecutionAvailabilityKind {
    Local,
    Server,
    Api,
    Unavailable,
};
QString toJsonString(ModelExecutionAvailabilityKind value);
std::optional<ModelExecutionAvailabilityKind> fromJsonString_ModelExecutionAvailabilityKind(const QString& value);

enum class ModelExecutionAvailabilityState {
    Ready,
    DownloadRequired,
    Unavailable,
};
QString toJsonString(ModelExecutionAvailabilityState value);
std::optional<ModelExecutionAvailabilityState> fromJsonString_ModelExecutionAvailabilityState(const QString& value);

enum class ModelExecutionAvailabilityLabel {
    Local,
    Server,
    API,
    Unavailable,
};
QString toJsonString(ModelExecutionAvailabilityLabel value);
std::optional<ModelExecutionAvailabilityLabel> fromJsonString_ModelExecutionAvailabilityLabel(const QString& value);

enum class ModelExecutionAvailabilityExecutionSite {
    NodetoolHost,
    Provider,
};
QString toJsonString(ModelExecutionAvailabilityExecutionSite value);
std::optional<ModelExecutionAvailabilityExecutionSite> fromJsonString_ModelExecutionAvailabilityExecutionSite(const QString& value);

enum class InputMode {
    Buffered,
    Stream,
    Controlled,
};
QString toJsonString(InputMode value);
std::optional<InputMode> fromJsonString_InputMode(const QString& value);

enum class NodeEffect {
    Pure,
    Read,
    Write,
    External,
};
QString toJsonString(NodeEffect value);
std::optional<NodeEffect> fromJsonString_NodeEffect(const QString& value);

enum class NodePlatform {
    Node,
    Workers,
    Edge,
    Browser,
};
QString toJsonString(NodePlatform value);
std::optional<NodePlatform> fromJsonString_NodePlatform(const QString& value);

enum class MissingRuntimeDetailsRuntimePackage {
    Python,
    Nodejs,
    YtDlp,
    Rust,
    Manimgx,
    SdCpp,
    Acestep,
    Wan2gp,
    Blender,
    Chrome,
    TransformersJs,
    NodeLlamaCpp,
    WhisperCpp,
    Playwright,
    PdfJs,
    OfficeDocuments,
    TesseractOcr,
    Fabric,
    Tokenizer,
    Imaging,
    Typescript,
    Tracing,
    Rapier,
    Esbuild,
    MediaCodecs,
    Webgpu,
};
QString toJsonString(MissingRuntimeDetailsRuntimePackage value);
std::optional<MissingRuntimeDetailsRuntimePackage> fromJsonString_MissingRuntimeDetailsRuntimePackage(const QString& value);

enum class MissingRuntimeDetailsReason {
    Missing,
    Incompatible,
    Broken,
};
QString toJsonString(MissingRuntimeDetailsReason value);
std::optional<MissingRuntimeDetailsReason> fromJsonString_MissingRuntimeDetailsReason(const QString& value);

enum class OutputUpdateDisposition {
    Append,
    Replace,
};
QString toJsonString(OutputUpdateDisposition value);
std::optional<OutputUpdateDisposition> fromJsonString_OutputUpdateDisposition(const QString& value);

enum class Severity {
    Info,
    Warning,
    Error,
};
QString toJsonString(Severity value);
std::optional<Severity> fromJsonString_Severity(const QString& value);

enum class ContentType {
    Text,
    Audio,
    Image,
    Video,
    Document,
    ToolCall,
    AgentStatus,
};
QString toJsonString(ContentType value);
std::optional<ContentType> fromJsonString_ContentType(const QString& value);

enum class GenerationStatus {
    Pending,
    Running,
    Recovering,
    Completed,
    Failed,
    Cancelled,
    NeedsAttention,
    Interrupted,
};
QString toJsonString(GenerationStatus value);
std::optional<GenerationStatus> fromJsonString_GenerationStatus(const QString& value);

enum class GenerationSubmissionStatus {
    Accepted,
    Submitting,
    Submitted,
    SubmissionUnknown,
};
QString toJsonString(GenerationSubmissionStatus value);
std::optional<GenerationSubmissionStatus> fromJsonString_GenerationSubmissionStatus(const QString& value);

enum class GenerationProviderStatus {
    Unknown,
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
};
QString toJsonString(GenerationProviderStatus value);
std::optional<GenerationProviderStatus> fromJsonString_GenerationProviderStatus(const QString& value);

enum class GenerationOutputStatus {
    Pending,
    Saving,
    Ready,
    Retrying,
    Unavailable,
};
QString toJsonString(GenerationOutputStatus value);
std::optional<GenerationOutputStatus> fromJsonString_GenerationOutputStatus(const QString& value);

enum class GenerationAttachmentStatus {
    Pending,
    Attached,
    Superseded,
    TargetDeleted,
    Retrying,
};
QString toJsonString(GenerationAttachmentStatus value);
std::optional<GenerationAttachmentStatus> fromJsonString_GenerationAttachmentStatus(const QString& value);

enum class GenerationSurface {
    Workflow,
    Capability,
    Chat,
    Rpc,
    Cli,
};
QString toJsonString(GenerationSurface value);
std::optional<GenerationSurface> fromJsonString_GenerationSurface(const QString& value);

enum class TraceRecordKind {
    INTERNAL,
    SERVER,
    CLIENT,
    PRODUCER,
    CONSUMER,
};
QString toJsonString(TraceRecordKind value);
std::optional<TraceRecordKind> fromJsonString_TraceRecordKind(const QString& value);

enum class TraceRecordStatusCode {
    UNSET,
    OK,
    ERROR,
};
QString toJsonString(TraceRecordStatusCode value);
std::optional<TraceRecordStatusCode> fromJsonString_TraceRecordStatusCode(const QString& value);

enum class RunTraceRegistrationKind {
    App,
    Workflow,
    Chat,
};
QString toJsonString(RunTraceRegistrationKind value);
std::optional<RunTraceRegistrationKind> fromJsonString_RunTraceRegistrationKind(const QString& value);

enum class RunTraceRegistrationOrigin {
    Ui,
    Agent,
    Cli,
    Debug,
    Public,
};
QString toJsonString(RunTraceRegistrationOrigin value);
std::optional<RunTraceRegistrationOrigin> fromJsonString_RunTraceRegistrationOrigin(const QString& value);

enum class RunTraceRegistrationStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
};
QString toJsonString(RunTraceRegistrationStatus value);
std::optional<RunTraceRegistrationStatus> fromJsonString_RunTraceRegistrationStatus(const QString& value);

enum class RunTraceParentKind {
    App,
    Instance,
    AppRun,
    Workflow,
    Job,
    Thread,
    Message,
};
QString toJsonString(RunTraceParentKind value);
std::optional<RunTraceParentKind> fromJsonString_RunTraceParentKind(const QString& value);

enum class StoredRunTraceUpdateKind {
    SpanStarted,
    SpanUpdated,
    SpanEnded,
    SpanEvent,
};
QString toJsonString(StoredRunTraceUpdateKind value);
std::optional<StoredRunTraceUpdateKind> fromJsonString_StoredRunTraceUpdateKind(const QString& value);

struct GraphNodePosition {
    double x{};
    double y{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { X = 0, Y = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GraphNodePosition&) const = default;
    GraphNodePosition withX(double value) const { GraphNodePosition copy = *this; copy.x = std::move(value); copy.setOmitted(Field::X, false); dropExtrasKey(copy.extras, QStringLiteral("x")); return copy; }
    GraphNodePosition withY(double value) const { GraphNodePosition copy = *this; copy.y = std::move(value); copy.setOmitted(Field::Y, false); dropExtrasKey(copy.extras, QStringLiteral("y")); return copy; }

    static GraphNodePosition fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double xOr(double fallback_ = 0) const { return has(Field::X) ? double(x) : extras.value(QLatin1StringView("x")).toDouble(fallback_); }
    double yOr(double fallback_ = 0) const { return has(Field::Y) ? double(y) : extras.value(QLatin1StringView("y")).toDouble(fallback_); }
};

struct GraphNodeUiProperties {
    std::optional<Box<GraphNodePosition>> position{};
    std::optional<Nullable<double>> width{};
    std::optional<Nullable<double>> height{};
    std::optional<Nullable<double>> zIndex{};
    std::optional<Nullable<bool>> selectable{};
    std::optional<Nullable<QString>> title{};
    std::optional<Nullable<bool>> collapsed{};
    std::optional<Nullable<bool>> bypassed{};
    std::optional<Nullable<std::vector<QString>>> exposed_inputs{};
    std::optional<Nullable<std::vector<QString>>> exposed_inputs_hidden{};
    std::optional<Nullable<bool>> exposed_inputs_labeled{};
    std::optional<Nullable<double>> media_fit_ratio{};
    QJsonObject extras;

    bool operator==(const GraphNodeUiProperties&) const = default;

    static GraphNodeUiProperties fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double widthOr(double fallback_ = 0) const { return width.has_value() && width->value.has_value() ? double(*width->value) : extras.value(QLatin1StringView("width")).toDouble(fallback_); }
    double heightOr(double fallback_ = 0) const { return height.has_value() && height->value.has_value() ? double(*height->value) : extras.value(QLatin1StringView("height")).toDouble(fallback_); }
    double zIndexOr(double fallback_ = 0) const { return zIndex.has_value() && zIndex->value.has_value() ? double(*zIndex->value) : extras.value(QLatin1StringView("zIndex")).toDouble(fallback_); }
    bool selectableOr(bool fallback_ = false) const { return selectable.has_value() && selectable->value.has_value() ? bool(*selectable->value) : extras.value(QLatin1StringView("selectable")).toBool(fallback_); }
    QString titleOr(const QString& fallback_ = {}) const { return title.has_value() && title->value.has_value() ? QString(*title->value) : extras.value(QLatin1StringView("title")).toString(fallback_); }
    bool collapsedOr(bool fallback_ = false) const { return collapsed.has_value() && collapsed->value.has_value() ? bool(*collapsed->value) : extras.value(QLatin1StringView("collapsed")).toBool(fallback_); }
    bool bypassedOr(bool fallback_ = false) const { return bypassed.has_value() && bypassed->value.has_value() ? bool(*bypassed->value) : extras.value(QLatin1StringView("bypassed")).toBool(fallback_); }
    bool exposed_inputs_labeledOr(bool fallback_ = false) const { return exposed_inputs_labeled.has_value() && exposed_inputs_labeled->value.has_value() ? bool(*exposed_inputs_labeled->value) : extras.value(QLatin1StringView("exposed_inputs_labeled")).toBool(fallback_); }
    double media_fit_ratioOr(double fallback_ = 0) const { return media_fit_ratio.has_value() && media_fit_ratio->value.has_value() ? double(*media_fit_ratio->value) : extras.value(QLatin1StringView("media_fit_ratio")).toDouble(fallback_); }
};

using PropertyTypeMetadataValuesItem = std::variant<QString, double, QJsonValue>;
PropertyTypeMetadataValuesItem fromJson_PropertyTypeMetadataValuesItem(const QJsonValue& val);
QJsonValue toJson_PropertyTypeMetadataValuesItem(const PropertyTypeMetadataValuesItem& val);

struct PropertyTypeMetadata {
    QString type{};
    std::optional<bool> optional{};
    std::optional<Nullable<List<PropertyTypeMetadataValuesItem>>> values{};
    std::optional<List<Indirect<PropertyTypeMetadata>>> type_args{};
    std::optional<Nullable<QString>> type_name{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const PropertyTypeMetadata&) const = default;
    PropertyTypeMetadata withType(QString value) const { PropertyTypeMetadata copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static PropertyTypeMetadata fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    bool optionalOr(bool fallback_ = false) const { return optional.has_value() ? bool(*optional) : extras.value(QLatin1StringView("optional")).toBool(fallback_); }
    QString type_nameOr(const QString& fallback_ = {}) const { return type_name.has_value() && type_name->value.has_value() ? QString(*type_name->value) : extras.value(QLatin1StringView("type_name")).toString(fallback_); }
};

struct DynamicSlotMetadata {
    PropertyTypeMetadata type{};
    std::optional<QString> description{};
    std::optional<QJsonValue> default_{};
    std::optional<bool> required{};
    std::optional<double> min{};
    std::optional<double> max{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const DynamicSlotMetadata&) const = default;
    DynamicSlotMetadata withType(PropertyTypeMetadata value) const { DynamicSlotMetadata copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static DynamicSlotMetadata fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString descriptionOr(const QString& fallback_ = {}) const { return description.has_value() ? QString(*description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    bool requiredOr(bool fallback_ = false) const { return required.has_value() ? bool(*required) : extras.value(QLatin1StringView("required")).toBool(fallback_); }
    double minOr(double fallback_ = 0) const { return min.has_value() ? double(*min) : extras.value(QLatin1StringView("min")).toDouble(fallback_); }
    double maxOr(double fallback_ = 0) const { return max.has_value() ? double(*max) : extras.value(QLatin1StringView("max")).toDouble(fallback_); }
};

using GraphNodeDynamicInputsValue = std::variant<QString, DynamicSlotMetadata, QJsonValue>;
GraphNodeDynamicInputsValue fromJson_GraphNodeDynamicInputsValue(const QJsonValue& val);
QJsonValue toJson_GraphNodeDynamicInputsValue(const GraphNodeDynamicInputsValue& val);

struct OutputCorrelation {
    OutputKind kind{};
    QString source{};
    std::optional<QString> group{};
    std::optional<QString> collapse{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Source = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const OutputCorrelation&) const = default;
    OutputCorrelation withKind(OutputKind value) const { OutputCorrelation copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    OutputCorrelation withSource(QString value) const { OutputCorrelation copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }

    static OutputCorrelation fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(source) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    QString groupOr(const QString& fallback_ = {}) const { return group.has_value() ? QString(*group) : extras.value(QLatin1StringView("group")).toString(fallback_); }
    QString collapseOr(const QString& fallback_ = {}) const { return collapse.has_value() ? QString(*collapse) : extras.value(QLatin1StringView("collapse")).toString(fallback_); }
};

// The fields of GraphNode that edits seldom write (D26). GraphNode holds them in
// `cold_`, so a copy of it shares them.
struct GraphNodeCold {
    std::optional<QJsonValue> dynamic_properties{};
    std::optional<Map<GraphNodeDynamicInputsValue>> dynamic_inputs{};
    std::optional<Map<PropertyTypeMetadata>> dynamic_outputs{};
    std::optional<Map<OutputCorrelation>> dynamic_output_correlation{};

    bool operator==(const GraphNodeCold&) const = default;
    // The value with each field at its default. An absent part reads it.
    static const GraphNodeCold& empty();
};

struct GraphNode {
    QString id{};
    QString type{};
    std::optional<Nullable<QString>> parent_id{};
    std::optional<QJsonValue> data{};
    std::optional<Nullable<Box<GraphNodeUiProperties>>> ui_properties{};
    ColdPart<GraphNodeCold> cold_{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Type = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,
    // which copies a shared part first.
    const GraphNodeCold& cold() const { return cold_.get(); }
    template <typename Fn>
    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }
    const std::optional<QJsonValue>& dynamic_properties() const { return cold_.get().dynamic_properties; }
    const std::optional<Map<GraphNodeDynamicInputsValue>>& dynamic_inputs() const { return cold_.get().dynamic_inputs; }
    const std::optional<Map<PropertyTypeMetadata>>& dynamic_outputs() const { return cold_.get().dynamic_outputs; }
    const std::optional<Map<OutputCorrelation>>& dynamic_output_correlation() const { return cold_.get().dynamic_output_correlation; }

    bool operator==(const GraphNode&) const = default;
    GraphNode withId(QString value) const { GraphNode copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    GraphNode withType(QString value) const { GraphNode copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static GraphNode fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString parent_idOr(const QString& fallback_ = {}) const { return parent_id.has_value() && parent_id->value.has_value() ? QString(*parent_id->value) : extras.value(QLatin1StringView("parent_id")).toString(fallback_); }
};

struct GraphEdge {
    std::optional<Nullable<QString>> id{};
    QString source{};
    QString sourceHandle{};
    QString target{};
    QString targetHandle{};
    std::optional<Nullable<Map<QString>>> ui_properties{};
    std::optional<QString> edge_type{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Source = 0, SourceHandle = 1, Target = 2, TargetHandle = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GraphEdge&) const = default;
    GraphEdge withSource(QString value) const { GraphEdge copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    GraphEdge withSourceHandle(QString value) const { GraphEdge copy = *this; copy.sourceHandle = std::move(value); copy.setOmitted(Field::SourceHandle, false); dropExtrasKey(copy.extras, QStringLiteral("sourceHandle")); return copy; }
    GraphEdge withTarget(QString value) const { GraphEdge copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }
    GraphEdge withTargetHandle(QString value) const { GraphEdge copy = *this; copy.targetHandle = std::move(value); copy.setOmitted(Field::TargetHandle, false); dropExtrasKey(copy.extras, QStringLiteral("targetHandle")); return copy; }

    static GraphEdge fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return id.has_value() && id->value.has_value() ? QString(*id->value) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(source) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    QString sourceHandleOr(const QString& fallback_ = {}) const { return has(Field::SourceHandle) ? QString(sourceHandle) : extras.value(QLatin1StringView("sourceHandle")).toString(fallback_); }
    QString targetOr(const QString& fallback_ = {}) const { return has(Field::Target) ? QString(target) : extras.value(QLatin1StringView("target")).toString(fallback_); }
    QString targetHandleOr(const QString& fallback_ = {}) const { return has(Field::TargetHandle) ? QString(targetHandle) : extras.value(QLatin1StringView("targetHandle")).toString(fallback_); }
    QString edge_typeOr(const QString& fallback_ = {}) const { return edge_type.has_value() ? QString(*edge_type) : extras.value(QLatin1StringView("edge_type")).toString(fallback_); }
};

struct GraphLink {
    QString id{};
    QString source{};
    QString target{};
    std::optional<Nullable<QString>> label{};
    std::optional<Nullable<QString>> kind{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Source = 1, Target = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GraphLink&) const = default;
    GraphLink withId(QString value) const { GraphLink copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    GraphLink withSource(QString value) const { GraphLink copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    GraphLink withTarget(QString value) const { GraphLink copy = *this; copy.target = std::move(value); copy.setOmitted(Field::Target, false); dropExtrasKey(copy.extras, QStringLiteral("target")); return copy; }

    static GraphLink fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(source) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    QString targetOr(const QString& fallback_ = {}) const { return has(Field::Target) ? QString(target) : extras.value(QLatin1StringView("target")).toString(fallback_); }
    QString labelOr(const QString& fallback_ = {}) const { return label.has_value() && label->value.has_value() ? QString(*label->value) : extras.value(QLatin1StringView("label")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return kind.has_value() && kind->value.has_value() ? QString(*kind->value) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
};

struct Graph {
    Rows<GraphNode> nodes{};
    Rows<GraphEdge> edges{};
    std::optional<List<GraphLink>> links{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Nodes = 0, Edges = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const Graph&) const = default;
    Graph withNodes(Rows<GraphNode> value) const { Graph copy = *this; copy.nodes = std::move(value); copy.setOmitted(Field::Nodes, false); dropExtrasKey(copy.extras, QStringLiteral("nodes")); return copy; }
    Graph withEdges(Rows<GraphEdge> value) const { Graph copy = *this; copy.edges = std::move(value); copy.setOmitted(Field::Edges, false); dropExtrasKey(copy.extras, QStringLiteral("edges")); return copy; }

    static Graph fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

struct ExampleNeeds {
    std::vector<QString> modelKinds{};
    std::vector<QString> requiredSettings{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { ModelKinds = 0, RequiredSettings = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ExampleNeeds&) const = default;
    ExampleNeeds withModelKinds(std::vector<QString> value) const { ExampleNeeds copy = *this; copy.modelKinds = std::move(value); copy.setOmitted(Field::ModelKinds, false); dropExtrasKey(copy.extras, QStringLiteral("modelKinds")); return copy; }
    ExampleNeeds withRequiredSettings(std::vector<QString> value) const { ExampleNeeds copy = *this; copy.requiredSettings = std::move(value); copy.setOmitted(Field::RequiredSettings, false); dropExtrasKey(copy.extras, QStringLiteral("requiredSettings")); return copy; }

    static ExampleNeeds fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
};

// The fields of WorkflowResponse that edits seldom write (D26). WorkflowResponse holds them in
// `cold_`, so a copy of it shares them.
struct WorkflowResponseCold {
    std::optional<QString> project_id{};
    QString access{};
    std::optional<Nullable<QString>> created_at{};
    std::optional<Nullable<QString>> updated_at{};
    std::optional<QString> tool_name{};
    std::optional<Nullable<QString>> description{};
    std::optional<Nullable<std::vector<QString>>> tags{};
    std::optional<QString> thumbnail{};
    std::optional<QString> thumbnail_url{};
    std::optional<QJsonValue> input_schema{};
    std::optional<QJsonValue> output_schema{};
    std::optional<Nullable<QJsonValue>> settings{};
    std::optional<QString> package_name{};
    std::optional<QString> path{};
    std::optional<QString> run_mode{};
    std::optional<QString> workspace_id{};
    std::optional<QJsonValue> required_providers{};
    std::optional<QJsonValue> required_models{};
    std::optional<Nullable<Box<ExampleNeeds>>> needs{};
    std::optional<QString> html_app{};
    std::optional<Nullable<QJsonValue>> app_doc{};

    bool operator==(const WorkflowResponseCold&) const = default;
    // The value with each field at its default. An absent part reads it.
    static const WorkflowResponseCold& empty();
};

struct WorkflowResponse {
    QString id{};
    QString name{};
    std::optional<Nullable<Box<Graph>>> graph{};
    std::optional<QString> etag{};
    std::optional<int64_t> schema_version{};
    ColdPart<WorkflowResponseCold> cold_{};
    QJsonObject extras;
    std::bitset<16> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Access = 1, Name = 2, ToolName = 3, Thumbnail = 4, ThumbnailUrl = 5, InputSchema = 6, OutputSchema = 7, PackageName = 8, Path = 9, RunMode = 10, WorkspaceId = 11, RequiredProviders = 12, RequiredModels = 13, HtmlApp = 14, Etag = 15 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    // The fields in `cold_`. Write them with `editCold([&](auto& cold) { cold.<field> = value; })`,
    // which copies a shared part first.
    const WorkflowResponseCold& cold() const { return cold_.get(); }
    template <typename Fn>
    void editCold(Fn&& fn) { cold_.edit(std::forward<Fn>(fn)); }
    const std::optional<QString>& project_id() const { return cold_.get().project_id; }
    const QString& access() const { return cold_.get().access; }
    const std::optional<Nullable<QString>>& created_at() const { return cold_.get().created_at; }
    const std::optional<Nullable<QString>>& updated_at() const { return cold_.get().updated_at; }
    const std::optional<QString>& tool_name() const { return cold_.get().tool_name; }
    const std::optional<Nullable<QString>>& description() const { return cold_.get().description; }
    const std::optional<Nullable<std::vector<QString>>>& tags() const { return cold_.get().tags; }
    const std::optional<QString>& thumbnail() const { return cold_.get().thumbnail; }
    const std::optional<QString>& thumbnail_url() const { return cold_.get().thumbnail_url; }
    const std::optional<QJsonValue>& input_schema() const { return cold_.get().input_schema; }
    const std::optional<QJsonValue>& output_schema() const { return cold_.get().output_schema; }
    const std::optional<Nullable<QJsonValue>>& settings() const { return cold_.get().settings; }
    const std::optional<QString>& package_name() const { return cold_.get().package_name; }
    const std::optional<QString>& path() const { return cold_.get().path; }
    const std::optional<QString>& run_mode() const { return cold_.get().run_mode; }
    const std::optional<QString>& workspace_id() const { return cold_.get().workspace_id; }
    const std::optional<QJsonValue>& required_providers() const { return cold_.get().required_providers; }
    const std::optional<QJsonValue>& required_models() const { return cold_.get().required_models; }
    const std::optional<Nullable<Box<ExampleNeeds>>>& needs() const { return cold_.get().needs; }
    const std::optional<QString>& html_app() const { return cold_.get().html_app; }
    const std::optional<Nullable<QJsonValue>>& app_doc() const { return cold_.get().app_doc; }

    bool operator==(const WorkflowResponse&) const = default;
    WorkflowResponse withId(QString value) const { WorkflowResponse copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    WorkflowResponse withAccess(QString value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.access = std::move(value); }); copy.setOmitted(Field::Access, false); dropExtrasKey(copy.extras, QStringLiteral("access")); return copy; }
    WorkflowResponse withName(QString value) const { WorkflowResponse copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    WorkflowResponse withToolName(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.tool_name = std::move(value); }); copy.setOmitted(Field::ToolName, false); dropExtrasKey(copy.extras, QStringLiteral("tool_name")); return copy; }
    WorkflowResponse withThumbnail(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.thumbnail = std::move(value); }); copy.setOmitted(Field::Thumbnail, false); dropExtrasKey(copy.extras, QStringLiteral("thumbnail")); return copy; }
    WorkflowResponse withThumbnailUrl(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.thumbnail_url = std::move(value); }); copy.setOmitted(Field::ThumbnailUrl, false); dropExtrasKey(copy.extras, QStringLiteral("thumbnail_url")); return copy; }
    WorkflowResponse withInputSchema(std::optional<QJsonValue> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.input_schema = std::move(value); }); copy.setOmitted(Field::InputSchema, false); dropExtrasKey(copy.extras, QStringLiteral("input_schema")); return copy; }
    WorkflowResponse withOutputSchema(std::optional<QJsonValue> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.output_schema = std::move(value); }); copy.setOmitted(Field::OutputSchema, false); dropExtrasKey(copy.extras, QStringLiteral("output_schema")); return copy; }
    WorkflowResponse withPackageName(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.package_name = std::move(value); }); copy.setOmitted(Field::PackageName, false); dropExtrasKey(copy.extras, QStringLiteral("package_name")); return copy; }
    WorkflowResponse withPath(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.path = std::move(value); }); copy.setOmitted(Field::Path, false); dropExtrasKey(copy.extras, QStringLiteral("path")); return copy; }
    WorkflowResponse withRunMode(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.run_mode = std::move(value); }); copy.setOmitted(Field::RunMode, false); dropExtrasKey(copy.extras, QStringLiteral("run_mode")); return copy; }
    WorkflowResponse withWorkspaceId(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.workspace_id = std::move(value); }); copy.setOmitted(Field::WorkspaceId, false); dropExtrasKey(copy.extras, QStringLiteral("workspace_id")); return copy; }
    WorkflowResponse withRequiredProviders(std::optional<QJsonValue> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.required_providers = std::move(value); }); copy.setOmitted(Field::RequiredProviders, false); dropExtrasKey(copy.extras, QStringLiteral("required_providers")); return copy; }
    WorkflowResponse withRequiredModels(std::optional<QJsonValue> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.required_models = std::move(value); }); copy.setOmitted(Field::RequiredModels, false); dropExtrasKey(copy.extras, QStringLiteral("required_models")); return copy; }
    WorkflowResponse withHtmlApp(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.cold_.edit([&](auto& cold) { cold.html_app = std::move(value); }); copy.setOmitted(Field::HtmlApp, false); dropExtrasKey(copy.extras, QStringLiteral("html_app")); return copy; }
    WorkflowResponse withEtag(std::optional<QString> value) const { WorkflowResponse copy = *this; copy.etag = std::move(value); copy.setOmitted(Field::Etag, false); dropExtrasKey(copy.extras, QStringLiteral("etag")); return copy; }

    static WorkflowResponse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString project_idOr(const QString& fallback_ = {}) const { return cold_.get().project_id.has_value() ? QString(*cold_.get().project_id) : extras.value(QLatin1StringView("project_id")).toString(fallback_); }
    QString accessOr(const QString& fallback_ = {}) const { return has(Field::Access) ? QString(cold_.get().access) : extras.value(QLatin1StringView("access")).toString(fallback_); }
    QString created_atOr(const QString& fallback_ = {}) const { return cold_.get().created_at.has_value() && cold_.get().created_at->value.has_value() ? QString(*cold_.get().created_at->value) : extras.value(QLatin1StringView("created_at")).toString(fallback_); }
    QString updated_atOr(const QString& fallback_ = {}) const { return cold_.get().updated_at.has_value() && cold_.get().updated_at->value.has_value() ? QString(*cold_.get().updated_at->value) : extras.value(QLatin1StringView("updated_at")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString tool_nameOr(const QString& fallback_ = {}) const { return has(Field::ToolName) && cold_.get().tool_name.has_value() ? QString(*cold_.get().tool_name) : extras.value(QLatin1StringView("tool_name")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return cold_.get().description.has_value() && cold_.get().description->value.has_value() ? QString(*cold_.get().description->value) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    QString thumbnailOr(const QString& fallback_ = {}) const { return has(Field::Thumbnail) && cold_.get().thumbnail.has_value() ? QString(*cold_.get().thumbnail) : extras.value(QLatin1StringView("thumbnail")).toString(fallback_); }
    QString thumbnail_urlOr(const QString& fallback_ = {}) const { return has(Field::ThumbnailUrl) && cold_.get().thumbnail_url.has_value() ? QString(*cold_.get().thumbnail_url) : extras.value(QLatin1StringView("thumbnail_url")).toString(fallback_); }
    QString package_nameOr(const QString& fallback_ = {}) const { return has(Field::PackageName) && cold_.get().package_name.has_value() ? QString(*cold_.get().package_name) : extras.value(QLatin1StringView("package_name")).toString(fallback_); }
    QString pathOr(const QString& fallback_ = {}) const { return has(Field::Path) && cold_.get().path.has_value() ? QString(*cold_.get().path) : extras.value(QLatin1StringView("path")).toString(fallback_); }
    QString run_modeOr(const QString& fallback_ = {}) const { return has(Field::RunMode) && cold_.get().run_mode.has_value() ? QString(*cold_.get().run_mode) : extras.value(QLatin1StringView("run_mode")).toString(fallback_); }
    QString workspace_idOr(const QString& fallback_ = {}) const { return has(Field::WorkspaceId) && cold_.get().workspace_id.has_value() ? QString(*cold_.get().workspace_id) : extras.value(QLatin1StringView("workspace_id")).toString(fallback_); }
    QString html_appOr(const QString& fallback_ = {}) const { return has(Field::HtmlApp) && cold_.get().html_app.has_value() ? QString(*cold_.get().html_app) : extras.value(QLatin1StringView("html_app")).toString(fallback_); }
    QString etagOr(const QString& fallback_ = {}) const { return has(Field::Etag) && etag.has_value() ? QString(*etag) : extras.value(QLatin1StringView("etag")).toString(fallback_); }
    int64_t schema_versionOr(int64_t fallback_ = 0) const { return schema_version.has_value() ? int64_t(*schema_version) : static_cast<int64_t>(extras.value(QLatin1StringView("schema_version")).toInteger(fallback_)); }
};

struct WorkflowInterfaceInputPin {
    QString node_id{};
    QString name{};
    QString description{};
    PropertyTypeMetadata type{};
    bool required{};
    QJsonValue default_{};
    std::optional<double> min{};
    std::optional<double> max{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { NodeId = 0, Name = 1, Description = 2, Type = 3, Required = 4, Default = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WorkflowInterfaceInputPin&) const = default;
    WorkflowInterfaceInputPin withNodeId(QString value) const { WorkflowInterfaceInputPin copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    WorkflowInterfaceInputPin withName(QString value) const { WorkflowInterfaceInputPin copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    WorkflowInterfaceInputPin withDescription(QString value) const { WorkflowInterfaceInputPin copy = *this; copy.description = std::move(value); copy.setOmitted(Field::Description, false); dropExtrasKey(copy.extras, QStringLiteral("description")); return copy; }
    WorkflowInterfaceInputPin withType(PropertyTypeMetadata value) const { WorkflowInterfaceInputPin copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    WorkflowInterfaceInputPin withRequired(bool value) const { WorkflowInterfaceInputPin copy = *this; copy.required = std::move(value); copy.setOmitted(Field::Required, false); dropExtrasKey(copy.extras, QStringLiteral("required")); return copy; }
    WorkflowInterfaceInputPin withDefault(QJsonValue value) const { WorkflowInterfaceInputPin copy = *this; copy.default_ = std::move(value); copy.setOmitted(Field::Default, false); dropExtrasKey(copy.extras, QStringLiteral("default")); return copy; }

    static WorkflowInterfaceInputPin fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return has(Field::Description) ? QString(description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    bool requiredOr(bool fallback_ = false) const { return has(Field::Required) ? bool(required) : extras.value(QLatin1StringView("required")).toBool(fallback_); }
    double minOr(double fallback_ = 0) const { return min.has_value() ? double(*min) : extras.value(QLatin1StringView("min")).toDouble(fallback_); }
    double maxOr(double fallback_ = 0) const { return max.has_value() ? double(*max) : extras.value(QLatin1StringView("max")).toDouble(fallback_); }
};

struct WorkflowInterfaceOutputPin {
    QString node_id{};
    QString name{};
    QString description{};
    PropertyTypeMetadata type{};
    bool stream{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { NodeId = 0, Name = 1, Description = 2, Type = 3, Stream = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WorkflowInterfaceOutputPin&) const = default;
    WorkflowInterfaceOutputPin withNodeId(QString value) const { WorkflowInterfaceOutputPin copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    WorkflowInterfaceOutputPin withName(QString value) const { WorkflowInterfaceOutputPin copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    WorkflowInterfaceOutputPin withDescription(QString value) const { WorkflowInterfaceOutputPin copy = *this; copy.description = std::move(value); copy.setOmitted(Field::Description, false); dropExtrasKey(copy.extras, QStringLiteral("description")); return copy; }
    WorkflowInterfaceOutputPin withType(PropertyTypeMetadata value) const { WorkflowInterfaceOutputPin copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    WorkflowInterfaceOutputPin withStream(bool value) const { WorkflowInterfaceOutputPin copy = *this; copy.stream = std::move(value); copy.setOmitted(Field::Stream, false); dropExtrasKey(copy.extras, QStringLiteral("stream")); return copy; }

    static WorkflowInterfaceOutputPin fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return has(Field::Description) ? QString(description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    bool streamOr(bool fallback_ = false) const { return has(Field::Stream) ? bool(stream) : extras.value(QLatin1StringView("stream")).toBool(fallback_); }
};

struct WorkflowInterfaceDiagnostic {
    WorkflowInterfaceDiagnosticSeverity severity{};
    QString code{};
    QString message{};
    std::optional<QString> node_id{};
    std::optional<QString> pin_name{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Severity = 0, Code = 1, Message = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WorkflowInterfaceDiagnostic&) const = default;
    WorkflowInterfaceDiagnostic withSeverity(WorkflowInterfaceDiagnosticSeverity value) const { WorkflowInterfaceDiagnostic copy = *this; copy.severity = std::move(value); copy.setOmitted(Field::Severity, false); dropExtrasKey(copy.extras, QStringLiteral("severity")); return copy; }
    WorkflowInterfaceDiagnostic withCode(QString value) const { WorkflowInterfaceDiagnostic copy = *this; copy.code = std::move(value); copy.setOmitted(Field::Code, false); dropExtrasKey(copy.extras, QStringLiteral("code")); return copy; }
    WorkflowInterfaceDiagnostic withMessage(QString value) const { WorkflowInterfaceDiagnostic copy = *this; copy.message = std::move(value); copy.setOmitted(Field::Message, false); dropExtrasKey(copy.extras, QStringLiteral("message")); return copy; }

    static WorkflowInterfaceDiagnostic fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString severityOr(const QString& fallback_ = {}) const { return has(Field::Severity) ? QString(toJsonString(severity)) : extras.value(QLatin1StringView("severity")).toString(fallback_); }
    QString codeOr(const QString& fallback_ = {}) const { return has(Field::Code) ? QString(code) : extras.value(QLatin1StringView("code")).toString(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return has(Field::Message) ? QString(message) : extras.value(QLatin1StringView("message")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return node_id.has_value() ? QString(*node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString pin_nameOr(const QString& fallback_ = {}) const { return pin_name.has_value() ? QString(*pin_name) : extras.value(QLatin1StringView("pin_name")).toString(fallback_); }
};

struct WorkflowInterfaceV1 {
    int64_t version{};
    QString workflow_id{};
    std::optional<QString> etag{};
    QString source{};
    List<WorkflowInterfaceInputPin> inputs{};
    List<WorkflowInterfaceOutputPin> outputs{};
    List<WorkflowInterfaceDiagnostic> diagnostics{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Version = 0, WorkflowId = 1, Etag = 2, Source = 3, Inputs = 4, Outputs = 5, Diagnostics = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WorkflowInterfaceV1&) const = default;
    WorkflowInterfaceV1 withVersion(int64_t value) const { WorkflowInterfaceV1 copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    WorkflowInterfaceV1 withWorkflowId(QString value) const { WorkflowInterfaceV1 copy = *this; copy.workflow_id = std::move(value); copy.setOmitted(Field::WorkflowId, false); dropExtrasKey(copy.extras, QStringLiteral("workflow_id")); return copy; }
    WorkflowInterfaceV1 withEtag(std::optional<QString> value) const { WorkflowInterfaceV1 copy = *this; copy.etag = std::move(value); copy.setOmitted(Field::Etag, false); dropExtrasKey(copy.extras, QStringLiteral("etag")); return copy; }
    WorkflowInterfaceV1 withSource(QString value) const { WorkflowInterfaceV1 copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    WorkflowInterfaceV1 withInputs(List<WorkflowInterfaceInputPin> value) const { WorkflowInterfaceV1 copy = *this; copy.inputs = std::move(value); copy.setOmitted(Field::Inputs, false); dropExtrasKey(copy.extras, QStringLiteral("inputs")); return copy; }
    WorkflowInterfaceV1 withOutputs(List<WorkflowInterfaceOutputPin> value) const { WorkflowInterfaceV1 copy = *this; copy.outputs = std::move(value); copy.setOmitted(Field::Outputs, false); dropExtrasKey(copy.extras, QStringLiteral("outputs")); return copy; }
    WorkflowInterfaceV1 withDiagnostics(List<WorkflowInterfaceDiagnostic> value) const { WorkflowInterfaceV1 copy = *this; copy.diagnostics = std::move(value); copy.setOmitted(Field::Diagnostics, false); dropExtrasKey(copy.extras, QStringLiteral("diagnostics")); return copy; }

    static WorkflowInterfaceV1 fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    int64_t versionOr(int64_t fallback_ = 0) const { return has(Field::Version) ? int64_t(version) : static_cast<int64_t>(extras.value(QLatin1StringView("version")).toInteger(fallback_)); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return has(Field::WorkflowId) ? QString(workflow_id) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString etagOr(const QString& fallback_ = {}) const { return has(Field::Etag) && etag.has_value() ? QString(*etag) : extras.value(QLatin1StringView("etag")).toString(fallback_); }
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(source) : extras.value(QLatin1StringView("source")).toString(fallback_); }
};

struct WorkflowVersionResponse {
    QString id{};
    QString workflow_id{};
    QString user_id{};
    std::optional<QString> name{};
    std::optional<QString> description{};
    std::optional<QJsonValue> graph{};
    int64_t version{};
    QString save_type{};
    std::optional<QJsonValue> autosave_metadata{};
    std::optional<Nullable<QString>> created_at{};
    QJsonObject extras;
    std::bitset<9> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, WorkflowId = 1, UserId = 2, Name = 3, Description = 4, Graph = 5, Version = 6, SaveType = 7, AutosaveMetadata = 8 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WorkflowVersionResponse&) const = default;
    WorkflowVersionResponse withId(QString value) const { WorkflowVersionResponse copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    WorkflowVersionResponse withWorkflowId(QString value) const { WorkflowVersionResponse copy = *this; copy.workflow_id = std::move(value); copy.setOmitted(Field::WorkflowId, false); dropExtrasKey(copy.extras, QStringLiteral("workflow_id")); return copy; }
    WorkflowVersionResponse withUserId(QString value) const { WorkflowVersionResponse copy = *this; copy.user_id = std::move(value); copy.setOmitted(Field::UserId, false); dropExtrasKey(copy.extras, QStringLiteral("user_id")); return copy; }
    WorkflowVersionResponse withName(std::optional<QString> value) const { WorkflowVersionResponse copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    WorkflowVersionResponse withDescription(std::optional<QString> value) const { WorkflowVersionResponse copy = *this; copy.description = std::move(value); copy.setOmitted(Field::Description, false); dropExtrasKey(copy.extras, QStringLiteral("description")); return copy; }
    WorkflowVersionResponse withGraph(std::optional<QJsonValue> value) const { WorkflowVersionResponse copy = *this; copy.graph = std::move(value); copy.setOmitted(Field::Graph, false); dropExtrasKey(copy.extras, QStringLiteral("graph")); return copy; }
    WorkflowVersionResponse withVersion(int64_t value) const { WorkflowVersionResponse copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    WorkflowVersionResponse withSaveType(QString value) const { WorkflowVersionResponse copy = *this; copy.save_type = std::move(value); copy.setOmitted(Field::SaveType, false); dropExtrasKey(copy.extras, QStringLiteral("save_type")); return copy; }
    WorkflowVersionResponse withAutosaveMetadata(std::optional<QJsonValue> value) const { WorkflowVersionResponse copy = *this; copy.autosave_metadata = std::move(value); copy.setOmitted(Field::AutosaveMetadata, false); dropExtrasKey(copy.extras, QStringLiteral("autosave_metadata")); return copy; }

    static WorkflowVersionResponse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return has(Field::WorkflowId) ? QString(workflow_id) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString user_idOr(const QString& fallback_ = {}) const { return has(Field::UserId) ? QString(user_id) : extras.value(QLatin1StringView("user_id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) && name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return has(Field::Description) && description.has_value() ? QString(*description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    int64_t versionOr(int64_t fallback_ = 0) const { return has(Field::Version) ? int64_t(version) : static_cast<int64_t>(extras.value(QLatin1StringView("version")).toInteger(fallback_)); }
    QString save_typeOr(const QString& fallback_ = {}) const { return has(Field::SaveType) ? QString(save_type) : extras.value(QLatin1StringView("save_type")).toString(fallback_); }
    QString created_atOr(const QString& fallback_ = {}) const { return created_at.has_value() && created_at->value.has_value() ? QString(*created_at->value) : extras.value(QLatin1StringView("created_at")).toString(fallback_); }
};

using PropertyValuesItem = std::variant<QString, double, QJsonValue>;
PropertyValuesItem fromJson_PropertyValuesItem(const QJsonValue& val);
QJsonValue toJson_PropertyValuesItem(const PropertyValuesItem& val);

struct Property {
    QString name{};
    PropertyTypeMetadata type{};
    std::optional<QJsonValue> default_{};
    std::optional<Nullable<QString>> title{};
    std::optional<Nullable<QString>> description{};
    std::optional<Nullable<double>> min{};
    std::optional<Nullable<double>> max{};
    std::optional<Nullable<List<PropertyValuesItem>>> values{};
    std::optional<Nullable<QJsonValue>> json_schema_extra{};
    std::optional<bool> required{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Name = 0, Type = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const Property&) const = default;
    Property withName(QString value) const { Property copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    Property withType(PropertyTypeMetadata value) const { Property copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }

    static Property fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString titleOr(const QString& fallback_ = {}) const { return title.has_value() && title->value.has_value() ? QString(*title->value) : extras.value(QLatin1StringView("title")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return description.has_value() && description->value.has_value() ? QString(*description->value) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    double minOr(double fallback_ = 0) const { return min.has_value() && min->value.has_value() ? double(*min->value) : extras.value(QLatin1StringView("min")).toDouble(fallback_); }
    double maxOr(double fallback_ = 0) const { return max.has_value() && max->value.has_value() ? double(*max->value) : extras.value(QLatin1StringView("max")).toDouble(fallback_); }
    bool requiredOr(bool fallback_ = false) const { return required.has_value() ? bool(*required) : extras.value(QLatin1StringView("required")).toBool(fallback_); }
};

struct OutputSlot {
    PropertyTypeMetadata type{};
    QString name{};
    std::optional<bool> stream{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Name = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const OutputSlot&) const = default;
    OutputSlot withType(PropertyTypeMetadata value) const { OutputSlot copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    OutputSlot withName(QString value) const { OutputSlot copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }

    static OutputSlot fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    bool streamOr(bool fallback_ = false) const { return stream.has_value() ? bool(*stream) : extras.value(QLatin1StringView("stream")).toBool(fallback_); }
};

struct ModelArtifactRef {
    QString source{};
    QString repo_id{};
    std::optional<Nullable<QString>> revision{};
    std::optional<Nullable<QString>> path{};
    std::optional<Nullable<std::vector<QString>>> allow_patterns{};
    std::optional<Nullable<QString>> model_type{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Source = 0, RepoId = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ModelArtifactRef&) const = default;
    ModelArtifactRef withSource(QString value) const { ModelArtifactRef copy = *this; copy.source = std::move(value); copy.setOmitted(Field::Source, false); dropExtrasKey(copy.extras, QStringLiteral("source")); return copy; }
    ModelArtifactRef withRepoId(QString value) const { ModelArtifactRef copy = *this; copy.repo_id = std::move(value); copy.setOmitted(Field::RepoId, false); dropExtrasKey(copy.extras, QStringLiteral("repo_id")); return copy; }

    static ModelArtifactRef fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString sourceOr(const QString& fallback_ = {}) const { return has(Field::Source) ? QString(source) : extras.value(QLatin1StringView("source")).toString(fallback_); }
    QString repo_idOr(const QString& fallback_ = {}) const { return has(Field::RepoId) ? QString(repo_id) : extras.value(QLatin1StringView("repo_id")).toString(fallback_); }
    QString revisionOr(const QString& fallback_ = {}) const { return revision.has_value() && revision->value.has_value() ? QString(*revision->value) : extras.value(QLatin1StringView("revision")).toString(fallback_); }
    QString pathOr(const QString& fallback_ = {}) const { return path.has_value() && path->value.has_value() ? QString(*path->value) : extras.value(QLatin1StringView("path")).toString(fallback_); }
    QString model_typeOr(const QString& fallback_ = {}) const { return model_type.has_value() && model_type->value.has_value() ? QString(*model_type->value) : extras.value(QLatin1StringView("model_type")).toString(fallback_); }
};

struct ModelAdapterInfo {
    ModelAdapterInfoState state{};
    std::optional<Nullable<QString>> reason_code{};
    std::optional<Nullable<QString>> reason{};
    std::optional<Nullable<Box<ModelArtifactRef>>> artifact_ref{};
    std::optional<Nullable<List<ModelArtifactRef>>> extra_artifact_refs{};
    std::optional<Nullable<bool>> files_present{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { State = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ModelAdapterInfo&) const = default;
    ModelAdapterInfo withState(ModelAdapterInfoState value) const { ModelAdapterInfo copy = *this; copy.state = std::move(value); copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }

    static ModelAdapterInfo fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString stateOr(const QString& fallback_ = {}) const { return has(Field::State) ? QString(toJsonString(state)) : extras.value(QLatin1StringView("state")).toString(fallback_); }
    QString reason_codeOr(const QString& fallback_ = {}) const { return reason_code.has_value() && reason_code->value.has_value() ? QString(*reason_code->value) : extras.value(QLatin1StringView("reason_code")).toString(fallback_); }
    QString reasonOr(const QString& fallback_ = {}) const { return reason.has_value() && reason->value.has_value() ? QString(*reason->value) : extras.value(QLatin1StringView("reason")).toString(fallback_); }
    bool files_presentOr(bool fallback_ = false) const { return files_present.has_value() && files_present->value.has_value() ? bool(*files_present->value) : extras.value(QLatin1StringView("files_present")).toBool(fallback_); }
};

struct ModelExecutionAvailability {
    ModelExecutionAvailabilityKind kind{};
    ModelExecutionAvailabilityState state{};
    ModelExecutionAvailabilityLabel label{};
    std::optional<Nullable<QString>> reason{};
    std::optional<Nullable<ModelExecutionAvailabilityExecutionSite>> execution_site{};
    std::optional<Nullable<QString>> runtime_name{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, State = 1, Label = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ModelExecutionAvailability&) const = default;
    ModelExecutionAvailability withKind(ModelExecutionAvailabilityKind value) const { ModelExecutionAvailability copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ModelExecutionAvailability withState(ModelExecutionAvailabilityState value) const { ModelExecutionAvailability copy = *this; copy.state = std::move(value); copy.setOmitted(Field::State, false); dropExtrasKey(copy.extras, QStringLiteral("state")); return copy; }
    ModelExecutionAvailability withLabel(ModelExecutionAvailabilityLabel value) const { ModelExecutionAvailability copy = *this; copy.label = std::move(value); copy.setOmitted(Field::Label, false); dropExtrasKey(copy.extras, QStringLiteral("label")); return copy; }

    static ModelExecutionAvailability fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString stateOr(const QString& fallback_ = {}) const { return has(Field::State) ? QString(toJsonString(state)) : extras.value(QLatin1StringView("state")).toString(fallback_); }
    QString labelOr(const QString& fallback_ = {}) const { return has(Field::Label) ? QString(toJsonString(label)) : extras.value(QLatin1StringView("label")).toString(fallback_); }
    QString reasonOr(const QString& fallback_ = {}) const { return reason.has_value() && reason->value.has_value() ? QString(*reason->value) : extras.value(QLatin1StringView("reason")).toString(fallback_); }
    QString execution_siteOr(const QString& fallback_ = {}) const { return execution_site.has_value() && execution_site->value.has_value() ? QString(toJsonString(*execution_site->value)) : extras.value(QLatin1StringView("execution_site")).toString(fallback_); }
    QString runtime_nameOr(const QString& fallback_ = {}) const { return runtime_name.has_value() && runtime_name->value.has_value() ? QString(*runtime_name->value) : extras.value(QLatin1StringView("runtime_name")).toString(fallback_); }
};

struct UnifiedModel {
    QString id{};
    QString name{};
    std::optional<Nullable<QString>> provider{};
    std::optional<Nullable<QString>> type{};
    std::optional<Nullable<QString>> repo_id{};
    std::optional<Nullable<QString>> path{};
    std::optional<Nullable<QString>> artifact_family{};
    std::optional<Nullable<QString>> artifact_component{};
    std::optional<Nullable<double>> artifact_confidence{};
    std::optional<Nullable<std::vector<QString>>> artifact_evidence{};
    std::optional<Nullable<QString>> cache_path{};
    std::optional<Nullable<std::vector<QString>>> allow_patterns{};
    std::optional<Nullable<std::vector<QString>>> ignore_patterns{};
    std::optional<Nullable<QString>> description{};
    std::optional<Nullable<QString>> readme{};
    std::optional<Nullable<bool>> downloaded{};
    std::optional<Nullable<double>> size_on_disk{};
    std::optional<Nullable<QString>> pipeline_tag{};
    std::optional<Nullable<std::vector<QString>>> tags{};
    std::optional<Nullable<bool>> has_model_index{};
    std::optional<Nullable<double>> downloads{};
    std::optional<Nullable<double>> likes{};
    std::optional<Nullable<std::vector<QString>>> supported_tasks{};
    std::optional<Nullable<double>> trending_score{};
    std::optional<Nullable<QString>> image{};
    std::optional<Nullable<bool>> supports_tools{};
    std::optional<Nullable<std::vector<QString>>> voices{};
    std::optional<Nullable<std::vector<QString>>> capabilities{};
    std::optional<Nullable<std::vector<QString>>> languages{};
    std::optional<Nullable<double>> sample_rate{};
    std::optional<Nullable<bool>> requires_reference_text{};
    std::optional<Nullable<Box<ModelAdapterInfo>>> adapter{};
    std::optional<Nullable<Box<ModelExecutionAvailability>>> execution{};
    std::optional<Nullable<std::vector<double>>> durations{};
    std::optional<Nullable<std::vector<QString>>> resolutions{};
    std::optional<Nullable<std::vector<QString>>> aspect_ratios{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Name = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const UnifiedModel&) const = default;
    UnifiedModel withId(QString value) const { UnifiedModel copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    UnifiedModel withName(QString value) const { UnifiedModel copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }

    static UnifiedModel fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() && provider->value.has_value() ? QString(*provider->value) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString typeOr(const QString& fallback_ = {}) const { return type.has_value() && type->value.has_value() ? QString(*type->value) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString repo_idOr(const QString& fallback_ = {}) const { return repo_id.has_value() && repo_id->value.has_value() ? QString(*repo_id->value) : extras.value(QLatin1StringView("repo_id")).toString(fallback_); }
    QString pathOr(const QString& fallback_ = {}) const { return path.has_value() && path->value.has_value() ? QString(*path->value) : extras.value(QLatin1StringView("path")).toString(fallback_); }
    QString artifact_familyOr(const QString& fallback_ = {}) const { return artifact_family.has_value() && artifact_family->value.has_value() ? QString(*artifact_family->value) : extras.value(QLatin1StringView("artifact_family")).toString(fallback_); }
    QString artifact_componentOr(const QString& fallback_ = {}) const { return artifact_component.has_value() && artifact_component->value.has_value() ? QString(*artifact_component->value) : extras.value(QLatin1StringView("artifact_component")).toString(fallback_); }
    double artifact_confidenceOr(double fallback_ = 0) const { return artifact_confidence.has_value() && artifact_confidence->value.has_value() ? double(*artifact_confidence->value) : extras.value(QLatin1StringView("artifact_confidence")).toDouble(fallback_); }
    QString cache_pathOr(const QString& fallback_ = {}) const { return cache_path.has_value() && cache_path->value.has_value() ? QString(*cache_path->value) : extras.value(QLatin1StringView("cache_path")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return description.has_value() && description->value.has_value() ? QString(*description->value) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    QString readmeOr(const QString& fallback_ = {}) const { return readme.has_value() && readme->value.has_value() ? QString(*readme->value) : extras.value(QLatin1StringView("readme")).toString(fallback_); }
    bool downloadedOr(bool fallback_ = false) const { return downloaded.has_value() && downloaded->value.has_value() ? bool(*downloaded->value) : extras.value(QLatin1StringView("downloaded")).toBool(fallback_); }
    double size_on_diskOr(double fallback_ = 0) const { return size_on_disk.has_value() && size_on_disk->value.has_value() ? double(*size_on_disk->value) : extras.value(QLatin1StringView("size_on_disk")).toDouble(fallback_); }
    QString pipeline_tagOr(const QString& fallback_ = {}) const { return pipeline_tag.has_value() && pipeline_tag->value.has_value() ? QString(*pipeline_tag->value) : extras.value(QLatin1StringView("pipeline_tag")).toString(fallback_); }
    bool has_model_indexOr(bool fallback_ = false) const { return has_model_index.has_value() && has_model_index->value.has_value() ? bool(*has_model_index->value) : extras.value(QLatin1StringView("has_model_index")).toBool(fallback_); }
    double downloadsOr(double fallback_ = 0) const { return downloads.has_value() && downloads->value.has_value() ? double(*downloads->value) : extras.value(QLatin1StringView("downloads")).toDouble(fallback_); }
    double likesOr(double fallback_ = 0) const { return likes.has_value() && likes->value.has_value() ? double(*likes->value) : extras.value(QLatin1StringView("likes")).toDouble(fallback_); }
    double trending_scoreOr(double fallback_ = 0) const { return trending_score.has_value() && trending_score->value.has_value() ? double(*trending_score->value) : extras.value(QLatin1StringView("trending_score")).toDouble(fallback_); }
    QString imageOr(const QString& fallback_ = {}) const { return image.has_value() && image->value.has_value() ? QString(*image->value) : extras.value(QLatin1StringView("image")).toString(fallback_); }
    bool supports_toolsOr(bool fallback_ = false) const { return supports_tools.has_value() && supports_tools->value.has_value() ? bool(*supports_tools->value) : extras.value(QLatin1StringView("supports_tools")).toBool(fallback_); }
    double sample_rateOr(double fallback_ = 0) const { return sample_rate.has_value() && sample_rate->value.has_value() ? double(*sample_rate->value) : extras.value(QLatin1StringView("sample_rate")).toDouble(fallback_); }
    bool requires_reference_textOr(bool fallback_ = false) const { return requires_reference_text.has_value() && requires_reference_text->value.has_value() ? bool(*requires_reference_text->value) : extras.value(QLatin1StringView("requires_reference_text")).toBool(fallback_); }
};

using NodeMetadataCacheTtl = std::variant<double, QString, QJsonValue>;
NodeMetadataCacheTtl fromJson_NodeMetadataCacheTtl(const QJsonValue& val);
QJsonValue toJson_NodeMetadataCacheTtl(const NodeMetadataCacheTtl& val);

struct ModelPack {
    std::optional<QString> id{};
    std::optional<QString> name{};
    std::optional<QString> title{};
    std::optional<QString> description{};
    std::optional<QString> category{};
    std::optional<std::vector<QString>> tags{};
    List<UnifiedModel> models{};
    std::optional<Nullable<double>> total_size{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Models = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ModelPack&) const = default;
    ModelPack withModels(List<UnifiedModel> value) const { ModelPack copy = *this; copy.models = std::move(value); copy.setOmitted(Field::Models, false); dropExtrasKey(copy.extras, QStringLiteral("models")); return copy; }

    static ModelPack fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return id.has_value() ? QString(*id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return name.has_value() ? QString(*name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString titleOr(const QString& fallback_ = {}) const { return title.has_value() ? QString(*title) : extras.value(QLatin1StringView("title")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return description.has_value() ? QString(*description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    QString categoryOr(const QString& fallback_ = {}) const { return category.has_value() ? QString(*category) : extras.value(QLatin1StringView("category")).toString(fallback_); }
    double total_sizeOr(double fallback_ = 0) const { return total_size.has_value() && total_size->value.has_value() ? double(*total_size->value) : extras.value(QLatin1StringView("total_size")).toDouble(fallback_); }
};

struct FalUnitPricing {
    QString endpoint_id{};
    double unit_price{};
    QString billing_unit{};
    QString currency{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { EndpointId = 0, UnitPrice = 1, BillingUnit = 2, Currency = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const FalUnitPricing&) const = default;
    FalUnitPricing withEndpointId(QString value) const { FalUnitPricing copy = *this; copy.endpoint_id = std::move(value); copy.setOmitted(Field::EndpointId, false); dropExtrasKey(copy.extras, QStringLiteral("endpoint_id")); return copy; }
    FalUnitPricing withUnitPrice(double value) const { FalUnitPricing copy = *this; copy.unit_price = std::move(value); copy.setOmitted(Field::UnitPrice, false); dropExtrasKey(copy.extras, QStringLiteral("unit_price")); return copy; }
    FalUnitPricing withBillingUnit(QString value) const { FalUnitPricing copy = *this; copy.billing_unit = std::move(value); copy.setOmitted(Field::BillingUnit, false); dropExtrasKey(copy.extras, QStringLiteral("billing_unit")); return copy; }
    FalUnitPricing withCurrency(QString value) const { FalUnitPricing copy = *this; copy.currency = std::move(value); copy.setOmitted(Field::Currency, false); dropExtrasKey(copy.extras, QStringLiteral("currency")); return copy; }

    static FalUnitPricing fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString endpoint_idOr(const QString& fallback_ = {}) const { return has(Field::EndpointId) ? QString(endpoint_id) : extras.value(QLatin1StringView("endpoint_id")).toString(fallback_); }
    double unit_priceOr(double fallback_ = 0) const { return has(Field::UnitPrice) ? double(unit_price) : extras.value(QLatin1StringView("unit_price")).toDouble(fallback_); }
    QString billing_unitOr(const QString& fallback_ = {}) const { return has(Field::BillingUnit) ? QString(billing_unit) : extras.value(QLatin1StringView("billing_unit")).toString(fallback_); }
    QString currencyOr(const QString& fallback_ = {}) const { return has(Field::Currency) ? QString(currency) : extras.value(QLatin1StringView("currency")).toString(fallback_); }
};

struct NodeMetadata {
    std::optional<AudioSink> audio_sink{};
    QString title{};
    QString description{};
    QString namespace_{};
    QString node_type{};
    std::optional<QString> layout{};
    std::optional<QString> body{};
    std::optional<List<Property>> properties{};
    std::optional<List<OutputSlot>> outputs{};
    std::optional<QString> primary_output{};
    std::optional<bool> auto_save_asset{};
    std::optional<List<UnifiedModel>> recommended_models{};
    std::optional<std::vector<QString>> inline_fields{};
    std::optional<std::vector<QString>> input_fields{};
    std::optional<std::vector<QString>> required_settings{};
    std::optional<bool> supports_dynamic_inputs{};
    std::optional<bool> is_streaming_output{};
    std::optional<InputMode> input_mode{};
    std::optional<Map<OutputCorrelation>> output_correlation{};
    std::optional<bool> supports_dynamic_outputs{};
    std::optional<List<PropertyTypeMetadata>> allowed_dynamic_slot_types{};
    std::optional<Box<NodeMetadataCacheTtl>> cache_ttl{};
    std::optional<NodeEffect> effect{};
    std::optional<bool> retry_safe{};
    std::optional<std::vector<QString>> append_static_inputs{};
    std::optional<List<ModelPack>> model_packs{};
    std::optional<Nullable<Box<FalUnitPricing>>> fal_unit_pricing{};
    std::optional<bool> deprecated{};
    std::optional<bool> hidden{};
    std::optional<QString> replaced_by{};
    std::optional<std::vector<NodePlatform>> platforms{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Title = 0, Description = 1, Namespace = 2, NodeType = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const NodeMetadata&) const = default;
    NodeMetadata withTitle(QString value) const { NodeMetadata copy = *this; copy.title = std::move(value); copy.setOmitted(Field::Title, false); dropExtrasKey(copy.extras, QStringLiteral("title")); return copy; }
    NodeMetadata withDescription(QString value) const { NodeMetadata copy = *this; copy.description = std::move(value); copy.setOmitted(Field::Description, false); dropExtrasKey(copy.extras, QStringLiteral("description")); return copy; }
    NodeMetadata withNamespace(QString value) const { NodeMetadata copy = *this; copy.namespace_ = std::move(value); copy.setOmitted(Field::Namespace, false); dropExtrasKey(copy.extras, QStringLiteral("namespace")); return copy; }
    NodeMetadata withNodeType(QString value) const { NodeMetadata copy = *this; copy.node_type = std::move(value); copy.setOmitted(Field::NodeType, false); dropExtrasKey(copy.extras, QStringLiteral("node_type")); return copy; }

    static NodeMetadata fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString audio_sinkOr(const QString& fallback_ = {}) const { return audio_sink.has_value() ? QString(toJsonString(*audio_sink)) : extras.value(QLatin1StringView("audio_sink")).toString(fallback_); }
    QString titleOr(const QString& fallback_ = {}) const { return has(Field::Title) ? QString(title) : extras.value(QLatin1StringView("title")).toString(fallback_); }
    QString descriptionOr(const QString& fallback_ = {}) const { return has(Field::Description) ? QString(description) : extras.value(QLatin1StringView("description")).toString(fallback_); }
    QString namespace_Or(const QString& fallback_ = {}) const { return has(Field::Namespace) ? QString(namespace_) : extras.value(QLatin1StringView("namespace")).toString(fallback_); }
    QString node_typeOr(const QString& fallback_ = {}) const { return has(Field::NodeType) ? QString(node_type) : extras.value(QLatin1StringView("node_type")).toString(fallback_); }
    QString layoutOr(const QString& fallback_ = {}) const { return layout.has_value() ? QString(*layout) : extras.value(QLatin1StringView("layout")).toString(fallback_); }
    QString bodyOr(const QString& fallback_ = {}) const { return body.has_value() ? QString(*body) : extras.value(QLatin1StringView("body")).toString(fallback_); }
    QString primary_outputOr(const QString& fallback_ = {}) const { return primary_output.has_value() ? QString(*primary_output) : extras.value(QLatin1StringView("primary_output")).toString(fallback_); }
    bool auto_save_assetOr(bool fallback_ = false) const { return auto_save_asset.has_value() ? bool(*auto_save_asset) : extras.value(QLatin1StringView("auto_save_asset")).toBool(fallback_); }
    bool supports_dynamic_inputsOr(bool fallback_ = false) const { return supports_dynamic_inputs.has_value() ? bool(*supports_dynamic_inputs) : extras.value(QLatin1StringView("supports_dynamic_inputs")).toBool(fallback_); }
    bool is_streaming_outputOr(bool fallback_ = false) const { return is_streaming_output.has_value() ? bool(*is_streaming_output) : extras.value(QLatin1StringView("is_streaming_output")).toBool(fallback_); }
    QString input_modeOr(const QString& fallback_ = {}) const { return input_mode.has_value() ? QString(toJsonString(*input_mode)) : extras.value(QLatin1StringView("input_mode")).toString(fallback_); }
    bool supports_dynamic_outputsOr(bool fallback_ = false) const { return supports_dynamic_outputs.has_value() ? bool(*supports_dynamic_outputs) : extras.value(QLatin1StringView("supports_dynamic_outputs")).toBool(fallback_); }
    QString effectOr(const QString& fallback_ = {}) const { return effect.has_value() ? QString(toJsonString(*effect)) : extras.value(QLatin1StringView("effect")).toString(fallback_); }
    bool retry_safeOr(bool fallback_ = false) const { return retry_safe.has_value() ? bool(*retry_safe) : extras.value(QLatin1StringView("retry_safe")).toBool(fallback_); }
    bool deprecatedOr(bool fallback_ = false) const { return deprecated.has_value() ? bool(*deprecated) : extras.value(QLatin1StringView("deprecated")).toBool(fallback_); }
    bool hiddenOr(bool fallback_ = false) const { return hidden.has_value() ? bool(*hidden) : extras.value(QLatin1StringView("hidden")).toBool(fallback_); }
    QString replaced_byOr(const QString& fallback_ = {}) const { return replaced_by.has_value() ? QString(*replaced_by) : extras.value(QLatin1StringView("replaced_by")).toString(fallback_); }
};

struct ValidationIssue {
    QString node_id{};
    std::optional<Nullable<QString>> node_type{};
    QString property{};
    QString message{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { NodeId = 0, Property = 1, Message = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ValidationIssue&) const = default;
    ValidationIssue withNodeId(QString value) const { ValidationIssue copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    ValidationIssue withProperty(QString value) const { ValidationIssue copy = *this; copy.property = std::move(value); copy.setOmitted(Field::Property, false); dropExtrasKey(copy.extras, QStringLiteral("property")); return copy; }
    ValidationIssue withMessage(QString value) const { ValidationIssue copy = *this; copy.message = std::move(value); copy.setOmitted(Field::Message, false); dropExtrasKey(copy.extras, QStringLiteral("message")); return copy; }

    static ValidationIssue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString node_typeOr(const QString& fallback_ = {}) const { return node_type.has_value() && node_type->value.has_value() ? QString(*node_type->value) : extras.value(QLatin1StringView("node_type")).toString(fallback_); }
    QString propertyOr(const QString& fallback_ = {}) const { return has(Field::Property) ? QString(property) : extras.value(QLatin1StringView("property")).toString(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return has(Field::Message) ? QString(message) : extras.value(QLatin1StringView("message")).toString(fallback_); }
};

struct MissingPackDetailsPacksItem {
    QString id{};
    QString npm{};
    QString version{};
    double installBytes{};
    std::vector<QString> requires_{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, Npm = 1, Version = 2, InstallBytes = 3, Requires = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MissingPackDetailsPacksItem&) const = default;
    MissingPackDetailsPacksItem withId(QString value) const { MissingPackDetailsPacksItem copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    MissingPackDetailsPacksItem withNpm(QString value) const { MissingPackDetailsPacksItem copy = *this; copy.npm = std::move(value); copy.setOmitted(Field::Npm, false); dropExtrasKey(copy.extras, QStringLiteral("npm")); return copy; }
    MissingPackDetailsPacksItem withVersion(QString value) const { MissingPackDetailsPacksItem copy = *this; copy.version = std::move(value); copy.setOmitted(Field::Version, false); dropExtrasKey(copy.extras, QStringLiteral("version")); return copy; }
    MissingPackDetailsPacksItem withInstallBytes(double value) const { MissingPackDetailsPacksItem copy = *this; copy.installBytes = std::move(value); copy.setOmitted(Field::InstallBytes, false); dropExtrasKey(copy.extras, QStringLiteral("installBytes")); return copy; }
    MissingPackDetailsPacksItem withRequires(std::vector<QString> value) const { MissingPackDetailsPacksItem copy = *this; copy.requires_ = std::move(value); copy.setOmitted(Field::Requires, false); dropExtrasKey(copy.extras, QStringLiteral("requires")); return copy; }

    static MissingPackDetailsPacksItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString npmOr(const QString& fallback_ = {}) const { return has(Field::Npm) ? QString(npm) : extras.value(QLatin1StringView("npm")).toString(fallback_); }
    QString versionOr(const QString& fallback_ = {}) const { return has(Field::Version) ? QString(version) : extras.value(QLatin1StringView("version")).toString(fallback_); }
    double installBytesOr(double fallback_ = 0) const { return has(Field::InstallBytes) ? double(installBytes) : extras.value(QLatin1StringView("installBytes")).toDouble(fallback_); }
};

struct MissingPackInstallTrue {
    bool supported{};
    std::nullptr_t reason{};
    std::optional<QString> command{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Supported = 0, Reason = 1, Command = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MissingPackInstallTrue&) const = default;
    MissingPackInstallTrue withSupported(bool value) const { MissingPackInstallTrue copy = *this; copy.supported = std::move(value); copy.setOmitted(Field::Supported, false); dropExtrasKey(copy.extras, QStringLiteral("supported")); return copy; }
    MissingPackInstallTrue withReason(std::nullptr_t value) const { MissingPackInstallTrue copy = *this; copy.reason = std::move(value); copy.setOmitted(Field::Reason, false); dropExtrasKey(copy.extras, QStringLiteral("reason")); return copy; }
    MissingPackInstallTrue withCommand(std::optional<QString> value) const { MissingPackInstallTrue copy = *this; copy.command = std::move(value); copy.setOmitted(Field::Command, false); dropExtrasKey(copy.extras, QStringLiteral("command")); return copy; }

    static MissingPackInstallTrue fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool supportedOr(bool fallback_ = false) const { return has(Field::Supported) ? bool(supported) : extras.value(QLatin1StringView("supported")).toBool(fallback_); }
    QString commandOr(const QString& fallback_ = {}) const { return has(Field::Command) && command.has_value() ? QString(*command) : extras.value(QLatin1StringView("command")).toString(fallback_); }
};

struct MissingPackInstallFalse {
    bool supported{};
    QString reason{};
    std::nullptr_t command{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Supported = 0, Reason = 1, Command = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MissingPackInstallFalse&) const = default;
    MissingPackInstallFalse withSupported(bool value) const { MissingPackInstallFalse copy = *this; copy.supported = std::move(value); copy.setOmitted(Field::Supported, false); dropExtrasKey(copy.extras, QStringLiteral("supported")); return copy; }
    MissingPackInstallFalse withReason(QString value) const { MissingPackInstallFalse copy = *this; copy.reason = std::move(value); copy.setOmitted(Field::Reason, false); dropExtrasKey(copy.extras, QStringLiteral("reason")); return copy; }
    MissingPackInstallFalse withCommand(std::nullptr_t value) const { MissingPackInstallFalse copy = *this; copy.command = std::move(value); copy.setOmitted(Field::Command, false); dropExtrasKey(copy.extras, QStringLiteral("command")); return copy; }

    static MissingPackInstallFalse fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    bool supportedOr(bool fallback_ = false) const { return has(Field::Supported) ? bool(supported) : extras.value(QLatin1StringView("supported")).toBool(fallback_); }
    QString reasonOr(const QString& fallback_ = {}) const { return has(Field::Reason) ? QString(reason) : extras.value(QLatin1StringView("reason")).toString(fallback_); }
};

using MissingPackInstall = std::variant<MissingPackInstallTrue, MissingPackInstallFalse, QJsonValue>;
MissingPackInstall fromJson_MissingPackInstall(const QJsonValue& val);
QJsonValue toJson_MissingPackInstall(const MissingPackInstall& val);

struct MissingPackDetails {
    QString error{};
    List<MissingPackDetailsPacksItem> packs{};
    std::vector<QString> runtimeLibraries{};
    std::vector<QString> nodeTypes{};
    MissingPackInstall install{};
    bool restartRequired{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Error = 0, Packs = 1, RuntimeLibraries = 2, NodeTypes = 3, Install = 4, RestartRequired = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MissingPackDetails&) const = default;
    MissingPackDetails withError(QString value) const { MissingPackDetails copy = *this; copy.error = std::move(value); copy.setOmitted(Field::Error, false); dropExtrasKey(copy.extras, QStringLiteral("error")); return copy; }
    MissingPackDetails withPacks(List<MissingPackDetailsPacksItem> value) const { MissingPackDetails copy = *this; copy.packs = std::move(value); copy.setOmitted(Field::Packs, false); dropExtrasKey(copy.extras, QStringLiteral("packs")); return copy; }
    MissingPackDetails withRuntimeLibraries(std::vector<QString> value) const { MissingPackDetails copy = *this; copy.runtimeLibraries = std::move(value); copy.setOmitted(Field::RuntimeLibraries, false); dropExtrasKey(copy.extras, QStringLiteral("runtimeLibraries")); return copy; }
    MissingPackDetails withNodeTypes(std::vector<QString> value) const { MissingPackDetails copy = *this; copy.nodeTypes = std::move(value); copy.setOmitted(Field::NodeTypes, false); dropExtrasKey(copy.extras, QStringLiteral("nodeTypes")); return copy; }
    MissingPackDetails withInstall(MissingPackInstall value) const { MissingPackDetails copy = *this; copy.install = std::move(value); copy.setOmitted(Field::Install, false); dropExtrasKey(copy.extras, QStringLiteral("install")); return copy; }
    MissingPackDetails withRestartRequired(bool value) const { MissingPackDetails copy = *this; copy.restartRequired = std::move(value); copy.setOmitted(Field::RestartRequired, false); dropExtrasKey(copy.extras, QStringLiteral("restartRequired")); return copy; }

    static MissingPackDetails fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString errorOr(const QString& fallback_ = {}) const { return has(Field::Error) ? QString(error) : extras.value(QLatin1StringView("error")).toString(fallback_); }
    bool restartRequiredOr(bool fallback_ = false) const { return has(Field::RestartRequired) ? bool(restartRequired) : extras.value(QLatin1StringView("restartRequired")).toBool(fallback_); }
};

struct JobUpdate {
    QString type{};
    QString status{};
    std::optional<Nullable<QString>> job_id{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> message{};
    std::optional<Nullable<QJsonValue>> result{};
    std::optional<Nullable<QString>> error{};
    std::optional<Nullable<QString>> traceback{};
    std::optional<Nullable<double>> duration{};
    std::optional<Nullable<double>> queue_position{};
    std::optional<Nullable<List<ValidationIssue>>> validation_issues{};
    std::optional<Nullable<QString>> error_code{};
    std::optional<Nullable<Box<MissingPackDetails>>> missing_pack{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Status = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const JobUpdate&) const = default;
    JobUpdate withType(QString value) const { JobUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    JobUpdate withStatus(QString value) const { JobUpdate copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static JobUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(status) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return message.has_value() && message->value.has_value() ? QString(*message->value) : extras.value(QLatin1StringView("message")).toString(fallback_); }
    QString errorOr(const QString& fallback_ = {}) const { return error.has_value() && error->value.has_value() ? QString(*error->value) : extras.value(QLatin1StringView("error")).toString(fallback_); }
    QString tracebackOr(const QString& fallback_ = {}) const { return traceback.has_value() && traceback->value.has_value() ? QString(*traceback->value) : extras.value(QLatin1StringView("traceback")).toString(fallback_); }
    double durationOr(double fallback_ = 0) const { return duration.has_value() && duration->value.has_value() ? double(*duration->value) : extras.value(QLatin1StringView("duration")).toDouble(fallback_); }
    double queue_positionOr(double fallback_ = 0) const { return queue_position.has_value() && queue_position->value.has_value() ? double(*queue_position->value) : extras.value(QLatin1StringView("queue_position")).toDouble(fallback_); }
    QString error_codeOr(const QString& fallback_ = {}) const { return error_code.has_value() && error_code->value.has_value() ? QString(*error_code->value) : extras.value(QLatin1StringView("error_code")).toString(fallback_); }
};

struct MissingRuntimeDetails {
    MissingRuntimeDetailsRuntimePackage runtimePackage{};
    QString missing{};
    MissingRuntimeDetailsReason reason{};
    std::optional<QString> managed{};
    std::optional<QString> bringYourOwn{};
    std::optional<QString> restart{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { RuntimePackage = 0, Missing = 1, Reason = 2, Managed = 3, BringYourOwn = 4, Restart = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const MissingRuntimeDetails&) const = default;
    MissingRuntimeDetails withRuntimePackage(MissingRuntimeDetailsRuntimePackage value) const { MissingRuntimeDetails copy = *this; copy.runtimePackage = std::move(value); copy.setOmitted(Field::RuntimePackage, false); dropExtrasKey(copy.extras, QStringLiteral("runtimePackage")); return copy; }
    MissingRuntimeDetails withMissing(QString value) const { MissingRuntimeDetails copy = *this; copy.missing = std::move(value); copy.setOmitted(Field::Missing, false); dropExtrasKey(copy.extras, QStringLiteral("missing")); return copy; }
    MissingRuntimeDetails withReason(MissingRuntimeDetailsReason value) const { MissingRuntimeDetails copy = *this; copy.reason = std::move(value); copy.setOmitted(Field::Reason, false); dropExtrasKey(copy.extras, QStringLiteral("reason")); return copy; }
    MissingRuntimeDetails withManaged(std::optional<QString> value) const { MissingRuntimeDetails copy = *this; copy.managed = std::move(value); copy.setOmitted(Field::Managed, false); dropExtrasKey(copy.extras, QStringLiteral("managed")); return copy; }
    MissingRuntimeDetails withBringYourOwn(std::optional<QString> value) const { MissingRuntimeDetails copy = *this; copy.bringYourOwn = std::move(value); copy.setOmitted(Field::BringYourOwn, false); dropExtrasKey(copy.extras, QStringLiteral("bringYourOwn")); return copy; }
    MissingRuntimeDetails withRestart(std::optional<QString> value) const { MissingRuntimeDetails copy = *this; copy.restart = std::move(value); copy.setOmitted(Field::Restart, false); dropExtrasKey(copy.extras, QStringLiteral("restart")); return copy; }

    static MissingRuntimeDetails fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString runtimePackageOr(const QString& fallback_ = {}) const { return has(Field::RuntimePackage) ? QString(toJsonString(runtimePackage)) : extras.value(QLatin1StringView("runtimePackage")).toString(fallback_); }
    QString missingOr(const QString& fallback_ = {}) const { return has(Field::Missing) ? QString(missing) : extras.value(QLatin1StringView("missing")).toString(fallback_); }
    QString reasonOr(const QString& fallback_ = {}) const { return has(Field::Reason) ? QString(toJsonString(reason)) : extras.value(QLatin1StringView("reason")).toString(fallback_); }
    QString managedOr(const QString& fallback_ = {}) const { return has(Field::Managed) && managed.has_value() ? QString(*managed) : extras.value(QLatin1StringView("managed")).toString(fallback_); }
    QString bringYourOwnOr(const QString& fallback_ = {}) const { return has(Field::BringYourOwn) && bringYourOwn.has_value() ? QString(*bringYourOwn) : extras.value(QLatin1StringView("bringYourOwn")).toString(fallback_); }
    QString restartOr(const QString& fallback_ = {}) const { return has(Field::Restart) && restart.has_value() ? QString(*restart) : extras.value(QLatin1StringView("restart")).toString(fallback_); }
};

struct NodeErrorDetail {
    QString code{};
    std::optional<Nullable<QString>> runtime_package{};
    std::optional<Nullable<Box<MissingRuntimeDetails>>> missing_runtime{};
    std::optional<Nullable<Box<MissingPackDetails>>> missing_pack{};
    std::optional<Nullable<QString>> provider{};
    std::optional<Nullable<QString>> secret_key{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Code = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const NodeErrorDetail&) const = default;
    NodeErrorDetail withCode(QString value) const { NodeErrorDetail copy = *this; copy.code = std::move(value); copy.setOmitted(Field::Code, false); dropExtrasKey(copy.extras, QStringLiteral("code")); return copy; }

    static NodeErrorDetail fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString codeOr(const QString& fallback_ = {}) const { return has(Field::Code) ? QString(code) : extras.value(QLatin1StringView("code")).toString(fallback_); }
    QString runtime_packageOr(const QString& fallback_ = {}) const { return runtime_package.has_value() && runtime_package->value.has_value() ? QString(*runtime_package->value) : extras.value(QLatin1StringView("runtime_package")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() && provider->value.has_value() ? QString(*provider->value) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString secret_keyOr(const QString& fallback_ = {}) const { return secret_key.has_value() && secret_key->value.has_value() ? QString(*secret_key->value) : extras.value(QLatin1StringView("secret_key")).toString(fallback_); }
};

struct ProviderCost {
    QString provider{};
    double amount{};
    QString unit{};
    std::optional<Nullable<QString>> model{};
    std::optional<Nullable<QString>> billing_unit{};
    std::optional<Nullable<double>> quantity{};
    std::optional<Nullable<double>> unit_price{};
    std::optional<Nullable<QString>> currency{};
    std::optional<Nullable<double>> input_tokens{};
    std::optional<Nullable<double>> output_tokens{};
    std::optional<Nullable<double>> cached_tokens{};
    std::optional<Nullable<QString>> provider_request_id{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Provider = 0, Amount = 1, Unit = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProviderCost&) const = default;
    ProviderCost withProvider(QString value) const { ProviderCost copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ProviderCost withAmount(double value) const { ProviderCost copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }
    ProviderCost withUnit(QString value) const { ProviderCost copy = *this; copy.unit = std::move(value); copy.setOmitted(Field::Unit, false); dropExtrasKey(copy.extras, QStringLiteral("unit")); return copy; }

    static ProviderCost fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    QString unitOr(const QString& fallback_ = {}) const { return has(Field::Unit) ? QString(unit) : extras.value(QLatin1StringView("unit")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() && model->value.has_value() ? QString(*model->value) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString billing_unitOr(const QString& fallback_ = {}) const { return billing_unit.has_value() && billing_unit->value.has_value() ? QString(*billing_unit->value) : extras.value(QLatin1StringView("billing_unit")).toString(fallback_); }
    double quantityOr(double fallback_ = 0) const { return quantity.has_value() && quantity->value.has_value() ? double(*quantity->value) : extras.value(QLatin1StringView("quantity")).toDouble(fallback_); }
    double unit_priceOr(double fallback_ = 0) const { return unit_price.has_value() && unit_price->value.has_value() ? double(*unit_price->value) : extras.value(QLatin1StringView("unit_price")).toDouble(fallback_); }
    QString currencyOr(const QString& fallback_ = {}) const { return currency.has_value() && currency->value.has_value() ? QString(*currency->value) : extras.value(QLatin1StringView("currency")).toString(fallback_); }
    double input_tokensOr(double fallback_ = 0) const { return input_tokens.has_value() && input_tokens->value.has_value() ? double(*input_tokens->value) : extras.value(QLatin1StringView("input_tokens")).toDouble(fallback_); }
    double output_tokensOr(double fallback_ = 0) const { return output_tokens.has_value() && output_tokens->value.has_value() ? double(*output_tokens->value) : extras.value(QLatin1StringView("output_tokens")).toDouble(fallback_); }
    double cached_tokensOr(double fallback_ = 0) const { return cached_tokens.has_value() && cached_tokens->value.has_value() ? double(*cached_tokens->value) : extras.value(QLatin1StringView("cached_tokens")).toDouble(fallback_); }
    QString provider_request_idOr(const QString& fallback_ = {}) const { return provider_request_id.has_value() && provider_request_id->value.has_value() ? QString(*provider_request_id->value) : extras.value(QLatin1StringView("provider_request_id")).toString(fallback_); }
};

struct NodeUpdate {
    QString type{};
    QString node_id{};
    QString node_name{};
    QString node_type{};
    QString status{};
    std::optional<Nullable<QString>> error{};
    std::optional<Nullable<Box<NodeErrorDetail>>> error_detail{};
    std::optional<Nullable<QJsonValue>> result{};
    std::optional<Nullable<QJsonValue>> properties{};
    std::optional<Nullable<Box<ProviderCost>>> provider_cost{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, NodeName = 2, NodeType = 3, Status = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const NodeUpdate&) const = default;
    NodeUpdate withType(QString value) const { NodeUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    NodeUpdate withNodeId(QString value) const { NodeUpdate copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    NodeUpdate withNodeName(QString value) const { NodeUpdate copy = *this; copy.node_name = std::move(value); copy.setOmitted(Field::NodeName, false); dropExtrasKey(copy.extras, QStringLiteral("node_name")); return copy; }
    NodeUpdate withNodeType(QString value) const { NodeUpdate copy = *this; copy.node_type = std::move(value); copy.setOmitted(Field::NodeType, false); dropExtrasKey(copy.extras, QStringLiteral("node_type")); return copy; }
    NodeUpdate withStatus(QString value) const { NodeUpdate copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static NodeUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString node_nameOr(const QString& fallback_ = {}) const { return has(Field::NodeName) ? QString(node_name) : extras.value(QLatin1StringView("node_name")).toString(fallback_); }
    QString node_typeOr(const QString& fallback_ = {}) const { return has(Field::NodeType) ? QString(node_type) : extras.value(QLatin1StringView("node_type")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(status) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    QString errorOr(const QString& fallback_ = {}) const { return error.has_value() && error->value.has_value() ? QString(*error->value) : extras.value(QLatin1StringView("error")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
};

struct EdgeUpdate {
    QString type{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    QString edge_id{};
    QString status{};
    std::optional<Nullable<double>> counter{};
    QJsonObject extras;
    std::bitset<3> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, EdgeId = 1, Status = 2 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const EdgeUpdate&) const = default;
    EdgeUpdate withType(QString value) const { EdgeUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    EdgeUpdate withEdgeId(QString value) const { EdgeUpdate copy = *this; copy.edge_id = std::move(value); copy.setOmitted(Field::EdgeId, false); dropExtrasKey(copy.extras, QStringLiteral("edge_id")); return copy; }
    EdgeUpdate withStatus(QString value) const { EdgeUpdate copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static EdgeUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString edge_idOr(const QString& fallback_ = {}) const { return has(Field::EdgeId) ? QString(edge_id) : extras.value(QLatin1StringView("edge_id")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(status) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    double counterOr(double fallback_ = 0) const { return counter.has_value() && counter->value.has_value() ? double(*counter->value) : extras.value(QLatin1StringView("counter")).toDouble(fallback_); }
};

struct NodeProgress {
    QString type{};
    QString node_id{};
    double progress{};
    double total{};
    std::optional<QString> chunk{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, Progress = 2, Total = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const NodeProgress&) const = default;
    NodeProgress withType(QString value) const { NodeProgress copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    NodeProgress withNodeId(QString value) const { NodeProgress copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    NodeProgress withProgress(double value) const { NodeProgress copy = *this; copy.progress = std::move(value); copy.setOmitted(Field::Progress, false); dropExtrasKey(copy.extras, QStringLiteral("progress")); return copy; }
    NodeProgress withTotal(double value) const { NodeProgress copy = *this; copy.total = std::move(value); copy.setOmitted(Field::Total, false); dropExtrasKey(copy.extras, QStringLiteral("total")); return copy; }

    static NodeProgress fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    double progressOr(double fallback_ = 0) const { return has(Field::Progress) ? double(progress) : extras.value(QLatin1StringView("progress")).toDouble(fallback_); }
    double totalOr(double fallback_ = 0) const { return has(Field::Total) ? double(total) : extras.value(QLatin1StringView("total")).toDouble(fallback_); }
    QString chunkOr(const QString& fallback_ = {}) const { return chunk.has_value() ? QString(*chunk) : extras.value(QLatin1StringView("chunk")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
};

struct OutputUpdate {
    QString type{};
    QString node_id{};
    QString node_name{};
    QString output_name{};
    QJsonValue value{};
    QString output_type{};
    QJsonValue metadata{};
    std::optional<OutputUpdateDisposition> disposition{};
    std::optional<bool> done{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, NodeName = 2, OutputName = 3, Value = 4, OutputType = 5, Metadata = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const OutputUpdate&) const = default;
    OutputUpdate withType(QString value) const { OutputUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    OutputUpdate withNodeId(QString value) const { OutputUpdate copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    OutputUpdate withNodeName(QString value) const { OutputUpdate copy = *this; copy.node_name = std::move(value); copy.setOmitted(Field::NodeName, false); dropExtrasKey(copy.extras, QStringLiteral("node_name")); return copy; }
    OutputUpdate withOutputName(QString value) const { OutputUpdate copy = *this; copy.output_name = std::move(value); copy.setOmitted(Field::OutputName, false); dropExtrasKey(copy.extras, QStringLiteral("output_name")); return copy; }
    OutputUpdate withValue(QJsonValue value) const { OutputUpdate copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }
    OutputUpdate withOutputType(QString value) const { OutputUpdate copy = *this; copy.output_type = std::move(value); copy.setOmitted(Field::OutputType, false); dropExtrasKey(copy.extras, QStringLiteral("output_type")); return copy; }
    OutputUpdate withMetadata(QJsonValue value) const { OutputUpdate copy = *this; copy.metadata = std::move(value); copy.setOmitted(Field::Metadata, false); dropExtrasKey(copy.extras, QStringLiteral("metadata")); return copy; }

    static OutputUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString node_nameOr(const QString& fallback_ = {}) const { return has(Field::NodeName) ? QString(node_name) : extras.value(QLatin1StringView("node_name")).toString(fallback_); }
    QString output_nameOr(const QString& fallback_ = {}) const { return has(Field::OutputName) ? QString(output_name) : extras.value(QLatin1StringView("output_name")).toString(fallback_); }
    QString output_typeOr(const QString& fallback_ = {}) const { return has(Field::OutputType) ? QString(output_type) : extras.value(QLatin1StringView("output_type")).toString(fallback_); }
    QString dispositionOr(const QString& fallback_ = {}) const { return disposition.has_value() ? QString(toJsonString(*disposition)) : extras.value(QLatin1StringView("disposition")).toString(fallback_); }
    bool doneOr(bool fallback_ = false) const { return done.has_value() ? bool(*done) : extras.value(QLatin1StringView("done")).toBool(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
};

struct SaveUpdate {
    QString type{};
    QString node_id{};
    QString name{};
    QJsonValue value{};
    QString output_type{};
    QJsonValue metadata{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, Name = 2, Value = 3, OutputType = 4, Metadata = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const SaveUpdate&) const = default;
    SaveUpdate withType(QString value) const { SaveUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    SaveUpdate withNodeId(QString value) const { SaveUpdate copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    SaveUpdate withName(QString value) const { SaveUpdate copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    SaveUpdate withValue(QJsonValue value) const { SaveUpdate copy = *this; copy.value = std::move(value); copy.setOmitted(Field::Value, false); dropExtrasKey(copy.extras, QStringLiteral("value")); return copy; }
    SaveUpdate withOutputType(QString value) const { SaveUpdate copy = *this; copy.output_type = std::move(value); copy.setOmitted(Field::OutputType, false); dropExtrasKey(copy.extras, QStringLiteral("output_type")); return copy; }
    SaveUpdate withMetadata(QJsonValue value) const { SaveUpdate copy = *this; copy.metadata = std::move(value); copy.setOmitted(Field::Metadata, false); dropExtrasKey(copy.extras, QStringLiteral("metadata")); return copy; }

    static SaveUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString output_typeOr(const QString& fallback_ = {}) const { return has(Field::OutputType) ? QString(output_type) : extras.value(QLatin1StringView("output_type")).toString(fallback_); }
};

struct GenerationComplete {
    QString type{};
    QString node_id{};
    QString node_name{};
    QString node_type{};
    std::optional<double> index{};
    QJsonValue outputs{};
    std::optional<Nullable<QJsonValue>> properties{};
    std::optional<Nullable<QString>> job_id{};
    std::optional<Nullable<QString>> workflow_id{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, NodeName = 2, NodeType = 3, Outputs = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GenerationComplete&) const = default;
    GenerationComplete withType(QString value) const { GenerationComplete copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    GenerationComplete withNodeId(QString value) const { GenerationComplete copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    GenerationComplete withNodeName(QString value) const { GenerationComplete copy = *this; copy.node_name = std::move(value); copy.setOmitted(Field::NodeName, false); dropExtrasKey(copy.extras, QStringLiteral("node_name")); return copy; }
    GenerationComplete withNodeType(QString value) const { GenerationComplete copy = *this; copy.node_type = std::move(value); copy.setOmitted(Field::NodeType, false); dropExtrasKey(copy.extras, QStringLiteral("node_type")); return copy; }
    GenerationComplete withOutputs(QJsonValue value) const { GenerationComplete copy = *this; copy.outputs = std::move(value); copy.setOmitted(Field::Outputs, false); dropExtrasKey(copy.extras, QStringLiteral("outputs")); return copy; }

    static GenerationComplete fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString node_nameOr(const QString& fallback_ = {}) const { return has(Field::NodeName) ? QString(node_name) : extras.value(QLatin1StringView("node_name")).toString(fallback_); }
    QString node_typeOr(const QString& fallback_ = {}) const { return has(Field::NodeType) ? QString(node_type) : extras.value(QLatin1StringView("node_type")).toString(fallback_); }
    double indexOr(double fallback_ = 0) const { return index.has_value() ? double(*index) : extras.value(QLatin1StringView("index")).toDouble(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
};

struct LogUpdate {
    QString type{};
    QString node_id{};
    QString node_name{};
    QString content{};
    Severity severity{};
    std::optional<Nullable<QString>> workflow_id{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, NodeName = 2, Content = 3, Severity = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const LogUpdate&) const = default;
    LogUpdate withType(QString value) const { LogUpdate copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    LogUpdate withNodeId(QString value) const { LogUpdate copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    LogUpdate withNodeName(QString value) const { LogUpdate copy = *this; copy.node_name = std::move(value); copy.setOmitted(Field::NodeName, false); dropExtrasKey(copy.extras, QStringLiteral("node_name")); return copy; }
    LogUpdate withContent(QString value) const { LogUpdate copy = *this; copy.content = std::move(value); copy.setOmitted(Field::Content, false); dropExtrasKey(copy.extras, QStringLiteral("content")); return copy; }
    LogUpdate withSeverity(Severity value) const { LogUpdate copy = *this; copy.severity = std::move(value); copy.setOmitted(Field::Severity, false); dropExtrasKey(copy.extras, QStringLiteral("severity")); return copy; }

    static LogUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString node_nameOr(const QString& fallback_ = {}) const { return has(Field::NodeName) ? QString(node_name) : extras.value(QLatin1StringView("node_name")).toString(fallback_); }
    QString contentOr(const QString& fallback_ = {}) const { return has(Field::Content) ? QString(content) : extras.value(QLatin1StringView("content")).toString(fallback_); }
    QString severityOr(const QString& fallback_ = {}) const { return has(Field::Severity) ? QString(toJsonString(severity)) : extras.value(QLatin1StringView("severity")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
};

struct Notification {
    QString type{};
    QString node_id{};
    QString content{};
    Severity severity{};
    std::optional<Nullable<QString>> workflow_id{};
    QJsonObject extras;
    std::bitset<4> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, NodeId = 1, Content = 2, Severity = 3 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const Notification&) const = default;
    Notification withType(QString value) const { Notification copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    Notification withNodeId(QString value) const { Notification copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    Notification withContent(QString value) const { Notification copy = *this; copy.content = std::move(value); copy.setOmitted(Field::Content, false); dropExtrasKey(copy.extras, QStringLiteral("content")); return copy; }
    Notification withSeverity(Severity value) const { Notification copy = *this; copy.severity = std::move(value); copy.setOmitted(Field::Severity, false); dropExtrasKey(copy.extras, QStringLiteral("severity")); return copy; }

    static Notification fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString contentOr(const QString& fallback_ = {}) const { return has(Field::Content) ? QString(content) : extras.value(QLatin1StringView("content")).toString(fallback_); }
    QString severityOr(const QString& fallback_ = {}) const { return has(Field::Severity) ? QString(toJsonString(severity)) : extras.value(QLatin1StringView("severity")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
};

struct ErrorMessage {
    QString type{};
    QString message{};
    std::optional<Nullable<QString>> thread_id{};
    std::optional<Nullable<QString>> workflow_id{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Message = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ErrorMessage&) const = default;
    ErrorMessage withType(QString value) const { ErrorMessage copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ErrorMessage withMessage(QString value) const { ErrorMessage copy = *this; copy.message = std::move(value); copy.setOmitted(Field::Message, false); dropExtrasKey(copy.extras, QStringLiteral("message")); return copy; }

    static ErrorMessage fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return has(Field::Message) ? QString(message) : extras.value(QLatin1StringView("message")).toString(fallback_); }
    QString thread_idOr(const QString& fallback_ = {}) const { return thread_id.has_value() && thread_id->value.has_value() ? QString(*thread_id->value) : extras.value(QLatin1StringView("thread_id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
};

struct WireChunkContentMetadata {
    std::optional<double> sample_rate{};
    std::optional<double> channels{};
    std::optional<QString> encoding{};
    QJsonObject extras;

    bool operator==(const WireChunkContentMetadata&) const = default;

    static WireChunkContentMetadata fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double sample_rateOr(double fallback_ = 0) const { return sample_rate.has_value() ? double(*sample_rate) : extras.value(QLatin1StringView("sample_rate")).toDouble(fallback_); }
    double channelsOr(double fallback_ = 0) const { return channels.has_value() ? double(*channels) : extras.value(QLatin1StringView("channels")).toDouble(fallback_); }
    QString encodingOr(const QString& fallback_ = {}) const { return encoding.has_value() ? QString(*encoding) : extras.value(QLatin1StringView("encoding")).toString(fallback_); }
};

struct WireChunk {
    QString type{};
    std::optional<Nullable<QString>> node_id{};
    std::optional<Nullable<QString>> thread_id{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    std::optional<ContentType> content_type{};
    QString content{};
    std::optional<Box<WireChunkContentMetadata>> content_metadata{};
    std::optional<bool> done{};
    std::optional<bool> thinking{};
    std::optional<Nullable<QString>> parent_tool_call_id{};
    std::optional<Nullable<double>> subtask_depth{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Content = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const WireChunk&) const = default;
    WireChunk withType(QString value) const { WireChunk copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    WireChunk withContent(QString value) const { WireChunk copy = *this; copy.content = std::move(value); copy.setOmitted(Field::Content, false); dropExtrasKey(copy.extras, QStringLiteral("content")); return copy; }

    static WireChunk fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return node_id.has_value() && node_id->value.has_value() ? QString(*node_id->value) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString thread_idOr(const QString& fallback_ = {}) const { return thread_id.has_value() && thread_id->value.has_value() ? QString(*thread_id->value) : extras.value(QLatin1StringView("thread_id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString content_typeOr(const QString& fallback_ = {}) const { return content_type.has_value() ? QString(toJsonString(*content_type)) : extras.value(QLatin1StringView("content_type")).toString(fallback_); }
    QString contentOr(const QString& fallback_ = {}) const { return has(Field::Content) ? QString(content) : extras.value(QLatin1StringView("content")).toString(fallback_); }
    bool doneOr(bool fallback_ = false) const { return done.has_value() ? bool(*done) : extras.value(QLatin1StringView("done")).toBool(fallback_); }
    bool thinkingOr(bool fallback_ = false) const { return thinking.has_value() ? bool(*thinking) : extras.value(QLatin1StringView("thinking")).toBool(fallback_); }
    QString parent_tool_call_idOr(const QString& fallback_ = {}) const { return parent_tool_call_id.has_value() && parent_tool_call_id->value.has_value() ? QString(*parent_tool_call_id->value) : extras.value(QLatin1StringView("parent_tool_call_id")).toString(fallback_); }
    double subtask_depthOr(double fallback_ = 0) const { return subtask_depth.has_value() && subtask_depth->value.has_value() ? double(*subtask_depth->value) : extras.value(QLatin1StringView("subtask_depth")).toDouble(fallback_); }
};

struct GenerationOrigin {
    GenerationSurface surface{};
    std::optional<Nullable<QString>> thread_id{};
    std::optional<Nullable<QString>> tool_call_id{};
    std::optional<Nullable<QString>> job_id{};
    std::optional<Nullable<QString>> node_id{};
    std::optional<Nullable<QString>> request_id{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Surface = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GenerationOrigin&) const = default;
    GenerationOrigin withSurface(GenerationSurface value) const { GenerationOrigin copy = *this; copy.surface = std::move(value); copy.setOmitted(Field::Surface, false); dropExtrasKey(copy.extras, QStringLiteral("surface")); return copy; }

    static GenerationOrigin fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString surfaceOr(const QString& fallback_ = {}) const { return has(Field::Surface) ? QString(toJsonString(surface)) : extras.value(QLatin1StringView("surface")).toString(fallback_); }
    QString thread_idOr(const QString& fallback_ = {}) const { return thread_id.has_value() && thread_id->value.has_value() ? QString(*thread_id->value) : extras.value(QLatin1StringView("thread_id")).toString(fallback_); }
    QString tool_call_idOr(const QString& fallback_ = {}) const { return tool_call_id.has_value() && tool_call_id->value.has_value() ? QString(*tool_call_id->value) : extras.value(QLatin1StringView("tool_call_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return node_id.has_value() && node_id->value.has_value() ? QString(*node_id->value) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString request_idOr(const QString& fallback_ = {}) const { return request_id.has_value() && request_id->value.has_value() ? QString(*request_id->value) : extras.value(QLatin1StringView("request_id")).toString(fallback_); }
};

struct GenerationReceiptCost {
    double amount{};
    std::optional<Nullable<QString>> currency{};
    std::optional<Nullable<QString>> billing_unit{};
    std::optional<Nullable<double>> quantity{};
    std::optional<Nullable<double>> unit_price{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Amount = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const GenerationReceiptCost&) const = default;
    GenerationReceiptCost withAmount(double value) const { GenerationReceiptCost copy = *this; copy.amount = std::move(value); copy.setOmitted(Field::Amount, false); dropExtrasKey(copy.extras, QStringLiteral("amount")); return copy; }

    static GenerationReceiptCost fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    double amountOr(double fallback_ = 0) const { return has(Field::Amount) ? double(amount) : extras.value(QLatin1StringView("amount")).toDouble(fallback_); }
    QString currencyOr(const QString& fallback_ = {}) const { return currency.has_value() && currency->value.has_value() ? QString(*currency->value) : extras.value(QLatin1StringView("currency")).toString(fallback_); }
    QString billing_unitOr(const QString& fallback_ = {}) const { return billing_unit.has_value() && billing_unit->value.has_value() ? QString(*billing_unit->value) : extras.value(QLatin1StringView("billing_unit")).toString(fallback_); }
    double quantityOr(double fallback_ = 0) const { return quantity.has_value() && quantity->value.has_value() ? double(*quantity->value) : extras.value(QLatin1StringView("quantity")).toDouble(fallback_); }
    double unit_priceOr(double fallback_ = 0) const { return unit_price.has_value() && unit_price->value.has_value() ? double(*unit_price->value) : extras.value(QLatin1StringView("unit_price")).toDouble(fallback_); }
};

struct GenerationReceipt {
    std::optional<Nullable<QString>> provider_request_id{};
    std::optional<Nullable<Box<GenerationReceiptCost>>> cost{};
    QJsonObject extras;

    bool operator==(const GenerationReceipt&) const = default;

    static GenerationReceipt fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString provider_request_idOr(const QString& fallback_ = {}) const { return provider_request_id.has_value() && provider_request_id->value.has_value() ? QString(*provider_request_id->value) : extras.value(QLatin1StringView("provider_request_id")).toString(fallback_); }
};

struct Prediction {
    QString type{};
    QString id{};
    QString user_id{};
    QString node_id{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> provider{};
    std::optional<Nullable<QString>> model{};
    std::optional<Nullable<QString>> capability{};
    std::optional<Nullable<QString>> version{};
    std::optional<Nullable<QString>> node_type{};
    GenerationStatus status{};
    std::optional<GenerationSubmissionStatus> submission_status{};
    std::optional<GenerationProviderStatus> provider_status{};
    std::optional<GenerationOutputStatus> output_status{};
    std::optional<GenerationAttachmentStatus> attachment_status{};
    std::optional<QJsonValue> params{};
    std::optional<Nullable<QJsonValue>> data{};
    std::optional<Nullable<double>> cost{};
    std::optional<Nullable<QString>> logs{};
    std::optional<Nullable<QString>> error{};
    std::optional<Nullable<double>> duration{};
    std::optional<Nullable<QString>> created_at{};
    std::optional<Nullable<QString>> started_at{};
    std::optional<Nullable<QString>> completed_at{};
    std::optional<Box<GenerationOrigin>> origin{};
    std::optional<std::vector<QString>> asset_ids{};
    std::optional<Nullable<Box<GenerationReceipt>>> receipt{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Id = 1, UserId = 2, NodeId = 3, Status = 4 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const Prediction&) const = default;
    Prediction withType(QString value) const { Prediction copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    Prediction withId(QString value) const { Prediction copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    Prediction withUserId(QString value) const { Prediction copy = *this; copy.user_id = std::move(value); copy.setOmitted(Field::UserId, false); dropExtrasKey(copy.extras, QStringLiteral("user_id")); return copy; }
    Prediction withNodeId(QString value) const { Prediction copy = *this; copy.node_id = std::move(value); copy.setOmitted(Field::NodeId, false); dropExtrasKey(copy.extras, QStringLiteral("node_id")); return copy; }
    Prediction withStatus(GenerationStatus value) const { Prediction copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }

    static Prediction fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString user_idOr(const QString& fallback_ = {}) const { return has(Field::UserId) ? QString(user_id) : extras.value(QLatin1StringView("user_id")).toString(fallback_); }
    QString node_idOr(const QString& fallback_ = {}) const { return has(Field::NodeId) ? QString(node_id) : extras.value(QLatin1StringView("node_id")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return provider.has_value() && provider->value.has_value() ? QString(*provider->value) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() && model->value.has_value() ? QString(*model->value) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString capabilityOr(const QString& fallback_ = {}) const { return capability.has_value() && capability->value.has_value() ? QString(*capability->value) : extras.value(QLatin1StringView("capability")).toString(fallback_); }
    QString versionOr(const QString& fallback_ = {}) const { return version.has_value() && version->value.has_value() ? QString(*version->value) : extras.value(QLatin1StringView("version")).toString(fallback_); }
    QString node_typeOr(const QString& fallback_ = {}) const { return node_type.has_value() && node_type->value.has_value() ? QString(*node_type->value) : extras.value(QLatin1StringView("node_type")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    QString submission_statusOr(const QString& fallback_ = {}) const { return submission_status.has_value() ? QString(toJsonString(*submission_status)) : extras.value(QLatin1StringView("submission_status")).toString(fallback_); }
    QString provider_statusOr(const QString& fallback_ = {}) const { return provider_status.has_value() ? QString(toJsonString(*provider_status)) : extras.value(QLatin1StringView("provider_status")).toString(fallback_); }
    QString output_statusOr(const QString& fallback_ = {}) const { return output_status.has_value() ? QString(toJsonString(*output_status)) : extras.value(QLatin1StringView("output_status")).toString(fallback_); }
    QString attachment_statusOr(const QString& fallback_ = {}) const { return attachment_status.has_value() ? QString(toJsonString(*attachment_status)) : extras.value(QLatin1StringView("attachment_status")).toString(fallback_); }
    double costOr(double fallback_ = 0) const { return cost.has_value() && cost->value.has_value() ? double(*cost->value) : extras.value(QLatin1StringView("cost")).toDouble(fallback_); }
    QString logsOr(const QString& fallback_ = {}) const { return logs.has_value() && logs->value.has_value() ? QString(*logs->value) : extras.value(QLatin1StringView("logs")).toString(fallback_); }
    QString errorOr(const QString& fallback_ = {}) const { return error.has_value() && error->value.has_value() ? QString(*error->value) : extras.value(QLatin1StringView("error")).toString(fallback_); }
    double durationOr(double fallback_ = 0) const { return duration.has_value() && duration->value.has_value() ? double(*duration->value) : extras.value(QLatin1StringView("duration")).toDouble(fallback_); }
    QString created_atOr(const QString& fallback_ = {}) const { return created_at.has_value() && created_at->value.has_value() ? QString(*created_at->value) : extras.value(QLatin1StringView("created_at")).toString(fallback_); }
    QString started_atOr(const QString& fallback_ = {}) const { return started_at.has_value() && started_at->value.has_value() ? QString(*started_at->value) : extras.value(QLatin1StringView("started_at")).toString(fallback_); }
    QString completed_atOr(const QString& fallback_ = {}) const { return completed_at.has_value() && completed_at->value.has_value() ? QString(*completed_at->value) : extras.value(QLatin1StringView("completed_at")).toString(fallback_); }
};

struct ProviderCallFailed {
    QString type{};
    QString provider{};
    std::optional<Nullable<QString>> model{};
    QString operation{};
    QString kind{};
    std::optional<Nullable<double>> status{};
    QString message{};
    std::optional<Nullable<QString>> error_name{};
    std::optional<Nullable<QString>> request_id{};
    std::optional<Nullable<double>> duration_ms{};
    std::optional<Nullable<QString>> request_source{};
    std::optional<Nullable<QJsonValue>> request{};
    std::optional<Nullable<QString>> workflow_id{};
    std::optional<Nullable<QString>> job_id{};
    QString timestamp{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Type = 0, Provider = 1, Operation = 2, Kind = 3, Message = 4, Timestamp = 5 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const ProviderCallFailed&) const = default;
    ProviderCallFailed withType(QString value) const { ProviderCallFailed copy = *this; copy.type = std::move(value); copy.setOmitted(Field::Type, false); dropExtrasKey(copy.extras, QStringLiteral("type")); return copy; }
    ProviderCallFailed withProvider(QString value) const { ProviderCallFailed copy = *this; copy.provider = std::move(value); copy.setOmitted(Field::Provider, false); dropExtrasKey(copy.extras, QStringLiteral("provider")); return copy; }
    ProviderCallFailed withOperation(QString value) const { ProviderCallFailed copy = *this; copy.operation = std::move(value); copy.setOmitted(Field::Operation, false); dropExtrasKey(copy.extras, QStringLiteral("operation")); return copy; }
    ProviderCallFailed withKind(QString value) const { ProviderCallFailed copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    ProviderCallFailed withMessage(QString value) const { ProviderCallFailed copy = *this; copy.message = std::move(value); copy.setOmitted(Field::Message, false); dropExtrasKey(copy.extras, QStringLiteral("message")); return copy; }
    ProviderCallFailed withTimestamp(QString value) const { ProviderCallFailed copy = *this; copy.timestamp = std::move(value); copy.setOmitted(Field::Timestamp, false); dropExtrasKey(copy.extras, QStringLiteral("timestamp")); return copy; }

    static ProviderCallFailed fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString typeOr(const QString& fallback_ = {}) const { return has(Field::Type) ? QString(type) : extras.value(QLatin1StringView("type")).toString(fallback_); }
    QString providerOr(const QString& fallback_ = {}) const { return has(Field::Provider) ? QString(provider) : extras.value(QLatin1StringView("provider")).toString(fallback_); }
    QString modelOr(const QString& fallback_ = {}) const { return model.has_value() && model->value.has_value() ? QString(*model->value) : extras.value(QLatin1StringView("model")).toString(fallback_); }
    QString operationOr(const QString& fallback_ = {}) const { return has(Field::Operation) ? QString(operation) : extras.value(QLatin1StringView("operation")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(kind) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double statusOr(double fallback_ = 0) const { return status.has_value() && status->value.has_value() ? double(*status->value) : extras.value(QLatin1StringView("status")).toDouble(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return has(Field::Message) ? QString(message) : extras.value(QLatin1StringView("message")).toString(fallback_); }
    QString error_nameOr(const QString& fallback_ = {}) const { return error_name.has_value() && error_name->value.has_value() ? QString(*error_name->value) : extras.value(QLatin1StringView("error_name")).toString(fallback_); }
    QString request_idOr(const QString& fallback_ = {}) const { return request_id.has_value() && request_id->value.has_value() ? QString(*request_id->value) : extras.value(QLatin1StringView("request_id")).toString(fallback_); }
    double duration_msOr(double fallback_ = 0) const { return duration_ms.has_value() && duration_ms->value.has_value() ? double(*duration_ms->value) : extras.value(QLatin1StringView("duration_ms")).toDouble(fallback_); }
    QString request_sourceOr(const QString& fallback_ = {}) const { return request_source.has_value() && request_source->value.has_value() ? QString(*request_source->value) : extras.value(QLatin1StringView("request_source")).toString(fallback_); }
    QString workflow_idOr(const QString& fallback_ = {}) const { return workflow_id.has_value() && workflow_id->value.has_value() ? QString(*workflow_id->value) : extras.value(QLatin1StringView("workflow_id")).toString(fallback_); }
    QString job_idOr(const QString& fallback_ = {}) const { return job_id.has_value() && job_id->value.has_value() ? QString(*job_id->value) : extras.value(QLatin1StringView("job_id")).toString(fallback_); }
    QString timestampOr(const QString& fallback_ = {}) const { return has(Field::Timestamp) ? QString(timestamp) : extras.value(QLatin1StringView("timestamp")).toString(fallback_); }
};

struct TraceRecordStatus {
    TraceRecordStatusCode code{};
    std::optional<QString> message{};
    QJsonObject extras;
    std::bitset<1> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Code = 0 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TraceRecordStatus&) const = default;
    TraceRecordStatus withCode(TraceRecordStatusCode value) const { TraceRecordStatus copy = *this; copy.code = std::move(value); copy.setOmitted(Field::Code, false); dropExtrasKey(copy.extras, QStringLiteral("code")); return copy; }

    static TraceRecordStatus fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString codeOr(const QString& fallback_ = {}) const { return has(Field::Code) ? QString(toJsonString(code)) : extras.value(QLatin1StringView("code")).toString(fallback_); }
    QString messageOr(const QString& fallback_ = {}) const { return message.has_value() ? QString(*message) : extras.value(QLatin1StringView("message")).toString(fallback_); }
};

struct TraceRecordEventsItem {
    std::optional<QString> id{};
    QString name{};
    double time_ms{};
    std::optional<QJsonValue> attributes{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Name = 0, TimeMs = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TraceRecordEventsItem&) const = default;
    TraceRecordEventsItem withName(QString value) const { TraceRecordEventsItem copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    TraceRecordEventsItem withTimeMs(double value) const { TraceRecordEventsItem copy = *this; copy.time_ms = std::move(value); copy.setOmitted(Field::TimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("time_ms")); return copy; }

    static TraceRecordEventsItem fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return id.has_value() ? QString(*id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    double time_msOr(double fallback_ = 0) const { return has(Field::TimeMs) ? double(time_ms) : extras.value(QLatin1StringView("time_ms")).toDouble(fallback_); }
};

struct TraceRecord {
    QString trace_id{};
    QString span_id{};
    std::optional<QString> parent_span_id{};
    QString name{};
    TraceRecordKind kind{};
    double start_time_ms{};
    double end_time_ms{};
    double duration_ms{};
    TraceRecordStatus status{};
    QJsonValue attributes{};
    List<TraceRecordEventsItem> events{};
    QJsonValue resource{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { TraceId = 0, SpanId = 1, ParentSpanId = 2, Name = 3, Kind = 4, StartTimeMs = 5, EndTimeMs = 6, DurationMs = 7, Status = 8, Attributes = 9, Events = 10, Resource = 11 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const TraceRecord&) const = default;
    TraceRecord withTraceId(QString value) const { TraceRecord copy = *this; copy.trace_id = std::move(value); copy.setOmitted(Field::TraceId, false); dropExtrasKey(copy.extras, QStringLiteral("trace_id")); return copy; }
    TraceRecord withSpanId(QString value) const { TraceRecord copy = *this; copy.span_id = std::move(value); copy.setOmitted(Field::SpanId, false); dropExtrasKey(copy.extras, QStringLiteral("span_id")); return copy; }
    TraceRecord withParentSpanId(std::optional<QString> value) const { TraceRecord copy = *this; copy.parent_span_id = std::move(value); copy.setOmitted(Field::ParentSpanId, false); dropExtrasKey(copy.extras, QStringLiteral("parent_span_id")); return copy; }
    TraceRecord withName(QString value) const { TraceRecord copy = *this; copy.name = std::move(value); copy.setOmitted(Field::Name, false); dropExtrasKey(copy.extras, QStringLiteral("name")); return copy; }
    TraceRecord withKind(TraceRecordKind value) const { TraceRecord copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    TraceRecord withStartTimeMs(double value) const { TraceRecord copy = *this; copy.start_time_ms = std::move(value); copy.setOmitted(Field::StartTimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("start_time_ms")); return copy; }
    TraceRecord withEndTimeMs(double value) const { TraceRecord copy = *this; copy.end_time_ms = std::move(value); copy.setOmitted(Field::EndTimeMs, false); dropExtrasKey(copy.extras, QStringLiteral("end_time_ms")); return copy; }
    TraceRecord withDurationMs(double value) const { TraceRecord copy = *this; copy.duration_ms = std::move(value); copy.setOmitted(Field::DurationMs, false); dropExtrasKey(copy.extras, QStringLiteral("duration_ms")); return copy; }
    TraceRecord withStatus(TraceRecordStatus value) const { TraceRecord copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }
    TraceRecord withAttributes(QJsonValue value) const { TraceRecord copy = *this; copy.attributes = std::move(value); copy.setOmitted(Field::Attributes, false); dropExtrasKey(copy.extras, QStringLiteral("attributes")); return copy; }
    TraceRecord withEvents(List<TraceRecordEventsItem> value) const { TraceRecord copy = *this; copy.events = std::move(value); copy.setOmitted(Field::Events, false); dropExtrasKey(copy.extras, QStringLiteral("events")); return copy; }
    TraceRecord withResource(QJsonValue value) const { TraceRecord copy = *this; copy.resource = std::move(value); copy.setOmitted(Field::Resource, false); dropExtrasKey(copy.extras, QStringLiteral("resource")); return copy; }

    static TraceRecord fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString trace_idOr(const QString& fallback_ = {}) const { return has(Field::TraceId) ? QString(trace_id) : extras.value(QLatin1StringView("trace_id")).toString(fallback_); }
    QString span_idOr(const QString& fallback_ = {}) const { return has(Field::SpanId) ? QString(span_id) : extras.value(QLatin1StringView("span_id")).toString(fallback_); }
    QString parent_span_idOr(const QString& fallback_ = {}) const { return has(Field::ParentSpanId) && parent_span_id.has_value() ? QString(*parent_span_id) : extras.value(QLatin1StringView("parent_span_id")).toString(fallback_); }
    QString nameOr(const QString& fallback_ = {}) const { return has(Field::Name) ? QString(name) : extras.value(QLatin1StringView("name")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    double start_time_msOr(double fallback_ = 0) const { return has(Field::StartTimeMs) ? double(start_time_ms) : extras.value(QLatin1StringView("start_time_ms")).toDouble(fallback_); }
    double end_time_msOr(double fallback_ = 0) const { return has(Field::EndTimeMs) ? double(end_time_ms) : extras.value(QLatin1StringView("end_time_ms")).toDouble(fallback_); }
    double duration_msOr(double fallback_ = 0) const { return has(Field::DurationMs) ? double(duration_ms) : extras.value(QLatin1StringView("duration_ms")).toDouble(fallback_); }
};

struct RunTraceParent {
    RunTraceParentKind kind{};
    QString id{};
    QJsonObject extras;
    std::bitset<2> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Id = 1 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const RunTraceParent&) const = default;
    RunTraceParent withKind(RunTraceParentKind value) const { RunTraceParent copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    RunTraceParent withId(QString value) const { RunTraceParent copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }

    static RunTraceParent fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
};

struct RunTraceRegistration {
    QString id{};
    QString user_id{};
    RunTraceRegistrationKind kind{};
    QString source_id{};
    std::optional<QString> parent_run_id{};
    QString trace_id{};
    std::optional<QString> root_span_id{};
    RunTraceRegistrationOrigin origin{};
    RunTraceRegistrationStatus status{};
    QString started_at{};
    std::optional<QString> ended_at{};
    std::optional<double> cost_usd{};
    std::optional<QString> error{};
    int64_t content_expired{};
    int64_t truncated{};
    int64_t incomplete{};
    List<RunTraceParent> parents{};
    QJsonObject extras;
    std::bitset<17> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Id = 0, UserId = 1, Kind = 2, SourceId = 3, ParentRunId = 4, TraceId = 5, RootSpanId = 6, Origin = 7, Status = 8, StartedAt = 9, EndedAt = 10, CostUsd = 11, Error = 12, ContentExpired = 13, Truncated = 14, Incomplete = 15, Parents = 16 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const RunTraceRegistration&) const = default;
    RunTraceRegistration withId(QString value) const { RunTraceRegistration copy = *this; copy.id = std::move(value); copy.setOmitted(Field::Id, false); dropExtrasKey(copy.extras, QStringLiteral("id")); return copy; }
    RunTraceRegistration withUserId(QString value) const { RunTraceRegistration copy = *this; copy.user_id = std::move(value); copy.setOmitted(Field::UserId, false); dropExtrasKey(copy.extras, QStringLiteral("user_id")); return copy; }
    RunTraceRegistration withKind(RunTraceRegistrationKind value) const { RunTraceRegistration copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    RunTraceRegistration withSourceId(QString value) const { RunTraceRegistration copy = *this; copy.source_id = std::move(value); copy.setOmitted(Field::SourceId, false); dropExtrasKey(copy.extras, QStringLiteral("source_id")); return copy; }
    RunTraceRegistration withParentRunId(std::optional<QString> value) const { RunTraceRegistration copy = *this; copy.parent_run_id = std::move(value); copy.setOmitted(Field::ParentRunId, false); dropExtrasKey(copy.extras, QStringLiteral("parent_run_id")); return copy; }
    RunTraceRegistration withTraceId(QString value) const { RunTraceRegistration copy = *this; copy.trace_id = std::move(value); copy.setOmitted(Field::TraceId, false); dropExtrasKey(copy.extras, QStringLiteral("trace_id")); return copy; }
    RunTraceRegistration withRootSpanId(std::optional<QString> value) const { RunTraceRegistration copy = *this; copy.root_span_id = std::move(value); copy.setOmitted(Field::RootSpanId, false); dropExtrasKey(copy.extras, QStringLiteral("root_span_id")); return copy; }
    RunTraceRegistration withOrigin(RunTraceRegistrationOrigin value) const { RunTraceRegistration copy = *this; copy.origin = std::move(value); copy.setOmitted(Field::Origin, false); dropExtrasKey(copy.extras, QStringLiteral("origin")); return copy; }
    RunTraceRegistration withStatus(RunTraceRegistrationStatus value) const { RunTraceRegistration copy = *this; copy.status = std::move(value); copy.setOmitted(Field::Status, false); dropExtrasKey(copy.extras, QStringLiteral("status")); return copy; }
    RunTraceRegistration withStartedAt(QString value) const { RunTraceRegistration copy = *this; copy.started_at = std::move(value); copy.setOmitted(Field::StartedAt, false); dropExtrasKey(copy.extras, QStringLiteral("started_at")); return copy; }
    RunTraceRegistration withEndedAt(std::optional<QString> value) const { RunTraceRegistration copy = *this; copy.ended_at = std::move(value); copy.setOmitted(Field::EndedAt, false); dropExtrasKey(copy.extras, QStringLiteral("ended_at")); return copy; }
    RunTraceRegistration withCostUsd(std::optional<double> value) const { RunTraceRegistration copy = *this; copy.cost_usd = std::move(value); copy.setOmitted(Field::CostUsd, false); dropExtrasKey(copy.extras, QStringLiteral("cost_usd")); return copy; }
    RunTraceRegistration withError(std::optional<QString> value) const { RunTraceRegistration copy = *this; copy.error = std::move(value); copy.setOmitted(Field::Error, false); dropExtrasKey(copy.extras, QStringLiteral("error")); return copy; }
    RunTraceRegistration withContentExpired(int64_t value) const { RunTraceRegistration copy = *this; copy.content_expired = std::move(value); copy.setOmitted(Field::ContentExpired, false); dropExtrasKey(copy.extras, QStringLiteral("content_expired")); return copy; }
    RunTraceRegistration withTruncated(int64_t value) const { RunTraceRegistration copy = *this; copy.truncated = std::move(value); copy.setOmitted(Field::Truncated, false); dropExtrasKey(copy.extras, QStringLiteral("truncated")); return copy; }
    RunTraceRegistration withIncomplete(int64_t value) const { RunTraceRegistration copy = *this; copy.incomplete = std::move(value); copy.setOmitted(Field::Incomplete, false); dropExtrasKey(copy.extras, QStringLiteral("incomplete")); return copy; }
    RunTraceRegistration withParents(List<RunTraceParent> value) const { RunTraceRegistration copy = *this; copy.parents = std::move(value); copy.setOmitted(Field::Parents, false); dropExtrasKey(copy.extras, QStringLiteral("parents")); return copy; }

    static RunTraceRegistration fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString idOr(const QString& fallback_ = {}) const { return has(Field::Id) ? QString(id) : extras.value(QLatin1StringView("id")).toString(fallback_); }
    QString user_idOr(const QString& fallback_ = {}) const { return has(Field::UserId) ? QString(user_id) : extras.value(QLatin1StringView("user_id")).toString(fallback_); }
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString source_idOr(const QString& fallback_ = {}) const { return has(Field::SourceId) ? QString(source_id) : extras.value(QLatin1StringView("source_id")).toString(fallback_); }
    QString parent_run_idOr(const QString& fallback_ = {}) const { return has(Field::ParentRunId) && parent_run_id.has_value() ? QString(*parent_run_id) : extras.value(QLatin1StringView("parent_run_id")).toString(fallback_); }
    QString trace_idOr(const QString& fallback_ = {}) const { return has(Field::TraceId) ? QString(trace_id) : extras.value(QLatin1StringView("trace_id")).toString(fallback_); }
    QString root_span_idOr(const QString& fallback_ = {}) const { return has(Field::RootSpanId) && root_span_id.has_value() ? QString(*root_span_id) : extras.value(QLatin1StringView("root_span_id")).toString(fallback_); }
    QString originOr(const QString& fallback_ = {}) const { return has(Field::Origin) ? QString(toJsonString(origin)) : extras.value(QLatin1StringView("origin")).toString(fallback_); }
    QString statusOr(const QString& fallback_ = {}) const { return has(Field::Status) ? QString(toJsonString(status)) : extras.value(QLatin1StringView("status")).toString(fallback_); }
    QString started_atOr(const QString& fallback_ = {}) const { return has(Field::StartedAt) ? QString(started_at) : extras.value(QLatin1StringView("started_at")).toString(fallback_); }
    QString ended_atOr(const QString& fallback_ = {}) const { return has(Field::EndedAt) && ended_at.has_value() ? QString(*ended_at) : extras.value(QLatin1StringView("ended_at")).toString(fallback_); }
    double cost_usdOr(double fallback_ = 0) const { return has(Field::CostUsd) && cost_usd.has_value() ? double(*cost_usd) : extras.value(QLatin1StringView("cost_usd")).toDouble(fallback_); }
    QString errorOr(const QString& fallback_ = {}) const { return has(Field::Error) && error.has_value() ? QString(*error) : extras.value(QLatin1StringView("error")).toString(fallback_); }
    int64_t content_expiredOr(int64_t fallback_ = 0) const { return has(Field::ContentExpired) ? int64_t(content_expired) : static_cast<int64_t>(extras.value(QLatin1StringView("content_expired")).toInteger(fallback_)); }
    int64_t truncatedOr(int64_t fallback_ = 0) const { return has(Field::Truncated) ? int64_t(truncated) : static_cast<int64_t>(extras.value(QLatin1StringView("truncated")).toInteger(fallback_)); }
    int64_t incompleteOr(int64_t fallback_ = 0) const { return has(Field::Incomplete) ? int64_t(incomplete) : static_cast<int64_t>(extras.value(QLatin1StringView("incomplete")).toInteger(fallback_)); }
};

struct StoredRunTraceUpdate {
    StoredRunTraceUpdateKind kind{};
    TraceRecord record{};
    QString run_id{};
    int64_t cursor{};
    bool content_expired{};
    bool truncated{};
    bool incomplete{};
    QJsonObject extras;
    std::bitset<7> omittedFields_{};

    // One enumerator for each non-optional field: its bit in `omittedFields_`.
    enum class Field : std::size_t { Kind = 0, Record = 1, RunId = 2, Cursor = 3, ContentExpired = 4, Truncated = 5, Incomplete = 6 };
    // True when the input had the key or C++ code set the field, so `toJson` writes it.
    bool has(Field field) const { return !omittedFields_.test(static_cast<std::size_t>(field)); }
    void setOmitted(Field field, bool omitted = true) { omittedFields_.set(static_cast<std::size_t>(field), omitted); }

    bool operator==(const StoredRunTraceUpdate&) const = default;
    StoredRunTraceUpdate withKind(StoredRunTraceUpdateKind value) const { StoredRunTraceUpdate copy = *this; copy.kind = std::move(value); copy.setOmitted(Field::Kind, false); dropExtrasKey(copy.extras, QStringLiteral("kind")); return copy; }
    StoredRunTraceUpdate withRecord(TraceRecord value) const { StoredRunTraceUpdate copy = *this; copy.record = std::move(value); copy.setOmitted(Field::Record, false); dropExtrasKey(copy.extras, QStringLiteral("record")); return copy; }
    StoredRunTraceUpdate withRunId(QString value) const { StoredRunTraceUpdate copy = *this; copy.run_id = std::move(value); copy.setOmitted(Field::RunId, false); dropExtrasKey(copy.extras, QStringLiteral("run_id")); return copy; }
    StoredRunTraceUpdate withCursor(int64_t value) const { StoredRunTraceUpdate copy = *this; copy.cursor = std::move(value); copy.setOmitted(Field::Cursor, false); dropExtrasKey(copy.extras, QStringLiteral("cursor")); return copy; }
    StoredRunTraceUpdate withContentExpired(bool value) const { StoredRunTraceUpdate copy = *this; copy.content_expired = std::move(value); copy.setOmitted(Field::ContentExpired, false); dropExtrasKey(copy.extras, QStringLiteral("content_expired")); return copy; }
    StoredRunTraceUpdate withTruncated(bool value) const { StoredRunTraceUpdate copy = *this; copy.truncated = std::move(value); copy.setOmitted(Field::Truncated, false); dropExtrasKey(copy.extras, QStringLiteral("truncated")); return copy; }
    StoredRunTraceUpdate withIncomplete(bool value) const { StoredRunTraceUpdate copy = *this; copy.incomplete = std::move(value); copy.setOmitted(Field::Incomplete, false); dropExtrasKey(copy.extras, QStringLiteral("incomplete")); return copy; }

    static StoredRunTraceUpdate fromJson(const QJsonObject& obj);
    QJsonObject toJson() const;
    // `<name>Or(fallback)` is the old `raw.value(key).toX(fallback)`: the field when it decoded, else its `extras` value converted by the field's type (an enum reads as its wire string).
    QString kindOr(const QString& fallback_ = {}) const { return has(Field::Kind) ? QString(toJsonString(kind)) : extras.value(QLatin1StringView("kind")).toString(fallback_); }
    QString run_idOr(const QString& fallback_ = {}) const { return has(Field::RunId) ? QString(run_id) : extras.value(QLatin1StringView("run_id")).toString(fallback_); }
    int64_t cursorOr(int64_t fallback_ = 0) const { return has(Field::Cursor) ? int64_t(cursor) : static_cast<int64_t>(extras.value(QLatin1StringView("cursor")).toInteger(fallback_)); }
    bool content_expiredOr(bool fallback_ = false) const { return has(Field::ContentExpired) ? bool(content_expired) : extras.value(QLatin1StringView("content_expired")).toBool(fallback_); }
    bool truncatedOr(bool fallback_ = false) const { return has(Field::Truncated) ? bool(truncated) : extras.value(QLatin1StringView("truncated")).toBool(fallback_); }
    bool incompleteOr(bool fallback_ = false) const { return has(Field::Incomplete) ? bool(incomplete) : extras.value(QLatin1StringView("incomplete")).toBool(fallback_); }
};

using Document = WorkflowResponse;

// Shared: UI, save workers, and undo history hold one immutable root.
using Root = std::shared_ptr<const Document>;

}  // namespace nodetool::node_editor::schema

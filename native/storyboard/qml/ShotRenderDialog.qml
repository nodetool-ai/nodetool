pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import NodeTool.UiPrimitives as Ui
import NodeTool.ModelPicker
import "shotDraft.js" as Draft

// Renders one shot's still or clip with a model, clip resolution, optional reference overrides,
// and an estimated USD cost summary when model pricing metadata is available.
Ui.Dialog {
    id: dialog
    objectName: "shotRenderDialog"
    property string kind: "image"
    property int batchShotCount: 1
    property bool hasShotContext: false
    property string initialRenderMode: "keyframe"
    property string stillAssetId: ""
    property string shotTitle: ""
    property bool useStill: false
    property bool hasCustomInputs: false
    property bool hasBoardEntities: false
    property string selectedResolution: "1080p"
    property real shotDurationSeconds: 5
    property real shotLastCostUsd: 0
    property int referenceRevision: 0

    signal renderRequested(string kind, var model)
    signal renderConfigured(string kind, var model, var options)

    title: kind === "image" ? "Render still" : "Render clip"
    width: parent ? Math.min(Ui.Metrics.dialogWidth, parent.width) : Ui.Metrics.dialogWidth

    ListModel { id: entityModel }

    function assetIdOf(ref) {
        if (!ref) return ""
        if (ref.asset_id) return String(ref.asset_id)
        const uri = String(ref.uri || "")
        return uri.startsWith("asset://") ? uri.slice(8) : ""
    }

    function modelTasks(model) {
        if (!model || !model.supported_tasks) return []
        const raw = model.supported_tasks
        const list = []
        for (let i = 0; i < raw.length; ++i) {
            const task = String(raw[i] || "")
            if (task !== "") list.push(task)
        }
        return list
    }

    function modelSupportsTask(model, task) {
        if (!task) return true
        const tasks = modelTasks(model)
        if (tasks.length === 0) return true
        for (let i = 0; i < tasks.length; ++i) {
            if (tasks[i] === task) return true
        }
        return false
    }

    function availableResolutions() {
        const result = []
        const constraints = catalog.constraints || {}
        const model = catalog.selectedModel || {}
        const source = (constraints.resolutions && constraints.resolutions.length > 0)
            ? constraints.resolutions
            : (model.resolutions && model.resolutions.length > 0 ? model.resolutions : ["480p", "720p", "1080p"])
        for (let i = 0; i < source.length; ++i) {
            const value = String(source[i] || "").trim()
            if (value !== "") result.push(value)
        }
        return result.length > 0 ? result : ["480p", "720p", "1080p"]
    }

    function resolutionOptions() {
        const list = availableResolutions()
        const options = []
        for (let i = 0; i < list.length; ++i) {
            options.push({value: list[i], label: list[i]})
        }
        return options
    }

    function selectedEntityAssetIds() {
        const ids = []
        for (let i = 0; i < entityModel.count; ++i) {
            const row = entityModel.get(i)
            if (row.selected && row.assetId !== "") ids.push(row.assetId)
        }
        return ids
    }

    function selectedReferenceAssetIds() {
        const ids = []
        if (useStill && stillAssetId !== "") ids.push(stillAssetId)
        const entityIds = selectedEntityAssetIds()
        for (let i = 0; i < entityIds.length; ++i) {
            let duplicate = false
            for (let j = 0; j < ids.length; ++j) {
                if (ids[j] === entityIds[i]) { duplicate = true; break }
            }
            if (!duplicate) ids.push(entityIds[i])
        }
        return ids
    }

    function buildInputOverride() {
        if (kind !== "video" || !hasCustomInputs) return null
        const entityAssets = selectedEntityAssetIds()
        if (entityAssets.length > 0) {
            return {mode: "references", assetIds: selectedReferenceAssetIds()}
        }
        if (useStill && stillAssetId !== "") {
            return {mode: "still", stillAssetId: stillAssetId}
        }
        return {mode: "none"}
    }

    function estimateModelCostUsd(model, renderKind, resolution, durationSec, count) {
        if (!model || !catalog.selectionAvailable) return 0
        const multiplier = Math.max(1, count)
        const seconds = Math.max(1, durationSec > 0 ? durationSec : 5)
        const pricing = model.pricing && typeof model.pricing === "object" ? model.pricing : null
        if (pricing && pricing.resolutions && typeof pricing.resolutions === "object" && pricing.resolutions[resolution] !== undefined) {
            const resEntry = pricing.resolutions[resolution]
            if (typeof resEntry === "number" && isFinite(resEntry) && resEntry > 0) {
                const perSec = String(pricing.unit || pricing.pricing_unit || "").toLowerCase().includes("second")
                return resEntry * (perSec ? seconds : 1) * multiplier
            }
            if (resEntry && typeof resEntry === "object") {
                const p = Number(resEntry.usd_price ?? resEntry.unit_price ?? resEntry.price ?? 0)
                if (isFinite(p) && p > 0) {
                    const perSec = String(resEntry.unit || pricing.unit || "").toLowerCase().includes("second")
                    return p * (perSec ? seconds : 1) * multiplier
                }
            }
        }
        if (renderKind === "video") {
            const perSecond = Number(model.price_per_second ?? model.cost_per_second ?? (pricing ? (pricing.per_second ?? pricing.usd_per_second) : 0) ?? 0)
            if (isFinite(perSecond) && perSecond > 0) return perSecond * seconds * multiplier
            const perVideo = Number(model.price_per_video ?? model.cost_per_video ?? (pricing ? pricing.per_video : 0) ?? 0)
            if (isFinite(perVideo) && perVideo > 0) return perVideo * multiplier
        } else {
            const perImage = Number(model.price_per_image ?? model.cost_per_image ?? (pricing ? pricing.per_image : 0) ?? 0)
            if (isFinite(perImage) && perImage > 0) return perImage * multiplier
        }
        const usd = Number(model.usd_price ?? (pricing ? pricing.usd_price : 0) ?? 0)
        if (isFinite(usd) && usd > 0) {
            const unit = String(model.pricing_unit ?? model.unit ?? (pricing ? (pricing.pricing_unit ?? pricing.unit) : "") ?? "").toLowerCase()
            const perSec = renderKind === "video" && unit.includes("second")
            return usd * (perSec ? seconds : 1) * multiplier
        }
        const unitPrice = Number(model.unit_price ?? (pricing ? pricing.unit_price : 0) ?? 0)
        if (isFinite(unitPrice) && unitPrice > 0) {
            const currency = String(model.currency ?? (pricing ? pricing.currency : "USD") ?? "USD").toUpperCase()
            if (currency === "USD") {
                const unit = String(model.pricing_unit ?? model.unit ?? (pricing ? (pricing.pricing_unit ?? pricing.unit) : "") ?? "").toLowerCase()
                const perSec = renderKind === "video" && unit.includes("second")
                return unitPrice * (perSec ? seconds : 1) * multiplier
            }
        }
        return 0
    }

    function formatUsd(amount) {
        if (!isFinite(amount) || amount <= 0) return ""
        return "$" + (amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2))
    }

    readonly property int selectedEntityAssetCount: {
        void referenceRevision
        return selectedEntityAssetIds().length
    }
    readonly property int selectedReferenceCount: {
        void referenceRevision
        return selectedReferenceAssetIds().length
    }
    readonly property string effectiveClipTask: {
        if (kind !== "video") return ""
        if (!hasCustomInputs) {
            if (initialRenderMode === "keyframe") return "image_to_video"
            if (initialRenderMode === "reference") return "reference_to_video"
            return "text_to_video"
        }
        if (selectedEntityAssetCount > 0) return "reference_to_video"
        if (useStill && stillAssetId !== "") return "image_to_video"
        return "text_to_video"
    }
    readonly property string taskSummaryText: {
        if (kind !== "video") return ""
        if (effectiveClipTask === "reference_to_video") {
            return "Mode: Reference to video (" + selectedReferenceCount + (selectedReferenceCount === 1 ? " reference)" : " references)")
        }
        if (effectiveClipTask === "image_to_video") return "Mode: Image to video (from shot still)"
        return "Mode: Text to video (prompt only)"
    }
    readonly property string resolvedResolution: {
        const list = availableResolutions()
        for (let i = 0; i < list.length; ++i) {
            if (list[i] === selectedResolution) return selectedResolution
        }
        return list.length > 0 ? list[0] : "1080p"
    }
    readonly property bool needsStill: kind === "video" && hasShotContext && !hasCustomInputs && initialRenderMode === "keyframe" && stillAssetId === ""
    readonly property bool tooManyReferences: kind === "video" && selectedEntityAssetCount > 0 && selectedReferenceCount > 6
    readonly property bool unsupportedClipTask: kind === "video" && catalog.selectionAvailable && !modelSupportsTask(catalog.selectedModel, effectiveClipTask)
    readonly property bool entityStillWarningVisible: kind === "image" && hasBoardEntities && catalog.selectionAvailable && !modelSupportsTask(catalog.selectedModel, "image_to_image")
    readonly property real estimatedCostUsd: estimateModelCostUsd(catalog.selectedModel, kind, resolvedResolution, shotDurationSeconds, batchShotCount)
    readonly property string formattedEstimatedCost: formatUsd(estimatedCostUsd)
    readonly property string formattedLastCost: formatUsd(shotLastCostUsd)

    onEffectiveClipTaskChanged: {
        if (kind !== "video" || !opened) return
        const targetMode = effectiveClipTask === "text_to_video" ? "video" : effectiveClipTask
        if (catalog.mode !== targetMode) catalog.mode = targetMode
    }

    function openFor(nextKind, mode, last, shotContext, entitiesContext) {
        kind = nextKind
        hasCustomInputs = false
        entityModel.clear()
        hasShotContext = !!shotContext
        initialRenderMode = shotContext && shotContext.render_mode ? String(shotContext.render_mode) : (mode === "image_to_video" ? "keyframe" : mode === "reference_to_video" ? "reference" : "direct")
        stillAssetId = shotContext ? assetIdOf(shotContext.keyframe) : ""
        shotTitle = shotContext ? String(shotContext.slug || ("Shot " + ((Number(shotContext.index) || 0) + 1))) : ""
        useStill = initialRenderMode === "keyframe" && stillAssetId !== ""
        const dur = shotContext ? Number(shotContext.duration_seconds) : 0
        shotDurationSeconds = isFinite(dur) && dur > 0 ? dur : 5
        const lastCost = shotContext ? Number(shotContext.cost_estimate) : 0
        shotLastCostUsd = isFinite(lastCost) && lastCost > 0 ? lastCost : 0

        const explicitIds = shotContext && shotContext.entity_ids && shotContext.entity_ids.length ? shotContext.entity_ids : null
        const entityList = entitiesContext || []
        for (let i = 0; i < entityList.length; ++i) {
            const entry = entityList[i]
            if (!entry || !entry.id) continue
            const entityId = String(entry.id)
            let assetId = entry.referenceAssetId ? String(entry.referenceAssetId) : ""
            if (assetId === "" && entry.reference_images && entry.reference_images.length > 0) {
                assetId = assetIdOf(entry.reference_images[0])
            }
            let attached = true
            if (explicitIds) {
                attached = false
                for (let j = 0; j < explicitIds.length; ++j) {
                    if (String(explicitIds[j]) === entityId) { attached = true; break }
                }
            }
            const preselected = initialRenderMode === "reference" && assetId !== "" && attached
            entityModel.append({
                entityId: entityId,
                name: String(entry.name || ("Entity " + (i + 1))),
                kind: String(entry.kind || ""),
                assetId: assetId,
                selected: preselected
            })
        }
        hasBoardEntities = entityModel.count > 0
        referenceRevision = referenceRevision + 1

        const catalogMode = nextKind === "image"
            ? "image"
            : (hasShotContext ? (effectiveClipTask === "text_to_video" ? "video" : effectiveClipTask) : mode)
        catalog.mode = catalogMode
        if (last && last.id && last.provider) catalog.selectModel(last.id, last.provider)
        open()
    }

    ModelCatalogController { id: catalog; objectName: "shotRenderCatalog" }

    contentItem: ColumnLayout {
        spacing: Ui.Metrics.md
        Ui.Text {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            tone: Ui.Text.Secondary
            text: "Choose the model for this shot's " + (dialog.kind === "image" ? "still" : "clip") + ". The shot keeps it for the next render."
        }
        ColumnLayout {
            id: referencesSection
            objectName: "shotRenderReferences"
            Layout.fillWidth: true
            visible: dialog.kind === "video" && dialog.hasShotContext && (dialog.stillAssetId !== "" || entityModel.count > 0)
            spacing: Ui.Metrics.sm
            Ui.Text {
                text: "References"
                role: Ui.Typography.SansLabel
            }
            Ui.Text {
                Layout.fillWidth: true
                wrapMode: Text.Wrap
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                text: "Toggle the shot still or attached entities for this render. Turning all off renders from the prompt alone."
            }
            Ui.CheckBox {
                objectName: "shotRenderUseStill"
                Layout.fillWidth: true
                text: dialog.stillAssetId !== "" ? "Use shot still" : "Use shot still (no still yet)"
                enabled: dialog.stillAssetId !== ""
                checked: dialog.useStill && dialog.stillAssetId !== ""
                onCheckedChangedByUser: next => {
                    dialog.hasCustomInputs = true
                    dialog.useStill = next
                    dialog.referenceRevision = dialog.referenceRevision + 1
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                visible: entityModel.count > 0
                spacing: Ui.Metrics.xs
                Repeater {
                    model: entityModel
                    delegate: Ui.CheckBox {
                        required property int index
                        required property string entityId
                        required property string name
                        required property string assetId
                        required property bool selected
                        objectName: "shotRenderEntity_" + entityId
                        Layout.fillWidth: true
                        text: assetId !== "" ? name : name + " (no image)"
                        enabled: assetId !== ""
                        checked: selected && assetId !== ""
                        onCheckedChangedByUser: next => {
                            dialog.hasCustomInputs = true
                            entityModel.setProperty(index, "selected", next)
                            dialog.referenceRevision = dialog.referenceRevision + 1
                        }
                    }
                }
            }
            Ui.Text {
                objectName: "shotRenderTaskLabel"
                Layout.fillWidth: true
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                text: dialog.taskSummaryText
            }
            Ui.Separator { Layout.fillWidth: true }
        }
        ModelPickerButton {
            objectName: "shotRenderModel"
            Layout.fillWidth: true
            catalog: catalog
            Accessible.name: dialog.kind === "image" ? "Still model" : "Clip model"
            onAddProvidersRequested: {
                const settings = Draft.itemNamed(dialog.Window.window ? dialog.Window.window.contentItem : null, "providerSettingsDialog")
                if (settings) settings.open()
            }
        }
        Ui.Banner {
            objectName: "shotRenderModelWarning"
            Layout.fillWidth: true
            visible: dialog.unsupportedClipTask
            status: Ui.Status.Warning
            message: "The selected model does not support " + dialog.effectiveClipTask + ". Pick a compatible model or adjust references."
        }
        Ui.Banner {
            objectName: "shotRenderEntityStillWarning"
            Layout.fillWidth: true
            visible: dialog.entityStillWarningVisible
            status: Ui.Status.Warning
            message: "This model takes text prompts only. Entity reference images will not be sent."
        }
        ColumnLayout {
            Layout.fillWidth: true
            visible: dialog.kind === "video"
            spacing: Ui.Metrics.xs
            Ui.Text {
                text: "Resolution"
                role: Ui.Typography.SansLabel
                tone: Ui.Text.Secondary
            }
            Ui.Select {
                objectName: "shotRenderResolution"
                Layout.fillWidth: true
                accessibleName: "Clip resolution"
                options: dialog.resolutionOptions()
                value: dialog.resolvedResolution
                onValueCommitted: next => dialog.selectedResolution = String(next)
            }
        }
        Ui.Banner {
            objectName: "shotRenderNeedsStill"
            Layout.fillWidth: true
            visible: dialog.needsStill
            status: Ui.Status.Error
            message: "Render a still first, or turn off still reference to render from the prompt alone."
        }
        Ui.Banner {
            objectName: "shotRenderTooManyRefs"
            Layout.fillWidth: true
            visible: dialog.tooManyReferences
            status: Ui.Status.Error
            message: "Select at most 6 reference images for one clip render."
        }
        Ui.Text {
            objectName: "shotRenderCostSummary"
            Layout.fillWidth: true
            visible: dialog.formattedEstimatedCost !== ""
            role: Ui.Typography.SansLabel
            tone: Ui.Text.Secondary
            text: dialog.batchShotCount > 1
                ? "Estimated cost: " + dialog.formattedEstimatedCost + " (" + dialog.batchShotCount + " shots)"
                : "Estimated cost: " + dialog.formattedEstimatedCost
        }
        Ui.Text {
            objectName: "shotRenderLastCost"
            Layout.fillWidth: true
            visible: dialog.formattedEstimatedCost === "" && dialog.formattedLastCost !== ""
            role: Ui.Typography.SansCaption
            tone: Ui.Text.Secondary
            text: "Last render: " + dialog.formattedLastCost
        }
        Ui.Text { Layout.fillWidth: true; visible: catalog.error !== ""; text: catalog.error; tone: Ui.Text.Error; wrapMode: Text.Wrap }
    }
    footer: RowLayout {
        spacing: Ui.Metrics.sm
        Item { Layout.fillWidth: true }
        Ui.EditorButton { Layout.bottomMargin: Ui.Metrics.xl; text: "Cancel"; onClicked: dialog.close() }
        Ui.EditorButton {
            objectName: "shotRenderStart"
            Layout.bottomMargin: Ui.Metrics.xl
            Layout.rightMargin: Ui.Metrics.xl
            variant: Ui.EditorButton.Primary
            text: dialog.formattedEstimatedCost !== "" ? "Render (" + dialog.formattedEstimatedCost + ")" : "Render"
            enabled: catalog.selectionAvailable && !dialog.needsStill && !dialog.tooManyReferences && !dialog.unsupportedClipTask
            onClicked: {
                const model = catalog.selectedModel
                const cleanModel = {id: model.id, provider: model.provider, supported_tasks: model.supported_tasks || []}
                const options = {}
                if (dialog.kind === "video") {
                    options.resolution = dialog.resolvedResolution
                    const overrideInput = dialog.buildInputOverride()
                    if (overrideInput) options.inputOverride = overrideInput
                }
                const compatModel = Object.assign({}, cleanModel)
                if (options.resolution) compatModel.resolution = options.resolution
                if (options.inputOverride) compatModel.inputOverride = options.inputOverride
                dialog.close()
                dialog.renderConfigured(dialog.kind, cleanModel, options)
                dialog.renderRequested(dialog.kind, compatModel)
            }
        }
    }
}

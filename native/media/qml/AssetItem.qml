pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Window
import NodeTool.UiPrimitives as Ui
import "AssetContext.js" as Context

Rectangle {
    id: tile
    objectName: "libraryAsset_" + (asset.id || "")
    required property var asset
    required property var browser
    property var scrub: null
    property Component scrubOverlay: null
    property var navigateFolder: null
    function openFolder() {
        if (navigateFolder) navigateFolder(asset.id)
        else browser.openFolder(asset.id)
    }
    property bool selected: false
    property bool externalDrag: false
    // A host without a pictureless-name convention shows the name at rest too.
    property bool captionAtRest: false
    // A host with no asset drop target or actions menu turns these off.
    property bool dragEnabled: true
    property bool actionsEnabled: true
    function cancelDrag() { dragPoint.Drag.cancel() }
    signal selectedByUser()
    signal previewRequested()
    signal actionsRequested()
    readonly property string mediaType: browser.mediaType(asset)
    readonly property bool isFolder: asset.content_type === "folder"
    readonly property string poster: asset.thumb_url || (mediaType === "image" ? asset.get_url || "" : "")
    // Hover or keyboard focus reveals the name, the quick action and the hover border.
    readonly property bool showCaption: hover.hovered || activeFocus
    // A tile without a picture names itself at rest, so folders and audio stay identifiable.
    readonly property bool hasPicture: poster !== "" && posterImage.status !== Image.Error
    readonly property bool captionVisible: showCaption || !hasPicture || captionAtRest
    readonly property bool timed: !isFolder && (mediaType === "video" || mediaType === "audio")
    readonly property string typeIcon: isFolder ? "folderOutlined" : mediaType === "audio" ? "audiotrack" : mediaType === "video" ? "videocam" : mediaType === "image" ? "image" : "layers"
    readonly property string durationText: {
        const seconds = Number(tile.asset.duration) || 0
        if (!(seconds > 0)) return ""
        const total = Math.floor(seconds)
        const minutes = Math.floor(total / 60)
        const pad = n => String(n).padStart(2, "0")
        return minutes >= 60 ? Math.floor(minutes / 60) + ":" + pad(minutes % 60) + ":" + pad(total % 60)
            : minutes + ":" + pad(total % 60)
    }
    readonly property bool canFavorite: !isFolder && typeof browser.setFavorite === "function"
    readonly property bool favorite: !!tile.asset.metadata && !!tile.asset.metadata.favorite
    // The pointer scrubs this video tile (the Library hover scrub).
    readonly property bool scrubbing: mediaType === "video" && !!tile.scrub && tile.scrub.enabled && tile.scrub.hoveredId === (asset.id || "-")
    function scrubTo(x) {
        if (mediaType === "video" && !isFolder && width > 0 && !dragging && tile.scrub) tile.scrub.hover(asset, x / width)
    }
    readonly property bool dragging: dragPoint.Drag.active
    // A drop target is any item, so its optional flags are read through an untyped argument.
    function targetAllowsDrop(target) { return !!target && target.dropAllowed !== false }
    function targetAction(target) { return !!target && target.dropAction === Qt.MoveAction ? Qt.MoveAction : Qt.CopyAction }
    readonly property bool dropAllowed: targetAllowsDrop(dragPoint.Drag.target)
    readonly property int dragAction: targetAction(dragPoint.Drag.target)
    readonly property bool folderDropActive: folderDrop.containsDrag && folderDrop.dropAllowed
    // The well shows behind a loading poster and around a type icon.
    color: folderDropActive ? Ui.Theme.actionSelected : Ui.Theme.surfaceCanvas
    radius: Ui.Metrics.radiusControl
    // A pooled tile shows its next asset without the last fade.
    function resetForReuse() { posterImage.fadeIn = false }
    activeFocusOnTab: true
    Accessible.role: Accessible.Button
    Accessible.name: asset.name || "Asset"
    Keys.onSpacePressed: { selectedByUser(); if (!isFolder) previewRequested() }
    Keys.onPressed: event => {
        if (actionsEnabled && (event.key === Qt.Key_Menu || (event.key === Qt.Key_F10 && event.modifiers === Qt.ShiftModifier))) {
            actionsRequested()
            event.accepted = true
        }
    }
    Keys.onReturnPressed: {
        if (isFolder) openFolder()
        else { selectedByUser(); previewRequested() }
    }
    Keys.onEnterPressed: {
        if (isFolder) openFolder()
        else { selectedByUser(); previewRequested() }
    }

    Image {
        id: posterImage
        objectName: "assetPosterImage"
        // A cached pixmap is Ready with no Loading step, so it shows at once.
        property bool fadeIn: false
        anchors.fill: parent
        anchors.margins: Ui.Metrics.border
        source: tile.browser.mediaUrl(tile.poster)
        asynchronous: true
        fillMode: Image.PreserveAspectCrop
        sourceSize: Context.thumbSize(tile.width, tile.height, Screen.devicePixelRatio)
        // A resize that crosses a size bucket decodes again. The picture stays
        // on screen meanwhile, and only a new source fades in.
        property bool loaded: false
        retainWhileLoading: true
        opacity: loaded ? 1 : 0
        visible: opacity > 0
        onSourceChanged: { fadeIn = false; loaded = false }
        onStatusChanged: {
            if (status === Image.Loading && !loaded) fadeIn = true
            if (status === Image.Ready) loaded = true
        }
        Behavior on opacity {
            enabled: posterImage.fadeIn && !Ui.Theme.reducedMotion
            NumberAnimation { duration: posterImage.opacity < 1 ? Ui.Metrics.motionNormal : 0 }
        }
    }
    Ui.Icon {
        objectName: "assetTypeIcon"
        anchors.horizontalCenter: parent.horizontalCenter
        // The icon centres in the space above the caption bar.
        y: Math.max(Ui.Metrics.xs, Math.round((tile.height - (tile.captionVisible ? captionBar.height : 0) - height) / 2))
        visible: tile.poster === "" || posterImage.status === Image.Error
        size: Ui.Metrics.iconLg
        name: tile.typeIcon
        tone: tile.isFolder ? Ui.Text.Secondary : tile.mediaType === "audio" ? Ui.Text.Success : Ui.Text.Info
    }
    // Built only for the tile under the pointer, so a long Library carries no scrub items.
    Loader {
        anchors.fill: parent
        active: tile.scrubbing && !!tile.scrubOverlay
        sourceComponent: tile.scrubOverlay
    }
    // One line of name on a scrim over a picture. A tile without a picture adds its duration on a
    // second line, because its type icon already names the media type.
    Rectangle {
        id: captionBar
        x: Ui.Metrics.border
        y: tile.height - height - Ui.Metrics.border
        width: tile.width - 2 * Ui.Metrics.border
        height: assetName.implicitHeight + (captionDuration.visible ? Ui.Metrics.micro + captionDuration.implicitHeight : 0) + 2 * Ui.Metrics.xs
        color: tile.hasPicture ? Ui.Theme.scrimMedia : "transparent"
        visible: tile.captionVisible
        Ui.Text {
            id: assetName
            objectName: "assetName"
            x: Ui.Metrics.sm
            y: Ui.Metrics.xs
            width: Math.max(0, captionBar.width - 2 * Ui.Metrics.sm)
            text: tile.asset.name || ""
            elide: Text.ElideRight
            role: Ui.Typography.SansLabel
            tone: tile.hasPicture ? Ui.Text.OnAccent : Ui.Text.Primary
        }
        Ui.Text {
            id: captionDuration
            x: Ui.Metrics.sm
            y: assetName.y + assetName.implicitHeight + Ui.Metrics.micro
            width: assetName.width
            visible: !tile.hasPicture && tile.durationText !== ""
            text: tile.durationText
            elide: Text.ElideRight
            role: Ui.Typography.MonoCaption
            tight: true
            tone: Ui.Text.Secondary
        }
    }
    // Media type and duration in one pill on a picture. It rests in the corner and moves above
    // the caption bar while the bar shows, so the name keeps the full width.
    Rectangle {
        id: badge
        objectName: "assetMediaBadge"
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.rightMargin: Ui.Metrics.border + Ui.Metrics.xs
        anchors.bottomMargin: Ui.Metrics.border + Ui.Metrics.xs + (tile.captionVisible ? captionBar.height : 0)
        // A short tile has no room above the caption bar beside the quick action, so the pill waits.
        readonly property bool fitsAboveCaption: tile.height - captionBar.height - height - 2 * Ui.Metrics.xs - 2 * Ui.Metrics.border
            - (favoriteBadge.visible ? favoriteBadge.height + Ui.Metrics.xs : 0) >= Ui.Metrics.micro
        visible: tile.timed && tile.hasPicture && (!tile.captionVisible || fitsAboveCaption)
        width: badgeRow.width + 2 * Ui.Metrics.xs
        height: badgeRow.height + 2 * Ui.Metrics.micro
        radius: Ui.Metrics.radiusPill
        color: Ui.Theme.scrimMedia
        Row {
            id: badgeRow
            x: Ui.Metrics.xs
            anchors.verticalCenter: parent.verticalCenter
            spacing: Ui.Metrics.micro
            Ui.Icon {
                anchors.verticalCenter: parent.verticalCenter
                size: Ui.Metrics.iconXs
                name: tile.mediaType === "audio" ? "audiotrack" : "videocam"
                tone: Ui.Text.OnAccent
            }
            Ui.Text {
                id: durationLabel
                objectName: "assetDuration"
                anchors.verticalCenter: parent.verticalCenter
                // A narrow tile keeps the type icon and drops the duration.
                visible: tile.durationText !== ""
                    && tile.width >= Ui.Metrics.iconXs + Ui.Metrics.micro + implicitWidth + 4 * Ui.Metrics.xs + 2 * Ui.Metrics.border
                text: tile.durationText
                role: Ui.Typography.MonoCaption
                tight: true
                tone: Ui.Text.OnAccent
            }
        }
    }
    // The border lifts on hover. Selection, keyboard focus and a folder drop draw a two-pixel ring.
    // It draws above the poster, so the ring stays crisp over the picture edge.
    Rectangle {
        objectName: "assetFrame"
        readonly property bool ring: tile.selected || tile.activeFocus || tile.folderDropActive
        anchors.fill: parent
        radius: Ui.Metrics.radiusControl
        color: "transparent"
        border.width: ring ? Ui.Metrics.focus : Ui.Metrics.border
        border.color: tile.selected || tile.folderDropActive ? Ui.Theme.accentPrimary
            : tile.activeFocus ? Ui.Theme.borderFocus
            : hover.hovered ? Ui.Theme.borderStrong : Ui.Theme.borderSubtle
    }
    HoverHandler {
        id: hover
        cursorShape: mouse.cursorShape
        onPointChanged: { if (hovered) tile.scrubTo(point.position.x) }
        onHoveredChanged: {
            if (hovered) tile.scrubTo(point.position.x)
            else if (tile.scrub) tile.scrub.leave(tile.asset.id || "")
        }
    }
    Ui.Tooltip {
        objectName: "assetNameTooltip"
        trigger: assetName
        visible: assetName.truncated && tile.showCaption && !tile.dragging && !mouse.pressed
        text: {
            const name = tile.asset.name || ""
            const path = typeof tile.asset.folder_path === "string" ? tile.asset.folder_path
                : (tile.asset.parent_id || "") === tile.browser.folderId
                    ? tile.browser.breadcrumbs.map(row => row.name).join(" / ") : ""
            return name + (path !== "" ? "\n" + path : "")
        }
    }
    Loader {
        parent: tile.Window.window ? tile.Window.window.contentItem : tile
        anchors.fill: parent
        active: tile.dragging
        visible: active
        z: parent ? parent.children.length : 0
        sourceComponent: Item {
            MouseArea {
                anchors.fill: parent
                acceptedButtons: Qt.NoButton
                hoverEnabled: true
                cursorShape: mouse.cursorShape
            }
            Rectangle {
                id: dragPreview
                objectName: "assetDragPreview"
                readonly property point pointer: tile.mapToItem(parent, mouse.mouseX, mouse.mouseY)
                x: Math.max(Ui.Metrics.sm, Math.min(pointer.x + Ui.Metrics.md, parent.width - width - Ui.Metrics.sm))
                y: Math.max(Ui.Metrics.sm, Math.min(pointer.y + Ui.Metrics.md, parent.height - height - Ui.Metrics.sm))
                width: Ui.Metrics.comfortable * 3
                height: Ui.Metrics.comfortable * 2
                color: Ui.Theme.surfacePanel
                border.width: Ui.Metrics.border
                border.color: tile.dropAllowed ? Ui.Theme.accentPrimary : Ui.Theme.statusError
                radius: Ui.Metrics.radiusControl
                clip: true
                Image {
                    id: dragImage
                    objectName: "assetDragImage"
                    anchors.fill: parent
                    anchors.margins: Ui.Metrics.border
                    source: tile.browser.mediaUrl(tile.poster)
                    asynchronous: true
                    sourceSize: Context.thumbSize(dragPreview.width, dragPreview.height, Screen.devicePixelRatio)
                    fillMode: Image.PreserveAspectCrop
                }
                Ui.Icon {
                    anchors.centerIn: parent
                    visible: dragImage.status !== Image.Ready
                    size: Ui.Metrics.iconLg
                    name: tile.typeIcon
                    tone: tile.mediaType === "audio" ? Ui.Text.Success : Ui.Text.Info
                }
                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    height: dragName.implicitHeight + 2 * Ui.Metrics.sm
                    color: Ui.Theme.scrimMedia
                    Ui.Text {
                        id: dragName
                        anchors.fill: parent
                        anchors.margins: Ui.Metrics.sm
                        text: tile.asset.name || "Asset"
                        elide: Text.ElideRight
                        role: Ui.Typography.SansLabel
                        tone: Ui.Text.OnAccent
                    }
                }
                Ui.Icon {
                    objectName: "assetDragStatus"
                    anchors.top: parent.top
                    anchors.right: parent.right
                    anchors.margins: Ui.Metrics.sm
                    size: Ui.Metrics.iconSm
                    name: tile.dropAllowed ? (tile.dragAction === Qt.MoveAction ? "keyboardTab" : "add") : "close"
                    tone: tile.dropAllowed ? Ui.Text.Success : Ui.Text.Error
                }
            }
        }
    }
    Item {
        id: dragPoint
        width: 1
        height: 1
        Drag.active: !tile.isFolder && mouse.drag.active
        Drag.keys: ["application/x-nodetool-asset"]
        Drag.source: tile
        Drag.supportedActions: Qt.CopyAction | Qt.MoveAction
        Drag.proposedAction: Qt.CopyAction
    }
    MouseArea {
        id: mouse
        // The browser starts a platform drag that can leave the window, as the
        // node editor catalog does.
        DragHandler {
            objectName: "assetExternalDrag"
            enabled: tile.dragEnabled && tile.externalDrag && !tile.isFolder && !!tile.browser.dragAsset
            target: null
            onActiveChanged: if (active) tile.browser.dragAsset(tile.asset)
        }
        objectName: "assetDragPointer"
        anchors.fill: parent
        drag.target: tile.isFolder || tile.externalDrag || !tile.dragEnabled ? null : dragPoint
        acceptedButtons: Qt.LeftButton | Qt.RightButton
        cursorShape: tile.dragging ? (tile.dropAllowed ? (tile.dragAction === Qt.MoveAction ? Qt.DragMoveCursor : Qt.DragCopyCursor) : Qt.ForbiddenCursor) : Qt.OpenHandCursor
        onDoubleClicked: { if (tile.isFolder) tile.openFolder(); else tile.previewRequested() }
        onPressed: event => {
            tile.forceActiveFocus()
            // Source opens at the hovered time, so the cue goes in before the selection reaches it.
            if (event.button === Qt.LeftButton && tile.scrubbing && tile.scrub) tile.scrub.cue(tile.asset)
            tile.selectedByUser()
            if (event.button === Qt.RightButton && tile.actionsEnabled) tile.actionsRequested()
            dragPoint.x = event.x
            dragPoint.y = event.y
        }
        onPositionChanged: event => {
            if (!drag.active) return
            dragPoint.x = event.x
            dragPoint.y = event.y
        }
        onReleased: event => {
            dragPoint.x = event.x
            dragPoint.y = event.y
            dragPoint.Drag.drop()
        }
        onCanceled: dragPoint.Drag.cancel()
    }
    DropArea {
        id: folderDrop
        objectName: "assetFolderDrop_" + (tile.asset.id || "")
        anchors.fill: parent
        enabled: tile.isFolder && tile.browser.configured && !tile.browser.busy
        keys: ["application/x-nodetool-asset"]
        readonly property int dropAction: Qt.MoveAction
        function acceptsSource(source) {
            return !!source && source !== tile && !!source.asset && !!source.asset.id
                && source.asset.content_type !== "folder" && source.asset.parent_id !== tile.asset.id
        }
        function sourceId(source) { return acceptsSource(source) ? source.asset.id : "" }
        readonly property bool dropAllowed: acceptsSource(drag.source)
        onDropped: drop => {
            const id = sourceId(drop.source)
            if (id === "") return
            drop.accept(Qt.MoveAction)
            tile.browser.moveAsset(id, tile.asset.id)
        }
    }
    // Hover quick action. It sits above the tile pointer area, so a click does not select or drag.
    // The button is built only for the hovered or focused tile. A favorite keeps a small star at
    // rest. Hosts without favorites show nothing.
    Rectangle {
        id: favoriteBadge
        objectName: "assetFavorite"
        anchors.top: parent.top
        anchors.right: parent.right
        anchors.margins: Ui.Metrics.border + Ui.Metrics.xs
        width: favoriteButton.status === Loader.Ready ? favoriteButton.implicitWidth : Ui.Metrics.small
        height: favoriteButton.status === Loader.Ready ? favoriteButton.implicitHeight : Ui.Metrics.small
        radius: Ui.Metrics.radiusPill
        color: Ui.Theme.scrimMedia
        visible: tile.canFavorite && (tile.showCaption || tile.favorite) && !tile.dragging
        Ui.Icon {
            anchors.centerIn: parent
            visible: favoriteButton.status !== Loader.Ready
            size: Ui.Metrics.iconXs
            name: "star"
            tone: Ui.Text.Warning
        }
        Loader {
            id: favoriteButton
            anchors.centerIn: parent
            active: favoriteBadge.visible && tile.showCaption
            sourceComponent: Ui.ToolbarIconButton {
                objectName: "assetFavoriteButton"
                circular: true
                // The tile keeps keyboard focus, so this button never takes it from the tile.
                focusPolicy: Qt.NoFocus
                iconName: tile.favorite ? "star" : "starBorder"
                iconColor: tile.favorite ? Ui.Theme.statusWarning : Ui.Theme.textOnAccent
                text: tile.favorite ? "Remove favorite" : "Add favorite"
                enabled: !tile.browser.busy
                onClicked: tile.browser.setFavorite(tile.asset.id, !tile.favorite)
            }
        }
    }
}

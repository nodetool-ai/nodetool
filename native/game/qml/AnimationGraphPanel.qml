pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Shapes
import NodeTool.Game 1.0
import NodeTool.UiPrimitives as Ui

Item {
    id: root
    objectName: "animationGraphPanel"
    clip: true

    required property EditorController editor

    property string selectedStateName: ""
    property string draftStateName: ""
    property string draftClipName: ""
    property string newStateName: ""
    property string newClipRef: "clip:0"
    property int graphSyncSeq: 0

    readonly property AnimationGraphModel graph: editor.animationGraphModel

    readonly property int selectedRow: {
        root.graphSyncSeq
        root.graph.count
        if (root.graph.count === 0) {
            return -1
        }
        const matched = root.graph.rowForState(root.selectedStateName)
        return matched >= 0 ? matched : 0
    }

    readonly property string activeStateName: root.selectedRow >= 0
        ? String(root.graph.data(root.graph.index(root.selectedRow, 0), AnimationGraphModel.StateNameRole))
        : ""
    readonly property string activeClipName: root.selectedRow >= 0
        ? String(root.graph.data(root.graph.index(root.selectedRow, 0), AnimationGraphModel.ClipNameRole))
        : ""
    readonly property bool activeIsInitial: root.selectedRow >= 0
        ? Boolean(root.graph.data(root.graph.index(root.selectedRow, 0), AnimationGraphModel.IsInitialRole))
        : false

    readonly property int initialRow: {
        root.graphSyncSeq
        root.graph.count
        root.graph.initialClip
        return root.graph.rowForState(root.graph.initialClip)
    }

    readonly property real initialNodeX: root.initialRow >= 0
        ? Number(root.graph.data(root.graph.index(root.initialRow, 0), AnimationGraphModel.NodeXRole))
        : 0
    readonly property real initialNodeY: root.initialRow >= 0
        ? Number(root.graph.data(root.graph.index(root.initialRow, 0), AnimationGraphModel.NodeYRole))
        : 0

    readonly property real cardWidth: Ui.Metrics.xxxl * 4 + Ui.Metrics.lg
    readonly property real cardHeight: Ui.Metrics.xxxl + Ui.Metrics.xxl

    function syncSelectedDraft(): void {
        root.draftStateName = root.activeStateName
        root.draftClipName = root.activeClipName
    }

    function buildEntityOptions() {
        const items = []
        const ids = root.graph.animatedEntityIds
        let hasSelected = false
        for (let i = 0; i < ids.length; ++i) {
            const id = String(ids[i])
            if (id === root.editor.selectedId) {
                hasSelected = true
            }
            items.push({ label: id, value: id })
        }
        if (root.editor.selectedId.length > 0 && !hasSelected) {
            items.push({ label: root.editor.selectedId, value: root.editor.selectedId })
        }
        return items
    }

    onActiveStateNameChanged: root.syncSelectedDraft()
    onActiveClipNameChanged: root.syncSelectedDraft()
    Component.onCompleted: root.syncSelectedDraft()

    Connections {
        target: root.graph
        function onDataChanged(): void {
            root.graphSyncSeq += 1
        }
        function onRowsInserted(): void {
            root.graphSyncSeq += 1
        }
        function onRowsRemoved(): void {
            root.graphSyncSeq += 1
        }
        function onCountChanged(): void {
            root.graphSyncSeq += 1
        }
        function onGraphChanged(): void {
            root.graphSyncSeq += 1
            root.syncSelectedDraft()
        }
    }

    Rectangle {
        anchors.fill: parent
        color: Ui.Theme.surfacePanel
    }

    Ui.EmptyState {
        anchors.centerIn: parent
        visible: root.editor.is2D
        maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
        title: qsTr("3D Animation Graph")
        message: qsTr("Animator3D clip state graphs are available in 3D games.")
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        visible: !root.editor.is2D

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Ui.Metrics.sm
            spacing: Ui.Metrics.xs

            Ui.Icon {
                name: "hub"
                size: Ui.Metrics.iconSm
                tone: Ui.Text.Secondary
            }

            Ui.Select {
                id: entitySelect
                objectName: "animEntitySelect"
                Layout.preferredWidth: Ui.Metrics.xxxl * 5
                density: Ui.EditorButton.Compact
                accessibleName: qsTr("Animated entity")
                enabled: options.length > 0
                value: root.graph.targetEntityId
                options: {
                    root.graphSyncSeq
                    root.graph.animatedEntityIds
                    root.editor.selectedId
                    return root.buildEntityOptions()
                }
                onValueCommitted: entityId => root.editor.select(String(entityId))
            }

            Ui.EditorButton {
                objectName: "addAnimator3dButton"
                visible: !root.graph.hasAnimator3D && root.editor.hasSelection
                density: Ui.EditorButton.Compact
                variant: Ui.EditorButton.Primary
                iconName: "add"
                text: qsTr("Add Animator3D")
                onClicked: root.editor.ensureAnimator3D(root.editor.selectedId)
            }

            Ui.Text {
                visible: root.graph.hasAnimator3D
                text: qsTr("Rate")
                role: Ui.Typography.SansCaption
                tone: Ui.Text.Secondary
                tight: true
            }

            Ui.NumberField {
                objectName: "animPlaybackRateField"
                visible: root.graph.hasAnimator3D
                Layout.preferredWidth: Ui.Metrics.xxxl * 2 + Ui.Metrics.md
                density: Ui.EditorButton.Compact
                value: root.graph.playbackRate
                from: 0
                to: 8
                stepSize: 0.1
                accessibleName: qsTr("Animation playback rate")
                onValueCommitted: v => root.editor.setAnimatorPlaybackRate(v)
            }

            Ui.Toggle {
                objectName: "animLoopToggle"
                visible: root.graph.hasAnimator3D
                text: qsTr("Loop")
                checked: root.graph.loop
                accessibleName: qsTr("Loop animation playback")
                onCheckedChangedByUser: nextVal => root.editor.setAnimatorLoop(nextVal)
            }

            Ui.Chip {
                objectName: "animLiveClipChip"
                visible: root.editor.playing && root.graph.liveClipName.length > 0
                variant: Ui.Chip.Tone
                tone: Ui.Text.Success
                text: qsTr("Live: %1").arg(root.graph.liveClipName)
            }

            Item {
                Layout.fillWidth: true
            }
        }

        Ui.Separator {
            Layout.fillWidth: true
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            Ui.EmptyState {
                anchors.centerIn: parent
                visible: !root.graph.hasAnimator3D
                maxTextWidth: Math.max(Ui.Metrics.xxxl * 6, parent.width - Ui.Metrics.xl)
                title: qsTr("No Animator3D attached")
                message: root.editor.hasSelection
                    ? qsTr("Attach an Animator3D component to a model entity to map clip states.")
                    : qsTr("Select a 3D model entity to inspect or author its animation states.")
            }

            RowLayout {
                anchors.fill: parent
                spacing: 0
                visible: root.graph.hasAnimator3D

                Rectangle {
                    id: graphViewport
                    objectName: "animGraphCanvas"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    color: Ui.Theme.graphCanvas
                    clip: true

                    Flickable {
                        id: graphFlickable
                        anchors.fill: parent
                        clip: true
                        contentWidth: Math.max(width, Ui.Metrics.xxxl * 18)
                        contentHeight: Math.max(height, Ui.Metrics.xxxl * 10)
                        boundsBehavior: Flickable.StopAtBounds

                        Shape {
                            anchors.fill: parent
                            preferredRendererType: Shape.CurveRenderer
                            visible: root.initialRow >= 0

                            ShapePath {
                                strokeColor: Ui.Theme.accentPrimary
                                strokeWidth: Ui.Metrics.focus
                                fillColor: "transparent"
                                capStyle: ShapePath.RoundCap
                                startX: entryNode.x + entryNode.width
                                startY: entryNode.y + entryNode.height / 2
                                PathLine {
                                    x: root.initialNodeX
                                    y: root.initialNodeY + root.cardHeight / 2
                                }
                            }
                        }

                        Rectangle {
                            id: entryNode
                            objectName: "animEntryNode"
                            x: Ui.Metrics.xl
                            y: Ui.Metrics.xxl
                            width: Ui.Metrics.xxxl * 2 + Ui.Metrics.xl
                            height: Ui.Metrics.standard
                            radius: Ui.Metrics.radiusPill
                            color: Ui.Theme.accentPrimary

                            Ui.Text {
                                anchors.centerIn: parent
                                text: qsTr("Entry")
                                role: Ui.Typography.SansCaption
                                weight: Font.DemiBold
                                tone: Ui.Text.OnAccent
                                tight: true
                            }
                        }

                        Repeater {
                            model: root.graph

                            delegate: Rectangle {
                                id: stateCard
                                required property string stateName
                                required property string clipName
                                required property bool isInitial
                                required property bool isLiveActive
                                required property real nodeX
                                required property real nodeY

                                objectName: "animStateCard-" + stateCard.stateName
                                x: stateCard.nodeX
                                y: stateCard.nodeY
                                width: root.cardWidth
                                height: root.cardHeight
                                radius: Ui.Metrics.radiusCard
                                color: Ui.Theme.graphNode
                                border.width: (stateCard.isLiveActive || stateCard.stateName === root.activeStateName)
                                    ? Ui.Metrics.focus
                                    : Ui.Metrics.border
                                border.color: stateCard.isLiveActive
                                    ? Ui.Theme.statusSuccess
                                    : stateCard.stateName === root.activeStateName
                                        ? Ui.Theme.borderFocus
                                        : Ui.Theme.borderControl

                                ColumnLayout {
                                    anchors.fill: parent
                                    anchors.margins: Ui.Metrics.sm
                                    spacing: Ui.Metrics.micro

                                    RowLayout {
                                        Layout.fillWidth: true
                                        spacing: Ui.Metrics.xs

                                        Ui.Text {
                                            Layout.fillWidth: true
                                            text: stateCard.stateName
                                            role: Ui.Typography.SansLabel
                                            weight: Font.DemiBold
                                            tight: true
                                            elide: Text.ElideRight
                                        }

                                        Ui.Chip {
                                            visible: stateCard.isInitial
                                            variant: Ui.Chip.Tone
                                            tone: Ui.Text.Info
                                            text: qsTr("Init")
                                        }
                                    }

                                    Ui.Text {
                                        Layout.fillWidth: true
                                        text: stateCard.clipName
                                        role: Ui.Typography.MonoCaption
                                        tone: stateCard.isLiveActive ? Ui.Text.Success : Ui.Text.Secondary
                                        tight: true
                                        elide: Text.ElideRight
                                    }
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onPressed: root.selectedStateName = stateCard.stateName
                                }
                            }
                        }
                    }
                }

                Ui.Separator {
                    orientation: Qt.Vertical
                    Layout.fillHeight: true
                }

                Ui.ScrollArea {
                    Layout.preferredWidth: Ui.Metrics.xxxl * 7
                    Layout.fillHeight: true

                    ColumnLayout {
                        width: parent.width - Ui.Metrics.sm
                        spacing: Ui.Metrics.sm

                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.margins: Ui.Metrics.sm
                            spacing: Ui.Metrics.xs
                            visible: root.selectedRow >= 0

                            Ui.Text {
                                text: qsTr("Selected State")
                                role: Ui.Typography.SansCaption
                                weight: Font.DemiBold
                                tone: Ui.Text.Secondary
                                tight: true
                            }

                            Ui.TextField {
                                objectName: "animEditStateNameField"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                value: root.draftStateName
                                placeholderText: qsTr("State name")
                                accessibleName: qsTr("Selected animation state name")
                                onValueCommitted: v => root.draftStateName = String(v)
                            }

                            Ui.TextField {
                                objectName: "animEditClipRefField"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                value: root.draftClipName
                                placeholderText: "clip:0"
                                accessibleName: qsTr("Selected glTF clip reference")
                                onValueCommitted: v => root.draftClipName = String(v)
                            }

                            RowLayout {
                                Layout.fillWidth: true
                                spacing: Ui.Metrics.xs

                                Ui.EditorButton {
                                    objectName: "animUpdateStateButton"
                                    Layout.fillWidth: true
                                    density: Ui.EditorButton.Compact
                                    variant: Ui.EditorButton.Outlined
                                    text: qsTr("Update")
                                    onClicked: {
                                        if (root.editor.updateAnimationState(
                                                root.activeStateName,
                                                root.draftStateName,
                                                root.draftClipName)) {
                                            root.selectedStateName = root.draftStateName
                                        }
                                    }
                                }

                                Ui.EditorButton {
                                    objectName: "animSetInitialButton"
                                    Layout.fillWidth: true
                                    density: Ui.EditorButton.Compact
                                    variant: Ui.EditorButton.Flat
                                    enabled: !root.activeIsInitial
                                    text: qsTr("Set Initial")
                                    onClicked: root.editor.setAnimatorInitialClip(root.activeStateName)
                                }
                            }

                            Ui.EditorButton {
                                objectName: "animRemoveStateButton"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                variant: Ui.EditorButton.Destructive
                                text: qsTr("Remove State")
                                onClicked: root.editor.removeAnimationState(root.activeStateName)
                            }
                        }

                        Ui.Separator {
                            Layout.fillWidth: true
                        }

                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.margins: Ui.Metrics.sm
                            spacing: Ui.Metrics.xs

                            Ui.Text {
                                text: qsTr("Add State")
                                role: Ui.Typography.SansCaption
                                weight: Font.DemiBold
                                tone: Ui.Text.Secondary
                                tight: true
                            }

                            Ui.TextField {
                                objectName: "animNewStateNameField"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                value: root.newStateName
                                placeholderText: qsTr("e.g. walk")
                                accessibleName: qsTr("New animation state name")
                                onValueCommitted: v => root.newStateName = String(v)
                            }

                            Ui.TextField {
                                objectName: "animNewClipRefField"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                value: root.newClipRef
                                placeholderText: "clip:1"
                                accessibleName: qsTr("New glTF clip reference")
                                onValueCommitted: v => root.newClipRef = String(v)
                            }

                            Ui.EditorButton {
                                objectName: "animAddStateButton"
                                Layout.fillWidth: true
                                density: Ui.EditorButton.Compact
                                variant: Ui.EditorButton.Primary
                                iconName: "add"
                                text: qsTr("Add State")
                                onClicked: {
                                    const nextState = root.newStateName.trim()
                                    if (nextState.length > 0 && root.editor.addAnimationState(nextState, root.newClipRef)) {
                                        root.selectedStateName = nextState
                                        root.newStateName = ""
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

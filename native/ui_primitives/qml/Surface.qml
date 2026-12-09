import QtQuick

Rectangle {
    id: root
    enum Variant {
        Canvas,
        Panel,
        Input,
        Overlay
    }
    property int variant: 1
    property bool selected: false
    property bool elevated: false
    property bool primaryCta: false
    property bool ctaActive: false
    property bool ctaDisabled: false
    property bool hovered: false
    Gradient {
        id: ctaGradient
        GradientStop { position: 0.0; color: root.hovered ? Theme.graphRunCtaHoverTop : Theme.graphRunCtaTop }
        GradientStop { position: 1.0; color: root.hovered ? Theme.graphRunCtaHoverBottom : Theme.graphRunCtaBottom }
    }
    Rectangle {
        visible: root.primaryCta
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.leftMargin: Metrics.lg
        anchors.right: parent.right
        anchors.rightMargin: Metrics.lg
        height: Metrics.border
        color: Theme.graphRunCtaHighlight
    }
    Rectangle {
        z: -1
        visible: root.elevated && GraphicsInfo.api !== GraphicsInfo.Software
        anchors.fill: parent
        anchors.margins: -Metrics.xs
        anchors.topMargin: Metrics.xs
        anchors.bottomMargin: -Metrics.md
        color: Theme.scrimMedia
        opacity: 0.25
        radius: Metrics.radiusOverlay + Metrics.xs
    }
    onVariantChanged: if (variant < 0 || variant > 3) {
        console.warn("Invalid surface variant");
        variant = 1;
    }
    gradient: primaryCta ? ctaGradient : null
    color: ctaActive ? (hovered ? Theme.actionHover : Theme.surfacePanel)
        : ctaDisabled ? Theme.actionDisabled
        : primaryCta ? Theme.graphRunCtaBottom
        : variant === 0 ? Theme.surfaceCanvas : variant === 2 ? Theme.surfaceInput : variant === 3 ? Theme.surfaceOverlay : Theme.surfacePanel
    radius: variant === 0 ? 0 : variant === 3 ? Metrics.radiusOverlay : Metrics.radiusCard
    border.width: variant === 0 ? 0 : Metrics.border
    border.color: selected ? Theme.borderFocus : Theme.borderSubtle
}

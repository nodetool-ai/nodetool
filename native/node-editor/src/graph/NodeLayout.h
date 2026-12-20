#pragma once
#include <QColor>
#include "IconPaths.h"
#include "TypeStyle.h"
#include <QHash>
#include <QImage>
#include <QSize>
#include <QRectF>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVector>
#include <optional>

namespace nodetool {
// Measurements from web/src/components/node and web/src/styles. The native
// painter and the visual comparison both read them from here.
namespace node_metrics {
inline constexpr int defaultWidth = 280;
inline constexpr int rerouteWidth = 60;
inline constexpr int rerouteHeight = 20;
inline constexpr int rerouteLabelGap = 6;
inline constexpr int radius = 10;
inline constexpr int borderWidth = 1;
inline constexpr int padding = 8;
inline constexpr int headerPaddingX = 12;
inline constexpr int headerBandBottom = 33;
inline constexpr int micro = 2;
inline constexpr int headerHeight = 24;
inline constexpr int titleOffset = 28;
inline constexpr int disabledBadgeWidth = 70;
// web/src/styles/vars.css --node-collapsed-height and --node-collapsed-min-width.
inline constexpr int collapsedHeight = 40;
inline constexpr int collapsedMinimumWidth = 140;
// web/src/styles/nodes.states.css bypassed card and edge opacity.
inline constexpr double disabledOpacity = 0.8;
inline constexpr double disabledWireOpacity = 0.5;
inline constexpr int contentTop = 37;
inline constexpr int rowHeight = 18;
inline constexpr int handleRowStep = 28;
inline constexpr int inlineRowGap = 6;
inline constexpr int fieldHeight = 29;
inline constexpr int multilineFieldHeight = 65;
// The code field of a Code node card. CodePropertyEditor.qml uses the same
// numbers, so the inline editor lands on the painted field without a shift.
inline constexpr int codeFontSize = 12;
inline constexpr int codePaddingY = 6;
inline constexpr int codeGutterWidth = 32;
inline constexpr int codeTextGap = 8;
inline constexpr int codeMinimumHeight = 200;
inline constexpr int previewHeight = 80;
// ContentCardBody's top padding places its preview below the handle column.
inline constexpr int contentPreviewTop = 47;
// NumberInput's small editor, below the label on Integer Input.
inline constexpr int integerFieldHeight = 28;
inline constexpr int integerFieldBottomGap = 3;
inline constexpr int playbackHeight = 180;
// web/src/components/node/NodeProgress.tsx in a content card: the band below
// the body holds a count label above a 6 px bar inset 11 px from each side.
inline constexpr int progressHeight = 47;
inline constexpr int progressLabelTop = 44;
inline constexpr int progressBarTop = 25;
inline constexpr int progressBarHeight = 6;
inline constexpr int progressBarInset = 11;
// Bespoke card bodies, measured on the web capture of the window parity fixture.
// A bespoke body starts below the header and the body's 2 px padding.
inline constexpr int bodyTop = 35;
// web/src/components/node_types/editing/PromptComposerBody.tsx
inline constexpr int composerHeight = 90;
inline constexpr int composerPadding = 6;
inline constexpr int composerLineHeight = 17;
inline constexpr int variableBarHeight = 30;
inline constexpr int chipHeight = 16;
inline constexpr int chipPadding = 8;
inline constexpr int chipRadius = 4;
inline constexpr int segmentPadding = 12;
inline constexpr int chipGap = 4;
// Card warning bands: 8 px padding around an 11 px caption, and the Connect
// provider button 1.8 em high with 16 px side margins (ApiKeyValidation.tsx).
inline constexpr int warningBandHeight = 30;
inline constexpr int warningButtonHeight = 20;
inline constexpr int warningButtonInset = 16;
// web/src/components/node/NodeErrors.tsx: tinted error banner below the header
// with wrapped message text and a row of outlined action buttons.
inline constexpr int errorBannerRadius = 8;
inline constexpr int errorBannerPadding = 8;
inline constexpr int errorBannerGap = 8;
inline constexpr int errorBannerMaxTextHeight = 160;
inline constexpr int errorActionHeight = 22;
inline constexpr int errorActionIcon = 12;
inline constexpr int errorActionPadX = 7;
inline constexpr int errorActionIconGap = 4;
// The CheckerDropzone empty states of OutputNode.tsx and PreviewNode.tsx.
inline constexpr int outputPlaceholderHeight = 80;
inline constexpr int outputMinimumHeight = 150;
inline constexpr int previewNodeWidth = 400;
inline constexpr int previewNodeHeight = 300;
inline constexpr double headerHandleY = 21;
// The select, slider and mode switch of BlurBody.tsx and ResizeImageBody.tsx.
inline constexpr int controlHeight = 24;
inline constexpr int controlLabelWidth = 36;
inline constexpr int sliderRowHeight = 18;
inline constexpr int sliderTrack = 4;
inline constexpr double sliderThumb = 12;
inline constexpr int sliderValueWidth = 32;
inline constexpr int dimensionLabelHeight = 12;
inline constexpr int lockWidth = 28;
// NodeModelChips.tsx and AddDynamicOutputButton.tsx under a content card.
inline constexpr int modelChipHeight = 30;
// The preset name under an image size's boxes, ImageSizeProperty.tsx's matched-preset-label.
inline constexpr int imageSizeCaptionHeight = 12;
// DataframeProperty.tsx: the Add column tab, its drop zone and the table preview under it.
inline constexpr int dataframeButtonHeight = 22;
inline constexpr int dataframeDropHeight = 64;
inline constexpr int dataframeTableHeight = 65;
inline constexpr int actionHeight = 28;
inline constexpr int actionGap = 7;
// The image editing bodies in web/src/components/node_types/editing share one
// column: a 96 px preview-area, 2 px gaps between blocks, and a zero-height
// outputs-row followed by the body padding, card padding and border.
inline constexpr int imageBodyPreviewHeight = 96;
inline constexpr int bodyGap = 2;
inline constexpr int imageBodyBottom = 13;
// AdjustmentSlider's 24 px slider-wrap, a bare NodeSlider's 20 px root, the
// compact NodeSelect, a quiet ToggleGroup and the 20 px ColorPicker button.
inline constexpr int adjustmentRowHeight = 24;
inline constexpr int nodeSliderHeight = 20;
inline constexpr int selectHeight = 24;
inline constexpr int toggleHeight = 24;
inline constexpr int swatchSize = 20;
// AdjustmentSlider's value cell is at least 40 px, its label lines 1.3 em, and
// its slider column takes 1.4 fr against the label's 1 fr.
inline constexpr int adjustmentValueWidth = 40;
inline constexpr double adjustmentSliderFraction = 1.4;
// BESPOKE_DEFAULT_HEIGHTS in web/src/components/node_types/editing/bespokeNodeSizes.ts.
inline constexpr int liftGammaGainHeight = 580;
inline constexpr int splitToningHeight = 380;
inline constexpr int generatorHeight = 460;
inline constexpr double adjustmentLabelLineHeight = 1.3;
// GetVariableBody's 1.4 em explanation text and its 4 px block gap.
inline constexpr double hintLineHeight = 1.4;
inline constexpr int getVariableGap = 4;
// CompareImagesNode.tsx: the card is at least 300 by 250 and its comparer fills the padded body.
inline constexpr int compareMinimumWidth = 300;
inline constexpr int compareMinimumHeight = 250;
// ConstantStringNode.tsx: a text area 4 px below the header, at least 60 px,
// with 6 px padding and 11 px text on 1.2 em lines. The card grows to fit
// its text up to 600 px and is at least 200 px wide.
inline constexpr int stringGap = 4;
inline constexpr int stringTextMinimum = 60;
inline constexpr int stringTextPadding = 6;
inline constexpr double stringLineHeight = 1.2;
inline constexpr int stringMaximumHeight = 600;
inline constexpr int stringMinimumWidth = 200;
// A small ToolbarIconButton in a header: 4 px padding around a 13 px icon,
// 2 px apart and 4 px from the header's right edge.
inline constexpr int headerButtonSize = 21;
inline constexpr int headerButtonIcon = 13;
inline constexpr int headerButtonInset = 4;
// A small StateIconButton: 5 px padding around a 20 px icon.
inline constexpr int iconButtonSize = 30;
inline constexpr int iconButtonIcon = 20;
// RotateAndFlipBody.tsx: the degree readout is at least 48 px wide.
inline constexpr int angleReadoutWidth = 48;
// DynamicSchemaNodeShell.tsx: the content column is at least 120 px tall. The
// hint is padded 4 px by 6 px, and the footer caption 2 px by 4 px, 2 px below the inputs.
inline constexpr int schemaContentMinimum = 120;
inline constexpr int schemaHintPaddingX = 6;
inline constexpr int schemaHintPaddingY = 4;
inline constexpr int schemaFooterPadding = 2;
// The media drop zone of an image input value.
inline constexpr int dropZoneGap = 5;
inline constexpr int dropZoneHeight = 46;
inline constexpr int iconSize = 16;
// RunModelButton: 4 px by 16 px padding, a 16 px icon and a 6 px gap in a 24 px button.
inline constexpr int runButtonPadding = 16;
inline constexpr int runButtonGap = 6;
inline constexpr int runButtonHeight = 24;
// LevelsBody's HIST_HEIGHT.
inline constexpr int histogramHeight = 56;
// The width the inline color editor takes over a small swatch.
inline constexpr int colorEditorWidth = 240;
// LayerRow: 40 px thumbnail, 96 px blend select and 28 px icon buttons.
inline constexpr int layerThumbnail = 40;
inline constexpr int layerBlendWidth = 96;
inline constexpr int layerButton = 28;
inline constexpr int fieldRadius = 6;
inline constexpr double handleDiameter = 12;
inline constexpr double handleRing = 2;
inline constexpr double wireWidth = 2.0;
inline constexpr double wireSelectedWidth = 2.5;
inline constexpr double wireHoverWidth = 3.5;
inline constexpr double wireGlowWidth = 8.0;
inline constexpr double wireOpacity = 0.65;
inline constexpr double wireGlowOpacity = 0.25;
// Subtle 4px halo on active and hovered edges in the edge color at 25 percent opacity.
inline constexpr double wireHoverGlowOpacity = 0.25;
inline constexpr double wireHoverGlowSpread = 4.5;
inline constexpr double wireHitWidth = 10;
// The web's streaming-edge width while a message flows, and its stream count pill padding.
inline constexpr double wireStreamingWidth = 4;
inline constexpr double wireBadgePaddingX = 8;
inline constexpr double wireBadgePaddingY = 2;
// The web's ControlEdge.tsx: an amber 8 4 dash, 2 wide at 0.7 opacity and 3 wide at full opacity when selected.
inline constexpr double controlWireWidth = 2;
inline constexpr double controlWireSelectedWidth = 3;
inline constexpr double controlWireOpacity = 0.7;
inline constexpr double controlWireDashOn = 8;
inline constexpr double controlWireDashOff = 4;
inline constexpr double controlWireHitWidth = 12;
// The web's not-run opacity for an item on the untaken side of an If or Switch.
inline constexpr double notRunOpacity = 0.4;
// The longest control offset QtNodes' fixed connection bounds can contain.
inline constexpr double wireMaxReverseOffset = 200;
// QtNodes grows connection bounds by its PointDiameter setting. This covers the
// hit stroke plus the short reverse wires whose offset exceeds its control points.
inline constexpr double wireBoundsMargin = 16;
inline constexpr double gridGap = 20;
inline constexpr double gridCross = 3;
inline constexpr int fontTitle = 13;
inline constexpr int fontLabel = 13;
inline constexpr int fontValue = 11;
// Painted card controls (CardControls.h). Fades are alpha factors on a theme color.
inline constexpr int fontCaption = fontValue - micro;
inline constexpr double mutedOpacity = 0.7;
inline constexpr double placeholderIconOpacity = 0.65;
inline constexpr double chipFillOpacity = 0.18;
inline constexpr double activeFillOpacity = 0.1;
// A 1 px outline is stroked on pixel centers, 0.5 px inside its rect.
inline constexpr double outlineInset = 0.5;
inline constexpr int actionRadius = 1;
// The checker cell of an empty state and the right padding a choice reserves for its chevron.
inline constexpr int placeholderCell = 16;
inline constexpr int choiceInset = 24;
// The chevron: its center sits 12 px from the field's right edge, 6 px wide and 3 px tall.
inline constexpr double chevronInset = 12;
inline constexpr double chevronHalfWidth = 3;
inline constexpr double chevronHalfHeight = 1.5;
inline constexpr double chevronStroke = 1.2;
// A drop zone's icon-hint text line.
inline constexpr double dropZoneLine = 12;
} // namespace node_metrics

// Composer, Slider, Segmented, Lock, ModelChip, Action and DropZone rows belong
// to the bespoke bodies. Their controls sit in NodeRow::rect.
enum class NodeRowKind { Handle, Label, Field, Multiline, Number, Toggle, Preview,
                         Composer, Slider, Segmented, Lock, ModelChip, Action, DropZone, Swatch, ImageSize,
                         // A dashed placement rectangle over a preview (rect, may be empty)
                         // and a size badge in the corner of parts[0] (value).
                         Overlay,
                         // CropBody's crop rectangle over the image in rect. minimum and
                         // maximum hold the image size, optionValues the left, top,
                         // right and bottom edges in image pixels, value the size badge.
                         Crop,
                         // LevelsBody's histogram: parts[0] the area, rect the bars,
                         // optionValues 256 bar heights from 0 to 1, value the view
                         // ("r", "g", "b" or "luminance") that picks the color.
                         Histogram,
                         // PainterBody's canvas: parts[0] the area, rect the canvas,
                         // minimum and maximum its size in pixels, media[0] the mask and
                         // media[1] the source, number the background opacity, step the
                         // brush size, value the color, checked the eraser and
                         // optionValues[0] the brush opacity.
                         Paint,
                         BodyCaption, ListItem, CollectionTile, Knob, Waveform, Envelope, Caption,
                         // ImageComparer: media[0] image A over media[1] image B in rect,
                         // number the divider from 0 to 1, checked vertical, options the
                         // two labels.
                         Compare,
                         // Interactive realtime music widgets (MiniKeyboard and StepSequencer).
                         MiniKeyboard, StepSequencer };


// The body a card draws, chosen by node type as the web's bespoke body registry does.
enum class CardBody { Generic, Content, Prompt, Output, Preview, Blur, ResizeImage,
                      Adjustment, SimpleFilter, Scale, Offset, Pad, Outline, DropShadow, ColorOverlay,
                      ChromaKey, Channels, Mask, HslAdjust, Generator, GetVariable,
                      CompareImages, ConstantString, RotateFlip, Resize, Fit, Paste, CanvasResize, Curves, Levels, Crop,
                      MasksExtractor, Painter, Compositor, ExtractVideoFrame, ListGenerator, Collection, SynthModule, AudioOut,
                      MiniKeyboard, StepSequencer };

// One media value on a card: an image, video or audio reference and, for an
// image, the thumbnail CardMediaLoader decoded. rect is card-local.
enum class CardMediaState { Unrequested, Loading, Ready, Failed };
struct CardMediaItem {
  QVariant locator;
  // The asset id or uri the item loads, so a changed value loads again.
  QString identity;
  CardMediaState state = CardMediaState::Unrequested;
  QImage image;
  // The image's or video's own size, before scaling.
  QSize natural;
  QRectF rect;
};

struct NodeRow {
  NodeRowKind kind = NodeRowKind::Label;
  QString label;
  QString propertyName;
  // Dynamic input label and its visible rename control, in card coordinates.
  QRectF renameLabelRect;
  QRectF renameButtonRect;
  // The web's slot type chip, which retypes an unconnected input of a
  // user-owned node, and the remove control of every dynamic input.
  QRectF typeChipRect;
  QString typeChip;
  QRectF removeButtonRect;
  QString value;
  QString typeName;
  bool conditionalUnavailable = false;
  bool placeholder = false;
  bool checked = false;
  bool choice = false;
  bool bare = false;
  // A Multiline row that holds source code: a monospace field with a line gutter.
  bool code = false;
  // The NodeTool.CodeEditor language of a code row, as CodePropertyEditor.qml picks it.
  QString codeLanguage;
  double y = 0;
  double height = 0;
  double fieldY = 0;
  int port = -1;
  // A bespoke control's bounds in card coordinates.
  QRectF rect;
  // A mode switch's segment bounds, in card coordinates.
  QVector<QRectF> parts;
  QString icon;
  // Segment labels, slider bounds or the composer's known variable names.
  QStringList options;
  QVariantList optionValues;
  int selected = -1;
  double minimum = 0;
  double maximum = 0;
  double step = 1;
  double number = 0;
  // A slider's label and value cells, and the grid gap between its columns,
  // when they differ from the Blur row.
  double labelWidth = 0;
  double valueWidth = 0;
  double columnGap = 0;
  // A bespoke label wraps within its rect at this font size, or the 11 px caption when 0.
  bool wrap = false;
  int textSize = 0;
  // A bipolar slider fills from zero and signs positive values.
  bool bipolar = false;
  // A synth knob sweeps its range on a log scale and formats its value in unit
  // ("hz", "s", "ms", "db", "x" or none). accent names the module's palette key.
  bool logScale = false;
  QString unit;
  QString accent;
  // A card warning band (ApiKeyValidation.tsx, InputNodeNameWarning.tsx): a
  // centered uppercase caption in warning ink on a faint warning fill. An
  // Action row with it draws the filled warning button.
  bool warning = false;
  // A field or node validation error band/highlight (run validation_issues).
  bool error = false;
  // A slider thumb turns primary once its value leaves this default, as
  // AdjustmentSlider's changed flag. A bare NodeSlider keeps a neutral thumb.
  bool tracksDefault = false;
  double defaultNumber = 0;
  // The command an Action row requests: "addVariable" or "addOutput". A
  // Segmented row with "previewTab" switches the body's view state (its preview
  // tab, or the Levels channel), not a property. A "resetSliders" row writes
  // the defaults in optionValues to the properties in options, or else every
  // default-tracking slider's default.
  QString action;
  // A media drop zone's value kind ("image", "video" or "audio") and items. A
  // list draws its items in a grid above listZone, its own drop zone.
  QString mediaKind;
  QVector<CardMediaItem> media;
  bool mediaList = false;
  QRectF listZone;
};

// Runtime error banner matching web/src/components/node/NodeErrors.tsx:
// sits below the header above the body, with wrapped error text and an
// outlined action bar (Logs, Report, Copy) flowing beneath it.
struct NodeErrorBanner {
  QRectF rect;
  QRectF textRect;
  QString text;
  QRectF logsRect;
  QRectF reportRect;
  QRectF copyRect;
  bool isEmpty() const { return rect.isEmpty(); }
};

struct NodeLayout {
  QSize size{node_metrics::defaultWidth, 72};
  // The selected body tab shows an input's image, so the run result is hidden.
  bool sourceTab = false;
  QSize minimumSize{150, 40};
  QString title;
  // A shared Material path name for the inspector and catalog.
  QString icon;
  // The web data type icon the card header draws, from web/src/config/IconForType.tsx.
  QString typeIcon;
  CardBody body = CardBody::Generic;
  // A bespoke body paints a run result here instead of growing the card.
  QRectF resultRect;
  // Where a card with no result area starts its media player: the end of its content.
  double mediaTop = 0;
  // How far a flexible preview grew to fill an authored or default card height.
  // The card's minimum height excludes it.
  int flexHeight = 0;
  QColor accent;
  // An unselected edge color other than the divider, such as a provider node's tinted edge.
  QColor edge;
  // The running ring's conic stops: output then property type colors, five
  // entries, as getNodeColors in web/src/components/node/BaseNode.tsx.
  QVector<QColor> runningColors;
  bool unknown = false;
  bool hasValidationError = false;
    // A header-only strip: every handle sits on its midline and no body draws.
    bool collapsed = false;
    bool subgraph = false;
    // A header button at the right of the title, such as the ComfyUI runner's
    // workflow loader. Empty for a card without one.
    QString headerAction;
    QRectF headerActionRect() const {
        // A 16 px icon in 4 px padding, 4 px from the card's right edge, centered on the header.
        const double side = node_metrics::iconSize + 8;
        const double top = node_metrics::borderWidth + node_metrics::padding + (node_metrics::headerHeight - side) / 2.0;
        return QRectF(size.width() - node_metrics::borderWidth - 4 - side, top, side, side);
    }
    bool addOutput = false;
    bool runningProgress = false;
    // A running card other than a subgraph with a known total shows a progress band.
    bool progressBand = false;
    QRectF outputFormRect() const { return QRectF(node_metrics::padding, footerRect().y() - node_metrics::handleRowStep * (runningProgress ? 2 : 1), size.width() - 2 * node_metrics::padding, node_metrics::handleRowStep); }
    QString childCount;
    QRectF footerRect() const { return QRectF(0, size.height() - node_metrics::handleRowStep, size.width(), node_metrics::handleRowStep); }
  NodeErrorBanner errorBanner;
  QVector<NodeRow> rows;
  // The image arriving at each image handle of a body that reads its source,
  // by handle name. CardMediaLoader loads their thumbnails.
  QHash<QString, CardMediaItem> sources;
  QVector<double> inputY;
  QVector<double> outputY;
  // The card and its visible handles. The view asks for it on every move and
  // paint, so it is computed once per layout.
  mutable std::optional<QRectF> bounds;
};

// The web header icon key for a type name, as iconMap in web/src/config/IconForType.tsx.
QString webTypeIcon(const QString &type);
// The web data type SVG with its currentColor replaced, or empty when none exists.
QByteArray webTypeIconSvg(const QString &key, const QColor &color);
// "first_name" becomes "First name", as the web's property labels do.
QString displayName(const QString &name);
} // namespace nodetool

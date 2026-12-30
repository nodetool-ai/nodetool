export { buildFablesynthFactoryPresets } from "./components/daw/devices/fablesynthFactoryPresets.js";
export { VstInstrument } from "./components/daw/devices/VstInstrument.js";
export { default as VstDeviceView } from "./components/daw/devices/VstDeviceView.js";
export * from "./components/daw/devices/bl1Params.js";
export * from "./components/daw/devices/dr1Params.js";
export * from "./components/daw/devices/wt1Params.js";
export * from "./components/daw/devices/liveDevice.js";
export * from "./components/daw/devices/vstBridge.js";
export {
  fxView,
  instrumentView,
  type FxDeviceViewProps,
  type InstrumentDeviceViewProps
} from "./components/daw/devices/deviceViews.js";
export * from "./components/daw/fablesynth/params.js";
export * from "./components/daw/fablesynth/presets.js";
export {
  BASS_PARAMS,
  defaultBassParams
} from "./components/daw/fablesynth/bass/params.js";
export * from "./components/daw/fablesynth/bass/patches.js";
export * from "./components/daw/fablesynth/drum/kits.js";
export * from "./components/daw/fablesynth/components/displays/canvas.js";
export * from "./components/daw/fx/fableFxParams.js";
export { FABLE_FX_VIEWS } from "./components/daw/fx/FableFxDeviceView.js";
export * from "./components/daw/harmony/chordRows.js";
export * from "./components/daw/harmony/harmonyUIStore.js";
export * from "./components/daw/harmony/ChordClipStrip.js";
export * from "./components/daw/harmony/ChordGlobalRows.js";
export * from "./components/daw/transport/loopRange.js";
export * from "./components/daw/transport/metronome.js";

export { DawWorkspace, type DawWorkspaceProps } from "./components/daw/dock/DawWorkspace.js";
export { DawDock, type DawDockProps } from "./components/daw/dock/DawDock.js";
export {
  DEVICE_DRAG_MIME,
  DeviceCard,
  type DeviceCardProps
} from "./components/daw/dock/DeviceCard.js";
export {
  DeviceChainView,
  INSTRUMENT_NAMES,
  MASTER_TARGET_VALUE,
  effectTitle,
  effectViewKey,
  effectViewWidth,
  isDeviceTrack,
  type DeviceChainViewProps,
  type DeviceTarget
} from "./components/daw/dock/DeviceChainView.js";

export { HarmonyPanel } from "./components/daw/harmony/HarmonyPanel.js";
export {
  CompBrowser,
  CompGrid,
  RATE_NAMES,
  STRUM_NAMES,
  VOICING_NAMES,
  loadCompEntry,
  type CompBrowserProps
} from "./components/daw/harmony/CompBrowser.js";
export { ScaleStrip, type ScaleStripProps } from "./components/daw/harmony/ScaleStrip.js";

export { MixerView, type MixerViewProps } from "./components/daw/mixer/MixerView.js";
export {
  ChannelStripView,
  MIXER_PHONE_MAX_PX,
  MIXER_STRIP_WIDTH_PX,
  MasterStrip,
  STRIP_CLASS,
  TrackStrip,
  shortInstrumentName,
  type ChannelStripViewProps,
  type MasterStripProps,
  type StripChannel,
  type TrackStripProps
} from "./components/daw/mixer/ChannelStrip.js";
export {
  EffectDevicePopover,
  POPOVER_MAX_PARAMS,
  effectParamCount,
  type EffectDevicePopoverProps,
  type OpenEffect
} from "./components/daw/mixer/EffectDevicePopover.js";
export { InsertSlots, type InsertSlotsProps } from "./components/daw/mixer/InsertSlots.js";
export {
  FADER_MARKS,
  FADER_MAX_DB,
  FADER_MIN_DB,
  MIXER_MAX_DB,
  dbToFaderPosition,
  faderPositionToDb,
  formatDb,
  formatPan,
  panValueText,
  parseDb
} from "./components/daw/mixer/faderTaper.js";
export { analyserPeak, stereoTapReader } from "./components/daw/mixer/meterLevels.js";

export {
  default as FableSynthInstrumentEditor,
  InstrumentKeyboard
} from "./components/Tracks/FableSynthInstrumentEditors.js";

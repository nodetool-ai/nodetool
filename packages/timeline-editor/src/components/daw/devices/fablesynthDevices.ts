import type { LiveDeviceFactories } from "./liveDevice.js";

/** Only hosts that play these instruments include their lazy worklets and samples. */
export const fablesynthDevices: LiveDeviceFactories = Object.freeze<LiveDeviceFactories>({
  wavetable: async (ctx, instrument, options) =>
    (await import("./wt1Device.js")).createWt1Device(ctx, instrument, options),
  bass: async (ctx, instrument, options) =>
    (await import("./bl1Device.js")).createBl1Device(ctx, instrument, options),
  drum: async (ctx, instrument, options) =>
    (await import("./dr1Device.js")).createDr1Device(ctx, instrument, options)
});

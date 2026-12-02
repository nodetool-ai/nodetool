// Required change 4: node:timers/promises.setTimeout over the guest timers.
const later = globalThis.setTimeout;
export const setTimeout = (ms, value) => new Promise((resolve) => later(() => resolve(value), ms));
export default { setTimeout };

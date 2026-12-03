// node:timers/promises over the guest timers.
export const setTimeout = (ms, value) => new Promise((resolve) => globalThis.setTimeout(() => resolve(value), ms));
export default { setTimeout };

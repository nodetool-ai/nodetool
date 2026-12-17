/**
 * Mounting the platform's own capability modules for one Node action.
 *
 * Binds `capability-modules-core.ts` to the server capability registry and
 * dispatcher. Guest-safe callers import `./capability-modules-core.js` directly.
 */

import {
  capabilityModuleSpecs,
  createCapabilityDispatcher
} from "../capabilities/dispatcher.js";
import {
  capabilityModuleOf,
  listCapabilityModules
} from "../capabilities/registry.js";
import type { CapabilityRun } from "../capabilities/types.js";
import {
  mountCapabilityModulesCore,
  type CapabilityModuleMount,
  type CapabilityRegistryAdapter,
  type MountCapabilityModulesOptions
} from "./capability-modules-core.js";

export {
  SANDBOX_IMAGE_NOTE,
  SESSION_CAPABILITY_MODULE,
  graftedModuleFor,
  type CapabilityModuleMount,
  type MountCapabilityModulesOptions,
  type SessionCapabilityModule
} from "./capability-modules-core.js";

export const SERVER_CAPABILITY_REGISTRY: CapabilityRegistryAdapter = {
  listModules: listCapabilityModules,
  moduleOf: capabilityModuleOf,
  moduleSpecs: capabilityModuleSpecs,
  createDispatcher: createCapabilityDispatcher
};

export function mountCapabilityModules(
  code: string,
  run: CapabilityRun | undefined,
  options: MountCapabilityModulesOptions = {}
): Promise<CapabilityModuleMount> {
  return mountCapabilityModulesCore(
    code,
    run,
    options,
    SERVER_CAPABILITY_REGISTRY
  );
}

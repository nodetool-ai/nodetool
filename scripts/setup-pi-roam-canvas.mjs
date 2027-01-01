#!/usr/bin/env node
// Kept for Canvas builds that invoke this path directly.
import { setupPiRoam } from "./setup-pi-roam.mjs";

await setupPiRoam("canvas");

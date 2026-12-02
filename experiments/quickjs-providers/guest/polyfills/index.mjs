import { installTextEncoding } from "./text-encoding.mjs";
import { installUrl } from "./url.mjs";
import { installAbort } from "./abort.mjs";
import { installStreams } from "./streams.mjs";
import { installFormData } from "./formdata.mjs";
import { installFetch } from "./fetch.mjs";
import { installConsole } from "./console.mjs";

export function installGuestPolyfills(target = globalThis) {
  installTextEncoding(target);
  installUrl(target);
  installAbort(target);
  installStreams(target);
  installFormData(target);
  installFetch(target);
  installConsole(target);
}

installGuestPolyfills(globalThis);

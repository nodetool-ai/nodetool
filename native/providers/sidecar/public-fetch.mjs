// The fetch of web_fetch in the provider sidecar. It applies the safeFetch
// rule on every hop (https only, no private address literal, each redirect
// checked) and checks each address a name resolves to when the socket
// connects, so a public name that resolves to a private address is refused
// too. It uses its own undici fetch, never the provider fetch of main.mjs,
// which sends vendor origins to their base URLs.
import { lookup as dnsLookup } from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";
import { isBlockedIpLiteral, safeFetch } from "@nodetool-ai/runtime/safe-url";

// A dns.lookup that fails when any address of the name is private. `resolve`
// has the signature of dns.lookup.
export function publicLookup(resolve = dnsLookup) {
  return (hostname, options, callback) => {
    const asked = typeof options === "object" && options !== null ? options : {};
    resolve(hostname, { ...asked, all: true }, (err, addresses) => {
      if (err) {
        callback(err);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) {
        callback(new Error(`${hostname} has no address`));
        return;
      }
      const blocked = list.find((entry) => isBlockedIpLiteral(String(entry.address)));
      if (blocked) {
        callback(new Error(`Refusing ${hostname}: it resolves to the private address ${blocked.address}`));
        return;
      }
      if (asked.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}

// `any`: the test opt-in, every URL, http and loopback included. `resolve`
// replaces dns.lookup, for tests.
export function createPublicFetch({ any = false, resolve } = {}) {
  if (any) return (url, init) => undiciFetch(url, init);
  const dispatcher = new Agent({ connect: { lookup: publicLookup(resolve) } });
  const checkedFetch = (url, init) => undiciFetch(url, { ...init, dispatcher });
  return (url, init) => safeFetch(url, init, 5, checkedFetch);
}

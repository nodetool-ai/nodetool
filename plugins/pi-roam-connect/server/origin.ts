// Origin URL validation, UTC day key, and error classification helpers for `nodetool.connect`.

import { NodeToolError } from "../nodetool/index.ts";

/** Whether `hostname` is a loopback address on this computer. */
export function isLoopbackHostname(hostname: string): boolean {
	const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
	return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]" || normalized === "::1";
}

function hasControlChar(text: string): boolean {
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function hasForbiddenOriginChar(text: string): boolean {
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		if (code <= 0x20 || code === 0x7f || ch === "@" || ch === "?" || ch === "#") return true;
	}
	return false;
}

/**
 * Validates and normalizes a NodeTool server origin:
 * - Loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) may use `http:` or `https:`.
 * - Remote hosts must use `https:`.
 * - Credentials, paths, query strings, fragments, and control characters are rejected.
 */
export function parseNodeToolOrigin(raw: string): string {
	if (hasControlChar(raw)) {
		throw new Error(`nodetool.connect: invalid origin "${raw}"`);
	}
	const text = raw.trim();
	if (text === "" || hasForbiddenOriginChar(text)) {
		throw new Error(`nodetool.connect: invalid origin "${text}"`);
	}
	let parsed: URL;
	try {
		parsed = new URL(text);
	} catch {
		throw new Error(`nodetool.connect: invalid origin "${text}"`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`nodetool.connect: origin must use http or https: "${text}"`);
	}
	if (parsed.username !== "" || parsed.password !== "") {
		throw new Error(`nodetool.connect: origin must not contain credentials: "${text}"`);
	}
	if (parsed.pathname !== "/" && parsed.pathname !== "") {
		throw new Error(`nodetool.connect: origin must not contain a path: "${text}"`);
	}
	if (parsed.search !== "" || parsed.hash !== "") {
		throw new Error(`nodetool.connect: origin must not contain query or fragment: "${text}"`);
	}
	if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname)) {
		throw new Error(`nodetool.connect: remote origin must use https: "${text}"`);
	}
	return parsed.origin;
}

/** Returns the UTC calendar day key (`YYYY-MM-DD`) for daily budget accounting. */
export function utcDayKey(nowMs: number = Date.now()): string {
	const d = new Date(nowMs);
	const y = d.getUTCFullYear();
	const m = String(d.getUTCMonth() + 1).padStart(2, "0");
	const day = String(d.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

/** Normalizes an HTTP ETag string or returns null. */
export function normalizeEtag(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** Returns true when an error indicates the NodeTool server is unreachable or timed out. */
export function isOfflineError(error: unknown): boolean {
	if (error instanceof NodeToolError) {
		return (
			error.code === "NETWORK_ERROR" ||
			error.code === "WS_CONNECT_ERROR" ||
			error.code === "WS_CONNECT_TIMEOUT" ||
			error.code === "WS_CONNECT_CLOSED" ||
			error.code === "WS_DISCONNECTED" ||
			error.code === "WS_UNAVAILABLE" ||
			error.status === 502 ||
			error.status === 503 ||
			error.status === 504
		);
	}
	if (error instanceof Error) {
		const msg = error.message.toLowerCase();
		return (
			msg.includes("econnrefused") ||
			msg.includes("fetch failed") ||
			msg.includes("network") ||
			msg.includes("timed out")
		);
	}
	return false;
}

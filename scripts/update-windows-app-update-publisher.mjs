#!/usr/bin/env node
/**
 * Extract the Authenticode signer subject DN from a signed Windows executable
 * and write it as `publisherName` into `resources/app-update.yml` so
 * `electron-updater`'s NsisUpdater verifies signatures on Windows updates.
 *
 * Usage:
 *   node scripts/update-windows-app-update-publisher.mjs <app-update.yml> --exe <signed-app.exe>
 *   node scripts/update-windows-app-update-publisher.mjs <app-update.yml> --subject "<DN>"
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

export function parseAuthenticodeOutput(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? "").replace(/^\uFEFF/, "").trim());
  } catch (error) {
    throw new Error(`Failed to parse Get-AuthenticodeSignature output: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Get-AuthenticodeSignature returned empty output");
  }
  if (parsed.Status !== 0) {
    const detail = typeof parsed.StatusMessage === "string" && parsed.StatusMessage.trim()
      ? ` (${parsed.StatusMessage.trim()})`
      : "";
    throw new Error(`Executable signature is not valid: Status=${String(parsed.Status)}${detail}`);
  }
  const subject = typeof parsed.Subject === "string" ? parsed.Subject.trim() : "";
  if (!subject) {
    throw new Error("Signed executable certificate has no Subject DN");
  }
  return subject;
}

export function resolveWindowsPowerShell(env = process.env) {
  const root = (env.SystemRoot ?? env.WINDIR ?? "C:\\Windows").trim() || "C:\\Windows";
  return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function readSignedExePublisher(exePath, { exec = spawnSync, env = process.env } = {}) {
  const resolvedExe = path.resolve(exePath);
  if (!fs.existsSync(resolvedExe)) {
    throw new Error(`Signed executable not found: ${resolvedExe}`);
  }
  const powershell = resolveWindowsPowerShell(env);
  const command = [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
    "$OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
    "$sig = Get-AuthenticodeSignature -LiteralPath $env:NODETOOL_SIGNED_EXE;",
    "[pscustomobject]@{",
    "  Status = [int]$sig.Status;",
    "  StatusMessage = $sig.StatusMessage;",
    "  Subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }",
    "} | ConvertTo-Json -Compress",
  ].join(" ");
  const childEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
  );
  childEnv.PSModulePath = "";
  childEnv.NODETOOL_SIGNED_EXE = resolvedExe;
  const result = exec(
    powershell,
    ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-Command", command],
    {
      encoding: "utf8",
      windowsHide: true,
      env: childEnv,
    },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `Get-AuthenticodeSignature failed (exit ${result.status}): ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return parseAuthenticodeOutput(result.stdout);
}

export function writePublisherNameToAppUpdateYml(appUpdateYmlPath, subject) {
  const trimmedSubject = typeof subject === "string" ? subject.trim() : "";
  if (!trimmedSubject) {
    throw new Error("publisherName subject must be a non-empty string");
  }
  if (!fs.existsSync(appUpdateYmlPath)) {
    throw new Error(`app-update.yml not found: ${appUpdateYmlPath}`);
  }
  const doc = yaml.load(fs.readFileSync(appUpdateYmlPath, "utf8"));
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(`Invalid app-update.yml content in ${appUpdateYmlPath}`);
  }
  for (const requiredKey of ["provider", "owner", "repo", "updaterCacheDirName"]) {
    if (typeof doc[requiredKey] !== "string" || !doc[requiredKey].trim()) {
      throw new Error(`${appUpdateYmlPath} is missing required field ${requiredKey}`);
    }
  }
  doc.publisherName = [trimmedSubject];
  fs.writeFileSync(appUpdateYmlPath, yaml.dump(doc, { lineWidth: 120 }), "utf8");

  const verified = yaml.load(fs.readFileSync(appUpdateYmlPath, "utf8"));
  if (
    !verified ||
    typeof verified !== "object" ||
    !Array.isArray(verified.publisherName) ||
    verified.publisherName.length !== 1 ||
    verified.publisherName[0] !== trimmedSubject
  ) {
    throw new Error(`Failed to verify publisherName written to ${appUpdateYmlPath}`);
  }
  return verified;
}

function main(argv) {
  const appUpdateYmlPath = argv[0];
  let exePath = null;
  let subject = null;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--exe") {
      exePath = argv[++i] ?? null;
    } else if (argv[i] === "--subject") {
      subject = argv[++i] ?? null;
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (!appUpdateYmlPath || (!exePath && !subject) || (exePath && subject)) {
    console.error(
      "Usage: update-windows-app-update-publisher.mjs <app-update.yml> (--exe <signed.exe> | --subject <DN>)",
    );
    process.exit(2);
  }
  const resolvedSubject = subject ?? readSignedExePublisher(exePath);
  writePublisherNameToAppUpdateYml(appUpdateYmlPath, resolvedSubject);
  console.log(`Updated ${appUpdateYmlPath} with publisherName=[${resolvedSubject}]`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

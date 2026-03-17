// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

const { spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT = path.resolve(__dirname, "..", "..");
const SCRIPTS = path.join(ROOT, "scripts");
const SHELL_SCRIPTS = "./scripts";

// Auto-detect Colima Docker socket (legacy ~/.colima or XDG ~/.config/colima)
if (!process.env.DOCKER_HOST) {
  const home = process.env.HOME || "/tmp";
  const candidates = [
    path.join(home, ".colima/default/docker.sock"),
    path.join(home, ".config/colima/default/docker.sock"),
  ];
  for (const sock of candidates) {
    if (fs.existsSync(sock)) {
      process.env.DOCKER_HOST = `unix://${sock}`;
      break;
    }
  }
}

function run(cmd, opts = {}) {
  const result = spawnSync("bash", ["-c", cmd], {
    stdio: "inherit",
    cwd: ROOT,
    env: { ...process.env, ...opts.env },
    ...opts,
  });
  if (result.status !== 0 && !opts.ignoreError) {
    console.error(`  Command failed (exit ${result.status}): ${cmd.slice(0, 80)}`);
    process.exit(result.status || 1);
  }
  return result;
}

function runCapture(cmd, opts = {}) {
  const result = spawnSync("bash", ["-c", cmd], {
    cwd: ROOT,
    env: { ...process.env, ...opts.env },
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    ...opts,
  });
  const stdout = (result.stdout || "").trim();
  if (result.status !== 0) {
    if (opts.ignoreError) return "";
    const err = new Error((result.stderr || stdout || `Command failed: ${cmd}`).trim());
    err.status = result.status;
    err.stdout = stdout;
    err.stderr = (result.stderr || "").trim();
    throw err;
  }
  return stdout;
}

function toWslPath(inputPath) {
  const resolved = path.resolve(inputPath);
  if (process.platform !== "win32") {
    return resolved.replace(/\\/g, "/");
  }
  const match = resolved.match(/^([A-Za-z]):\\(.*)$/);
  if (!match) {
    return resolved.replace(/\\/g, "/");
  }
  const [, drive, tail] = match;
  return `/mnt/${drive.toLowerCase()}/${tail.replace(/\\/g, "/")}`;
}

function unsupportedWindowsMessage() {
  return [
    "  Windows host shells are not supported for NemoClaw onboarding.",
    "  Run the repo from WSL2 Ubuntu instead:",
    `    wsl -d Ubuntu -- bash -lc 'cd ${toWslPath(ROOT)} && ./install.sh'`,
  ].join("\n");
}

function ensureSupportedHost() {
  if (process.platform !== "win32") return;
  console.error("");
  console.error(unsupportedWindowsMessage());
  process.exit(1);
}

module.exports = {
  ROOT,
  SCRIPTS,
  SHELL_SCRIPTS,
  run,
  runCapture,
  toWslPath,
  unsupportedWindowsMessage,
  ensureSupportedHost,
};

// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

import type { NemoClawConfig } from "../index.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchBlueprint } from "./fetch.js";

export interface BlueprintManifest {
  version: string;
  minOpenShellVersion: string;
  minOpenClawVersion: string;
  profiles: string[];
  digest: string;
}

export interface ResolvedBlueprint {
  version: string;
  localPath: string;
  manifest: BlueprintManifest;
  cached: boolean;
}

const CACHE_DIR = join(process.env.HOME ?? "/tmp", ".nemoclaw", "blueprints");

export function getCacheDir(): string {
  return CACHE_DIR;
}

export function getCachedBlueprintPath(version: string): string {
  return join(CACHE_DIR, version);
}

export function isCached(version: string): boolean {
  const manifestPath = join(getCachedBlueprintPath(version), "blueprint.yaml");
  return existsSync(manifestPath);
}

export function readCachedManifest(version: string): BlueprintManifest | null {
  const manifestPath = join(getCachedBlueprintPath(version), "blueprint.yaml");
  if (!existsSync(manifestPath)) return null;
  const raw = readFileSync(manifestPath, "utf-8");
  // Minimal YAML parsing for the manifest header
  return parseManifestHeader(raw);
}

function parseManifestHeader(raw: string): BlueprintManifest {
  const get = (key: string): string => {
    const match = raw.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    return match?.[1]?.trim() ?? "";
  };
  const profiles = get("profiles");
  return {
    version: cleanYamlValue(get("version")),
    minOpenShellVersion: cleanYamlValue(get("min_openshell_version")),
    minOpenClawVersion: cleanYamlValue(get("min_openclaw_version")),
    profiles: profiles ? profiles.split(",").map((p) => p.trim()) : ["default"],
    digest: cleanYamlValue(get("digest")),
  };
}

/**
 * Strip YAML quotes and inline comments from a value string.
 * Quotes are removed first so that comment markers inside quoted
 * strings are not mistakenly treated as comments.
 *
 * Examples:
 *   '""  # Computed at release time' → ''
 *   '"0.1.0"' → '0.1.0'
 *   'abc123' → 'abc123'
 *   'abc123 # comment' → 'abc123'
 */
function cleanYamlValue(raw: string): string {
  let value = raw;
  // Strip surrounding quotes first (before comment removal)
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  // Remove inline YAML comments: ` #` preceded by whitespace
  const commentMatch = value.match(/\s+#\s/);
  if (commentMatch && commentMatch.index !== undefined) {
    value = value.slice(0, commentMatch.index).trim();
  }
  return value.trim();
}

export async function resolveBlueprint(config: NemoClawConfig): Promise<ResolvedBlueprint> {
  const version = config.blueprintVersion;

  // Check local cache first
  if (version !== "latest" && isCached(version)) {
    const manifest = readCachedManifest(version);
    if (manifest) {
      return {
        version,
        localPath: getCachedBlueprintPath(version),
        manifest,
        cached: true,
      };
    }
  }

  // Fetch from registry
  return fetchBlueprint(config.blueprintRegistry, version);
}

// fetchBlueprint is imported from ./fetch.ts

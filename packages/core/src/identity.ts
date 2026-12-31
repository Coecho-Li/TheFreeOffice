/**
 * User identity and AI attribution naming rules.
 * Real usernames may contain "-" but never "_": underscore is reserved for
 * system identity extensions such as `${username}_AI`.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { AiAttribution } from "./types.ts";

export const AI_IDENTITY_SUFFIX = "_AI";
export const USERNAME_PATTERN = /^[a-zA-Z0-9.-]{3,64}$/;

/** Validate a real account username. AI pseudo identities are not real accounts. */
export function isValidUsername(username: string): boolean {
  return typeof username === "string" && USERNAME_PATTERN.test(username.trim());
}

/** Derive the non-account AI identity for a real username. */
export function aiIdentityUsername(username: string): string {
  const base = String(username ?? "").trim();
  if (!isValidUsername(base)) {
    throw new Error("AI identity requires a valid base username (letters, digits, '.', '-'; no underscores)");
  }
  return `${base}${AI_IDENTITY_SUFFIX}`;
}

/** Normalize the optional config switch; defaults to editing as the user. */
export function resolveAiAttribution(config: { attribution?: AiAttribution } | null | undefined): AiAttribution {
  return config?.attribution === "ai" ? "ai" : "user";
}

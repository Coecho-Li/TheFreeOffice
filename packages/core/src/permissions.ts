/**
 * Permission model shared by server, host gateway and both UI shells.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { Permission } from "./types.ts";

export type Action =
  | "read"
  | "write"
  | "save"
  | "share"
  | "delete"
  | "comment"
  | "export"
  | "ai"
  | "manageTokens";

const RANK: Record<Permission, number> = { viewer: 1, editor: 2, owner: 3 };

const REQUIRED: Record<Action, number> = {
  read: 1,
  export: 1,
  ai: 1,
  write: 2,
  save: 2,
  comment: 2,
  share: 3,
  delete: 3,
  manageTokens: 3
};

export function can(permission: Permission, action: Action): boolean {
  return RANK[permission] >= REQUIRED[action];
}

export function isReadOnly(permission: Permission): boolean {
  return !can(permission, "write");
}

/**
 * WebDAV cloud storage status semantics and conflict policy (P14 / 0031 / 0035).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export type SyncStatus =
  | "conflict"
  | "failed"
  | "auth"
  | "permission"
  | "quota"
  | "locked"
  | "paused"
  | "offline"
  | "syncing"
  | "pending"
  | "synced";

/** Highest priority first, exactly as documented in 0031/0045. */
export const SYNC_PRIORITY: SyncStatus[] = [
  "conflict",
  "failed",
  "auth",
  "permission",
  "quota",
  "locked",
  "paused",
  "offline",
  "syncing",
  "pending",
  "synced"
];

export interface SyncStatusMeta {
  status: SyncStatus;
  label: string;
  labelEn: string;
  icon: string;
  shape: "diamond" | "triangle" | "circle" | "square";
  tone: "ok" | "info" | "warning" | "danger" | "muted";
  colorToken: string;
}

export const SYNC_STATUS_META: Record<SyncStatus, SyncStatusMeta> = {
  conflict: { status: "conflict", label: "冲突", labelEn: "Conflict", icon: "!", shape: "diamond", tone: "danger", colorToken: "--tfo-color-status-conflict" },
  failed: { status: "failed", label: "失败", labelEn: "Failed", icon: "×", shape: "triangle", tone: "danger", colorToken: "--tfo-color-status-danger" },
  auth: { status: "auth", label: "需认证", labelEn: "Sign in required", icon: "⚿", shape: "diamond", tone: "warning", colorToken: "--tfo-color-status-warning" },
  permission: { status: "permission", label: "权限不足", labelEn: "Permission denied", icon: "⊘", shape: "square", tone: "warning", colorToken: "--tfo-color-status-warning" },
  quota: { status: "quota", label: "配额已满", labelEn: "Quota exceeded", icon: "▤", shape: "square", tone: "warning", colorToken: "--tfo-color-status-warning" },
  locked: { status: "locked", label: "已锁定", labelEn: "Locked", icon: "⚿", shape: "square", tone: "warning", colorToken: "--tfo-color-status-warning" },
  paused: { status: "paused", label: "已暂停", labelEn: "Paused", icon: "Ⅱ", shape: "square", tone: "muted", colorToken: "--tfo-color-status-muted" },
  offline: { status: "offline", label: "离线", labelEn: "Offline", icon: "○", shape: "circle", tone: "muted", colorToken: "--tfo-color-status-muted" },
  syncing: { status: "syncing", label: "同步中", labelEn: "Syncing", icon: "↻", shape: "circle", tone: "info", colorToken: "--tfo-color-status-info" },
  pending: { status: "pending", label: "待同步", labelEn: "Pending", icon: "…", shape: "circle", tone: "info", colorToken: "--tfo-color-status-info" },
  synced: { status: "synced", label: "已同步", labelEn: "Synced", icon: "✓", shape: "circle", tone: "ok", colorToken: "--tfo-color-status-ok" }
};

export function pickPrimaryStatus(statuses: SyncStatus[]): SyncStatus {
  for (const s of SYNC_PRIORITY) if (statuses.includes(s)) return s;
  return "synced";
}

export interface FileBaseline {
  etag: string;
  mtimeMs: number;
  hash?: string;
}

export interface SyncConflict {
  localChanged: boolean;
  remoteChanged: boolean;
  localEtag: string;
  remoteEtag: string;
  localMtimeMs: number;
  remoteMtimeMs: number;
}

/** ETag + mtime detect whether both sides changed since the recorded baseline. */
export function detectConflict(baseline: FileBaseline, local: FileBaseline, remote: FileBaseline): SyncConflict {
  const localChanged = local.etag !== baseline.etag || local.hash !== baseline.hash;
  const remoteChanged = remote.etag !== baseline.etag || remote.mtimeMs !== baseline.mtimeMs;
  return {
    localChanged,
    remoteChanged,
    localEtag: local.etag,
    remoteEtag: remote.etag,
    localMtimeMs: local.mtimeMs,
    remoteMtimeMs: remote.mtimeMs
  };
}

export function hasConflict(c: SyncConflict): boolean {
  return c.localChanged && c.remoteChanged && c.localEtag !== c.remoteEtag;
}

export type ConflictChoice = "use-local" | "use-remote" | "keep-both" | "defer";

export interface ConflictOptions {
  /** Initial default is ask; it is configurable. */
  defaultChoice: "ask" | ConflictChoice;
}

export const DEFAULT_CONFLICT_OPTIONS: ConflictOptions = { defaultChoice: "ask" };

export interface ConflictDialogState {
  open: boolean;
  fileName: string;
  /** Default focused button is always defer (搁置问题/回到上一级). */
  defaultButton: ConflictChoice;
  choices: ConflictChoice[];
}

export function conflictDialogState(fileName: string): ConflictDialogState {
  return { open: true, fileName, defaultButton: "defer", choices: ["use-local", "use-remote", "keep-both", "defer"] };
}

export type SyncOutcome =
  | { action: "push-local" }
  | { action: "pull-remote" }
  | { action: "keep-both"; localCopyName: string }
  | { action: "pause-file"; notify: true };

export function resolveConflict(fileName: string, choice: ConflictChoice, isDefaultAsk = true): SyncOutcome {
  if (isDefaultAsk && choice === "defer") {
    return { action: "pause-file", notify: true };
  }
  switch (choice) {
    case "use-local":
      return { action: "push-local" };
    case "use-remote":
      return { action: "pull-remote" };
    case "keep-both":
      return { action: "keep-both", localCopyName: conflictCopyName(fileName) };
    case "defer":
      return { action: "pause-file", notify: true };
  }
}

export function conflictCopyName(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return `${fileName}.conflict-copy`;
  return `${fileName.slice(0, dot)}.conflict-copy${fileName.slice(dot)}`;
}

export interface SyncQueueItem {
  id: string;
  name: string;
  status: SyncStatus[];
  conflict?: SyncConflict;
}

/** A conflict pauses only that file; all other files continue syncing. */
export function processSyncQueue(items: SyncQueueItem[]): { item: string; outcome: SyncOutcome | "continue" }[] {
  return items.map((item) => {
    if (item.status.includes("conflict")) {
      return { item: item.id, outcome: resolveConflict(item.name, "defer") };
    }
    return { item: item.id, outcome: "continue" };
  });
}

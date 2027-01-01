# Storage, Local Files and Sync

Status: proposed abstractions + gap analysis. Related: 0036, P14, F4, F6, 0049.

## Server-side ports

The embedded server stores accounts, sessions, tokens, security credentials and
settings in SQLite (`${TFO_DATA_DIR}/tfo.db` by default, see
`apps/server/src/db.ts` and `docs/architecture/security-accounts.md`) and
documents under `TFO_DATA_DIR` (`apps/server/src/store.ts`) as standard-format
revision files plus metadata-only JSON, with tickets/locks/WS runtimes in process
memory. That is fine for a single-node demo but violates multi-instance
requirements (0049) and crash-atomicity.

### Current embedded server document layout (`apps/server/src/store.ts`)

- `TFO_DATA_DIR/docs/{id}/meta.json` stores only internal metadata (`DocMeta`,
  shares, `historyLimit`, and per-snapshot `rev`/`parentRev`/`hash`/`ts`/
  `author`/`format`/`file`); it never contains `DocData` bodies.
- Each revision's authoritative content is
  `TFO_DATA_DIR/docs/{id}/rev-{rev}.{docx|xlsx|pptx|pdf}`, written with the core
  `defaultStandardFormatForKind` / `exportStandardDocument` helpers using atomic
  temp-file + rename. `DocumentStore.ready()` (awaited by `app.listen()` before
  serving HTTP/WS) restores in-memory snapshots with `importDocumentFile`; PDF-kind
  documents restore from the exported PDF text layer because core import rejects
  PDF. Synchronous store methods called before `ready()` fail explicitly with
  `E_STORE_NOT_READY`. Only revision files are kept (latest revision = highest
  rev) so there is no duplicate "latest copy" to drift.
- History pruning removes evicted revision files after the metadata commit. Delete
  removes the revision files and keeps a metadata-only `deleted` tombstone
  (`meta.json`) for existing tombstone semantics.
- Legacy `TFO_DATA_DIR/docs/{id}.json` records (full `DocumentRecord`/`DocData`)
  are migrated on `ready()` to standard revision files + `meta.json`, then
  archived under `TFO_DATA_DIR/legacy-backup/docs/`; the legacy JSON is no longer
  the primary store (archival keeps the original bytes for recovery).

Define ports (interfaces in `packages/core` or a server contract package):

| Port | Responsibilities | Embedded adapter (dev/test) | Shared adapter (prod, recommended ADR-A102) |
| --- | --- | --- | --- |
| `DocumentStore` | document metadata, snapshots, CAS etag, history resolve | local files + atomic temp/rename + per-process lock | PostgreSQL metadata/revs + object store blobs; transactional CAS |
| `AuthStore` | users, password hashes, sessions, PATs, OIDC links | SQLite via `AuthRepository` (sessions/PATs hashed, transactional) | PostgreSQL/MySQL adapter behind the same repository contract (sessions/PATs hashed, revocable) |
| `TicketStore` | embed/view/WS/OIDC one-time tickets/state with TTL | in-memory is acceptable only in dev/test; file/redis for single-node persistence | Redis or PostgreSQL with atomic consume (`GETDEL`/unique update returning row) |
| `LockManager` | WebDAV locks + document edit locks with fencing tokens | in-process/file with expiry | Redis/DB with expiry + fencing token; never rely on wall clock alone |
| `RevisionStore` | snapshots/rev chain + `rev N-1` retention (default 20 / ≥24h) | files | object store + metadata index; configurable retention/cleanup |
| `EventBus` | WS fan-out across server instances | in-process | Redis pub/sub or similar; or documented sticky routing fallback with limits |
| `AuditSink` | append-only JSONL/structured audit with correlation IDs | local JSONL | append-only log/object store/syslog; no document content/passwords/full tokens |
| `BlobStore` | uploads/exports/attachments/temp files | local isolated dir | S3-compatible/object store; random temp names, quarantine/limits |

Rules:

- All writes are atomic and durable (temp + fsync + rename, or DB transaction);
  never read-back-copy over the target.
- ETag/rev CAS is enforced atomically (`UPDATE ... WHERE etag = $expected`).
- Ticket consumption is atomic across instances; expired/consumed tickets are
  indistinguishable enough to prevent replay enumeration.
- Secrets/keys (`kid` rotation) live outside repo, mounted 0600; support old+new
  verification during rotation.
- Large binary document blobs do not go in the auth database or git; per-user quota
  and upload limits enforced before/while streaming.
- Storage adapters chosen at startup via config; production refuses to start
  with embedded/in-memory adapters when `TFO_MULTI_INSTANCE=1` (or equivalent).

## Local client FAL / DocumentRef / Lock Manager (F4/F6)

- **FAL (File Access Layer)** in native Host is the only path to OS files:
  open/read/write/stat/list/delete/move plus picker integration and file
  associations. Returns opaque `DocumentRef`/capability handles; Web UI and local
  engine never get raw OS paths from the page.
- **DocumentRef** identifies a local file, SAF URI, or cached copy; includes
  display name, mime, etag/hash/mtime, storage provider id, permission state.
- **Android SAF**: open → copy to app-private cache as a local working copy →
  engine edits cache copy → save writes back atomically (temp doc in tree +
  rename/replace or SAF write with conflict check) → on write-back failure keep
  cached copy and surface error/recovery; never silently lose edits.
- **Storage Provider** abstraction covers local filesystem, SAF, WebDAV and
  future providers; Lock Manager coordinates open/editing/sync locks and
  multi-window coordination.
- Symlink containment (`realpath`) and special-file rejection on desktop; scoped
  storage access on Android; no engine access outside granted handle.

## WebDAV client sync (Host module)

- Sync journal persisted by Host (not WebView storage/IndexedDB). Records file
  baseline `{etag, hash, mtimeMs}`, last synced state, pending operations and
  unresolved conflicts.
- Detection: ETag + mtime; optional content hash. If remote unchanged → upload
  local; if local unchanged → pull remote; if both changed → conflict.
- **P14 default**: ask user, default focus on defer/stay; configurable default
  but initial default ask. Never auto-overwrite, never silent merge, never
  recommend based on mtime. Options: local overwrites remote, remote overwrites
  local, keep both/conflict copy, cancel/defer. Persist unresolved state across
  restart.
- Background sync: a conflicted file pauses **only that file** and notifies;
  other files continue (`processSyncQueue`). Status semantics/priorities per
  0031/0032/0045 (status dot + icon/shape/text/a11y name; color mapping decided
  later via sampling card).
- Offline queue with retry/backoff and credential handling in Keychain/Keystore;
  redact credentials from logs. State machine aligned with Syncthing/rclone
  ideas (0035/P51) but no GPL/AGPL code copied.
- Open documents: coordinate save/sync; conflict with an open document uses the
  same UI path and does not corrupt the open editor.

## Current gaps

- `apps/server/src/db.ts` / `auth.ts` now persist accounts, sessions, PATs,
  connectors, passkeys and settings in a single-node SQLite database
  (`AuthRepository` seam, WAL); session/ticket/OIDC state such as embed tickets,
  WS tickets and OIDC challenge state remains partly in memory; no OIDC
  persistence/real IdP tests and no PostgreSQL/MySQL adapter yet.
- `apps/server/src/store.ts` uses per-document directories with standard-format
  revision files and metadata-only `meta.json` (legacy JSON migrated/archived),
  but still has no cross-process CAS/locking; PDF-kind restore parses the simple
  PDF text layer (lossy for non-ASCII/rich features); multi-instance still needs
  shared metadata/blob storage. `apps/server/src/locks.ts` memory only.
  `apps/server/src/webdav.ts` `FileStore` lacks symlink checks and `usedBytes()`
  walks the whole tree per request.
- `apps/server/src/view-ws.ts` runtimes/replay buffers memory-only; no shared
  event bus; embed/WS tickets memory-only.
- `apps/local-engine` no longer writes JSON envelopes: standard/text/PDF
  extension targets are persisted via the shared core helpers and legacy `.tfo`
  envelopes are read-only migration compatibility. Host still has no
  FAL/DocumentRef/StorageProvider/WebDAV client; `/host/files` only scans
  `localRoot`.

## Acceptance

- Multi-instance integration test: issue ticket on instance A, consume on B
  exactly once; revoke session on A invalidates on B; lock on A blocks B;
  WS broadcast or routed delivery works; CAS save conflict rejects stale etag.
- Atomic write/crash test: kill process during save leaves old or new complete
  file, never truncated/partial; ticket replay after restart fails.
- Android SAF write-back test on device/emulator: edit → save → failure retains
  cache and surfaces recovery; success replaces document atomically.
- WebDAV conflict matrix: each option/default/defer-restart/paused-other-files-
  continue/status semantics; no silent overwrite in any path.

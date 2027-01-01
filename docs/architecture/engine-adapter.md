# Engine Adapter Contract

Status: proposed for phase 1. See ADR-A101 in [decisions.md](decisions.md).

## Problem

The MVP has a complete document model (`DocData` in `packages/core/src/types.ts`)
and mutation/undo logic (`DocSession` in `packages/core/src/document.ts`) in
TypeScript. Both `apps/server/src/view-ws.ts` and `apps/local-engine/src/engine.ts`
use it directly. That was useful for proving the protocol, but real documents
are owned by LibreOfficeKit: layout, styles, tables, images, formulas, comments,
tracked changes, old formats and PDF rendering cannot be reimplemented in TS.
Keeping `DocSession` authoritative would create two conflicting sources of truth.

## Decision

In production, **LOK is the single document authority**. The shared TypeScript
core becomes the protocol and application-state layer. All document reads,
writes, rendering and format conversion go through an `EnginePort` adapter.

The fake implementation of `EnginePort` wraps `DocSession`/`DocData` and is used
for deterministic unit/UI/conformance tests and demo mode only. It must not be
selectable as the engine for a production server deployment or packaged client.

## Contract layers

```
WSD / Host gateway / View API session manager
        │  uses
        ▼
EnginePort  ──load/save/export──▶  StorageRef / bytes
        │ create/attach
        ▼
EngineSession (one document) ──▶ EngineView[] (per user/view)
        │ events / commands / tiles / a11y / undo
        ▼
LokEngineAdapter (server Kit or client local engine)   [production]
FakeEngineAdapter (DocSession)                         [tests/demo]
```

### Type sketch (to live in a dedicated core contract module)

```ts
export type EngineId = "fake" | "lok" | "lok-local" | string;

export interface EngineCapabilities {
  engine: EngineId;
  version: string;
  formats: { read: string[]; write: string[]; export: string[] };
  viewsMulti: boolean;
  tiles: { sizes: number[]; formats: ("png" | "webp")[]; maxFrameBytes: number };
  a11y: boolean;
  comments: boolean;
  trackedChanges: boolean;
  pdf: { view: boolean; edit: boolean; ocr?: boolean };
  semanticCommands: string[];
}

export interface StorageRef {
  /** Opaque handle/token issued by the Host or server; never a browser path for local mode. */
  id: string;
  kind: "server-document" | "local-file" | "memory";
  mimeType?: string;
  etag?: string;
}

export interface LoadRequest {
  ref: StorageRef;
  mode: "edit" | "view";
}

export interface EngineSession {
  readonly documentId: string;
  readonly capabilities: EngineCapabilities;
  createView(options: { userId: string; permission: "owner" | "editor" | "viewer" }): Promise<EngineView>;
  closeView(viewId: string): Promise<void>;
  getSnapshot(): Promise<{ rev: number; data: Uint8Array; meta?: unknown }>;
  applyCommand(viewId: string, userId: string, cmd: EngineCommand): Promise<EngineCommandResult>;
  save(target?: StorageRef, options?: SaveOptions): Promise<SaveResult>;
  export(format: string, options?: ExportOptions): Promise<Uint8Array | ReadableStream<Uint8Array>>;
  close(): Promise<void>;
}

export interface EngineView {
  readonly viewId: string;
  renderTile(req: TileRequest): Promise<TileResult>; // binary frame payload + revision
  release(): Promise<void>;
}

export interface EngineEvent {
  type: "rev.committed" | "tiles.invalidated" | "permission.changed" | "session.closed" | "engine.warning";
  rev?: number;
  payload: unknown;
}
```

The exact types will be committed as `packages/core/src/engine.ts` (or a new
`packages/engine-contract` package if we want zero UI dependencies) with
runtime validators and a `FakeEngineAdapter` test suite.

## Command mapping

View API v0 commands are **semantic intents**, not raw UNO calls:

| View API command | Engine adapter responsibility |
| --- | --- |
| `text.insert` / `text.delete` | Target resolution (block/paragraph/range) → LOK/UNO text edit; return changed ranges and new rev. |
| `format.block` | Map paragraph/heading/list to LOK paragraph style/outline/list operations; reject unsupported styles explicitly. |
| `calc.set` | Resolve sheet/cell (with bounds); set value/formula; return recalculated changed cells (dirty ranges). |
| `slide.update` | Update slide title/body/notes via LOK shape/text model. |
| `doc.setTitle` | Document metadata/title update through the adapter. |
| `undo` / `redo` | Per-user compensating transactions from the server journal (ADR-A103); never the global LOK undo stack for collaboration. |

Command payload validation happens twice: protocol/schema validation in shared
core and target/semantic validation inside the engine adapter. The adapter
returns structured `TfoError` codes (`E_TARGET_NOT_FOUND`, `E_INVALID_PAYLOAD`,
`E_FORBIDDEN`, `E_NOT_SUPPORTED`, `E_ENGINE_BUSY`, `E_INTERNAL`, ...). Rejections
do not advance rev/seq.

## Save, export and format safety

- **Never overwrite a native file with a synthetic JSON envelope.** The local
  engine's synthetic path now persists standard formats through `@tfo/core`
  (`resolveStandardPersistenceFormat`/`exportStandardDocument`, atomic
  temp-file + rename) and rejects `.tfo`/missing/unknown save targets with
  `E_FORMAT_UNSUPPORTED`; legacy `.tfo` envelopes are read-only compatibility
  for migration. Real adapters must still save native ODF/OOXML/PDF via LOK
  and use atomic replace (temporary sibling + fsync + rename) or the Host's
  storage capability.
- `save` returns new etag/hash/rev; the server uses CAS against the last-loaded
  etag or an explicit conflict error.
- Export (`txt`, `pdf`, later others) goes through engine conversion or the PDF
  worker per [pdf.md](pdf.md).
- Snapshot for View API `doc.attach`/`doc.sync`: return an engine snapshot
  (bytes/reference) and a lightweight view model for editing/structured fallback;
  do not serialize the entire document on every command.

## Events and invalidation

The adapter emits normalized events. The server converts them to View API
`rev.committed`, `tiles.invalidated` (rectangles/pages), `permission.changed`,
`session.closed`, etc. Tile invalidation rectangles come from the engine's
changed regions when available; otherwise conservative invalidation is allowed
but must be bounded and tested.

## Migration steps

1. Add the contract types + validator + `FakeEngineAdapter` wrapping `DocSession`.
2. Refactor `apps/server/src/view-ws.ts` `ViewSessionManager` to depend on
   `EnginePort` (`getRuntime` → `engine.open(ref)`), preserving current tests.
3. Refactor `apps/local-engine/src/engine.ts` to implement the adapter over the
   fake engine first, then add `LokEngineAdapter` over `LibreOfficeKit.hxx`.
4. Move `DocData`/`DocSession` usage out of production paths; keep in
   `packages/core/test` or `packages/fake-engine`.
5. Only then implement real LOK load/save/format rendering and update the
   capability registry with evidence.

## Acceptance

- Core/unit tests run the same adapter conformance suite against the fake
  adapter (CI) and, once available in CI, a smoke subset against real LOK.
- Server and local engine have no direct imports of `DocSession` outside the
  fake adapter/test code.
- A real Writer/Calc/Impress/PDF file can be loaded, edited through View API,
  saved natively, reopened and verified without JSON envelope corruption.
- Engine crash/restart is isolated from WSD/Host and produces a clean session
  error/resync path.

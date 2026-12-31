/**
 * User-configured AI thin client (no global server key) and whole-document
 * editing agent protocol. AI edits enter the authoritative document stream as
 * ordinary semantic View API commands; AI can never change AI settings such as
 * endpoint, key, model or content-attribution switch.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { DOCUMENT_COMMAND_KINDS, type AiAttribution, type DocData } from "./types.ts";

export type AiAction = "rewrite" | "translate" | "summarize";
export type AiProviderKind = "openai-compatible" | "ollama";
export type AiChatRole = "system" | "user" | "assistant";

export interface AiConfig {
  provider: AiProviderKind;
  endpoint: string;
  apiKey: string;
  model: string;
  language: string;
  /** User-only content attribution switch; defaults to "user". */
  attribution?: AiAttribution;
}

export const DEFAULT_AI_CONFIG: AiConfig & { attribution: AiAttribution } = {
  provider: "openai-compatible",
  endpoint: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
  language: "en",
  attribution: "user"
};

export interface AiChatMessage {
  role: AiChatRole;
  content: string;
}

export interface AiRequest {
  config: AiConfig;
  action: AiAction;
  text: string;
  language?: string;
  fetchImpl?: typeof fetch;
}

export interface AiDocumentCommand {
  kind: string;
  payload: Record<string, unknown>;
}

export interface AiAgentRequest {
  config: AiConfig;
  doc: DocData;
  /** Conversation history before userMessage. */
  messages?: AiChatMessage[];
  userMessage: string;
  /** Optional selected text supplied as read-only context. */
  selection?: string;
  fetchImpl?: typeof fetch;
}

export interface AiAgentResponse {
  reply: string;
  commands: AiDocumentCommand[];
  raw: string;
}

/** Same complete document-mutating command set the user has through the View API UI. */
export const AI_DOCUMENT_COMMAND_KINDS = DOCUMENT_COMMAND_KINDS;

export const AI_DOCUMENT_COMMAND_GUIDE = [
  "- text.insert {targetId, offset?, text}: insert into a Writer block or PDF page text.",
  "- text.delete {targetId, offset?, length}: delete text from a Writer block or PDF page text.",
  "- format.block {targetId, blockType?: \"paragraph\"|\"heading\"|\"list\", level?: 1..6, bold?, italic?, underline?, strike?, superscript?, subscript?, listStyle?: \"bullet\"|\"number\", align?: \"left\"|\"center\"|\"right\"|\"justify\", fontSize?: 8..96, fontFamily?, color?: \"#rrggbb\", highlight?: \"#rrggbb\", indent?: 0..8, lineSpacing?: 1..3, spaceBefore?, spaceAfter?}. Use null to clear a field.",
  "- writer.addBlock {id?, afterId?, blockType?: \"paragraph\"|\"heading\"|\"list\", text?, level?: 1..6, listStyle?}: add a Writer block; omit afterId to append.",
  "- writer.insertBlock {index?, block: {id, type: \"paragraph\"|\"heading\"|\"list\"|\"table\", text?, level?, rows?, headerRow?, ...formatting}}: insert a full Writer block (table uses rows: string[][]) at a zero-based index.",
  "- writer.deleteBlock {targetId}: delete a Writer block (at least one block must remain); section breaks must be deleted with writer.deleteSectionBreak.",
  "- writer.moveBlock {targetId, direction: \"up\"|\"down\"}: move a Writer block up or down.",
  "- writer.insertTable {id?, afterId?, rows: string[][], headerRow?}: insert a Writer table block (1..100 rows, 1..30 columns).",
  "- writer.setPageSetup {size?: \"a3\"|\"a4\"|\"a5\"|\"b5\"|\"16k\"|\"32k\"|\"letter\"|\"custom\", orientation?: \"portrait\"|\"landscape\", widthMm?: 10..1000, heightMm?: 10..1000, margin?: 5..40, margins?: {top?, right?, bottom?, left?} (0..100), gutter?: 0..50, gutterPosition?: \"left\"|\"right\"|\"top\", headerDistance?: 0..100, footerDistance?: 0..100, differentFirstPage?: boolean, oddEven?: boolean, columns?: {count: 1..12, equalWidth?: boolean, gapMm?: 0..50, separator?: boolean, relativeWidths?: number[]}|null, pageNumbering?: {format?: \"decimal\"|\"decimalZero\"|\"upperRoman\"|\"lowerRoman\"|\"upperLetter\"|\"lowerLetter\"|\"chineseCounting\"|\"chineseLegal\", start?: 1..99999|null}|null, header?: string, footer?: string, sectionId?, page?: WriterPageSetup}: update page setup (legacy header/footer strings are literal plain text; sectionId defaults to \"sec-0\"; page replaces the whole target section page and cannot be combined with other page fields; margin and margins are mutually exclusive).",
  "- writer.setHeaderFooter {sectionId?, kind: \"header\"|\"footer\", variant: \"default\"|\"first\"|\"even\", slot: {enabled?: boolean, paragraphs?: [{align?, runs: [{text?}|{field?: \"PAGE\"|\"NUMPAGES\"|\"DATE\"|\"TIME\"}]}]}|null}: set/replace one header or footer slot (null clears and disables it; max 20 paragraphs, 50 runs per paragraph, 1000 chars per run, 2000 chars per slot).",
  "- writer.insertPageBreak {id?, afterId?, index?}: insert a manual page break block after afterId or at index (default append).",
  "- writer.addSectionBreak {blockId?, id?, sectionId?, afterId?, index?, startType?: \"continuous\"|\"nextPage\"|\"nextColumn\"|\"evenPage\"|\"oddPage\", page?: partial page fields or full WriterPageSetup}: insert a section break and a new section (max 50 sections; page defaults to a copy of the previous section and startType to \"nextPage\").",
  "- writer.updateSection {sectionId, startType?, page?: partial page fields, section?: {startType, page}}: update a section; section is a complete replacement and cannot be combined with startType/page; sectionId \"sec-0\" cannot change startType.",
  "- writer.deleteSectionBreak {targetId}: delete a section break block and its following section configuration (content merges into the previous section).",
  "- table.setCell {targetId, row, col, value}: edit a table cell in a Writer table block.",
  "- table.addRow {targetId, index?, cells?: string[]}: insert a table row.",
  "- table.deleteRow {targetId, row}: delete a table row (at least one row must remain).",
  "- table.addColumn {targetId, index?, cells?: string[]}: insert a table column.",
  "- table.deleteColumn {targetId, col}: delete a table column (at least one column must remain).",
  "- calc.set {row, col, value}: set a zero-based Calc cell; values beginning with \"=\" are formulas; empty string clears it.",
  "- calc.format {row, col, bold?, italic?, underline?, align?, color?, background?, fontSize?: 6..72, numberFormat?: \"general\"|\"number\"|\"currency\"|\"percent\"|\"date\"|\"text\"}: format a Calc cell; null clears a style field.",
  "- calc.insertRows {index, count?: 1..100, cells?}: insert rows, shifting rows down.",
  "- calc.deleteRows {index, count?: 1..100}: delete rows, shifting rows up.",
  "- calc.insertCols {index, count?: 1..100, cells?}: insert columns, shifting columns right.",
  "- calc.deleteCols {index, count?: 1..100}: delete columns, shifting columns left.",
  "- slide.update {slideId, title?, body?, notes?, layout?: \"title\"|\"title-content\"|\"section\"|\"blank\"|\"\", background?: \"#rrggbb\"|\"\"}: update an Impress slide; empty layout/background clears them.",
  "- impress.addSlide {id?, afterId?, title?, body?, notes?, layout?, background?}: add an Impress slide; omit afterId to append.",
  "- impress.insertSlide {index?, slide: {id, title, body, notes?, layout?, background?}}: insert a full Impress slide at a zero-based index.",
  "- impress.deleteSlide {slideId}: delete an Impress slide (at least one slide must remain).",
  "- impress.moveSlide {slideId, direction: \"up\"|\"down\"}: move a slide up or down.",
  "- impress.duplicateSlide {slideId, id?}: duplicate a slide right after the original.",
  "- pdf.addPage {id?, afterId?, text?}: add a PDF page; omit afterId to append.",
  "- pdf.insertPage {index?, page: {id, text}}: insert a full PDF page at a zero-based index.",
  "- pdf.deletePage {pageId}: delete a PDF page (at least one page must remain).",
  "- pdf.movePage {pageId, direction: \"up\"|\"down\"}: move a PDF page up or down.",
  "- doc.setTitle {title}: change the document title.",
  "- undo {}: undo the current user's most recent transaction.",
  "- redo {}: redo the current user's most recently undone transaction."
].join("\n");

export function buildMessages(action: AiAction, text: string, language = "en"): AiChatMessage[] {
  const system =
    action === "translate"
      ? `You are a professional translator. Translate the user's text into ${language}. Return only the translated text.`
      : action === "summarize"
        ? "You are a concise editor. Summarize the user's text in the same language. Return only the summary."
        : "You are a precise writing assistant. Rewrite the user's text to improve clarity and style while preserving meaning. Return only the rewritten text.";
  return [
    { role: "system", content: system },
    { role: "user", content: text }
  ];
}

/** Only HTTPS endpoints are allowed, except loopback HTTP for local Ollama. */
export function validateAiEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function buildAgentSystemPrompt(doc: DocData, selection?: string): string {
  const docJson = JSON.stringify(doc);
  const selected = selection?.trim() ? `\n\nCurrent selection (read-only context):\n${selection.slice(0, 4000)}` : "";
  return [
    "You are the AI document editing agent embedded in TheFreeOffice.",
    "You can directly edit the ENTIRE current document using exactly the same semantic document commands available to the user. Read the current document JSON, reason about the user's request, and emit the commands needed to apply changes directly.",
    "The AI provider settings, API key, endpoint, model and the AI content-attribution switch are user-only settings. You cannot view or change them, and must never emit commands that attempt to change AI settings, accounts, permissions, sharing or access control.",
    'Return ONLY one JSON object with this exact shape: {"message": string, "commands": [{"kind": string, "payload": object}]}. Do not wrap it in prose. Use an empty commands array when no document edit is needed.',
    `Allowed command kinds: ${AI_DOCUMENT_COMMAND_KINDS.join(", ")}.`,
    `Command reference:\n${AI_DOCUMENT_COMMAND_GUIDE}`,
    "Rules: use exact existing IDs and offsets from the current document JSON; offsets are UTF-16 code unit positions; never invent IDs for existing objects. For page/section commands, sectionId, afterId, targetId and blockId must refer to real existing values in the current document JSON (or be omitted when the command can generate or default them). Page commands may only change page setup or header/footer content and must never attempt to change AI settings, accounts, permissions, sharing or access control. For a new block/slide, provide a unique id only if a later command in the same response must reference it, otherwise omit id (the host fills a missing id). Commands are applied in order against the current user's document history; undo/redo affect only that user's stack. Keep destructive edits minimal and preserve content the user did not ask to change. Never fabricate data, numbers, dates, sources, citations or quotes that are not present in the document or the user's message; if the requested information is missing, do not guess and do not emit commands that pretend to know it — explain what is missing in the message instead. Reply in the user's language.",
    `Current document JSON:\n${docJson}${selected}`
  ].join("\n\n");
}

/** Validate/filter model-proposed commands to the user-editable document command allowlist. */
export function normalizeAiCommands(input: unknown): AiDocumentCommand[] {
  if (!Array.isArray(input)) return [];
  const allowed = new Set<string>(AI_DOCUMENT_COMMAND_KINDS);
  const commands: AiDocumentCommand[] = [];
  for (const item of input.slice(0, 200)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const kind = typeof obj.kind === "string" ? obj.kind : "";
    if (!allowed.has(kind)) continue;
    const payloadRaw = obj.payload;
    if (!payloadRaw || typeof payloadRaw !== "object" || Array.isArray(payloadRaw)) continue;
    commands.push({ kind, payload: { ...(payloadRaw as Record<string, unknown>) } });
  }
  return commands;
}

/** Parse an agent reply, tolerating markdown code fences or a single JSON object in prose. */
export function parseAiAgentReply(raw: string): { reply: string; commands: AiDocumentCommand[] } {
  const text = String(raw ?? "").trim();
  if (!text) return { reply: "", commands: [] };
  let candidate = text;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidate = fenced[1].trim();
  if (!candidate.startsWith("{")) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) candidate = candidate.slice(start, end + 1);
  }
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const o = parsed as Record<string, unknown>;
      const reply = typeof o.message === "string" ? o.message : typeof o.reply === "string" ? o.reply : "";
      const rawCommands = Array.isArray(o.commands)
        ? o.commands
        : Array.isArray(o.operations)
          ? o.operations
          : Array.isArray(o.actions)
            ? o.actions
            : [];
      return { reply: reply.trim(), commands: normalizeAiCommands(rawCommands) };
    }
  } catch {
    /* fall through to plain text reply */
  }
  return { reply: text, commands: [] };
}

async function chatCompletion(config: AiConfig, messages: AiChatMessage[], fetchImpl?: typeof fetch): Promise<string> {
  if (!validateAiEndpoint(config.endpoint)) throw new Error("AI endpoint must use HTTPS (or loopback HTTP for Ollama)");
  if (config.provider === "openai-compatible" && !config.apiKey) throw new Error("API key is required for OpenAI-compatible endpoints");
  if (!config.model) throw new Error("Model name is required");
  const fetchFn = fetchImpl ?? fetch;
  if (config.provider === "ollama") {
    const url = config.endpoint.replace(/\/+$/, "") + "/api/chat";
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.model, messages, stream: false })
    });
    if (!res.ok) throw new Error(`Ollama error: HTTP ${res.status}`);
    const data = (await res.json()) as { message?: { content?: string }; response?: string };
    return data.message?.content ?? data.response ?? "";
  }
  const base = config.endpoint.replace(/\/+$/, "");
  const url = base.endsWith("/v1") ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model: config.model, messages })
  });
  if (!res.ok) throw new Error(`AI endpoint error: HTTP ${res.status}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

export async function runAi(req: AiRequest): Promise<string> {
  const { config, action, text } = req;
  if (!text.trim()) throw new Error("No selected text");
  const messages = buildMessages(action, text, req.language ?? config.language);
  return await chatCompletion(config, messages, req.fetchImpl);
}

/** Ask the AI to edit the whole document with semantic View API commands. */
export async function runAiAgent(req: AiAgentRequest): Promise<AiAgentResponse> {
  const userMessage = req.userMessage.trim();
  if (!userMessage) throw new Error("No user message");
  const history = (req.messages ?? [])
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim() !== "")
    .slice(-16)
    .map((m) => ({ role: m.role, content: m.content }));
  const messages: AiChatMessage[] = [
    { role: "system", content: buildAgentSystemPrompt(req.doc, req.selection) },
    ...history,
    { role: "user", content: userMessage }
  ];
  const raw = await chatCompletion(req.config, messages, req.fetchImpl);
  const parsed = parseAiAgentReply(raw);
  return { ...parsed, raw };
}

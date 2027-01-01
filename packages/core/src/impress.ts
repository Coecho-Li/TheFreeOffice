/**
 * Impress shape model helpers: normalized geometry, style/text sanitization,
 * legacy title/body materialization and compatibility projection sync.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TfoError, type Slide, type SlideImage, type SlideLayout, type SlidePlaceholder, type SlideShape, type SlideShapeKind, type TextAlign } from "./types.ts";

export const SLIDE_SHAPE_KINDS: SlideShapeKind[] = ["text-box", "shape", "image", "unknown"];
export const SLIDE_PLACEHOLDERS: SlidePlaceholder[] = ["title", "subtitle", "body", "other"];
export const SLIDE_SHAPE_ID_MAX = 128;
export const SLIDE_SHAPE_TEXT_MAX = 100_000;
export const SLIDE_SHAPE_NAME_MAX = 200;
export const SLIDE_SHAPE_MAX_COUNT = 2000;
export const SLIDE_SHAPE_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const SLIDE_SHAPE_RAW_MAX_LENGTH = 65_536;

const SHAPE_COLOR_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const ALIGN_VALUES: TextAlign[] = ["left", "center", "right", "justify"];
const VERTICAL_ALIGNS = ["top", "middle", "bottom"] as const;

export interface SlideShapeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function roundBox(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function shapeHex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = SHAPE_COLOR_RE.exec(value.trim());
  if (!match) return undefined;
  let raw = match[1]!.toLowerCase();
  if (raw.length === 3) raw = raw.split("").map((ch) => ch + ch).join("");
  return `#${raw}`;
}

function parseShapeColor(value: unknown, field: string, allowNone: boolean): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (value === "none" || value === "transparent") return allowNone ? "none" : undefined;
  const color = shapeHex(value);
  if (!color) throw new TfoError("E_INVALID_PAYLOAD", `Invalid shape ${field}`);
  return color;
}

function parseShapeNumber(value: unknown, field: string, min: number, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (typeof value === "boolean" || value === null || value === "" || !Number.isFinite(num)) {
    throw new TfoError("E_INVALID_PAYLOAD", `Invalid shape ${field}`);
  }
  return clampNumber(num, min, max);
}

function sanitizeImage(value: unknown): SlideImage | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isPlainRecord(value)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape image");
  const raw = value as Record<string, unknown>;
  const image: SlideImage = {};
  if (typeof raw.mime === "string" && raw.mime.trim()) image.mime = raw.mime.trim().slice(0, 128);
  if (typeof raw.name === "string" && raw.name.trim()) image.name = raw.name.trim().slice(0, 256);
  if (typeof raw.href === "string" && raw.href.trim()) image.href = raw.href.trim().slice(0, 1024);
  if (typeof raw.dataBase64 === "string" && raw.dataBase64) {
    if (raw.dataBase64.length > SLIDE_SHAPE_IMAGE_MAX_BYTES * 2) {
      throw new TfoError("E_INVALID_PAYLOAD", "Shape image is too large");
    }
    if (!/^[A-Za-z0-9+/=\s]*$/.test(raw.dataBase64)) {
      throw new TfoError("E_INVALID_PAYLOAD", "Shape image must be base64 encoded");
    }
    image.dataBase64 = raw.dataBase64;
  }
  return Object.keys(image).length > 0 ? image : undefined;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readShapeBox(raw: Record<string, unknown>, fallback?: SlideShapeBox): SlideShapeBox {
  const box: SlideShapeBox = {
    x: fallback?.x ?? 0.1,
    y: fallback?.y ?? 0.1,
    width: fallback?.width ?? 0.4,
    height: fallback?.height ?? 0.15
  };
  if (raw.x !== undefined) box.x = parseShapeNumber(raw.x, "x", 0, 1);
  if (raw.y !== undefined) box.y = parseShapeNumber(raw.y, "y", 0, 1);
  if (raw.width !== undefined) box.width = parseShapeNumber(raw.width, "width", 0.005, 1);
  if (raw.height !== undefined) box.height = parseShapeNumber(raw.height, "height", 0.005, 1);
  return { x: roundBox(box.x), y: roundBox(box.y), width: roundBox(box.width), height: roundBox(box.height) };
}

export function sanitizeSlideShape(raw: Record<string, unknown>, fallbackId?: string): SlideShape {
  const id = typeof raw.id === "string" && raw.id ? raw.id : fallbackId;
  if (!id) throw new TfoError("E_INVALID_PAYLOAD", "shape id required");
  if (id.length > SLIDE_SHAPE_ID_MAX) throw new TfoError("E_INVALID_PAYLOAD", "shape id too long");
  const kind = raw.kind === undefined ? "text-box" : raw.kind;
  if (typeof kind !== "string" || !SLIDE_SHAPE_KINDS.includes(kind as SlideShapeKind)) {
    throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape kind");
  }
  if (raw.placeholder !== undefined && raw.placeholder !== null && raw.placeholder !== "") {
    if (typeof raw.placeholder !== "string" || !SLIDE_PLACEHOLDERS.includes(raw.placeholder as SlidePlaceholder)) {
      throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape placeholder");
    }
  }
  const box = readShapeBox(raw);
  const shape: SlideShape = {
    id,
    kind: kind as SlideShapeKind,
    ...box
  };
  if (typeof raw.name === "string" && raw.name) shape.name = raw.name.slice(0, SLIDE_SHAPE_NAME_MAX);
  if (typeof raw.placeholder === "string" && raw.placeholder) shape.placeholder = raw.placeholder as SlidePlaceholder;
  if (raw.rotation !== undefined && raw.rotation !== null) {
    shape.rotation = parseShapeNumber(raw.rotation, "rotation", -360, 360);
  }
  if (typeof raw.geometry === "string" && raw.geometry) shape.geometry = raw.geometry.slice(0, 64);
  const fill = parseShapeColor(raw.fill, "fill", true);
  if (fill !== undefined) shape.fill = fill;
  const stroke = parseShapeColor(raw.stroke, "stroke", true);
  if (stroke !== undefined) shape.stroke = stroke;
  if (raw.strokeWidth !== undefined && raw.strokeWidth !== null) {
    shape.strokeWidth = parseShapeNumber(raw.strokeWidth, "strokeWidth", 0, 100);
  }
  if (raw.text !== undefined && raw.text !== null) shape.text = String(raw.text).slice(0, SLIDE_SHAPE_TEXT_MAX);
  if (raw.fontSize !== undefined && raw.fontSize !== null) {
    shape.fontSize = parseShapeNumber(raw.fontSize, "fontSize", 4, 400);
  }
  for (const key of ["bold", "italic", "underline"] as const) {
    if (raw[key] !== undefined && raw[key] !== null) {
      if (typeof raw[key] !== "boolean") throw new TfoError("E_INVALID_PAYLOAD", `Invalid shape ${key}`);
      shape[key] = raw[key] as boolean;
    }
  }
  if (raw.align !== undefined && raw.align !== null && raw.align !== "") {
    if (typeof raw.align !== "string" || !ALIGN_VALUES.includes(raw.align as TextAlign)) {
      throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape align");
    }
    shape.align = raw.align as TextAlign;
  }
  const color = parseShapeColor(raw.color, "color", false);
  if (color !== undefined) shape.color = color;
  if (raw.verticalAlign !== undefined && raw.verticalAlign !== null && raw.verticalAlign !== "") {
    if (typeof raw.verticalAlign !== "string" || !VERTICAL_ALIGNS.includes(raw.verticalAlign as (typeof VERTICAL_ALIGNS)[number])) {
      throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape verticalAlign");
    }
    shape.verticalAlign = raw.verticalAlign as (typeof VERTICAL_ALIGNS)[number];
  }
  const image = sanitizeImage(raw.image);
  if (image) shape.image = image;
  if (typeof raw.rawXml === "string" && raw.rawXml) {
    if (raw.rawXml.length > SLIDE_SHAPE_RAW_MAX_LENGTH) throw new TfoError("E_INVALID_PAYLOAD", "Shape rawXml too long");
    shape.rawXml = raw.rawXml;
  }
  return shape;
}

export function sanitizeSlideShapes(value: unknown): SlideShape[] {
  if (!Array.isArray(value)) throw new TfoError("E_INVALID_PAYLOAD", "slide.shapes must be an array");
  if (value.length > SLIDE_SHAPE_MAX_COUNT) throw new TfoError("E_INVALID_PAYLOAD", "Too many slide shapes");
  const shapes: SlideShape[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isPlainRecord(item)) throw new TfoError("E_INVALID_PAYLOAD", "Invalid slide shape");
    const shape = sanitizeSlideShape(item as Record<string, unknown>);
    if (seen.has(shape.id)) throw new TfoError("E_INVALID_PAYLOAD", `Duplicate shape id: ${shape.id}`);
    seen.add(shape.id);
    shapes.push(shape);
  }
  return shapes;
}

/** Apply a partial/full shape patch in place. Null clears optional fields. */
export function applySlideShapePatch(shape: SlideShape, patch: Record<string, unknown>): void {
  if (!isPlainRecord(patch)) throw new TfoError("E_INVALID_PAYLOAD", "shape patch must be an object");
  if (patch.kind !== undefined) {
    if (typeof patch.kind !== "string" || !SLIDE_SHAPE_KINDS.includes(patch.kind as SlideShapeKind)) {
      throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape kind");
    }
    shape.kind = patch.kind as SlideShapeKind;
  }
  if (patch.name !== undefined) {
    if (patch.name === null || patch.name === "") delete shape.name;
    else if (typeof patch.name === "string") shape.name = patch.name.slice(0, SLIDE_SHAPE_NAME_MAX);
    else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape name");
  }
  if (patch.placeholder !== undefined) {
    if (patch.placeholder === null || patch.placeholder === "") delete shape.placeholder;
    else if (typeof patch.placeholder === "string" && SLIDE_PLACEHOLDERS.includes(patch.placeholder as SlidePlaceholder)) {
      shape.placeholder = patch.placeholder as SlidePlaceholder;
    } else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape placeholder");
  }
  if (patch.x !== undefined) shape.x = parseShapeNumber(patch.x, "x", 0, 1);
  if (patch.y !== undefined) shape.y = parseShapeNumber(patch.y, "y", 0, 1);
  if (patch.width !== undefined) shape.width = parseShapeNumber(patch.width, "width", 0.005, 1);
  if (patch.height !== undefined) shape.height = parseShapeNumber(patch.height, "height", 0.005, 1);
  shape.x = roundBox(shape.x);
  shape.y = roundBox(shape.y);
  shape.width = roundBox(shape.width);
  shape.height = roundBox(shape.height);
  if (patch.rotation !== undefined) {
    if (patch.rotation === null) delete shape.rotation;
    else shape.rotation = parseShapeNumber(patch.rotation, "rotation", -360, 360);
  }
  if (patch.geometry !== undefined) {
    if (patch.geometry === null || patch.geometry === "") delete shape.geometry;
    else if (typeof patch.geometry === "string") shape.geometry = patch.geometry.slice(0, 64);
    else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape geometry");
  }
  for (const key of ["fill", "stroke"] as const) {
    if (patch[key] === undefined) continue;
    if (patch[key] === null || patch[key] === "") delete shape[key];
    else shape[key] = parseShapeColor(patch[key], key, true);
  }
  if (patch.strokeWidth !== undefined) {
    if (patch.strokeWidth === null) delete shape.strokeWidth;
    else shape.strokeWidth = parseShapeNumber(patch.strokeWidth, "strokeWidth", 0, 100);
  }
  if (patch.text !== undefined) {
    if (patch.text === null) delete shape.text;
    else shape.text = String(patch.text).slice(0, SLIDE_SHAPE_TEXT_MAX);
  }
  if (patch.fontSize !== undefined) {
    if (patch.fontSize === null) delete shape.fontSize;
    else shape.fontSize = parseShapeNumber(patch.fontSize, "fontSize", 4, 400);
  }
  for (const key of ["bold", "italic", "underline"] as const) {
    if (patch[key] === undefined) continue;
    if (patch[key] === null) delete shape[key];
    else if (typeof patch[key] === "boolean") shape[key] = patch[key] as boolean;
    else throw new TfoError("E_INVALID_PAYLOAD", `Invalid shape ${key}`);
  }
  if (patch.align !== undefined) {
    if (patch.align === null || patch.align === "") delete shape.align;
    else if (typeof patch.align === "string" && ALIGN_VALUES.includes(patch.align as TextAlign)) {
      shape.align = patch.align as TextAlign;
    } else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape align");
  }
  if (patch.color !== undefined) {
    if (patch.color === null || patch.color === "") delete shape.color;
    else shape.color = parseShapeColor(patch.color, "color", false);
  }
  if (patch.verticalAlign !== undefined) {
    if (patch.verticalAlign === null || patch.verticalAlign === "") delete shape.verticalAlign;
    else if (typeof patch.verticalAlign === "string" && VERTICAL_ALIGNS.includes(patch.verticalAlign as (typeof VERTICAL_ALIGNS)[number])) {
      shape.verticalAlign = patch.verticalAlign as (typeof VERTICAL_ALIGNS)[number];
    } else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape verticalAlign");
  }
  if (patch.image !== undefined) {
    if (patch.image === null) delete shape.image;
    else {
      const image = sanitizeImage(patch.image);
      if (image) shape.image = image;
      else delete shape.image;
    }
  }
  if (patch.rawXml !== undefined) {
    if (patch.rawXml === null || patch.rawXml === "") delete shape.rawXml;
    else if (typeof patch.rawXml === "string" && patch.rawXml.length <= SLIDE_SHAPE_RAW_MAX_LENGTH) shape.rawXml = patch.rawXml;
    else throw new TfoError("E_INVALID_PAYLOAD", "Invalid shape rawXml");
  }
}

export function fullShapePatch(shape: SlideShape): Record<string, unknown> {
  return {
    kind: shape.kind,
    name: shape.name ?? null,
    placeholder: shape.placeholder ?? null,
    x: shape.x,
    y: shape.y,
    width: shape.width,
    height: shape.height,
    rotation: shape.rotation ?? null,
    geometry: shape.geometry ?? null,
    fill: shape.fill ?? null,
    stroke: shape.stroke ?? null,
    strokeWidth: shape.strokeWidth ?? null,
    text: shape.text ?? null,
    fontSize: shape.fontSize ?? null,
    bold: shape.bold ?? null,
    italic: shape.italic ?? null,
    underline: shape.underline ?? null,
    align: shape.align ?? null,
    color: shape.color ?? null,
    verticalAlign: shape.verticalAlign ?? null,
    image: shape.image ? structuredClone(shape.image) : null,
    rawXml: shape.rawXml ?? null
  };
}

export function cloneSlideShape(shape: SlideShape): SlideShape {
  return structuredClone(shape);
}

export function defaultShapeBox(layout: SlideLayout = "title-content", placeholder?: SlidePlaceholder): SlideShapeBox {
  const centered = layout === "title" || layout === "section";
  if (placeholder === "title") {
    return centered
      ? { x: 0.05625, y: 0.333333, width: 0.8875, height: 0.2 }
      : { x: 0.05625, y: 0.066667, width: 0.8875, height: 0.166667 };
  }
  if (placeholder === "body" || placeholder === "subtitle") {
    return centered
      ? { x: 0.05625, y: 0.555556, width: 0.8875, height: 0.377778 }
      : { x: 0.05625, y: 0.277778, width: 0.8875, height: 0.655556 };
  }
  return { x: 0.1, y: 0.1, width: 0.4, height: 0.15 };
}

export function makePlaceholderShape(
  slide: Slide,
  placeholder: "title" | "body",
  text: string,
  id: string,
  layout: SlideLayout = slide.layout ?? "title-content"
): SlideShape {
  const isTitle = placeholder === "title";
  const resolvedPlaceholder: SlidePlaceholder =
    !isTitle && layout === "title" ? "subtitle" : placeholder;
  const box = defaultShapeBox(layout, resolvedPlaceholder);
  return {
    id,
    kind: "text-box",
    name: isTitle ? "Title" : "Body",
    placeholder: resolvedPlaceholder,
    ...box,
    geometry: "rect",
    text,
    ...(isTitle
      ? { bold: true, fontSize: layout === "title" ? 40 : 32, color: "#1f2a44" }
      : { fontSize: 20, color: "#40506a" })
  };
}

/** Legacy slides (no `shapes` field) project title/body into two placeholder text boxes. */
export function materializeLegacyShapes(slide: Slide): SlideShape[] {
  if (Array.isArray(slide.shapes)) return slide.shapes;
  const shapes: SlideShape[] = [];
  if (slide.title) shapes.push(makePlaceholderShape(slide, "title", slide.title, "title"));
  if (slide.body) shapes.push(makePlaceholderShape(slide, "body", slide.body, "body"));
  return shapes;
}

/** Ensure `slide.shapes` exists, materializing the legacy title/body projection first if needed. */
export function ensureSlideShapes(slide: Slide): SlideShape[] {
  if (!Array.isArray(slide.shapes)) {
    slide.shapes = materializeLegacyShapes(slide);
  }
  return slide.shapes;
}

export function effectiveSlideShapes(slide: Slide): SlideShape[] {
  return Array.isArray(slide.shapes) ? slide.shapes : materializeLegacyShapes(slide);
}

/** Recompute legacy `title`/`body` string projections from placeholder shapes. */
export function syncSlideProjection(slide: Slide): void {
  if (!Array.isArray(slide.shapes)) return;
  let title = "";
  let titleSet = false;
  const bodyParts: string[] = [];
  for (const shape of slide.shapes) {
    const text = shape.text ?? "";
    if (shape.placeholder === "title") {
      if (!titleSet && text) {
        title = text;
        titleSet = true;
      }
      continue;
    }
    if (text) bodyParts.push(text);
  }
  slide.title = title.slice(0, 2000);
  slide.body = bodyParts.join("\n").slice(0, 100_000);
}

export function uniqueShapeId(slide: Slide, preferred: string): string {
  const shapes = effectiveSlideShapes(slide);
  const used = new Set(shapes.map((shape) => shape.id));
  if (!used.has(preferred)) return preferred;
  let index = 2;
  while (used.has(`${preferred}-${index}`)) index++;
  return `${preferred}-${index}`;
}

/** Upsert a title/body placeholder shape for slide.update compatibility on shape slides. */
export function upsertPlaceholderShape(slide: Slide, placeholder: "title" | "body", text: string): SlideShape | undefined {
  const shapes = ensureSlideShapes(slide);
  const matching = placeholder === "title"
    ? shapes.find((shape) => shape.placeholder === "title")
    : shapes.find((shape) => shape.placeholder === "body" || shape.placeholder === "subtitle");
  if (matching) {
    matching.text = text.slice(0, SLIDE_SHAPE_TEXT_MAX);
    return matching;
  }
  if (!text) return undefined;
  const shape = makePlaceholderShape(slide, placeholder, text, uniqueShapeId(slide, placeholder));
  shapes.push(shape);
  return shape;
}

/** One-line text summary used by fallback exporters and accessibility mirrors. */
export function slideShapeTexts(slide: Slide): string[] {
  return effectiveSlideShapes(slide)
    .map((shape) => shape.text?.trim() ?? "")
    .filter((text) => text.length > 0);
}

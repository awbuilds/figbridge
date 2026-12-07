/** Conversion of Figma paints and effects into protocol-safe JSON. */

import type { EffectInfo, PaintInfo, RgbaColor } from "@figbridge/shared";

function isNumeric(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function toRgbaColor(value: unknown): RgbaColor | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const color = value as { r?: unknown; g?: unknown; b?: unknown; a?: unknown };
  if (!isNumeric(color.r) || !isNumeric(color.g) || !isNumeric(color.b)) return undefined;
  const result: RgbaColor = { r: color.r, g: color.g, b: color.b };
  if (isNumeric(color.a)) result.a = color.a;
  return result;
}

function aliasId(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const alias = value as { type?: unknown; id?: unknown };
  if (alias.type !== "VARIABLE_ALIAS" || typeof alias.id !== "string") return undefined;
  return alias.id;
}

export function toPaintInfo(paint: Paint): PaintInfo {
  const info: PaintInfo = { type: paint.type };
  if ("visible" in paint && typeof paint.visible === "boolean") info.visible = paint.visible;
  if ("opacity" in paint && isNumeric(paint.opacity)) info.opacity = paint.opacity;
  if ("blendMode" in paint && typeof paint.blendMode === "string") info.blendMode = paint.blendMode;

  switch (paint.type) {
    case "SOLID": {
      const color = toRgbaColor(paint.color);
      if (color) info.color = color;
      const bound = paint.boundVariables;
      if (bound) {
        const variableId = aliasId(bound.color);
        if (variableId) info.variableId = variableId;
      }
      break;
    }
    case "GRADIENT_LINEAR":
    case "GRADIENT_RADIAL":
    case "GRADIENT_ANGULAR":
    case "GRADIENT_DIAMOND": {
      info.gradientStops = paint.gradientStops.map((stop) => ({
        position: stop.position,
        color: toRgbaColor(stop.color) ?? { r: 0, g: 0, b: 0, a: 0 },
      }));
      break;
    }
    case "IMAGE": {
      if (paint.imageHash !== null) info.imageHash = paint.imageHash;
      info.scaleMode = paint.scaleMode;
      break;
    }
    default:
      break;
  }

  return info;
}

export function toPaintInfoList(value: unknown): PaintInfo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => toPaintInfo(entry as Paint));
}

export function toEffectInfo(effect: Effect): EffectInfo {
  const info: EffectInfo = { type: effect.type };
  if ("visible" in effect && typeof effect.visible === "boolean") info.visible = effect.visible;
  if ("blendMode" in effect && typeof effect.blendMode === "string") {
    info.blendMode = effect.blendMode;
  }
  if ("radius" in effect && isNumeric(effect.radius)) info.radius = effect.radius;
  if ("spread" in effect && isNumeric(effect.spread)) info.spread = effect.spread;
  if ("offset" in effect && typeof effect.offset === "object" && effect.offset !== null) {
    const offset = effect.offset as { x?: unknown; y?: unknown };
    if (isNumeric(offset.x) && isNumeric(offset.y)) {
      info.offset = { x: offset.x, y: offset.y };
    }
  }
  if ("color" in effect) {
    const color = toRgbaColor(effect.color);
    if (color) info.color = color;
  }
  return info;
}

export function toEffectInfoList(value: unknown): EffectInfo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => toEffectInfo(entry as Effect));
}

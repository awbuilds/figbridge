import type { EffectInfo, PaintInfo, StyleInfo, StylesPayload } from "@figbridge/shared";
import type { PluginEnv } from "../env";
import { toEffectInfoList, toPaintInfoList } from "./paints";
import { toJsonValue } from "../util/json";

function toUnitValue(value: unknown): { unit: string; value: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { unit?: unknown; value?: unknown };
  if (typeof record.unit !== "string" || typeof record.value !== "number") return undefined;
  return { unit: record.unit, value: record.value };
}

export function toStyleInfo(style: BaseStyle): StyleInfo | undefined {
  const base = {
    id: style.id,
    key: style.key,
    name: style.name,
    description: style.description,
    remote: style.remote,
  };

  switch (style.type) {
    case "PAINT": {
      const paints: PaintInfo[] = toPaintInfoList(style.paints) ?? [];
      return { ...base, styleType: "PAINT", paints };
    }
    case "TEXT": {
      const info: StyleInfo = {
        ...base,
        styleType: "TEXT",
        fontName: { family: style.fontName.family, style: style.fontName.style },
        fontSize: style.fontSize,
        paragraphSpacing: style.paragraphSpacing,
        textCase: style.textCase,
      };
      const lineHeight = toUnitValue(style.lineHeight);
      if (lineHeight !== undefined) info.lineHeight = lineHeight;
      const letterSpacing = toUnitValue(style.letterSpacing);
      if (letterSpacing !== undefined) info.letterSpacing = letterSpacing;
      return info;
    }
    case "EFFECT": {
      const effects: EffectInfo[] = toEffectInfoList(style.effects) ?? [];
      return { ...base, styleType: "EFFECT", effects };
    }
    case "GRID": {
      const grids: unknown[] = [];
      for (const grid of style.layoutGrids) {
        const converted = toJsonValue(grid);
        if (converted !== undefined) grids.push(converted);
      }
      return { ...base, styleType: "GRID", layoutGrids: grids };
    }
    default:
      return undefined;
  }
}

export async function collectStyles(env: PluginEnv): Promise<StylesPayload> {
  const [paintStyles, textStyles, effectStyles, gridStyles] = await Promise.all([
    env.getLocalPaintStylesAsync(),
    env.getLocalTextStylesAsync(),
    env.getLocalEffectStylesAsync(),
    env.getLocalGridStylesAsync(),
  ]);

  const styles: StyleInfo[] = [];
  const unsupported: string[] = [];

  for (const style of [...paintStyles, ...textStyles, ...effectStyles, ...gridStyles]) {
    const info = toStyleInfo(style);
    if (info === undefined) {
      unsupported.push(
        `Style type ${style.type} is not representable in StyleInfo (style ${style.id}).`,
      );
      continue;
    }
    styles.push(info);
  }

  if (textStyles.length > 0) {
    unsupported.push(
      "Text style font weight is not exposed by the Plugin API; fontName describes the family and style name instead.",
    );
    if (textStyles.some((style) => style.lineHeight.unit === "AUTO")) {
      unsupported.push("Auto line height is reported without a numeric value in StyleInfo.");
    }
  }

  unsupported.push(
    "Only local styles are enumerated. Remote library styles are referenced by id and are not resolved by the Plugin API.",
  );

  return { styles, unsupported };
}

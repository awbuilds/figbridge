import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { generateScreenSpec } from "../packages/shared/dist/node.js";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "examples/demo/home");
await mkdir(path.join(out, "assets"), { recursive: true });

const cream = "#FAF7F2";
const forest = "#253B34";
const sage = "#42806C";
const mint = "#DAEAE2";
const peach = "#F4C7AF";
const muted = "#586C64";
const line = "#E4E8DF";

function rect(paint, x, y, w, h, hex) {
  const color = hexToRgb(hex);
  for (let row = Math.max(0, y); row < Math.min(paint.height, y + h); row += 1) {
    for (let col = Math.max(0, x); col < Math.min(paint.width, x + w); col += 1) {
      setPixel(paint, col, row, color);
    }
  }
}

function circle(paint, cx, cy, radius, hex) {
  const color = hexToRgb(hex);
  for (let row = cy - radius; row <= cy + radius; row += 1) {
    for (let col = cx - radius; col <= cx + radius; col += 1) {
      if ((col - cx) ** 2 + (row - cy) ** 2 <= radius ** 2) setPixel(paint, col, row, color);
    }
  }
}

function setPixel(paint, x, y, [r, g, b]) {
  if (x < 0 || y < 0 || x >= paint.width || y >= paint.height) return;
  const index = (y * paint.width + x) * 4;
  paint.data[index] = r;
  paint.data[index + 1] = g;
  paint.data[index + 2] = b;
  paint.data[index + 3] = 255;
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return [
    Number.parseInt(value.slice(0, 2), 16),
    Number.parseInt(value.slice(2, 4), 16),
    Number.parseInt(value.slice(4, 6), 16),
  ];
}

const width = 390;
const height = 844;
const paint = { width, height, data: Buffer.alloc(width * height * 4) };
rect(paint, 0, 0, width, height, cream);
circle(paint, 40, 64, 20, sage);
rect(paint, 72, 48, 120, 12, forest);
rect(paint, 72, 68, 74, 8, muted);
rect(paint, 24, 112, 342, 168, forest);
rect(paint, 48, 140, 92, 10, mint);
rect(paint, 48, 170, 160, 32, "#FFFFFF");
rect(paint, 48, 222, 120, 9, "#A9C3B7");
rect(paint, 262, 140, 72, 24, sage);
rect(paint, 24, 308, 166, 112, mint);
rect(paint, 200, 308, 166, 112, peach);
rect(paint, 48, 336, 70, 9, forest);
rect(paint, 48, 358, 46, 22, forest);
rect(paint, 224, 336, 70, 9, "#6B4A3C");
rect(paint, 224, 358, 46, 22, "#6B4A3C");
rect(paint, 24, 448, 342, 64, "#FFFFFF");
rect(paint, 40, 466, 28, 28, sage);
rect(paint, 84, 466, 120, 9, forest);
rect(paint, 84, 486, 180, 8, muted);
rect(paint, 24, 540, 342, 64, "#FFFFFF");
rect(paint, 40, 558, 28, 28, peach);
rect(paint, 84, 558, 150, 9, forest);
rect(paint, 84, 578, 130, 8, muted);
rect(paint, 24, 632, 342, 64, "#FFFFFF");
rect(paint, 40, 650, 28, 28, mint);
rect(paint, 84, 650, 160, 9, forest);
rect(paint, 84, 670, 110, 8, muted);
rect(paint, 24, 732, 342, 48, sage);
rect(paint, 150, 748, 90, 14, "#FFFFFF");
rect(paint, 24, 812, 342, 2, line);

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(pixels.width, 0);
  ihdr.writeUInt32BE(pixels.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((pixels.width * 4 + 1) * pixels.height);
  for (let row = 0; row < pixels.height; row += 1) {
    const offset = row * (pixels.width * 4 + 1);
    raw[offset] = 0;
    pixels.data.copy(raw, offset + 1, row * pixels.width * 4, (row + 1) * pixels.width * 4);
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePng(paint);
await writeFile(path.join(out, "preview.png"), png);

const box = (x, y, w, h) => ({ x, y, width: w, height: h });
const solid = (hex) => [
  {
    type: "SOLID",
    visible: true,
    color: {
      r: hexToRgb(hex)[0] / 255,
      g: hexToRgb(hex)[1] / 255,
      b: hexToRgb(hex)[2] / 255,
    },
  },
];

const text = (id, name, x, y, w, h, characters, size, fill, styleName = "text/body") => ({
  id,
  name,
  type: "TEXT",
  absoluteBoundingBox: box(x, y, w, h),
  characters,
  fills: solid(fill),
  style: {
    fontFamily: "Inter",
    fontPostScriptName: "Inter-SemiBold",
    fontWeight: 600,
    fontSize: size,
    lineHeightPx: size * 1.35,
    letterSpacing: 0,
    textAlignHorizontal: "LEFT",
    textAlignVertical: "TOP",
  },
  styles: { text: styleName },
});

const child = (id, name, type, x, y, w, h, extra = {}) => ({
  id,
  name,
  type,
  absoluteBoundingBox: box(x, y, w, h),
  ...extra,
});

const design = {
  document: {
    id: "demo:1",
    name: "Home",
    type: "FRAME",
    absoluteBoundingBox: box(0, 0, 390, 844),
    fills: solid(cream),
    layoutMode: "VERTICAL",
    primaryAxisSizingMode: "FIXED",
    counterAxisSizingMode: "FIXED",
    primaryAxisAlignItems: "MIN",
    counterAxisAlignItems: "CENTER",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    itemSpacing: 0,
    clipsContent: true,
    cornerRadius: 0,
    styles: { fill: "style/surface-cream" },
    children: [
      text(
        "demo:2",
        "Greeting",
        72,
        48,
        160,
        20,
        "Good morning, Asha",
        18,
        forest,
        "text/heading-sm",
      ),
      child("demo:3", "Avatar", "ELLIPSE", 24, 48, 40, 40, { fills: solid(sage) }),
      child("demo:4", "Balance card", "FRAME", 24, 112, 342, 168, {
        fills: solid(forest),
        cornerRadius: 24,
        layoutMode: "VERTICAL",
        paddingTop: 28,
        paddingRight: 24,
        paddingBottom: 28,
        paddingLeft: 24,
        itemSpacing: 12,
        styles: { fill: "style/surface-forest" },
        children: [
          text("demo:5", "Balance label", 48, 140, 92, 12, "THIS MONTH", 11, mint, "text/caption"),
          text(
            "demo:6",
            "Balance value",
            48,
            170,
            160,
            32,
            "$1,284.50",
            30,
            "#FFFFFF",
            "text/display",
          ),
          text(
            "demo:7",
            "Balance hint",
            48,
            222,
            180,
            12,
            "12% under budget",
            13,
            mint,
            "text/caption",
          ),
          child("demo:8", "Trend badge", "FRAME", 262, 140, 72, 24, {
            fills: solid(sage),
            cornerRadius: 12,
            children: [
              text("demo:9", "Trend", 276, 146, 48, 12, "−12%", 11, "#FFFFFF", "text/badge"),
            ],
          }),
        ],
      }),
      child("demo:10", "Summary tiles", "FRAME", 24, 308, 342, 112, {
        layoutMode: "HORIZONTAL",
        itemSpacing: 10,
        children: [
          child("demo:11", "Income tile", "FRAME", 24, 308, 166, 112, {
            fills: solid(mint),
            cornerRadius: 20,
            children: [
              text("demo:12", "Income label", 48, 336, 80, 12, "Income", 12, forest, "text/label"),
              text(
                "demo:13",
                "Income value",
                48,
                358,
                100,
                24,
                "$3,200",
                22,
                forest,
                "text/heading",
              ),
            ],
          }),
          child("demo:14", "Spent tile", "FRAME", 200, 308, 166, 112, {
            fills: solid(peach),
            cornerRadius: 20,
            children: [
              text(
                "demo:15",
                "Spent label",
                224,
                336,
                80,
                12,
                "Spent",
                12,
                "#6B4A3C",
                "text/label",
              ),
              text(
                "demo:16",
                "Spent value",
                224,
                358,
                100,
                24,
                "$1,915",
                22,
                "#6B4A3C",
                "text/heading",
              ),
            ],
          }),
        ],
      }),
      child("demo:17", "Recent list", "FRAME", 24, 448, 342, 268, {
        layoutMode: "VERTICAL",
        itemSpacing: 12,
        children: [
          child("demo:18", "Groceries", "FRAME", 24, 448, 342, 64, {
            fills: solid("#FFFFFF"),
            cornerRadius: 16,
            children: [
              child("demo:19", "Groceries icon", "ELLIPSE", 40, 466, 28, 28, {
                fills: solid(sage),
              }),
              text(
                "demo:20",
                "Groceries title",
                84,
                466,
                140,
                12,
                "Groceries",
                14,
                forest,
                "text/body",
              ),
              text(
                "demo:21",
                "Groceries subtitle",
                84,
                486,
                180,
                10,
                "Today · Whole Foods",
                12,
                muted,
                "text/caption",
              ),
            ],
          }),
          child("demo:22", "Diapers", "FRAME", 24, 524, 342, 64, {
            fills: solid("#FFFFFF"),
            cornerRadius: 16,
            children: [
              child("demo:23", "Diapers icon", "ELLIPSE", 40, 542, 28, 28, { fills: solid(peach) }),
              text(
                "demo:24",
                "Diapers title",
                84,
                542,
                150,
                12,
                "Diapers",
                14,
                forest,
                "text/body",
              ),
              text(
                "demo:25",
                "Diapers subtitle",
                84,
                562,
                160,
                10,
                "Yesterday · Target",
                12,
                muted,
                "text/caption",
              ),
            ],
          }),
          child("demo:26", "Checkup", "FRAME", 24, 600, 342, 64, {
            fills: solid("#FFFFFF"),
            cornerRadius: 16,
            children: [
              child("demo:27", "Checkup icon", "ELLIPSE", 40, 618, 28, 28, { fills: solid(mint) }),
              text(
                "demo:28",
                "Checkup title",
                84,
                618,
                160,
                12,
                "Pediatric checkup",
                14,
                forest,
                "text/body",
              ),
              text(
                "demo:29",
                "Checkup subtitle",
                84,
                638,
                160,
                10,
                "Mon · Copay",
                12,
                muted,
                "text/caption",
              ),
            ],
          }),
        ],
      }),
      child("demo:30", "Add expense", "FRAME", 24, 732, 342, 48, {
        fills: solid(sage),
        cornerRadius: 24,
        reactions: [
          {
            trigger: { type: "ON_CLICK" },
            actions: [{ type: "NODE", destinationId: "demo:40", navigation: "NAVIGATE" }],
          },
        ],
        children: [
          text(
            "demo:31",
            "Add label",
            150,
            748,
            90,
            16,
            "Add expense",
            14,
            "#FFFFFF",
            "text/button",
          ),
        ],
      }),
    ],
  },
  styles: {
    "style/surface-cream": { name: "surface/cream" },
    "style/surface-forest": { name: "surface/forest" },
  },
};

const supplement = {
  schemaVersion: 1,
  nodeId: "demo:1",
  pageId: "demo:0",
  styleMap: {
    "style/surface-cream": {
      id: "style/surface-cream",
      name: "surface/cream",
      styleType: "PAINT",
      paints: solid(cream),
    },
    "style/surface-forest": {
      id: "style/surface-forest",
      name: "surface/forest",
      styleType: "PAINT",
      paints: solid(forest),
    },
    "text/body": {
      id: "text/body",
      name: "text/body",
      styleType: "TEXT",
      fontName: { family: "Inter", style: "Regular" },
      fontSize: 14,
    },
    "text/heading": {
      id: "text/heading",
      name: "text/heading",
      styleType: "TEXT",
      fontName: { family: "Inter", style: "SemiBold" },
      fontSize: 22,
    },
  },
  variableMap: {
    "var/color/sage": {
      id: "var/color/sage",
      name: "color/sage",
      collectionId: "var/collection/brand",
      resolvedType: "COLOR",
      valuesByMode: { "var/mode/light": { r: 0.259, g: 0.502, b: 0.424, a: 1 } },
    },
  },
  boundVariables: {
    fills: [
      {
        variableId: "var/color/sage",
        variableName: "color/sage",
        collectionName: "brand",
        resolvedType: "COLOR",
        value: { r: 0.259, g: 0.502, b: 0.424, a: 1 },
      },
    ],
  },
  styledTextSegments: [
    {
      start: 0,
      end: 18,
      characters: "Good morning, Asha",
      fontName: { family: "Inter", style: "SemiBold" },
      fontWeight: 600,
      fontSize: 18,
      lineHeight: 24,
      letterSpacing: 0,
      textCase: "ORIGINAL",
      textDecoration: "NONE",
    },
  ],
  reactions: [
    {
      nodeId: "demo:30",
      nodeName: "Add expense",
      pageId: "demo:0",
      trigger: { type: "ON_CLICK" },
      actions: [{ type: "NODE", destinationId: "demo:40", navigation: "NAVIGATE" }],
    },
  ],
  componentProperties: {},
  variantProperties: {},
  unsupported: [
    "This synthetic demo fixture does not include real image bytes or prototype transitions.",
  ],
  warnings: [],
};

const walletSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" aria-label="Wallet">
  <rect x="3" y="6" width="18" height="13" rx="3" stroke="#253B34" stroke-width="1.6"/>
  <path d="M3 10h18" stroke="#253B34" stroke-width="1.6"/>
  <circle cx="17" cy="15" r="1.3" fill="#42806C"/>
</svg>
`;

const heartSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" aria-label="Heart">
  <path d="M12 20s-7-4.4-7-9.3A4.2 4.2 0 0 1 12 7a4.2 4.2 0 0 1 7 3.7C19 15.6 12 20 12 20Z" stroke="#A44742" stroke-width="1.6" stroke-linejoin="round"/>
</svg>
`;

await writeFile(path.join(out, "assets/wallet.svg"), walletSvg);
await writeFile(path.join(out, "assets/heart.svg"), heartSvg);
await writeFile(path.join(out, "design.json"), `${JSON.stringify(design, null, 2)}\n`);
await writeFile(path.join(out, "supplement.json"), `${JSON.stringify(supplement, null, 2)}\n`);

const summary = {
  id: "demo:1",
  name: "Home",
  type: "FRAME",
  pageId: "demo:0",
  pageName: "01 Light",
  width: 390,
  height: 844,
  x: 0,
  y: 0,
  layoutMode: "VERTICAL",
  itemSpacing: 0,
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
  fills: solid(cream),
  childrenCount: design.document.children.length,
  cornerRadius: 0,
  clipsContent: true,
};

const metadata = {
  schemaVersion: 1,
  generator: "figbridge",
  version: "0.0.1",
  nodeId: "demo:1",
  name: "Home",
  pageId: "demo:0",
  pageName: "01 Light",
  theme: "light",
  device: "phone",
  category: "demo",
  source: "synthetic fixture (not a live Figma export)",
  exportedAt: "2026-12-07T00:00:00.000Z",
  specFormat: 1,
  fingerprint: createHash("sha256").update(JSON.stringify(design)).digest("hex"),
  files: [
    { path: "design.json", kind: "design", mime: "application/json" },
    { path: "preview.png", kind: "png", mime: "image/png" },
    { path: "spec.md", kind: "spec", mime: "text/markdown" },
    { path: "supplement.json", kind: "supplement", mime: "application/json" },
    { path: "assets/heart.svg", kind: "asset", mime: "image/svg+xml" },
    { path: "assets/wallet.svg", kind: "asset", mime: "image/svg+xml" },
  ],
};

const spec = generateScreenSpec({
  design,
  supplement,
  summary,
  metadata: {
    nodeId: "demo:1",
    pageId: "demo:0",
    pageName: "01 Light",
    category: "demo",
    device: "phone",
    theme: "light",
    fingerprint: metadata.fingerprint,
    source: metadata.source,
  },
  assets: [
    { name: "heart.svg", path: "assets/heart.svg", kind: "vector" },
    { name: "wallet.svg", path: "assets/wallet.svg", kind: "vector" },
  ],
});

await writeFile(path.join(out, "spec.md"), spec);
await writeFile(path.join(out, "metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
console.log(`Generated synthetic demo export in ${path.relative(root, out)}`);

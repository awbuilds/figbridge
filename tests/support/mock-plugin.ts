import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  computeLocalDocumentId,
  type ArtifactDeclaration,
  type ArtifactKind,
  type FigmaDocumentInfo,
  type Job,
  type NodeSummary,
  type PageRef,
  type PluginDocumentDescriptor,
  type ScreenInfo,
} from "@figbridge/shared";

export interface MockPluginOptions {
  baseUrl: string;
  code: string;
  cliToken: string;
  design: Record<string, unknown>;
  supplement: Record<string, unknown>;
  png: Uint8Array;
  svg: string;
}

export interface MockPluginHandle {
  sessionId: string;
  document: PluginDocumentDescriptor;
  stop: () => void;
  waitForJobs: (count: number) => Promise<void>;
}

const PAGE: PageRef = { id: "demo:0", name: "01 Light", index: 0, isCurrent: true };

export async function startMockPlugin(options: MockPluginOptions): Promise<MockPluginHandle> {
  const document: PluginDocumentDescriptor = {
    localId: computeLocalDocumentId("Demo", [PAGE.id]),
    name: "Demo",
    pageCount: 1,
    pages: [PAGE],
    currentPageId: PAGE.id,
    currentPageName: PAGE.name,
  };

  const pairResponse = await fetch(`${options.baseUrl}/v1/plugin/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: options.code,
      protocolVersion: 1,
      pluginVersion: "0.0.1",
      deviceName: "Vitest mock plugin",
      document,
    }),
  });
  if (!pairResponse.ok) {
    throw new Error(`pair failed: ${pairResponse.status} ${await pairResponse.text()}`);
  }
  const paired = (await pairResponse.json()) as {
    session: { sessionId: string; sessionToken: string };
  };

  const sessionToken = paired.session.sessionToken;
  const auth = { Authorization: `Bearer ${sessionToken}` };
  let stopped = false;
  let jobCount = 0;
  const controller = new AbortController();
  let waiters: Array<{ count: number; resolve: () => void }> = [];

  const stop = (): void => {
    stopped = true;
    controller.abort();
    for (const waiter of waiters) waiter.resolve();
    waiters = [];
  };

  const waitForJobs = async (count: number): Promise<void> => {
    if (jobCount >= count) return;
    await new Promise<void>((resolve) => {
      waiters.push({ count, resolve });
    });
  };

  const loop = async (): Promise<void> => {
    while (!stopped) {
      let response: Response;
      try {
        response = await fetch(`${options.baseUrl}/v1/plugin/jobs?waitMs=1000`, {
          headers: auth,
          signal: controller.signal,
        });
      } catch {
        if (stopped) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      if (response.status === 204) continue;
      if (response.status === 401 || response.status === 403) return;
      if (!response.ok) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }
      const job = (await response.json()) as Job;
      try {
        await handleJob(job);
      } catch (error) {
        await postResult(job.id, {
          jobId: job.id,
          status: "error",
          error: {
            code: "INTERNAL",
            message: error instanceof Error ? error.message : "mock plugin failure",
          },
        });
      }
      jobCount += 1;
      for (const waiter of [...waiters]) {
        if (jobCount >= waiter.count) {
          waiter.resolve();
          waiters = waiters.filter((entry) => entry !== waiter);
        }
      }
    }
  };

  const upload = async (
    jobId: string,
    id: string,
    name: string,
    kind: ArtifactKind,
    mime: string,
    bytes: Uint8Array,
  ): Promise<ArtifactDeclaration> => {
    const response = await fetch(`${options.baseUrl}/v1/plugin/jobs/${jobId}/artifacts/${id}`, {
      method: "POST",
      headers: {
        ...auth,
        "Content-Type": "application/octet-stream",
        "X-FigBridge-Artifact-Name": name,
        "X-FigBridge-Artifact-Kind": kind,
        "X-FigBridge-Artifact-Mime": mime,
      },
      body: bytes,
    });
    if (!response.ok) {
      throw new Error(`artifact upload failed: ${response.status} ${await response.text()}`);
    }
    return { id, name, kind, mime, size: bytes.byteLength };
  };

  const postResult = async (jobId: string, body: unknown): Promise<void> => {
    const response = await fetch(`${options.baseUrl}/v1/plugin/jobs/${jobId}/result`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`result failed: ${response.status} ${await response.text()}`);
    }
  };

  const handleJob = async (job: Job): Promise<void> => {
    switch (job.type) {
      case "document.info": {
        const info: FigmaDocumentInfo = {
          ...document,
          editorType: "figma",
          selection: [nodeSummary(options.design, "demo:30")],
          pluginVersion: "0.0.1",
        };
        await postResult(job.id, { jobId: job.id, status: "ok", payload: info });
        return;
      }
      case "pages.list":
        await postResult(job.id, { jobId: job.id, status: "ok", payload: [PAGE] });
        return;
      case "page.screens": {
        const screens: ScreenInfo[] = [
          {
            id: "demo:1",
            name: "Home",
            type: "FRAME",
            pageId: PAGE.id,
            pageName: PAGE.name,
            width: 390,
            height: 844,
            x: 0,
            y: 0,
            path: ["Home"],
            childCount: 6,
            descendantCount: 31,
          },
        ];
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            page: PAGE,
            screens,
            sections: [],
            components: [],
            prototype: { flows: [], reactions: [] },
          },
        });
        return;
      }
      case "selection.get":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            pageId: PAGE.id,
            pageName: PAGE.name,
            nodes: [nodeSummary(options.design, "demo:30")],
          },
        });
        return;
      case "node.get":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: { node: nodeSummary(options.design, job.nodeId) },
        });
        return;
      case "node.children":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            nodes: childSummaries(options.design, job.nodeId),
            depth: job.depth ?? 1,
          },
        });
        return;
      case "node.design": {
        const designBytes = Buffer.from(JSON.stringify(options.design));
        const supplementBytes = Buffer.from(JSON.stringify(options.supplement));
        const artifacts = [
          await upload(job.id, "design", "design.json", "design", "application/json", designBytes),
          await upload(
            job.id,
            "supplement",
            "supplement.json",
            "supplement",
            "application/json",
            supplementBytes,
          ),
        ];
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            summary: nodeSummary(options.design, job.nodeId),
            unsupported: [],
          },
          artifacts,
        });
        return;
      }
      case "node.export": {
        if (job.format === "png") {
          const artifact = await upload(
            job.id,
            "export",
            "preview.png",
            "png",
            "image/png",
            options.png,
          );
          await postResult(job.id, {
            jobId: job.id,
            status: "ok",
            payload: { format: "png", scale: job.scale ?? 2, width: 390, height: 844 },
            artifacts: [artifact],
          });
          return;
        }
        if (job.format === "svg") {
          const artifact = await upload(
            job.id,
            "export",
            "screen.svg",
            "svg",
            "image/svg+xml",
            Buffer.from(options.svg),
          );
          await postResult(job.id, {
            jobId: job.id,
            status: "ok",
            payload: { format: "svg" },
            artifacts: [artifact],
          });
          return;
        }
        await postResult(job.id, {
          jobId: job.id,
          status: "error",
          error: {
            code: "UNSUPPORTED_FORMAT",
            message: `The mock plugin does not implement ${job.format}.`,
          },
        });
        return;
      }
      case "node.assets": {
        if (job.strategy === "icons" || job.strategy === "all") {
          const artifact = await upload(
            job.id,
            "asset-heart",
            "heart.svg",
            "asset",
            "image/svg+xml",
            Buffer.from(options.svg),
          );
          await postResult(job.id, {
            jobId: job.id,
            status: "ok",
            payload: { assets: [artifact], skipped: [] },
            artifacts: [artifact],
          });
          return;
        }
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: { assets: [], skipped: [] },
        });
        return;
      }
      case "variables.list":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            collections: [
              {
                id: "var/collection/brand",
                name: "brand",
                modes: [{ modeId: "var/mode/light", name: "Light" }],
                defaultModeId: "var/mode/light",
              },
            ],
            variables: [
              {
                id: "var/color/sage",
                name: "color/sage",
                collectionId: "var/collection/brand",
                resolvedType: "COLOR",
                valuesByMode: {
                  "var/mode/light": { r: 0.259, g: 0.502, b: 0.424, a: 1 },
                },
              },
            ],
          },
        });
        return;
      case "styles.list":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: {
            styles: [
              {
                id: "style/surface-cream",
                name: "surface/cream",
                styleType: "PAINT",
                paints: [
                  {
                    type: "SOLID",
                    color: { r: 0.98, g: 0.968, b: 0.949 },
                  },
                ],
              },
            ],
          },
        });
        return;
      case "components.list":
        await postResult(job.id, { jobId: job.id, status: "ok", payload: { components: [] } });
        return;
      case "prototype.list":
        await postResult(job.id, {
          jobId: job.id,
          status: "ok",
          payload: { prototype: { flows: [], reactions: [] } },
        });
        return;
      default:
        await postResult(job.id, {
          jobId: job.id,
          status: "error",
          error: { code: "UNSUPPORTED_FORMAT", message: `Unknown job type: ${job.type}` },
        });
    }
  };

  void loop();

  return {
    sessionId: paired.session.sessionId,
    document,
    stop,
    waitForJobs,
  };
}

function designRoot(design: Record<string, unknown>): Record<string, unknown> {
  const document = design.document;
  return document !== null && typeof document === "object"
    ? (document as Record<string, unknown>)
    : design;
}

function findNode(root: Record<string, unknown>, id: string): Record<string, unknown> | null {
  if (root.id === id) return root;
  const children = Array.isArray(root.children) ? root.children : [];
  for (const child of children) {
    if (child === null || typeof child !== "object") continue;
    const found = findNode(child as Record<string, unknown>, id);
    if (found !== null) return found;
  }
  return null;
}

function nodeSummary(design: Record<string, unknown>, id: string): NodeSummary {
  const root = designRoot(design);
  const node = findNode(root, id) ?? root;
  const box = (node.absoluteBoundingBox ?? {}) as Record<string, unknown>;
  return {
    id: String(node.id ?? id),
    name: String(node.name ?? "Node"),
    type: String(node.type ?? "FRAME"),
    pageId: PAGE.id,
    pageName: PAGE.name,
    width: Number(box.width ?? 0),
    height: Number(box.height ?? 0),
    x: Number(box.x ?? 0),
    y: Number(box.y ?? 0),
    childrenCount: Array.isArray(node.children) ? node.children.length : 0,
    ...(typeof node.characters === "string" ? { characters: node.characters } : {}),
    ...(typeof node.layoutMode === "string" ? { layoutMode: node.layoutMode } : {}),
    ...(typeof node.cornerRadius === "number" ? { cornerRadius: node.cornerRadius } : {}),
  };
}

function childSummaries(design: Record<string, unknown>, id: string): NodeSummary[] {
  const root = designRoot(design);
  const node = findNode(root, id) ?? root;
  const children = Array.isArray(node.children) ? node.children : [];
  return children
    .filter(
      (child): child is Record<string, unknown> => child !== null && typeof child === "object",
    )
    .map((child) => nodeSummary(design, String(child.id ?? "")));
}

export async function loadDemoAssets(root: string): Promise<{
  design: Record<string, unknown>;
  supplement: Record<string, unknown>;
  png: Uint8Array;
  svg: string;
}> {
  const base = path.join(root, "examples/demo/home");
  const [designText, supplementText, png, svg] = await Promise.all([
    readFile(path.join(base, "design.json"), "utf8"),
    readFile(path.join(base, "supplement.json"), "utf8"),
    readFile(path.join(base, "preview.png")),
    readFile(path.join(base, "assets/heart.svg"), "utf8"),
  ]);
  return {
    design: JSON.parse(designText) as Record<string, unknown>,
    supplement: JSON.parse(supplementText) as Record<string, unknown>,
    png,
    svg,
  };
}

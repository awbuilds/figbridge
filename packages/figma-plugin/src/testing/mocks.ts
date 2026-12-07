/**
 * Test helpers. Mock nodes are plain objects cast to Figma types; tests never
 * claim that they reproduce live Figma behaviour.
 */

export function fake<T>(value: unknown): T {
  return value as unknown as T;
}

export interface MockPageOptions {
  id?: string;
  name?: string;
  children?: SceneNode[];
  flowStartingPoints?: Array<{ nodeId: string; name: string }>;
  selection?: SceneNode[];
  findAll?: (callback: (node: SceneNode) => boolean) => SceneNode[];
  findAllWithCriteria?: (criteria: unknown) => Array<SceneNode>;
}

/** A page whose `children` getter throws until `loadAsync()` has been called. */
export function makePage(options: MockPageOptions = {}): PageNode {
  const children = options.children ?? [];
  const selection = options.selection ?? [];
  const criteria: SceneNode[] = [...children];
  let loaded = false;

  const page = {
    id: options.id ?? "0:1",
    name: options.name ?? "Page 1",
    type: "PAGE",
    get children() {
      if (!loaded) throw new Error("page.children was read before loadAsync()");
      return children;
    },
    get selection() {
      return selection;
    },
    async loadAsync() {
      loaded = true;
    },
    flowStartingPoints: options.flowStartingPoints ?? [],
    findAll(callback: (node: SceneNode) => boolean) {
      if (!loaded) throw new Error("page.findAll was called before loadAsync()");
      return options.findAll ? options.findAll(callback) : criteria.filter(callback);
    },
    findAllWithCriteria() {
      if (!loaded) throw new Error("page.findAllWithCriteria was called before loadAsync()");
      return options.findAllWithCriteria
        ? (options.findAllWithCriteria({}) as SceneNode[])
        : criteria;
    },
  };

  return fake<PageNode>(page);
}

export function makeSceneNode(props: Record<string, unknown>): SceneNode {
  const base: Record<string, unknown> = {
    id: "1:2",
    name: "Node",
    type: "FRAME",
    visible: true,
    opacity: 1,
    rotation: 0,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    parent: null,
  };
  return fake<SceneNode>(Object.assign(base, props));
}

export function solidPaint(color: { r: number; g: number; b: number }, opacity?: number): Paint {
  return {
    type: "SOLID",
    color,
    ...(opacity === undefined ? {} : { opacity }),
  } as Paint;
}

export function imagePaint(imageHash: string): Paint {
  return { type: "IMAGE", imageHash, scaleMode: "FILL" } as Paint;
}

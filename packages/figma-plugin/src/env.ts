/**
 * The plugin reads the document through this narrow environment interface.
 * Production code uses `figmaEnv`; tests inject a fake without a real Figma
 * sandbox. All access is read-only.
 */

export interface VariablesEnv {
  getLocalVariablesAsync(type?: VariableResolvedDataType): Promise<Variable[]>;
  getLocalVariableCollectionsAsync(): Promise<VariableCollection[]>;
  getVariableByIdAsync(id: string): Promise<Variable | null>;
  getVariableCollectionByIdAsync(id: string): Promise<VariableCollection | null>;
}

export interface PluginEnv {
  readonly root: DocumentNode;
  readonly currentPage: PageNode;
  readonly editorType: string;
  /** Only defined for private plugins; ordinary development plugins never receive it. */
  readonly fileKey: string | undefined;
  getNodeByIdAsync(id: string): Promise<BaseNode | null>;
  loadAllPagesAsync(): Promise<void>;
  getImageByHash(hash: string): Image | null;
  getStyleByIdAsync(id: string): Promise<BaseStyle | null>;
  getLocalPaintStylesAsync(): Promise<PaintStyle[]>;
  getLocalTextStylesAsync(): Promise<TextStyle[]>;
  getLocalEffectStylesAsync(): Promise<EffectStyle[]>;
  getLocalGridStylesAsync(): Promise<GridStyle[]>;
  readonly variables: VariablesEnv;
  setSkipInvisibleInstanceChildren(value: boolean): void;
}

function readFileKey(): string | undefined {
  const candidate: unknown = figma.fileKey;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

export const figmaEnv: PluginEnv = {
  get root(): DocumentNode {
    return figma.root;
  },
  get currentPage(): PageNode {
    return figma.currentPage;
  },
  get editorType(): string {
    return figma.editorType;
  },
  get fileKey(): string | undefined {
    return readFileKey();
  },
  getNodeByIdAsync(id: string): Promise<BaseNode | null> {
    return figma.getNodeByIdAsync(id);
  },
  loadAllPagesAsync(): Promise<void> {
    return figma.loadAllPagesAsync();
  },
  getImageByHash(hash: string): Image | null {
    return figma.getImageByHash(hash);
  },
  getStyleByIdAsync(id: string): Promise<BaseStyle | null> {
    return figma.getStyleByIdAsync(id);
  },
  getLocalPaintStylesAsync(): Promise<PaintStyle[]> {
    return figma.getLocalPaintStylesAsync();
  },
  getLocalTextStylesAsync(): Promise<TextStyle[]> {
    return figma.getLocalTextStylesAsync();
  },
  getLocalEffectStylesAsync(): Promise<EffectStyle[]> {
    return figma.getLocalEffectStylesAsync();
  },
  getLocalGridStylesAsync(): Promise<GridStyle[]> {
    return figma.getLocalGridStylesAsync();
  },
  variables: {
    getLocalVariablesAsync(type?: VariableResolvedDataType): Promise<Variable[]> {
      return type === undefined
        ? figma.variables.getLocalVariablesAsync()
        : figma.variables.getLocalVariablesAsync(type);
    },
    getLocalVariableCollectionsAsync(): Promise<VariableCollection[]> {
      return figma.variables.getLocalVariableCollectionsAsync();
    },
    getVariableByIdAsync(id: string): Promise<Variable | null> {
      return figma.variables.getVariableByIdAsync(id);
    },
    getVariableCollectionByIdAsync(id: string): Promise<VariableCollection | null> {
      return figma.variables.getVariableCollectionByIdAsync(id);
    },
  },
  setSkipInvisibleInstanceChildren(value: boolean): void {
    figma.skipInvisibleInstanceChildren = value;
  },
};

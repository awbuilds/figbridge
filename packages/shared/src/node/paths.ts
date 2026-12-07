import os from "node:os";
import path from "node:path";
import {
  CLI_TOKEN_FILE,
  DEFAULT_FIGBRIDGE_HOME_DIR,
  FIGBRIDGE_HOME_ENV,
  LOG_FILE,
} from "../constants.js";
import { safeJoin } from "./sanitize.js";

export function resolveFigbridgeHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[FIGBRIDGE_HOME_ENV]?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), DEFAULT_FIGBRIDGE_HOME_DIR);
}

export interface FigbridgePaths {
  home: string;
  state: string;
  cache: string;
  logs: string;
  run: string;
  cliToken: string;
  runtime: string;
  devices: string;
  sessions: string;
  pairing: string;
  logFile: string;
  pidFile: string;
}

export function getFigbridgePaths(home: string = resolveFigbridgeHome()): FigbridgePaths {
  const state = path.join(home, "state");
  const cache = path.join(home, "cache");
  const logs = path.join(home, "logs");
  const run = path.join(home, "run");
  return {
    home,
    state,
    cache,
    logs,
    run,
    cliToken: path.join(state, CLI_TOKEN_FILE),
    runtime: path.join(state, "runtime.json"),
    devices: path.join(state, "devices.json"),
    sessions: path.join(state, "sessions.json"),
    pairing: path.join(state, "pairing.json"),
    logFile: path.join(logs, LOG_FILE),
    pidFile: path.join(run, "bridge.pid"),
  };
}

export interface DocumentCachePaths {
  root: string;
  index: string;
  artifacts: string;
  exports: string;
  snapshots: string;
}

export function getDocumentCachePaths(home: string, documentId: string): DocumentCachePaths {
  const root = safeJoin(path.join(home, "cache"), documentId);
  return {
    root,
    index: path.join(root, "index.json"),
    artifacts: path.join(root, "artifacts"),
    exports: path.join(root, "exports"),
    snapshots: path.join(root, "snapshots"),
  };
}

export function getDocumentArtifactPath(home: string, documentId: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid artifact digest.");
  }
  return safeJoin(getDocumentCachePaths(home, documentId).artifacts, sha256);
}

export function getDocumentExportPath(home: string, documentId: string, exportId: string): string {
  return safeJoin(getDocumentCachePaths(home, documentId).exports, `${exportId}.json`);
}

export function getDocumentSnapshotPath(home: string, documentId: string, name: string): string {
  return safeJoin(getDocumentCachePaths(home, documentId).snapshots, name);
}

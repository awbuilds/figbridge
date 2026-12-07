import type { ArtifactDeclaration, ArtifactKind, Job } from "@figbridge/shared";
import { BridgeError } from "@figbridge/shared";
import type { PluginEnv } from "../env";
import type { BridgeApi } from "../http/client";
import { CancelledError } from "../http/fetch";

export interface JobContext {
  job: Job;
  env: PluginEnv;
  api: BridgeApi;
  sessionToken: string;
  signal?: AbortSignal;
  isCancelled(): boolean;
  maxArtifactBytes: number;
}

export interface JobOutcome {
  payload: unknown;
  artifacts: ArtifactDeclaration[];
}

export interface ArtifactInput {
  id: string;
  name: string;
  kind: ArtifactKind;
  mime: string;
  bytes: Uint8Array;
}

export function assertNotCancelled(context: JobContext): void {
  if (context.isCancelled()) throw new CancelledError("Job cancelled by the user.");
}

/** Uploads artifacts one at a time and records their declarations for the result. */
export class JobArtifacts {
  private readonly declarations: ArtifactDeclaration[] = [];

  constructor(private readonly context: JobContext) {}

  get count(): number {
    return this.declarations.length;
  }

  list(): ArtifactDeclaration[] {
    return [...this.declarations];
  }

  async add(input: ArtifactInput): Promise<ArtifactDeclaration> {
    assertNotCancelled(this.context);
    if (input.bytes.byteLength > this.context.maxArtifactBytes) {
      throw new BridgeError(
        "BODY_TOO_LARGE",
        `Artifact ${input.id} is ${input.bytes.byteLength} bytes, above the server limit.`,
        {
          details: {
            artifactId: input.id,
            size: input.bytes.byteLength,
            limit: this.context.maxArtifactBytes,
          },
        },
      );
    }

    await this.context.api.uploadArtifact(
      this.context.sessionToken,
      this.context.job.id,
      {
        id: input.id,
        name: input.name,
        kind: input.kind,
        mime: input.mime,
        bytes: input.bytes,
      },
      { signal: this.context.signal },
    );

    const declaration: ArtifactDeclaration = {
      id: input.id,
      name: input.name,
      kind: input.kind,
      mime: input.mime,
      size: input.bytes.byteLength,
    };
    this.declarations.push(declaration);
    return declaration;
  }
}

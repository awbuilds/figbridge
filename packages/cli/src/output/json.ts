import type { BridgeErrorPayload, CliFailure, CliMeta, CliSuccess } from "@figbridge/shared";

export function successEnvelope<T>(data: T, meta: CliMeta | undefined): CliSuccess<T> {
  return { ok: true, data, ...(meta === undefined ? {} : { meta }) };
}

export function failureEnvelope(error: BridgeErrorPayload, meta: CliMeta | undefined): CliFailure {
  return { ok: false, error, ...(meta === undefined ? {} : { meta }) };
}

export function serializeEnvelope(envelope: CliSuccess<unknown> | CliFailure): string {
  return `${JSON.stringify(envelope)}\n`;
}

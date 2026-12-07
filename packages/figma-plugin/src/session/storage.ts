/**
 * Device token storage. Only `{ serverUrl, deviceToken }` (plus bookkeeping) is
 * persisted, under a versioned key. The session token is never stored.
 */

import { DEVICE_STORAGE_KEY } from "../constants";
import { StoredDeviceSchema, type StoredDevice } from "../protocol/schemas";
import { logError } from "../log";

export interface StorageLike {
  getAsync(key: string): Promise<unknown>;
  setAsync(key: string, value: unknown): Promise<void>;
  deleteAsync(key: string): Promise<void>;
}

export class DeviceStore {
  constructor(private readonly storage: StorageLike) {}

  async read(): Promise<StoredDevice | undefined> {
    try {
      const raw = await this.storage.getAsync(DEVICE_STORAGE_KEY);
      if (raw === undefined || raw === null) return undefined;
      const parsed = StoredDeviceSchema.safeParse(raw);
      if (!parsed.success) {
        logError("device storage", "Stored device data is invalid; clearing it.");
        await this.clear();
        return undefined;
      }
      return parsed.data;
    } catch (error) {
      logError("device storage", error);
      return undefined;
    }
  }

  async write(device: StoredDevice): Promise<void> {
    try {
      await this.storage.setAsync(DEVICE_STORAGE_KEY, device);
    } catch (error) {
      logError("device storage", error);
    }
  }

  async clear(): Promise<void> {
    try {
      await this.storage.deleteAsync(DEVICE_STORAGE_KEY);
    } catch (error) {
      logError("device storage", error);
    }
  }
}

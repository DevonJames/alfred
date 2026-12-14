/**
 * Filesystem-backed paired device store for desktop PIN pairing.
 */
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { desktopDataFile } from "./data-root.js";
import { v4 as uuidv4 } from "uuid";
import {
  expiresInSeconds,
  generateDeviceToken,
  generatePin,
  getPairingExpiresAt,
} from "./device-auth.js";

export interface DeviceRecord {
  id: string;
  name: string;
  token: string;
  pairingPin: string | null;
  pairingExpiresAt: string | null;
  isPaired: boolean;
  deviceType: string | null;
  appVersion: string | null;
  createdAt: string;
  lastSeenAt: string;
}

interface DeviceFile {
  devices: DeviceRecord[];
}

function devicesPath(): string {
  const override = process.env.ALFRED_DESKTOP_DEVICES_PATH;
  if (override) return resolve(override);
  return desktopDataFile("devices.json");
}

function backupPath(): string {
  return `${devicesPath()}.bak`;
}

/** Skip rewriting lastSeenAt more often than this — every API call used to truncate the file. */
const TOUCH_INTERVAL_MS = 60_000;

let cachedPath: string | null = null;
let cache: DeviceFile | null = null;
let writeChain: Promise<void> = Promise.resolve();
const lastTouchAt = new Map<string, number>();

function remember(file: DeviceFile): DeviceFile {
  cache = file;
  cachedPath = devicesPath();
  return file;
}

function parseDeviceFile(raw: string): DeviceFile | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<DeviceFile>;
    return { devices: Array.isArray(parsed.devices) ? parsed.devices : [] };
  } catch {
    return null;
  }
}

async function readDeviceFile(path: string): Promise<DeviceFile | null> {
  try {
    return parseDeviceFile(await readFile(path, "utf8"));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw err;
  }
}

async function loadFile(): Promise<DeviceFile> {
  if (cache && cachedPath !== devicesPath()) {
    cache = null;
    cachedPath = null;
  }
  const fromDisk = await readDeviceFile(devicesPath());
  if (fromDisk) return remember(fromDisk);

  const fromBackup = await readDeviceFile(backupPath());
  if (fromBackup) {
    console.warn("[device-store] devices.json was empty or invalid — restored from backup");
    await saveFile(fromBackup);
    return fromBackup;
  }
  if (cache && cachedPath === devicesPath()) {
    console.warn("[device-store] devices.json was empty or invalid — using last in-memory copy");
    return cache;
  }
  return { devices: [] };
}

async function saveFile(file: DeviceFile): Promise<void> {
  remember(file);
  const path = devicesPath();
  const tmp = `${path}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await rename(tmp, path);
  await copyFile(path, backupPath()).catch(() => undefined);
}

function withStore<T>(fn: (file: DeviceFile) => Promise<T> | T): Promise<T> {
  const run = writeChain.then(async () => {
    const file = await loadFile();
    return fn({ devices: [...file.devices] });
  });
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function listDevices(): Promise<DeviceRecord[]> {
  const file = await loadFile();
  return file.devices;
}

export async function findDeviceById(id: string): Promise<DeviceRecord | null> {
  const file = await loadFile();
  return file.devices.find((d) => d.id === id) ?? null;
}

export async function findDeviceByToken(token: string): Promise<DeviceRecord | null> {
  const file = await loadFile();
  return file.devices.find((d) => d.token === token) ?? null;
}

export async function createPendingDevice(input: {
  name: string;
  deviceType?: string;
  appVersion?: string;
}): Promise<{ device: DeviceRecord; expiresInSeconds: number }> {
  const now = new Date().toISOString();
  const device: DeviceRecord = {
    id: uuidv4(),
    name: input.name,
    token: generateDeviceToken(),
    pairingPin: generatePin(),
    pairingExpiresAt: getPairingExpiresAt(),
    isPaired: false,
    deviceType: input.deviceType ?? null,
    appVersion: input.appVersion ?? null,
    createdAt: now,
    lastSeenAt: now,
  };

  return withStore(async (file) => {
    file.devices.push(device);
    await saveFile(file);
    return { device, expiresInSeconds: expiresInSeconds() };
  });
}

export async function confirmDevicePair(
  deviceId: string,
  pin: string,
): Promise<
  | { ok: true; device: DeviceRecord }
  | { ok: false; error: "not_found" | "invalid_pin" | "expired" }
> {
  return withStore(async (file) => {
    const idx = file.devices.findIndex((d) => d.id === deviceId);
    if (idx < 0) return { ok: false as const, error: "not_found" as const };
    const device = file.devices[idx]!;

    if (device.isPaired) {
      return { ok: true as const, device };
    }

    if (!device.pairingPin || device.pairingPin !== pin) {
      return { ok: false as const, error: "invalid_pin" as const };
    }
    if (!device.pairingExpiresAt || new Date(device.pairingExpiresAt) < new Date()) {
      return { ok: false as const, error: "expired" as const };
    }

    const now = new Date().toISOString();
    const next: DeviceRecord = {
      ...device,
      isPaired: true,
      pairingPin: null,
      pairingExpiresAt: null,
      lastSeenAt: now,
    };
    file.devices[idx] = next;
    await saveFile(file);
    return { ok: true as const, device: next };
  });
}

export async function touchDevice(deviceId: string): Promise<void> {
  const now = Date.now();
  const prev = lastTouchAt.get(deviceId) ?? 0;
  if (now - prev < TOUCH_INTERVAL_MS) return;
  lastTouchAt.set(deviceId, now);
  await withStore(async (file) => {
    const idx = file.devices.findIndex((d) => d.id === deviceId);
    if (idx < 0) return;
    file.devices[idx] = {
      ...file.devices[idx]!,
      lastSeenAt: new Date().toISOString(),
    };
    await saveFile(file);
  });
}

export async function deleteDevice(deviceId: string): Promise<boolean> {
  return withStore(async (file) => {
    const before = file.devices.length;
    file.devices = file.devices.filter((d) => d.id !== deviceId);
    if (file.devices.length === before) return false;
    await saveFile(file);
    return true;
  });
}

/** Test helper: overwrite store path contents. */
export async function replaceAllDevices(devices: DeviceRecord[]): Promise<void> {
  await saveFile({ devices });
}

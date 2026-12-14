/**
 * Optional USB status panel used by the original workstation (HID 0416:5302).
 * Linux hidraw only. Missing hardware is a normal state, not an error page.
 */
import { accessSync, closeSync, constants, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";

const VENDOR = (process.env.INTELLIGENCE_DISPLAY_VENDOR_ID || "0416").toLowerCase().replace(/^0x/, "");
const PRODUCT = (process.env.INTELLIGENCE_DISPLAY_PRODUCT_ID || "5302").toLowerCase().replace(/^0x/, "");
const PACKET = Number(process.env.INTELLIGENCE_DISPLAY_PACKET_SIZE || 512);

function hex(value: string): string {
  const parsed = Number.parseInt(value, 16);
  if (!Number.isFinite(parsed)) return "";
  return parsed.toString(16).padStart(4, "0");
}

export function findDisplay(): string | null {
  if (process.platform !== "linux") return null;
  const vendor = hex(VENDOR);
  const product = hex(PRODUCT);
  try {
    for (const entry of readdirSync("/sys/class/hidraw")) {
      if (!entry.startsWith("hidraw")) continue;
      const uevent = readFileSync(join("/sys/class/hidraw", entry, "device", "uevent"), "utf8");
      const hid = uevent.match(/HID_ID=\w+:([0-9a-fA-F]+):([0-9a-fA-F]+)/);
      if (!hid) continue;
      if (hex(hid[1] || "") === vendor && hex(hid[2] || "") === product) return `/dev/${entry}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function displayStatus(): {
  connected: boolean;
  vendorId: string;
  productId: string;
  hidrawPath?: string;
  writable?: boolean;
  message?: string;
} {
  const hidrawPath = findDisplay();
  if (!hidrawPath) {
    return {
      connected: false,
      vendorId: VENDOR,
      productId: PRODUCT,
      message: process.platform === "linux" ? "Display is not connected" : "Status display is Linux-only",
    };
  }
  try {
    accessSync(hidrawPath, constants.R_OK | constants.W_OK);
    return { connected: true, vendorId: VENDOR, productId: PRODUCT, hidrawPath, writable: true };
  } catch (err) {
    return {
      connected: true,
      vendorId: VENDOR,
      productId: PRODUCT,
      hidrawPath,
      writable: false,
      message: err instanceof Error ? err.message : "Display is not writable",
    };
  }
}

export function writeDisplay(text: string): { ok: boolean; message?: string } {
  const status = displayStatus();
  if (!status.hidrawPath || !status.writable) return { ok: false, message: status.message || "Display is not writable" };
  const packet = Buffer.alloc(PACKET + 1, 0);
  Buffer.from(text, "utf8").copy(packet, 1, 0, PACKET);
  const fd = openSync(status.hidrawPath, "r+");
  try {
    writeSync(fd, packet);
  } finally {
    closeSync(fd);
  }
  return { ok: true };
}

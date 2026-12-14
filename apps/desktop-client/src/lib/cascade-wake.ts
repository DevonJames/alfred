/**
 * Ask the cascade voice process to join LiveKit. It stays disconnected until
 * this fires, then leaves again after the room is empty.
 */
const WAKE_MS = 400;

export async function wakeCascadeVoice(): Promise<void> {
  const url = process.env.ALFRED_CASCADE_WAKE_URL?.trim() || "http://127.0.0.1:3010/wake";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WAKE_MS);
  try {
    await fetch(url, { method: "POST", signal: controller.signal });
  } catch {
    // Cascade may be stopped because Settings is on GPT Live. The token still works.
  } finally {
    clearTimeout(timer);
  }
}

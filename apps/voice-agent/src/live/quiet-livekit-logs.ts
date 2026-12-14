const QUIET_MSGS = ['"msg":"onInputSpeechStarted"', '"msg":"onInputSpeechStopped"'];

/** True for the LiveKit info lines that fire on every mic open and close. */
export function isQuietLiveKitLog(text: string): boolean {
  return QUIET_MSGS.some((msg) => text.includes(msg));
}

/** Drop those two lines from this process's stdout. Other logs stay. */
export function quietLiveKitSpeechLogs(): void {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    if (isQuietLiveKitLog(text)) {
      const done = typeof encoding === "function" ? encoding : cb;
      done?.();
      return true;
    }
    return write(chunk, encoding as BufferEncoding, cb);
  }) as typeof process.stdout.write;
}

/**
 * Play an NVC Live reply on the phone. The Mac writes it with a text model
 * and, when it can, returns Alfred's voice. The hearing aids are the output.
 */
import { Audio } from "expo-av";
import { File, Paths } from "expo-file-system";
import * as Speech from "expo-speech";
import { requestNvcLiveHelp } from "./desktop-api";

let current: Audio.Sound | null = null;

function decodeBase64(data: string): Uint8Array {
  const binary = globalThis.atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function speakNvcLiveHelp(statement: string): Promise<string> {
  const { text, audioBase64 } = await requestNvcLiveHelp(statement);
  Speech.stop();
  if (current) {
    await current.unloadAsync().catch(() => undefined);
    current = null;
  }
  if (audioBase64) {
    await Audio.setAudioModeAsync({
      playsInSilentModeIOS: true,
      allowsRecordingIOS: true,
      staysActiveInBackground: true,
    });
    const file = new File(Paths.cache, "nvc-live-help.mp3");
    if (file.exists) file.delete();
    file.create();
    file.write(decodeBase64(audioBase64));
    const created = await Audio.Sound.createAsync({ uri: file.uri }, { shouldPlay: true });
    current = created.sound;
    return text;
  }
  Speech.speak(text, { language: "en-US" });
  return text;
}

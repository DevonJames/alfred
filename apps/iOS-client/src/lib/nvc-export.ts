import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Share } from "react-native";
import type { NvcRubricDisplay } from "./voice/protocol";

export function nvcRubricToMarkdown(display: NvcRubricDisplay): string {
  if (display.markdown?.trim()) return display.markdown.trim();
  const lines = [
    `# NVC Practice Feedback`,
    "",
    `- Date: ${display.when}`,
    `- Mode: ${display.mode}`,
    `- Heat: ${display.heat}`,
    `- Topic: ${display.topic || "(Alfred invented)"}`,
    `- Overall: ${display.overall}/5`,
    "",
    `## Summary`,
    "",
    display.summary,
    "",
    `## Rubric`,
    "",
  ];
  for (const score of display.scores) {
    lines.push(`### ${score.label} — ${score.score}/5`, "", score.note, "");
  }
  return lines.join("\n");
}

export async function shareNvcFeedback(display: NvcRubricDisplay): Promise<void> {
  const markdown = nvcRubricToMarkdown(display);
  const stamp = display.when.slice(0, 10) || "session";
  const filename = `NVC-Practice-${stamp}.md`;
  try {
    const file = new File(Paths.cache, filename);
    file.write(markdown);
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(file.uri, {
        mimeType: "text/markdown",
        UTI: "net.daringfireball.markdown",
        dialogTitle: "Download NVC feedback",
      });
      return;
    }
  } catch {
    /* fall through to Share */
  }
  await Share.share({ title: filename, message: markdown });
}

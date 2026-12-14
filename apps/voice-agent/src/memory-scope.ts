/** Latest Talk memory scope from the bottom-bar control. */
let current: { projectId?: string; mode?: "global" | "none" } = { mode: "global" };

export function setVoiceMemoryScope(scope: {
  projectId?: string;
  mode?: "global" | "none";
}): void {
  current = scope.projectId ? { projectId: scope.projectId } : { mode: scope.mode === "none" ? "none" : "global" };
}

export function getVoiceMemoryScope(): { projectId?: string; mode?: "global" | "none" } {
  return current;
}

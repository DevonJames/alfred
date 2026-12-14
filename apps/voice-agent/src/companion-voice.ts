/** FitnessAlly and Helmsman. Alfred's own phone, web, and robot clients are not in this set. */
export function isCompanionVoiceIdentity(identity: string): boolean {
  return identity.startsWith("alfred-fitness") || identity.startsWith("alfred-finance");
}

/** Alfred iOS, the desktop web Talk client, and AlfredBot. */
export function isAlfredOwnVoiceIdentity(identity: string): boolean {
  return (
    identity.startsWith("alfred-ios") ||
    identity.startsWith("alfred-client") ||
    identity.startsWith("alfred-robot")
  );
}

/**
 * Briefing and headlines stay available when Alfred's own client is in the room.
 * A room with only FitnessAlly or Helmsman does not get them.
 */
export function briefingAllowedForIdentities(identities: readonly string[]): boolean {
  const companion = identities.some(isCompanionVoiceIdentity);
  if (!companion) return true;
  return identities.some(isAlfredOwnVoiceIdentity);
}

export const COMPANION_VOICE_RULE =
  "This call is from FitnessAlly or Helmsman, not Alfred's own Talk app. Never offer, play, or mention the daily briefing. Never read or summarize news headlines. Yes, sure, and go ahead answer the question you just asked. They are not accepting a briefing or a news rundown.";

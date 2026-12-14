/** Leave the cascade room this long after the last caller is gone. */
export const CASCADE_IDLE_MS = 45_000;

/** Anyone in the room besides the cascade agent is a caller worth staying for. */
export function cascadeRoomHasCaller(identities: string[], agentIdentity: string): boolean {
  return identities.some((id) => id.length > 0 && id !== agentIdentity);
}

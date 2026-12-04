/**
 * What the owner's sensors say of the person, for a host that times what it tells them (the heartbeat): whether
 * they are here, whether another program uses the microphone (a call), and whether they said they are busy (Do Not
 * Disturb, a Focus, a meeting). Present, away, or unknown, when no live source reports presence: unknown is never
 * away, so a host with no sensors behaves as it would with no port.
 */
export type PresenceState = "present" | "away" | "unknown";

export interface PresenceReading {
  readonly presence: PresenceState;
  /** Another program uses the microphone; absent when nothing says. */
  readonly micInUse?: boolean;
  /** Do Not Disturb, a Focus or a meeting is on; absent when nothing says. */
  readonly busy?: boolean;
}

export interface PresencePort {
  /** The reading for `workspaceId`'s person; undefined when the owner knows nothing of them. */
  reading(workspaceId: string): PresenceReading | undefined;
}

/** Whether what is not urgent should wait for the person: they are away, on a call, or busy. Unknown never waits. */
export function presenceHolds(reading: PresenceReading | undefined): boolean {
  return reading !== undefined && (reading.presence === "away" || reading.micInUse === true || reading.busy === true);
}

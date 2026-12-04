/**
 * The motion every body blends with, the same in the simulated controller,
 * the on-screen face and (as the specification asks) a controller's firmware:
 * a critically damped spring per channel, in closed form, so it is stable at
 * any frame time and never overshoots; and a minimum-jerk curve for a goal
 * that must arrive at a set time. No dependency: a few lines any language
 * can copy.
 */
export interface SpringState {
  /** Where the channel is: degrees for a joint, any unit for a face. */
  readonly position: number;
  /** How fast it moves, in units a second. */
  readonly velocity: number;
}

export interface SpringLimits {
  /**
   * How quickly it settles: the half-life of the gap's decay. From rest the spring first gathers speed, so in its
   * first half-life it closes about 40% of the gap, not half; after that, about half each half-life.
   */
  readonly halfLifeMs: number;
  /** The fastest it may move, in units a second; absent, unbounded. */
  readonly maxSpeed?: number;
  /** The range it is held in; absent, unbounded. */
  readonly min?: number;
  readonly max?: number;
}

const LN2_4 = 4 * Math.LN2;

/** One step of `dtMs` toward `target`, critically damped, then held within `limits`. */
export function springStep(state: SpringState, target: number, limits: SpringLimits, dtMs: number): SpringState {
  const dt = Math.max(0, dtMs) / 1000;
  // The damping that closes half the gap in `halfLifeMs`, halved, as the closed form takes it.
  const y = LN2_4 / (Math.max(1, limits.halfLifeMs) / 1000) / 2;
  const j0 = state.position - target;
  const j1 = state.velocity + j0 * y;
  const decay = Math.exp(-y * dt);
  let position = decay * (j0 + j1 * dt) + target;
  let velocity = decay * (state.velocity - j1 * y * dt);
  if (limits.maxSpeed !== undefined) {
    // Never further in one step than the speed limit allows, however long the step, and never faster after it.
    const most = limits.maxSpeed * dt;
    const moved = position - state.position;
    if (Math.abs(moved) > most) position = state.position + Math.sign(moved) * most;
    if (Math.abs(velocity) > limits.maxSpeed) velocity = Math.sign(velocity) * limits.maxSpeed;
  }
  if (limits.min !== undefined && position < limits.min) {
    position = limits.min;
    velocity = Math.max(0, velocity);
  }
  if (limits.max !== undefined && position > limits.max) {
    position = limits.max;
    velocity = Math.min(0, velocity);
  }
  return { position, velocity };
}

/** Where a minimum-jerk move from `from` to `to` is at `progress` (0 at the start, 1 at the end; clamped). */
export function minimumJerk(from: number, to: number, progress: number): number {
  const t = Math.min(1, Math.max(0, progress));
  return from + (to - from) * t * t * t * (10 - 15 * t + 6 * t * t);
}

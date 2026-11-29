export interface DwellConfig {
  /** Time the gaze must stay inside a target to activate it. */
  readonly dwellMs: number;
  /** How long a brief flicker off-target is tolerated without losing progress. */
  readonly graceMs: number;
  /** Time to decay from full progress to zero after the grace period. */
  readonly decayMs: number;
  /** Time a new target must persist before it replaces the current target. */
  readonly switchDelayMs: number;
  /** Time after activation during which targets are ignored. */
  readonly cooldownMs: number;
}

export interface DwellUpdate {
  readonly targetId: string | null;
  /** 0..1 */
  readonly progress: number;
  readonly activated: boolean;
  readonly cooldown: boolean;
}

export const DEFAULT_DWELL_CONFIG: DwellConfig = {
  dwellMs: 1100,
  graceMs: 220,
  decayMs: 350,
  switchDelayMs: 120,
  cooldownMs: 1200,
};

export class DwellTracker {
  readonly #config: DwellConfig;
  #targetId: string | null = null;
  #progress = 0;
  #lastInside = 0;
  #candidateId: string | null = null;
  #candidateSince = 0;
  #cooldownUntil = 0;
  #lastNow = 0;

  constructor(config: DwellConfig = DEFAULT_DWELL_CONFIG) {
    this.#config = config;
  }

  get targetId(): string | null {
    return this.#targetId;
  }

  get progress(): number {
    return this.#progress;
  }

  reset(now = 0): void {
    this.#targetId = null;
    this.#progress = 0;
    this.#lastInside = now;
    this.#candidateId = null;
    this.#candidateSince = 0;
    this.#cooldownUntil = 0;
    this.#lastNow = now;
  }

  update(targetId: string | null, now: number): DwellUpdate {
    if (this.#lastNow === 0) {
      this.#lastNow = now;
    }

    const dt = Math.max(0, Math.min(100, now - this.#lastNow));
    this.#lastNow = now;

    if (now < this.#cooldownUntil) {
      return { targetId: null, progress: 0, activated: false, cooldown: true };
    }

    if (this.#targetId !== null && targetId !== this.#targetId) {
      if (targetId !== null) {
        if (this.#candidateId !== targetId) {
          this.#candidateId = targetId;
          this.#candidateSince = now;
        }

        if (now - this.#candidateSince >= this.#config.switchDelayMs) {
          this.#targetId = targetId;
          this.#progress = 0;
          this.#lastInside = now;
          this.#candidateId = null;
        }
      } else {
        this.#candidateId = null;
      }
    } else if (this.#targetId === null && targetId !== null) {
      this.#targetId = targetId;
      this.#progress = 0;
      this.#lastInside = now;
      this.#candidateId = null;
    }

    if (this.#targetId !== null && targetId === this.#targetId) {
      this.#candidateId = null;
      this.#progress = Math.min(1, this.#progress + dt / this.#config.dwellMs);
      this.#lastInside = now;

      if (this.#progress >= 1) {
        const activatedId = this.#targetId;
        this.#targetId = null;
        this.#progress = 0;
        this.#candidateId = null;
        this.#cooldownUntil = now + this.#config.cooldownMs;

        return { targetId: activatedId, progress: 0, activated: true, cooldown: true };
      }

      return {
        targetId: this.#targetId,
        progress: this.#progress,
        activated: false,
        cooldown: false,
      };
    }

    if (this.#targetId !== null) {
      const outsideFor = now - this.#lastInside;

      if (outsideFor <= this.#config.graceMs) {
        return {
          targetId: this.#targetId,
          progress: this.#progress,
          activated: false,
          cooldown: false,
        };
      }

      this.#progress = Math.max(0, this.#progress - dt / this.#config.decayMs);

      if (this.#progress <= 0) {
        this.#targetId = null;
        this.#progress = 0;
        this.#candidateId = null;
        return { targetId: null, progress: 0, activated: false, cooldown: false };
      }

      return {
        targetId: this.#targetId,
        progress: this.#progress,
        activated: false,
        cooldown: false,
      };
    }

    return { targetId: null, progress: 0, activated: false, cooldown: false };
  }
}

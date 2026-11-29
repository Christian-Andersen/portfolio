import { describe, expect, it } from "vitest";

import { DwellTracker } from "./dwell.ts";

describe("DwellTracker", () => {
  it("activates after the configured dwell time and enters cooldown", () => {
    const tracker = new DwellTracker();
    let activated = false;
    let update = tracker.update("a", 1000);

    for (let now = 1016; now <= 2200; now += 16) {
      update = tracker.update("a", now);
      if (update.activated) {
        activated = true;
        break;
      }
    }

    expect(activated).toBe(true);
    expect(update.targetId).toBe("a");
    expect(update.cooldown).toBe(true);

    const duringCooldown = tracker.update("a", 2200);
    expect(duringCooldown.activated).toBe(false);
    expect(duringCooldown.cooldown).toBe(true);
    expect(duringCooldown.progress).toBe(0);
  });

  it("holds progress through a short flicker and resumes", () => {
    const tracker = new DwellTracker();
    tracker.update("a", 1000);

    for (let now = 1016; now <= 1600; now += 16) {
      tracker.update("a", now);
    }

    const held = tracker.update(null, 1700);
    expect(held.targetId).toBe("a");
    expect(held.progress).toBeGreaterThan(0.5);

    let activated = false;

    for (let now = 1716; now <= 2400; now += 16) {
      const update = tracker.update("a", now);
      if (update.activated) {
        activated = true;
        break;
      }
    }

    expect(activated).toBe(true);
  });

  it("decays and clears progress after the grace period", () => {
    const tracker = new DwellTracker();
    tracker.update("a", 1000);

    for (let now = 1016; now <= 1600; now += 16) {
      tracker.update("a", now);
    }

    const decaying = tracker.update(null, 2000);
    expect(decaying.targetId).toBe("a");
    expect(decaying.progress).toBeLessThan(0.35);

    const cleared = tracker.update(null, 2400);
    expect(cleared.targetId).toBeNull();
    expect(cleared.progress).toBe(0);
  });

  it("requires a new target to persist before switching", () => {
    const tracker = new DwellTracker();
    tracker.update("a", 1000);

    for (let now = 1016; now <= 1500; now += 16) {
      tracker.update("a", now);
    }

    const pending = tracker.update("b", 1520);
    expect(pending.targetId).toBe("a");

    const switched = tracker.update("b", 1650);
    expect(switched.targetId).toBe("b");
    expect(switched.progress).toBeLessThan(0.15);
  });

  it("reset clears progress and cooldown", () => {
    const tracker = new DwellTracker();
    tracker.update("a", 1000);

    for (let now = 1016; now <= 2200; now += 16) {
      if (tracker.update("a", now).activated) {
        break;
      }
    }

    tracker.reset(3000);
    const update = tracker.update(null, 3016);
    expect(update.targetId).toBeNull();
    expect(update.progress).toBe(0);
    expect(update.cooldown).toBe(false);
  });
});

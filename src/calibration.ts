import { requireElement } from "./dom.ts";
import type { CalibrationModel, CalibrationSample, GazeFeature } from "./gaze-math.ts";
import { fitCalibration, medianFeature } from "./gaze-math.ts";

interface CalibrationPoint {
  readonly x: number;
  readonly y: number;
  readonly label: string;
}

const POINTS: readonly CalibrationPoint[] = [
  { x: 0.5, y: 0.5, label: "CENTER" },
  { x: 0.14, y: 0.16, label: "UPPER LEFT" },
  { x: 0.86, y: 0.16, label: "UPPER RIGHT" },
  { x: 0.14, y: 0.84, label: "LOWER LEFT" },
  { x: 0.86, y: 0.84, label: "LOWER RIGHT" },
];

const SETTLE_MS = 450;
const COLLECT_MS = 1200;
const FACE_GRACE_MS = 400;
const SETTLE_SHARE = 0.18;

type Phase = "idle" | "settle" | "collect";

export interface CalibrationDialogOptions {
  readonly dialog: HTMLDialogElement;
  readonly subscribe: (listener: (feature: GazeFeature, now: number) => void) => () => void;
  readonly onComplete: (model: CalibrationModel | null) => void;
  readonly onCancel: () => void;
}

export class CalibrationDialog {
  readonly #dialog: HTMLDialogElement;
  readonly #subscribe: CalibrationDialogOptions["subscribe"];
  readonly #onComplete: CalibrationDialogOptions["onComplete"];
  readonly #onCancel: CalibrationDialogOptions["onCancel"];
  readonly #stage: HTMLElement;
  readonly #intro: HTMLElement;
  readonly #run: HTMLElement;
  readonly #count: HTMLElement;
  readonly #instruction: HTMLElement;
  readonly #progressBar: HTMLElement;
  readonly #warning: HTMLElement;
  readonly #dots: HTMLElement;
  readonly #dotElements: HTMLElement[] = [];

  #unsubscribe: (() => void) | null = null;
  #raf = 0;
  #phase: Phase = "idle";
  #phaseElapsed = 0;
  #lastTick = 0;
  #lastFeatureAt = 0;
  #index = 0;
  #samples: CalibrationSample[] = [];
  #collected: GazeFeature[] = [];
  #running = false;
  #finished = false;

  constructor(options: CalibrationDialogOptions) {
    this.#dialog = options.dialog;
    this.#subscribe = options.subscribe;
    this.#onComplete = options.onComplete;
    this.#onCancel = options.onCancel;

    this.#stage = requireElement<HTMLElement>(".calibration-stage", this.#dialog);
    this.#intro = requireElement<HTMLElement>(".calibration-intro", this.#dialog);
    this.#run = requireElement<HTMLElement>(".calibration-run", this.#dialog);
    this.#count = requireElement<HTMLElement>("#calibration-count", this.#dialog);
    this.#instruction = requireElement<HTMLElement>("#calibration-instruction", this.#dialog);
    this.#progressBar = requireElement<HTMLElement>("#calibration-progress-bar", this.#dialog);
    this.#warning = requireElement<HTMLElement>("#calibration-warning", this.#dialog);
    this.#dots = requireElement<HTMLElement>("#calibration-dots", this.#dialog);

    this.#createDots();

    requireElement<HTMLButtonElement>("#calibration-begin", this.#dialog).addEventListener(
      "click",
      () => {
        this.#begin();
      },
    );
    requireElement<HTMLButtonElement>("#calibration-skip", this.#dialog).addEventListener(
      "click",
      () => {
        this.cancel();
      },
    );
    requireElement<HTMLButtonElement>("#calibration-run-skip", this.#dialog).addEventListener(
      "click",
      () => {
        this.cancel();
      },
    );

    this.#dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      this.cancel();
    });
  }

  open(): void {
    if (this.#dialog.open) {
      return;
    }

    this.#finished = false;
    this.#running = false;
    this.#phase = "idle";
    this.#index = 0;
    this.#samples = [];
    this.#collected = [];
    this.#phaseElapsed = 0;
    this.#setProgress(0);
    this.#setActiveDot(-1);
    this.#warning.hidden = true;
    this.#intro.hidden = false;
    this.#run.hidden = true;

    this.#unsubscribe?.();
    this.#unsubscribe = this.#subscribe(this.#handleFeature);

    this.#dialog.showModal();
    this.#stage.focus();
  }

  cancel(): void {
    if (this.#finished) {
      return;
    }

    this.#finished = true;
    this.#running = false;
    this.#phase = "idle";
    this.#cancelLoop();
    this.#close();
    this.#onCancel();
  }

  closeSilently(): void {
    this.#finished = true;
    this.#running = false;
    this.#phase = "idle";
    this.#cancelLoop();
    this.#close();
  }

  #createDots(): void {
    for (const [index, point] of POINTS.entries()) {
      const dot = document.createElement("span");
      dot.className = "cal-dot";
      dot.style.left = `${point.x * 100}%`;
      dot.style.top = `${point.y * 100}%`;
      dot.textContent = String(index + 1);
      this.#dots.append(dot);
      this.#dotElements.push(dot);
    }
  }

  #handleFeature = (feature: GazeFeature, now: number): void => {
    this.#lastFeatureAt = now;

    if (this.#running && this.#phase === "collect") {
      this.#collected.push(feature);
    }
  };

  #begin(): void {
    if (this.#finished) {
      return;
    }

    this.#intro.hidden = true;
    this.#run.hidden = false;
    this.#index = 0;
    this.#samples = [];
    this.#running = true;
    this.#lastFeatureAt = performance.now() + 500;
    this.#startPoint(performance.now());
    this.#stage.focus();
  }

  #startPoint(now: number): void {
    const point = POINTS[this.#index];

    if (!point) {
      this.#finish();
      return;
    }

    this.#phase = "settle";
    this.#phaseElapsed = 0;
    this.#lastTick = now;
    this.#collected = [];
    this.#count.textContent = `POINT ${this.#index + 1} / ${POINTS.length}`;
    this.#instruction.textContent = `Look at the point · ${point.label}`;
    this.#warning.hidden = true;
    this.#setProgress(0);
    this.#setActiveDot(this.#index);
    this.#cancelLoop();
    this.#raf = requestAnimationFrame(this.#tick);
  }

  #tick = (now: number): void => {
    if (!this.#running) {
      return;
    }

    this.#raf = requestAnimationFrame(this.#tick);

    const dt = Math.max(0, Math.min(100, now - this.#lastTick));
    this.#lastTick = now;

    const facePresent = now - this.#lastFeatureAt <= FACE_GRACE_MS;
    this.#warning.hidden = facePresent;

    if (!facePresent) {
      return;
    }

    this.#phaseElapsed += dt;

    if (this.#phase === "settle") {
      const progress = Math.min(1, this.#phaseElapsed / SETTLE_MS);
      this.#setProgress(progress * SETTLE_SHARE);

      if (this.#phaseElapsed >= SETTLE_MS) {
        this.#phase = "collect";
        this.#phaseElapsed = 0;
      }
      return;
    }

    if (this.#phase === "collect") {
      const progress = Math.min(1, this.#phaseElapsed / COLLECT_MS);
      this.#setProgress(SETTLE_SHARE + progress * (1 - SETTLE_SHARE));

      if (this.#phaseElapsed >= COLLECT_MS) {
        this.#completePoint(now);
      }
    }
  };

  #completePoint(now: number): void {
    const point = POINTS[this.#index];
    const feature = medianFeature(this.#collected);

    if (!point || !feature) {
      this.#phase = "settle";
      this.#phaseElapsed = 0;
      this.#lastTick = now;
      this.#collected = [];
      this.#setProgress(0);
      return;
    }

    this.#samples.push({ feature, target: { x: point.x, y: point.y } });
    this.#collected = [];
    this.#index += 1;

    if (this.#index >= POINTS.length) {
      this.#finish();
      return;
    }

    this.#startPoint(now);
  }

  #finish(): void {
    const model = fitCalibration(this.#samples);
    this.#finished = true;
    this.#running = false;
    this.#phase = "idle";
    this.#cancelLoop();
    this.#setActiveDot(-1);
    this.#close();
    this.#onComplete(model);
  }

  #close(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;

    if (this.#dialog.open) {
      this.#dialog.close();
    }
  }

  #cancelLoop(): void {
    if (this.#raf !== 0) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
  }

  #setProgress(progress: number): void {
    const value = Math.min(1, Math.max(0, progress));
    this.#progressBar.style.width = `${(value * 100).toFixed(1)}%`;
  }

  #setActiveDot(index: number): void {
    for (const [dotIndex, dot] of this.#dotElements.entries()) {
      dot.dataset["active"] = String(dotIndex === index);
      dot.dataset["done"] = String(dotIndex < index);
    }
  }
}

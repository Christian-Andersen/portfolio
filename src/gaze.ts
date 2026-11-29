import type { FaceLandmarker } from "@mediapipe/tasks-vision";

import { CalibrationDialog } from "./calibration.ts";
import { DwellTracker } from "./dwell.ts";
import type { CalibrationModel, GazeFeature, Point2 } from "./gaze-math.ts";
import {
  Ema,
  extractGazeFeature,
  heuristicMap,
  mapGaze,
  parseCalibration,
  serializeCalibration,
} from "./gaze-math.ts";

export type GazeStatus = "off" | "starting" | "calibrating" | "tracking" | "no-face" | "error";

export interface GazeState {
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly calibrating: boolean;
  readonly calibrated: boolean;
  readonly status: GazeStatus;
}

export interface GazeControllerOptions {
  readonly video: HTMLVideoElement;
  readonly reticle: HTMLElement;
  readonly statusPill: HTMLElement;
  readonly statusText: HTMLElement;
  readonly calibrationDialog: HTMLDialogElement;
  readonly notice: (message: string) => void;
  readonly onStateChange: (state: GazeState) => void;
  readonly onActivate: (element: HTMLElement) => void;
}

const DEFAULT_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const STORAGE_KEY = "christian-andersen.portfolio.gaze-calibration.v1";
const RETICLE_RADIUS = 26;
const RETICLE_CIRCUMFERENCE = 2 * Math.PI * RETICLE_RADIUS;
const INFERENCE_INTERVAL_MS = 33;
const FACE_LOST_MS = 450;
const GAZE_GAP_RESET_MS = 500;
const MAX_LOOP_ERRORS = 8;

const STATUS_TEXT: Record<GazeStatus, string> = {
  off: "Gaze: Off",
  starting: "Gaze: Starting…",
  calibrating: "Gaze: Calibrating",
  tracking: "Gaze: Tracking",
  "no-face": "Gaze: No face",
  error: "Gaze: Fallback",
};

function loadCalibration(): CalibrationModel | null {
  try {
    return parseCalibration(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function saveCalibration(model: CalibrationModel): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, serializeCalibration(model));
  } catch {
    // Storage can be unavailable in private browsing; calibration still works
    // for the current session.
  }
}

function describeGazeError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Camera permission was declined. Gaze navigation is off; mouse and keyboard work normally.";
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      return "No usable camera was found. Gaze navigation is off; mouse and keyboard work normally.";
    }
    if (error.name === "NotReadableError" || error.name === "AbortError") {
      return "The camera is unavailable or in use by another app. Gaze navigation is off; mouse and keyboard work normally.";
    }
  }

  if (error instanceof Error && error.message.length > 0) {
    return `${error.message} Gaze navigation is off; mouse and keyboard work normally.`;
  }

  return "Gaze navigation could not start. Mouse and keyboard work normally.";
}

export class GazeController {
  readonly #options: GazeControllerOptions;
  readonly #video: HTMLVideoElement;
  readonly #reticle: HTMLElement;
  readonly #reticleProgress: SVGCircleElement;
  readonly #statusPill: HTMLElement;
  readonly #statusText: HTMLElement;
  readonly #calibrationUi: CalibrationDialog;
  readonly #dwell = new DwellTracker();
  readonly #ema = new Ema(0.2);
  readonly #featureListeners = new Set<(feature: GazeFeature, now: number) => void>();

  #status: GazeStatus = "off";
  #enabled = false;
  #busy = false;
  #calibrating = false;
  #calibration: CalibrationModel | null;
  #stream: MediaStream | null = null;
  #landmarker: FaceLandmarker | null = null;
  #raf = 0;
  #sessionToken = 0;
  #lastVideoTime = -1;
  #lastTimestamp = 0;
  #lastInferenceAt = 0;
  #lastFaceAt = 0;
  #lastGazeAt = 0;
  #loopErrors = 0;
  #paintedTarget: HTMLElement | null = null;

  constructor(options: GazeControllerOptions) {
    this.#options = options;
    this.#video = options.video;
    this.#reticle = options.reticle;
    this.#statusPill = options.statusPill;
    this.#statusText = options.statusText;
    this.#calibration = loadCalibration();

    const progress = options.reticle.querySelector<SVGCircleElement>(".reticle-progress");
    if (!progress) {
      throw new Error("Reticle progress ring is missing.");
    }
    this.#reticleProgress = progress;

    this.#calibrationUi = new CalibrationDialog({
      dialog: options.calibrationDialog,
      subscribe: (listener) => this.subscribeFeatures(listener),
      onComplete: (model) => {
        this.#finishCalibration(model);
      },
      onCancel: () => {
        this.#cancelCalibration();
      },
    });

    document.addEventListener("visibilitychange", () => {
      if (!this.#enabled) {
        return;
      }

      if (document.hidden) {
        this.#cancelLoop();
        this.#hideReticle();
        this.#dwell.reset(performance.now());
        this.#paintDwell(null, 0);
      } else {
        this.#lastVideoTime = -1;
        this.#lastInferenceAt = 0;
        this.#lastFaceAt = performance.now();
        this.#startLoop();
      }
    });
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  getState(): GazeState {
    return {
      enabled: this.#enabled,
      busy: this.#busy,
      calibrating: this.#calibrating,
      calibrated: this.#calibration !== null,
      status: this.#status,
    };
  }

  subscribeFeatures(listener: (feature: GazeFeature, now: number) => void): () => void {
    this.#featureListeners.add(listener);
    return () => {
      this.#featureListeners.delete(listener);
    };
  }

  async enable(): Promise<void> {
    if (this.#enabled || this.#busy) {
      return;
    }

    const token = this.#sessionToken + 1;
    this.#sessionToken = token;
    this.#busy = true;
    this.#setStatus("starting", "Gaze: Requesting camera…");
    this.#emitState();

    try {
      if (!window.isSecureContext) {
        throw new Error("Camera access requires HTTPS or localhost.");
      }

      const mediaDevices = navigator.mediaDevices;
      if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
        throw new Error("This browser does not expose a camera API.");
      }

      const stream = await mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
      });

      if (token !== this.#sessionToken) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return;
      }

      this.#stream = stream;
      this.#setStatus("starting", "Gaze: Loading vision…");
      await this.#startVideo();

      if (token !== this.#sessionToken) {
        this.#teardown();
        return;
      }

      await this.#loadLandmarker();

      if (token !== this.#sessionToken) {
        this.#teardown();
        return;
      }

      this.#enabled = true;
      this.#busy = false;
      this.#loopErrors = 0;
      this.#lastFaceAt = performance.now();
      this.#lastGazeAt = 0;
      this.#ema.reset();
      this.#dwell.reset(performance.now());
      this.#startLoop();

      if (this.#calibration) {
        this.#setStatus("tracking", "Gaze: Tracking");
      } else {
        this.#setStatus("starting", "Gaze: Ready");
        this.#startCalibration();
      }

      this.#emitState();
    } catch (error) {
      if (token !== this.#sessionToken) {
        return;
      }

      this.#teardown();
      this.#enabled = false;
      this.#busy = false;
      this.#calibrating = false;
      this.#setStatus("error", "Gaze: Fallback");
      this.#options.notice(describeGazeError(error));
      this.#emitState();
    }
  }

  disable(): void {
    this.#sessionToken += 1;
    this.#enabled = false;
    this.#busy = false;
    this.#calibrating = false;
    this.#calibrationUi.closeSilently();
    this.#teardown();
    this.#dwell.reset(performance.now());
    this.#paintDwell(null, 0);
    this.#hideReticle();
    this.#setStatus("off", "Gaze: Off");
    this.#emitState();
  }

  openCalibration(): void {
    if (!this.#enabled || this.#calibrating) {
      return;
    }

    this.#startCalibration();
  }

  #startCalibration(): void {
    this.#calibrating = true;
    this.#dwell.reset(performance.now());
    this.#paintDwell(null, 0);
    this.#hideReticle();
    this.#setStatus("calibrating", "Gaze: Calibrating");
    this.#emitState();
    this.#calibrationUi.open();
  }

  #finishCalibration(model: CalibrationModel | null): void {
    this.#calibrating = false;

    if (model) {
      this.#calibration = model;
      saveCalibration(model);
    } else {
      const message = this.#calibration
        ? "Calibration wasn't saved. Gaze navigation continues with the previous calibration."
        : "Calibration wasn't saved. Using approximate mapping — try again with your face centered and well lit.";
      this.#options.notice(message);
    }

    if (this.#enabled) {
      this.#setStatus("tracking", "Gaze: Tracking");
    }

    this.#emitState();
  }

  #cancelCalibration(): void {
    this.#calibrating = false;

    if (this.#enabled) {
      this.#setStatus("tracking", "Gaze: Tracking");
    }

    this.#emitState();
  }

  #emitState(): void {
    this.#options.onStateChange(this.getState());
  }

  #setStatus(status: GazeStatus, text: string = STATUS_TEXT[status]): void {
    if (this.#status === status && this.#statusText.textContent === text) {
      return;
    }

    this.#status = status;
    this.#statusPill.dataset["state"] = status;
    this.#statusText.textContent = text;
    this.#emitState();
  }

  async #startVideo(): Promise<void> {
    const video = this.#video;
    video.srcObject = this.#stream;
    video.muted = true;
    video.playsInline = true;

    try {
      await video.play();
    } catch {
      throw new Error("The camera stream could not start.");
    }

    if (video.readyState >= 2) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      let timer = 0;

      const cleanup = (): void => {
        video.removeEventListener("loadeddata", onLoaded);
        video.removeEventListener("error", onError);
        window.clearTimeout(timer);
      };

      function onLoaded(): void {
        cleanup();
        resolve();
      }

      function onError(): void {
        cleanup();
        reject(new Error("The camera stream failed to load."));
      }

      timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("The camera stream timed out."));
      }, 8000);

      video.addEventListener("loadeddata", onLoaded);
      video.addEventListener("error", onError);
    });
  }

  async #loadLandmarker(): Promise<void> {
    const vision = await import("@mediapipe/tasks-vision");
    const wasmBase = new URL(`${import.meta.env.BASE_URL}mediapipe/wasm/`, document.baseURI).href;
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmBase);
    const modelUrl = import.meta.env.VITE_FACE_MODEL_URL?.trim() || DEFAULT_MODEL_URL;

    const commonOptions = {
      runningMode: "VIDEO" as const,
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    };

    let delegate: "CPU" | "GPU" = "CPU";

    if ("gpu" in navigator) {
      try {
        this.#landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
          ...commonOptions,
          baseOptions: { modelAssetPath: modelUrl, delegate: "GPU" },
        });
        delegate = "GPU";
      } catch {
        // Some browsers expose WebGPU but cannot create a MediaPipe GPU context.
        // The CPU delegate below is the supported fallback.
      }
    }

    if (!this.#landmarker) {
      this.#landmarker = await vision.FaceLandmarker.createFromOptions(fileset, {
        ...commonOptions,
        baseOptions: { modelAssetPath: modelUrl, delegate: "CPU" },
      });
    }

    this.#statusPill.dataset["delegate"] = delegate;
    this.#statusPill.title = `MediaPipe ${delegate} delegate`;
  }

  #startLoop(): void {
    this.#cancelLoop();

    const tick = (now: number): void => {
      if (!this.#enabled) {
        return;
      }

      this.#raf = requestAnimationFrame(tick);
      this.#processFrame(now);
    };

    this.#raf = requestAnimationFrame(tick);
  }

  #cancelLoop(): void {
    if (this.#raf !== 0) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
  }

  #processFrame(now: number): void {
    if (document.hidden) {
      return;
    }

    const landmarker = this.#landmarker;
    const video = this.#video;

    if (!landmarker || video.readyState < 2) {
      return;
    }

    if (video.currentTime === this.#lastVideoTime) {
      return;
    }
    this.#lastVideoTime = video.currentTime;

    if (now - this.#lastInferenceAt < INFERENCE_INTERVAL_MS) {
      return;
    }
    this.#lastInferenceAt = now;

    const timestamp = Math.max(this.#lastTimestamp + 1, Math.round(now));
    this.#lastTimestamp = timestamp;

    try {
      const result = landmarker.detectForVideo(video, timestamp);
      const landmarks = result.faceLandmarks[0];
      const feature = landmarks ? extractGazeFeature(landmarks) : null;

      if (!feature) {
        this.#handleNoFace(now);
        return;
      }

      this.#loopErrors = 0;
      this.#lastFaceAt = now;

      for (const listener of this.#featureListeners) {
        try {
          listener(feature, now);
        } catch {
          // A misbehaving subscriber must not stop the camera loop.
        }
      }

      this.#handleFeature(feature, now);
    } catch {
      this.#loopErrors += 1;

      if (this.#loopErrors >= MAX_LOOP_ERRORS) {
        this.#fail(
          "Vision processing failed. Gaze navigation is off; mouse and keyboard work normally.",
        );
      }
    }
  }

  #handleFeature(feature: GazeFeature, now: number): void {
    const point = this.#calibration ? mapGaze(feature, this.#calibration) : heuristicMap(feature);
    const screen = {
      x: point.x * window.innerWidth,
      y: point.y * window.innerHeight,
    };

    if (this.#lastGazeAt === 0 || now - this.#lastGazeAt > GAZE_GAP_RESET_MS) {
      this.#ema.reset(screen);
    }
    this.#lastGazeAt = now;

    const smoothed = this.#ema.update(screen, now);

    if (this.#calibrating) {
      this.#hideReticle();
      this.#setStatus("calibrating", "Gaze: Calibrating");
      return;
    }

    this.#setStatus("tracking", "Gaze: Tracking");

    const target = this.#findTarget(smoothed);
    const targetId = target?.dataset["gazeTarget"] ?? null;
    const update = this.#dwell.update(targetId, now);

    let painted = this.#paintedTarget;
    if (update.targetId === null) {
      painted = null;
    } else if (targetId === update.targetId) {
      painted = target;
    }

    this.#paintDwell(painted, update.progress);
    this.#paintReticle(smoothed, update.progress, update.cooldown);

    if (update.activated && target) {
      this.#paintActivation(target);
      this.#options.onActivate(target);
    }
  }

  #handleNoFace(now: number): void {
    if (now - this.#lastFaceAt < FACE_LOST_MS) {
      return;
    }

    this.#hideReticle();
    this.#dwell.reset(now);
    this.#paintDwell(null, 0);
    this.#ema.reset();

    if (this.#calibrating) {
      this.#setStatus("calibrating", "Gaze: Calibrating — no face");
    } else {
      this.#setStatus("no-face", "Gaze: No face");
    }
  }

  #findTarget(point: Point2): HTMLElement | null {
    const element = document.elementFromPoint(point.x, point.y);

    if (!(element instanceof Element)) {
      return null;
    }

    const target = element.closest<HTMLElement>("[data-gaze-target]");

    if (!target) {
      return null;
    }

    if (target instanceof HTMLButtonElement && target.disabled) {
      return null;
    }

    if (target.getAttribute("aria-disabled") === "true") {
      return null;
    }

    return target;
  }

  #paintDwell(target: HTMLElement | null, progress: number): void {
    const current = this.#paintedTarget;

    if (current && current !== target) {
      current.style.removeProperty("--dwell");
      current.classList.remove("is-dwelling");
    }

    if (!target) {
      this.#paintedTarget = null;
      return;
    }

    const value = Math.min(1, Math.max(0, progress));
    target.style.setProperty("--dwell", value.toFixed(3));
    target.classList.toggle("is-dwelling", value > 0.005);
    this.#paintedTarget = target;
  }

  #paintReticle(point: Point2, progress: number, cooldown: boolean): void {
    this.#reticle.hidden = false;
    this.#reticle.style.transform = `translate3d(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    this.#reticle.classList.toggle("is-cooldown", cooldown);
    this.#reticle.classList.toggle("is-uncalibrated", this.#calibration === null);

    const offset = RETICLE_CIRCUMFERENCE * (1 - Math.min(1, Math.max(0, progress)));
    this.#reticleProgress.style.strokeDashoffset = String(offset);
  }

  #hideReticle(): void {
    this.#reticle.hidden = true;
    this.#reticle.classList.remove("is-cooldown");
  }

  #paintActivation(target: HTMLElement): void {
    target.classList.add("is-activated");
    window.setTimeout(() => {
      target.classList.remove("is-activated");
    }, 280);
  }

  #fail(message: string): void {
    this.#options.notice(message);
    this.disable();
    this.#setStatus("error", "Gaze: Fallback");
    this.#emitState();
  }

  #teardown(): void {
    this.#cancelLoop();

    if (this.#landmarker) {
      try {
        this.#landmarker.close();
      } catch {
        // Already closed or partially initialized.
      }
      this.#landmarker = null;
    }

    if (this.#stream) {
      for (const track of this.#stream.getTracks()) {
        track.stop();
      }
      this.#stream = null;
    }

    this.#video.pause();
    this.#video.srcObject = null;
    this.#lastVideoTime = -1;
    this.#lastTimestamp = 0;
    this.#lastInferenceAt = 0;
    this.#lastFaceAt = 0;
    this.#lastGazeAt = 0;
    this.#ema.reset();
  }
}

export interface Point2 {
  readonly x: number;
  readonly y: number;
}

export interface GazeFeature {
  /** Horizontal iris position inside the eye, roughly 0..1. */
  readonly h: number;
  /** Vertical iris position inside the eye, roughly 0..1. */
  readonly v: number;
  /** Face center in normalized camera coordinates, 0..1. */
  readonly faceX: number;
  readonly faceY: number;
}

export interface CalibrationSample {
  readonly feature: GazeFeature;
  /** Target point in normalized viewport coordinates, 0..1. */
  readonly target: Point2;
}

export interface CalibrationModel {
  /** [constant, h, v] -> normalized screen x. */
  readonly x: readonly [number, number, number];
  /** [constant, h, v] -> normalized screen y. */
  readonly y: readonly [number, number, number];
  readonly samples: number;
  readonly rms: number;
}

export interface LandmarkLike {
  readonly x: number;
  readonly y: number;
}

interface EyeSpec {
  readonly cornerA: number;
  readonly cornerB: number;
  readonly top: number;
  readonly bottom: number;
  readonly iris: readonly number[];
}

const LEFT_EYE: EyeSpec = {
  cornerA: 33,
  cornerB: 133,
  top: 159,
  bottom: 145,
  iris: [468, 469, 470, 471, 472],
};

const RIGHT_EYE: EyeSpec = {
  cornerA: 362,
  cornerB: 263,
  top: 386,
  bottom: 374,
  iris: [473, 474, 475, 476, 477],
};

const FACE_CENTER_INDICES = [234, 454, 10, 152] as const;
const FACE_LANDMARK_COUNT = 478;
const MIN_EYE_SPAN = 1e-5;

type Triple = readonly [number, number, number];
type Matrix3 = readonly [number, number, number, number, number, number, number, number, number];

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function centroid(landmarks: readonly LandmarkLike[], indices: readonly number[]): Point2 | null {
  let x = 0;
  let y = 0;
  let count = 0;

  for (const index of indices) {
    const point = landmarks[index];
    if (!point) {
      continue;
    }
    x += point.x;
    y += point.y;
    count += 1;
  }

  if (count === 0) {
    return null;
  }

  return { x: x / count, y: y / count };
}

function eyeRatio(
  landmarks: readonly LandmarkLike[],
  spec: EyeSpec,
): { readonly h: number; readonly v: number } | null {
  const cornerA = landmarks[spec.cornerA];
  const cornerB = landmarks[spec.cornerB];
  const top = landmarks[spec.top];
  const bottom = landmarks[spec.bottom];
  const iris = centroid(landmarks, spec.iris);

  if (!cornerA || !cornerB || !top || !bottom || !iris) {
    return null;
  }

  const horizontalSpan = Math.abs(cornerB.x - cornerA.x);
  const verticalSpan = Math.abs(bottom.y - top.y);

  if (horizontalSpan < MIN_EYE_SPAN || verticalSpan < MIN_EYE_SPAN) {
    return null;
  }

  const h = (iris.x - Math.min(cornerA.x, cornerB.x)) / horizontalSpan;
  const v = (iris.y - Math.min(top.y, bottom.y)) / verticalSpan;

  return {
    h: clamp(h, -0.5, 1.5),
    v: clamp(v, -0.5, 1.5),
  };
}

/**
 * Converts MediaPipe face landmarks into a small gaze feature vector.
 *
 * Iris position is measured relative to the eye opening rather than the whole
 * frame, which removes most of the head-translation signal. Face center is kept
 * as a weak head-pose hint for the uncalibrated fallback.
 */
export function extractGazeFeature(landmarks: readonly LandmarkLike[]): GazeFeature | null {
  if (landmarks.length < FACE_LANDMARK_COUNT) {
    return null;
  }

  const left = eyeRatio(landmarks, LEFT_EYE);
  const right = eyeRatio(landmarks, RIGHT_EYE);

  let h: number;
  let v: number;

  if (left && right) {
    h = (left.h + right.h) / 2;
    v = (left.v + right.v) / 2;
  } else if (left) {
    h = left.h;
    v = left.v;
  } else if (right) {
    h = right.h;
    v = right.v;
  } else {
    return null;
  }

  const face = centroid(landmarks, FACE_CENTER_INDICES);

  return {
    h,
    v,
    faceX: face ? clamp01(face.x) : 0.5,
    faceY: face ? clamp01(face.y) : 0.5,
  };
}

/**
 * Approximate mapping used before calibration (or after a skip). The camera
 * image is not mirrored, so looking to the user's right moves the iris toward
 * the left of the image; hence the negative horizontal gain.
 */
export function heuristicMap(feature: GazeFeature): Point2 {
  const x = 0.5 - (feature.h - 0.5) * 1.7 - (feature.faceX - 0.5) * 0.55;
  const y = 0.5 + (feature.v - 0.5) * 1.7 + (feature.faceY - 0.5) * 0.55;

  return { x: clamp01(x), y: clamp01(y) };
}

/**
 * Frame-rate independent exponential moving average. Alpha is expressed per
 * 60 Hz frame and scaled to the actual frame interval.
 */
export class Ema {
  readonly #alpha: number;
  #value: Point2 | null = null;
  #last = 0;

  constructor(alpha: number) {
    this.#alpha = clamp(alpha, 0.01, 1);
  }

  get value(): Point2 | null {
    return this.#value;
  }

  reset(value: Point2 | null = null): void {
    this.#value = value;
    this.#last = 0;
  }

  update(point: Point2, now: number): Point2 {
    if (!this.#value) {
      this.#value = point;
      this.#last = now;
      return point;
    }

    const dt = this.#last === 0 ? 16.67 : clamp(now - this.#last, 0, 100);
    this.#last = now;
    const alpha = 1 - Math.pow(1 - this.#alpha, dt / 16.67);

    this.#value = {
      x: this.#value.x + alpha * (point.x - this.#value.x),
      y: this.#value.y + alpha * (point.y - this.#value.y),
    };

    return this.#value;
  }
}

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 0) {
    const low = sorted[middle - 1] ?? 0;
    const high = sorted[middle] ?? 0;
    return (low + high) / 2;
  }

  return sorted[middle] ?? 0;
}

export function medianFeature(features: readonly GazeFeature[]): GazeFeature | null {
  if (features.length === 0) {
    return null;
  }

  return {
    h: median(features.map((feature) => feature.h)),
    v: median(features.map((feature) => feature.v)),
    faceX: median(features.map((feature) => feature.faceX)),
    faceY: median(features.map((feature) => feature.faceY)),
  };
}

function solve3(matrix: Matrix3, rhs: Triple): Triple | null {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const [u, v, w] = rhs;

  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);

  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-9) {
    return null;
  }

  const x = (u * (e * i - f * h) - b * (v * i - f * w) + c * (v * h - e * w)) / determinant;
  const y = (a * (v * i - f * w) - u * (d * i - f * g) + c * (d * w - v * g)) / determinant;
  const z = (a * (e * w - v * h) - b * (d * w - v * g) + u * (d * h - e * g)) / determinant;

  if (![x, y, z].every(Number.isFinite)) {
    return null;
  }

  return [x, y, z];
}

/**
 * Fits an affine map from iris features to normalized screen coordinates.
 * Five samples are enough for three unknowns; the RMS check rejects wildly
 * noisy calibrations so a bad fit cannot silently take over navigation.
 */
export function fitCalibration(samples: readonly CalibrationSample[]): CalibrationModel | null {
  if (samples.length < 5) {
    return null;
  }

  let count = 0;
  let sumH = 0;
  let sumV = 0;
  let sumHH = 0;
  let sumHV = 0;
  let sumVV = 0;
  let sumX = 0;
  let sumHX = 0;
  let sumVX = 0;
  let sumY = 0;
  let sumHY = 0;
  let sumVY = 0;

  for (const sample of samples) {
    const { h, v } = sample.feature;
    const { x, y } = sample.target;

    if (![h, v, x, y].every(Number.isFinite)) {
      continue;
    }

    count += 1;
    sumH += h;
    sumV += v;
    sumHH += h * h;
    sumHV += h * v;
    sumVV += v * v;
    sumX += x;
    sumHX += h * x;
    sumVX += v * x;
    sumY += y;
    sumHY += h * y;
    sumVY += v * y;
  }

  if (count < 5) {
    return null;
  }

  const ridge = 1e-6;
  const matrix: Matrix3 = [
    count + ridge,
    sumH,
    sumV,
    sumH,
    sumHH + ridge,
    sumHV,
    sumV,
    sumHV,
    sumVV + ridge,
  ];

  const xCoefficients = solve3(matrix, [sumX, sumHX, sumVX]);
  const yCoefficients = solve3(matrix, [sumY, sumHY, sumVY]);

  if (!xCoefficients || !yCoefficients) {
    return null;
  }

  let squaredError = 0;

  for (const sample of samples) {
    const predictedX =
      (xCoefficients[0] ?? 0) +
      (xCoefficients[1] ?? 0) * sample.feature.h +
      (xCoefficients[2] ?? 0) * sample.feature.v;
    const predictedY =
      (yCoefficients[0] ?? 0) +
      (yCoefficients[1] ?? 0) * sample.feature.h +
      (yCoefficients[2] ?? 0) * sample.feature.v;

    squaredError += (predictedX - sample.target.x) ** 2 + (predictedY - sample.target.y) ** 2;
  }

  const rms = Math.sqrt(squaredError / count);

  if (!Number.isFinite(rms) || rms > 0.35) {
    return null;
  }

  return {
    x: xCoefficients,
    y: yCoefficients,
    samples: count,
    rms,
  };
}

export function mapGaze(feature: GazeFeature, model: CalibrationModel): Point2 {
  const x = (model.x[0] ?? 0) + (model.x[1] ?? 0) * feature.h + (model.x[2] ?? 0) * feature.v;
  const y = (model.y[0] ?? 0) + (model.y[1] ?? 0) * feature.h + (model.y[2] ?? 0) * feature.v;

  return { x: clamp01(x), y: clamp01(y) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readTriple(value: unknown): Triple | null {
  if (!Array.isArray(value) || value.length < 3) {
    return null;
  }

  const a = value[0];
  const b = value[1];
  const c = value[2];

  if (typeof a !== "number" || typeof b !== "number" || typeof c !== "number") {
    return null;
  }

  if (![a, b, c].every(Number.isFinite)) {
    return null;
  }

  return [a, b, c];
}

export function serializeCalibration(model: CalibrationModel): string {
  return JSON.stringify({ version: 1, model });
}

export function parseCalibration(raw: string | null): CalibrationModel | null {
  if (!raw) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || parsed["version"] !== 1) {
    return null;
  }

  const model = parsed["model"];

  if (!isRecord(model)) {
    return null;
  }

  const x = readTriple(model["x"]);
  const y = readTriple(model["y"]);

  if (!x || !y) {
    return null;
  }

  const samplesValue = model["samples"];
  const rmsValue = model["rms"];
  const samples =
    typeof samplesValue === "number" && Number.isFinite(samplesValue) ? samplesValue : 0;
  const rms = typeof rmsValue === "number" && Number.isFinite(rmsValue) ? rmsValue : 0;

  return { x, y, samples, rms };
}

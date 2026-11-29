import { describe, expect, it } from "vitest";

import type {
  CalibrationModel,
  CalibrationSample,
  GazeFeature,
  LandmarkLike,
} from "./gaze-math.ts";
import {
  Ema,
  extractGazeFeature,
  fitCalibration,
  heuristicMap,
  mapGaze,
  medianFeature,
  parseCalibration,
  serializeCalibration,
} from "./gaze-math.ts";

function blankLandmarks(): LandmarkLike[] {
  return Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
}

function setLandmark(landmarks: LandmarkLike[], index: number, x: number, y: number): void {
  landmarks[index] = { x, y };
}

function centeredFace(): LandmarkLike[] {
  const landmarks = blankLandmarks();

  // Left eye.
  setLandmark(landmarks, 33, 0.4, 0.5);
  setLandmark(landmarks, 133, 0.5, 0.5);
  setLandmark(landmarks, 159, 0.45, 0.45);
  setLandmark(landmarks, 145, 0.45, 0.55);
  for (const index of [468, 469, 470, 471, 472]) {
    setLandmark(landmarks, index, 0.45, 0.5);
  }

  // Right eye.
  setLandmark(landmarks, 362, 0.6, 0.5);
  setLandmark(landmarks, 263, 0.7, 0.5);
  setLandmark(landmarks, 386, 0.65, 0.45);
  setLandmark(landmarks, 374, 0.65, 0.55);
  for (const index of [473, 474, 475, 476, 477]) {
    setLandmark(landmarks, index, 0.65, 0.5);
  }

  // Face box.
  setLandmark(landmarks, 234, 0.3, 0.5);
  setLandmark(landmarks, 454, 0.7, 0.5);
  setLandmark(landmarks, 10, 0.5, 0.2);
  setLandmark(landmarks, 152, 0.5, 0.8);

  return landmarks;
}

function feature(h: number, v: number): GazeFeature {
  return { h, v, faceX: 0.5, faceY: 0.5 };
}

function sample(h: number, v: number, x: number, y: number): CalibrationSample {
  return { feature: feature(h, v), target: { x, y } };
}

describe("gaze feature extraction", () => {
  it("returns a centered feature for centered eyes", () => {
    const result = extractGazeFeature(centeredFace());

    expect(result).not.toBeNull();
    if (!result) {
      return;
    }

    expect(result.h).toBeCloseTo(0.5, 5);
    expect(result.v).toBeCloseTo(0.5, 5);
    expect(result.faceX).toBeCloseTo(0.5, 5);
    expect(result.faceY).toBeCloseTo(0.5, 5);
  });

  it("rejects landmark arrays that are too short", () => {
    expect(extractGazeFeature([{ x: 0.5, y: 0.5 }])).toBeNull();
  });

  it("returns a centered heuristic point for a centered feature", () => {
    const point = heuristicMap(feature(0.5, 0.5));
    expect(point.x).toBeCloseTo(0.5, 5);
    expect(point.y).toBeCloseTo(0.5, 5);
  });
});

describe("Ema", () => {
  it("smooths toward the new point", () => {
    const ema = new Ema(0.5);
    ema.update({ x: 0, y: 0 }, 0);
    const result = ema.update({ x: 100, y: 100 }, 16.67);

    expect(result.x).toBeCloseTo(50, 4);
    expect(result.y).toBeCloseTo(50, 4);
  });

  it("can reset to a new point", () => {
    const ema = new Ema(0.2);
    ema.update({ x: 10, y: 10 }, 0);
    ema.reset({ x: 200, y: 300 });
    const result = ema.update({ x: 210, y: 310 }, 16.67);

    expect(result.x).toBeGreaterThan(200);
    expect(result.y).toBeGreaterThan(300);
  });
});

describe("calibration", () => {
  const samples = [
    sample(0, 0, 0.1, 0.2),
    sample(1, 0, 0.7, 0.3),
    sample(0, 1, 0.2, 0.8),
    sample(1, 1, 0.8, 0.9),
    sample(0.5, 0.5, 0.45, 0.55),
  ];

  it("recovers a known affine transform", () => {
    const model = fitCalibration(samples);

    expect(model).not.toBeNull();
    if (!model) {
      return;
    }

    expect(model.x[0]).toBeCloseTo(0.1, 5);
    expect(model.x[1]).toBeCloseTo(0.6, 5);
    expect(model.x[2]).toBeCloseTo(0.1, 5);
    expect(model.y[0]).toBeCloseTo(0.2, 5);
    expect(model.y[1]).toBeCloseTo(0.1, 5);
    expect(model.y[2]).toBeCloseTo(0.6, 5);
    expect(model.rms).toBeLessThan(1e-6);

    const mapped = mapGaze(feature(0.5, 0.5), model);
    expect(mapped.x).toBeCloseTo(0.45, 5);
    expect(mapped.y).toBeCloseTo(0.55, 5);
  });

  it("requires at least five samples", () => {
    expect(fitCalibration(samples.slice(0, 4))).toBeNull();
  });

  it("round-trips through storage serialization", () => {
    const model = fitCalibration(samples);
    expect(model).not.toBeNull();
    if (!model) {
      return;
    }

    const parsed = parseCalibration(serializeCalibration(model));
    expect(parsed).toEqual(model);
    expect(parseCalibration("not json")).toBeNull();
    expect(parseCalibration(null)).toBeNull();
  });

  it("uses the median of collected features", () => {
    const median = medianFeature([feature(0.1, 0.2), feature(0.9, 0.8), feature(0.2, 0.3)]);

    expect(median?.h).toBeCloseTo(0.2, 5);
    expect(median?.v).toBeCloseTo(0.3, 5);
  });

  it("clamps mapped points to the viewport", () => {
    const model: CalibrationModel = {
      x: [-0.5, 2, 0],
      y: [-0.5, 0, 2],
      samples: 5,
      rms: 0,
    };

    expect(mapGaze(feature(1, 1), model)).toEqual({ x: 1, y: 1 });
    expect(mapGaze(feature(0, 0), model)).toEqual({ x: 0, y: 0 });
  });
});

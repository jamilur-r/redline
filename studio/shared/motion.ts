import type { VisualMotion } from "./types.ts";

export interface MotionFrames {
  fromScale: number;
  toScale: number;
  fromX: number;
  toX: number;
  fromY: number;
  toY: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function motionFrames(motion: VisualMotion): MotionFrames {
  const amount = Math.round(clamp(motion.amount, 1, 2) * 1000) / 1000;
  const room = Math.round((amount - 1) * 50 * 1000) / 1000;
  switch (motion.type) {
    case "zoom-out":
      return { fromScale: amount, toScale: 1, fromX: 0, toX: 0, fromY: 0, toY: 0 };
    case "pan-left":
      return {
        fromScale: amount,
        toScale: amount,
        fromX: room,
        toX: -room,
        fromY: 0,
        toY: 0,
      };
    case "pan-right":
      return {
        fromScale: amount,
        toScale: amount,
        fromX: -room,
        toX: room,
        fromY: 0,
        toY: 0,
      };
    case "still":
      return { fromScale: 1, toScale: 1.02, fromX: 0, toX: 0, fromY: 0, toY: 0 };
    default:
      return { fromScale: 1, toScale: amount, fromX: 0, toX: 0, fromY: 0, toY: 0 };
  }
}

export function motionStyle(
  motion: VisualMotion,
  progress: number,
): { transform: string; transformOrigin: string } {
  const p = clamp(progress, 0, 1);
  const frames = motionFrames(motion);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  const scale = round(frames.fromScale + (frames.toScale - frames.fromScale) * p);
  const x = round(frames.fromX + (frames.toX - frames.fromX) * p);
  const y = round(frames.fromY + (frames.toY - frames.fromY) * p);
  return {
    transform: `translate(${x}%, ${y}%) scale(${scale})`,
    transformOrigin: `${clamp(motion.focusX, 0, 1) * 100}% ${
      clamp(motion.focusY, 0, 1) * 100
    }%`,
  };
}

export function motionLabel(motion: VisualMotion): string {
  if (motion.type === "zoom-in") return "Zoom in";
  if (motion.type === "zoom-out") return "Zoom out";
  if (motion.type === "pan-left") return "Pan left";
  if (motion.type === "pan-right") return "Pan right";
  return "Still";
}

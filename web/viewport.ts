export type View = { x: number; y: number; scale: number };
export type Size = { width: number; height: number };
type Point = { x: number; y: number };

export function move(view: View, from: Point, to: Point, factor: number): View {
  const scale = Math.min(4, Math.max(Math.min(view.scale, 0.1), view.scale * factor));
  return {
    x: to.x - (from.x - view.x) * scale / view.scale,
    y: to.y - (from.y - view.y) * scale / view.scale,
    scale,
  };
}

export function fit(map: Size, frame: Size, least = 0): View {
  const scale = Math.min(1, Math.max(least, Math.min(frame.width / map.width, frame.height / map.height)));
  return {
    x: Math.max(0, (frame.width - map.width * scale) / 2),
    y: Math.max(0, (frame.height - map.height * scale) / 2),
    scale,
  };
}

export const sideways = "(orientation: landscape) and (min-width: 30rem) and (max-height: 30rem) and (pointer: coarse)";

export function uprightWidth() {
  return matchMedia(sideways).matches ? Math.min(screen.width, screen.height) : innerWidth;
}

export const leastTitle = 10;
export const titleSize = 24;
export const leastScale = leastTitle / titleSize;
export const compactScale = leastTitle / 16;

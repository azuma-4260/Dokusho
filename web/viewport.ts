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

export function fit(map: Size, frame: Size): View {
  const scale = Math.min(1, frame.width / map.width, frame.height / map.height);
  return {x: (frame.width - map.width * scale) / 2, y: (frame.height - map.height * scale) / 2, scale};
}

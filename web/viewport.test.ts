import { move } from "./viewport.ts";

const start = { x: 10, y: -50, scale: 1 };
const center = { x: 100, y: 150 };
const pinch = move(start, center, { x: 120, y: 140 }, 2);
if (pinch.x !== -60 || pinch.y !== -260 || pinch.scale !== 2) {
  throw new Error("拡大したときに指の中点から命題がずれました");
}
const drag = move(pinch, center, { x: 120, y: 140 }, 1);
if (drag.x !== -40 || drag.y !== -270 || drag.scale !== 2) {
  throw new Error("ドラッグの移動量か倍率が異なります");
}

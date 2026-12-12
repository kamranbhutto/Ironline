/** Demo data: the enclosure cover's flat pattern (a 300 × 200 cover with 25 mm flanges and 4 PEM holes). */
import { flatFromDxf, type DxfEntity } from "@ironline/shared";

export function demoCoverFlat() {
  const f = 25, L = 300, W = 200;
  // Cross-shaped outline: the cover with a flange on each side, corners notched for bending.
  const outline = [
    [f, 0], [f + L, 0], [f + L, f], [2 * f + L, f], [2 * f + L, f + W], [f + L, f + W], [f + L, 2 * f + W],
    [f, 2 * f + W], [f, f + W], [0, f + W], [0, f], [f, f],
  ].map(([x, y]) => ({ x: x!, y: y! }));
  const holes: DxfEntity[] = [[f + 20, f + 20], [f + L - 20, f + 20], [f + L - 20, f + W - 20], [f + 20, f + W - 20]].map(([x, y]) => ({ type: "CIRCLE", center: { x: x!, y: y! }, radius: 2.7 }));
  return { ...flatFromDxf({ header: { $INSUNITS: 4 }, entities: [{ type: "LWPOLYLINE", shape: true, vertices: outline }, ...holes] }), fileName: "DMW-2210-flat.dxf" };
}

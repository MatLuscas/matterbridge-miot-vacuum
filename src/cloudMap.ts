/**
 * Current room from the Xiaomi cloud map (optional, only for robots of the Xiaomi Miot integration):
 * xiaomi_miot.request_xiaomi_api returns a signed URL to the map file, whose fields hold
 * the robot position (axes swapped against the room polygons) and one polygon per room_id.
 */
export interface MapPolygon {
  id: number;
  data: number[];
}

/** room_id under the robot, undefined if the position is unknown or outside every room. */
export function roomFromMap(map: unknown): number | undefined {
  const fields = (map as { fields?: unknown[] } | undefined)?.fields;
  if (!Array.isArray(fields)) return undefined;
  const position: unknown = fields[2];
  if (typeof position !== 'string') return undefined;
  let raw: { x?: number; y?: number };
  try {
    raw = JSON.parse(position) as { x?: number; y?: number };
  } catch {
    return undefined;
  }
  // 0/0 means unknown, e.g. right after a station command
  if (raw.x == null || raw.y == null || (raw.x === 0 && raw.y === 0)) return undefined;
  const x = raw.y;
  const y = raw.x;
  const polygons = (fields.find((f) => Array.isArray(f) && (f as MapPolygon[])[0]?.data) ?? []) as MapPolygon[];
  return polygons.find((p) => inside(x, y, p.data))?.id;
}

function inside(x: number, y: number, flat: number[]): boolean {
  let hit = false;
  for (let i = 0, j = flat.length - 2; i < flat.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [flat[i], flat[i + 1], flat[j], flat[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

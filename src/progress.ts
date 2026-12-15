/** Pure progress list for ServiceArea.progress: which room is waiting, being cleaned or done. */
import { ServiceArea } from 'matterbridge/matter/clusters';

const Status = ServiceArea.OperationalStatus;

export function startProgress(areas: number[]): ServiceArea.Progress[] {
  return areas.map((areaId) => ({ areaId, status: Status.Pending }));
}

/** The robot is in `room` now: that room is Operating, the one it left is Completed. */
export function enterRoom(progress: ServiceArea.Progress[], room: number, allRooms: number[]): ServiceArea.Progress[] {
  let list = progress;
  if (!list.some((p) => p.areaId === room)) {
    // Started elsewhere (vendor app, schedule) with other rooms than expected: assume the whole flat.
    const seen = new Map(list.map((p) => [p.areaId, p]));
    list = allRooms.map((areaId) => seen.get(areaId) ?? { areaId, status: Status.Pending });
  }
  return list.map((p) => {
    if (p.areaId === room) return { ...p, status: Status.Operating };
    return p.status === Status.Operating ? { ...p, status: Status.Completed } : p;
  });
}

export function finishProgress(progress: ServiceArea.Progress[]): ServiceArea.Progress[] {
  return progress.map((p) => (p.status === Status.Operating ? { ...p, status: Status.Completed } : p));
}

/** Rooms of a task: the list stored in Home Assistant, else the selection in Apple Home, else all rooms. */
export function taskRooms(stored: string | undefined, selected: number[], allRooms: number[]): number[] {
  let rooms: number[] = [];
  try {
    const parsed: unknown = stored ? JSON.parse(stored) : [];
    if (Array.isArray(parsed)) rooms = parsed.map(Number).filter((id) => allRooms.includes(id));
  } catch {
    // not a list
  }
  if (!rooms.length) rooms = selected;
  return rooms.length ? rooms : allRooms;
}

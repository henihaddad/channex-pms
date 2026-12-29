import { LISTINGS } from "./data";
import type { PlacedProperty } from "./stays";

/** The places of the sample as they are stored, with made-up ids. */
export const places: PlacedProperty[] = LISTINGS.map((l) => {
  const rooms = l.roomTypes ?? [
    { title: l.title, countOfRooms: 1, occAdults: l.sleeps, baseMinor: l.baseMinor, unitNames: [] },
  ];
  return {
    ...{ key: l.key, listing: l, id: l.key, remote: null },
    roomTypes: rooms.map((r) => ({
      ...{ id: `${l.key}:${r.title}`, planId: `${l.key}:${r.title}:plan`, title: r.title },
      ...{ sleeps: r.occAdults, baseMinor: r.baseMinor },
      units: Array.from({ length: r.countOfRooms }, (_, i) => `${l.key}:${r.title}:${String(i)}`),
    })),
  };
});

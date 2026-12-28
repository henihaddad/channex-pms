/** A point on the map, in degrees, as text: it is looked up and linked to, never calculated with. */
export interface Spot {
  lat: string;
  lng: string;
}

const NUMBER = String.raw`[-+]?\d{1,3}(?:\.\d+)?`;
/** The ways a map hands over a point: the place itself before the middle of the view. */
const SHAPES = [
  // a Google Maps address of a place: …!3d38.7126!4d-9.1293
  new RegExp(String.raw`!3d(${NUMBER})!4d(${NUMBER})`),
  // OpenStreetMap with a marker: ?mlat=38.7126&mlon=-9.1293
  new RegExp(String.raw`[?&]mlat=(${NUMBER})&mlon=(${NUMBER})`),
  // a search for the numbers: ?q=38.7126,-9.1293 or &query=38.7126%2C-9.1293
  new RegExp(String.raw`[?&](?:q|query|ll|destination)=(${NUMBER})(?:,|%2C)\+?(${NUMBER})`, "i"),
  // the middle of what Google Maps shows: /@38.7126,-9.1293,17z
  new RegExp(String.raw`@(${NUMBER}),(${NUMBER})`),
  // OpenStreetMap's view: #map=17/38.7126/-9.1293
  new RegExp(String.raw`#map=\d+(?:\.\d+)?/(${NUMBER})/(${NUMBER})`),
  // the two numbers themselves, as every map copies them
  new RegExp(String.raw`^\(?(${NUMBER})°?\s*[,;\s]\s*(${NUMBER})°?\)?$`),
];

/** "38.712600" → "38.7126", "+9" → "9": one way to write a number. */
const tidy = (n: string): string => String(Number(n));

/**
 * The point a host pasted: two numbers ("38.71263, -9.12931") or the address of a map page.
 * An empty text is none; one that names no point on Earth is `undefined`, for the form to say so.
 */
export function parseSpot(text: string): Spot | null | undefined {
  const s = text.trim();
  if (s === "") return null;
  for (const shape of SHAPES) {
    const m = shape.exec(s);
    if (!m) continue;
    const [lat, lng] = [tidy(m[1]!), tidy(m[2]!)];
    return Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180 ? { lat, lng } : undefined;
  }
  return undefined;
}

/** A point as it is shown and typed back in. */
export const spotText = (spot: Spot): string => `${spot.lat}, ${spot.lng}`;

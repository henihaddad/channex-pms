import type { Crypto } from "../identity/ports.js";
import type { Clock } from "../shared/clock.js";
import { latinDigits } from "../shared/digits.js";
import { Id } from "../shared/id.js";
import { Money } from "../shared/money.js";
import { DomainError, err, ok, type Result } from "../shared/result.js";
import { parseAmount } from "../shared/typed-amount.js";
import { isTimeZone } from "../shared/zone-time.js";
import { DEFAULT_HORIZON_DAYS, seedHorizon } from "../inventory/horizon.js";
import type { PropertyRepository } from "./ports.js";
import type {
  PropertyInput,
  PropertyRecord,
  PropertyTemplate,
  RatePlanRecord,
  RoomTypeRecord,
  UnitRecord,
} from "./types.js";

export interface CreatePropertyDeps {
  repo: PropertyRepository;
  clock: Clock;
  orgId: Id;
  horizonDays?: number;
  /** Random token + sealing for the webhook receiver credentials (spec 05 §5.5.1). */
  webhookCredentials: () => Promise<{ token: string; secretSealed: string }>;
}

/** What the address the channel manager calls is known by: a token, and a secret sealed for storage. */
export async function webhookCredentials(
  crypto: Pick<Crypto, "randomToken" | "seal">,
): Promise<{ token: string; secretSealed: string }> {
  return {
    token: crypto.randomToken(24),
    secretSealed: await crypto.seal(crypto.randomToken(32)),
  };
}

export interface CreatedProperty {
  property: PropertyRecord;
  roomTypes: RoomTypeRecord[];
  units: UnitRecord[];
  ratePlans: RatePlanRecord[];
  seededCells: number;
}

/**
 * Create a property with its inventory (spec 03 §3.2, MODEL-1, INV-11):
 * a single_unit property gets exactly one system-managed room type and unit,
 * invisible in the UI; multi_unit and hotel get what the wizard specified.
 * Rate plans are seeded for the horizon so the calendar is never empty.
 */
/** A single rental sleeps 1–50 guests; anything else (or nothing) falls back to two. */
function singleUnitSleeps(sleeps: number | undefined): number {
  return sleeps !== undefined && Number.isInteger(sleeps) && sleeps >= 1 && sleeps <= 50
    ? sleeps
    : 2;
}
const besides = (children = 0): number =>
  Number.isInteger(children) ? Math.min(Math.max(children, 0), 50) : 0;

/**
 * The first name that comes twice, however it is spaced or capitalised. The rooms of a property and
 * the rates of a room are told apart by their names: in a price file, on a channel's mapping screen
 * and by whoever answers the phone.
 */
export function repeatedName(names: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const key = plainName(name);
    if (seen.has(key)) return name.trim();
    seen.add(key);
  }
  return null;
}

export const plainName = (name: string): string =>
  name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en");

function namedTwice(input: PropertyInput): DomainError | null {
  const room =
    input.kind === "single_unit" ? null : repeatedName(input.roomTypes!.map((r) => r.title));
  if (room) return new DomainError("property.same_room", `Two room types are called ${room}`);
  const plans = input.ratePlans ?? [];
  for (const of of new Set(plans.map((p) => p.roomTypeTitle))) {
    const rate = repeatedName(plans.filter((p) => p.roomTypeTitle === of).map((p) => p.title));
    if (rate)
      return new DomainError("property.same_rate", `Two rates of a room are called ${rate}`);
  }
  return null;
}

export async function createProperty(
  deps: CreatePropertyDeps,
  input: PropertyInput,
): Promise<Result<CreatedProperty>> {
  if (!/^[A-Z]{3}$/.test(input.currency))
    return err(new DomainError("property.currency", "Currency must be an ISO 4217 code"));
  if (!isTimeZone(input.timezone))
    return err(new DomainError("property.timezone", "The time zone must be one of the IANA list"));
  if (input.kind !== "single_unit" && (!input.roomTypes || input.roomTypes.length === 0)) {
    return err(
      new DomainError(
        "property.room_types",
        "multi_unit and hotel properties need at least one room type",
      ),
    );
  }
  const twice = namedTwice(input);
  if (twice) return err(twice);
  const property: PropertyRecord = {
    id: Id.next(),
    orgId: deps.orgId,
    kind: input.kind,
    title: input.title,
    currency: input.currency,
    timezone: input.timezone,
    state: "draft",
  };
  await deps.repo.insertProperty({
    ...property,
    address: input.address ?? {},
    settings: input.settings ?? {},
  });
  if (input.groupIds?.length) await deps.repo.addToGroups(property.id, input.groupIds);

  const roomTypes: RoomTypeRecord[] = [];
  const units: UnitRecord[] = [];
  const specs =
    input.kind === "single_unit"
      ? [
          {
            title: input.title,
            countOfRooms: 1,
            occAdults: singleUnitSleeps(input.sleeps),
            occChildren: besides(input.sleepsChildren),
            unitNames: [input.title],
            system: true,
          },
        ]
      : input.roomTypes!.map((r) => ({ ...r, system: false }));
  for (const spec of specs) {
    const rt: RoomTypeRecord = {
      id: Id.next(),
      propertyId: property.id,
      title: spec.title,
      countOfRooms: spec.countOfRooms,
      occAdults: spec.occAdults,
      occChildren: spec.occChildren,
      occInfants: 0,
      maxOccupancy: spec.occAdults + spec.occChildren,
      defaultOccupancy: spec.occAdults,
      isSystemManaged: spec.system,
    };
    await deps.repo.insertRoomType(rt);
    roomTypes.push(rt);
    const names = spec.unitNames?.length
      ? spec.unitNames
      : Array.from({ length: spec.countOfRooms }, (_, i) => `${spec.title} ${String(i + 1)}`);
    if (names.length !== spec.countOfRooms)
      return err(
        new DomainError(
          "property.units",
          `${spec.title}: ${String(names.length)} unit names for ${String(spec.countOfRooms)} rooms`,
        ),
      );
    for (const name of names) {
      const u: UnitRecord = {
        id: Id.next(),
        propertyId: property.id,
        roomTypeId: rt.id,
        name,
        isSystemManaged: spec.system,
      };
      await deps.repo.insertUnit(u);
      units.push(u);
    }
  }

  const ratePlans: RatePlanRecord[] = [];
  let seededCells = 0;
  const horizon = deps.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const today = deps.clock.today(input.timezone);
  const planSpecs = input.ratePlans?.length
    ? input.ratePlans
    : [{ title: "Standard", baseRateMinor: startingPrice(input.currency) }];
  for (const spec of planSpecs) {
    const rt = spec.roomTypeTitle
      ? roomTypes.find((r) => r.title === spec.roomTypeTitle)
      : roomTypes[0];
    if (!rt)
      return err(
        new DomainError(
          "property.rate_plan_room_type",
          `Rate plan ${spec.title}: unknown room type ${spec.roomTypeTitle ?? ""}`,
        ),
      );
    const rp: RatePlanRecord = {
      id: Id.next(),
      propertyId: property.id,
      roomTypeId: rt.id,
      title: spec.title,
      currency: spec.currency ?? input.currency,
      parentRatePlanId: null,
    };
    await deps.repo.insertRatePlan(rp);
    ratePlans.push(rp);
    const cells = seedHorizon(rp.id, today, horizon, {
      rate: spec.baseRateMinor,
      minStay: spec.minStay ?? 1,
      stopSell: false,
      closedToArrival: false,
      closedToDeparture: false,
    });
    await deps.repo.seedRateCells(property.id, cells);
    seededCells += cells.length;
  }
  for (const rt of roomTypes)
    await deps.repo.seedAvailability(
      property.id,
      rt.id,
      today.toString(),
      horizon,
      rt.countOfRooms,
    );
  const creds = await deps.webhookCredentials();
  await deps.repo.setWebhookCredentials(property.id, creds.token, creds.secretSealed);
  return ok({ property, roomTypes, units, ratePlans, seededCells });
}

/** Templates make listing #40 take three minutes (spec 03 §3.2): apply a saved bundle, override the specifics. */
export function fromTemplate(
  template: PropertyTemplate,
  overrides: Pick<PropertyInput, "title" | "address" | "groupIds"> & Partial<PropertyInput>,
): PropertyInput {
  return { ...template.payload, ...overrides };
}

/** Clone: the source property's shape as a template with a new title. */
export function cloneInput(source: PropertyInput, title: string): PropertyInput {
  return { ...source, title };
}

/**
 * The price of a night where nobody has given one yet, in minor units: 100 of the currency, or
 * 10,000 of a currency without decimals. A hundred yen would be sixty cents.
 */
export const startingPrice = (currency: string): number =>
  Money.fromUnits(Money.exponent(currency) === 0 ? 10_000 : 100, currency).minor;

/** What a row leaves empty comes from the template, and what that does not say from the company. */
export interface CsvDefaults {
  currency: string;
  timezone: string;
  template?: PropertyTemplate["payload"] | undefined;
}

type Rate = NonNullable<PropertyInput["ratePlans"]>[number];

/**
 * One row of a file of listings. One that can't be read is refused by the name of its column
 * (`import.<column>`, or `import.rooms`), with what stands there.
 */
export function fromCsvRow(
  row: Record<string, string>,
  defaults: CsvDefaults,
): Result<PropertyInput> {
  const said = (column: string) => row[column]?.trim() ?? "";
  const no = (column: string, text = said(column)) =>
    err(new DomainError(`import.${column}`, `invalid ${column} "${text}"`, { text }));

  const title = said("title");
  if (!title) return no("title");
  const kind = said("kind") || defaults.template?.kind || "single_unit";
  if (kind !== "single_unit" && kind !== "multi_unit" && kind !== "hotel") return no("kind");
  // a template of another shape has neither the rooms nor the rates of this one
  const shape =
    (defaults.template?.kind === "single_unit") === (kind === "single_unit")
      ? defaults.template
      : undefined;
  if (kind !== "single_unit" && !shape?.roomTypes?.length) return no("rooms", kind);

  const currency = (
    said("currency") ||
    defaults.template?.currency ||
    defaults.currency
  ).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return no("currency", currency);
  const timezone = said("timezone") || defaults.timezone;
  if (!isTimeZone(timezone)) return no("timezone", timezone);

  const price = said("base_rate") ? parseAmount(said("base_rate"), currency) : undefined;
  if (price === null) return no("base_rate");
  const nights = said("min_stay") ? Number(latinDigits(said("min_stay"))) : undefined;
  if (nights !== undefined && !(Number.isInteger(nights) && nights >= 1 && nights <= 365))
    return no("min_stay");

  const rates: Array<Partial<Rate> & { title: string }> = shape?.ratePlans?.length
    ? shape.ratePlans
    : [{ title: "Standard" }];
  return ok({
    ...shape,
    title,
    kind,
    currency,
    timezone,
    address: { city: said("city"), country: said("country") },
    ratePlans: rates.map((r) => ({
      ...r,
      // the template's price is one in its own currency
      baseRateMinor:
        price ??
        (shape?.currency === currency ? r.baseRateMinor : undefined) ??
        startingPrice(currency),
      minStay: nights ?? r.minStay ?? 1,
    })),
  });
}

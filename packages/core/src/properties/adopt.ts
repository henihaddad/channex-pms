import type { ImportedProperty } from "../connectivity/port.js";
import { MAX_DERIVATION_DEPTH, type DerivedOption } from "../inventory/derive.js";
import { Id } from "../shared/id.js";
import { ok, type Result } from "../shared/result.js";
import { zoneOfCountry } from "../shared/zone-of-country.js";
import { localRatePlanTitle } from "./plan-titles.js";
import { createProperty, plainName, type CreatePropertyDeps } from "./service.js";
import type { PropertyRecord } from "./types.js";

type RemotePlan = ImportedProperty["ratePlans"][number];
interface Pair {
  local: Id;
  remote: string;
}

export interface AdoptedProperty {
  property: PropertyRecord;
  roomTypes: Pair[];
  /** Without a plan there is one here that the provider does not have yet, and no pair for it. */
  ratePlans: Pair[];
}

/** Each its own name: the second "Double" is "Double 2", unless another one is called that. */
export function namesOfTheirOwn(names: readonly string[]): string[] {
  const taken = new Set(names.map(plainName));
  const seen = new Set<string>();
  return names.map((raw) => {
    let name = raw.trim();
    for (let n = 2; seen.has(plainName(name)); n += 1) {
      const next = `${raw.trim()} ${String(n)}`;
      if (!taken.has(plainName(next))) name = next;
    }
    seen.add(plainName(name));
    return name;
  });
}

/**
 * The parent a plan follows here as it does there: of the same room, in the same money, and not in
 * too long a chain. Any other plan has prices of its own from now on, beginning with today's.
 */
function parentsOf(plans: readonly RemotePlan[]): Map<string, { id: string; by: DerivedOption }> {
  const byId = new Map(plans.map((p) => [p.id, p]));
  const out = new Map<string, { id: string; by: DerivedOption }>();
  for (const p of plans) {
    const parent = byId.get(p.parentRatePlanId ?? "");
    if (!p.follows || !parent) continue;
    if (parent.roomTypeId === p.roomTypeId && parent.currency === p.currency)
      out.set(p.id, { id: parent.id, by: p.follows });
  }
  const depth = (id: string, seen: number): number => {
    const next = out.get(id);
    return next && seen <= MAX_DERIVATION_DEPTH ? depth(next.id, seen + 1) : seen;
  };
  for (const p of plans) if (depth(p.id, 0) > MAX_DERIVATION_DEPTH) out.delete(p.id);
  return out;
}

/**
 * Take over a property that already lives on the provider (Q7, spec 05 §5.3a): its rooms and rates
 * under the names they have, each with what it is called there. The calendar stays empty: its
 * nights come from the provider as well, and until they are read there is no price to make up.
 */
export async function adoptProperty(
  deps: Omit<CreatePropertyDeps, "horizonDays">,
  imp: ImportedProperty,
): Promise<Result<AdoptedProperty>> {
  const flat = imp.roomTypes.length === 1 && imp.roomTypes[0]!.countOfRooms === 1;
  const roomNames = namesOfTheirOwn(imp.roomTypes.map((r) => r.title));
  const room = new Map(imp.roomTypes.map((r, i) => [r.id, { ...r, name: roomNames[i]! }]));
  // a plan of a room that is not in the list belongs to nothing that can be sold
  const plans = imp.ratePlans.filter((p) => room.has(p.roomTypeId));
  const names = new Map<string, string>();
  for (const { id } of imp.roomTypes) {
    const own = plans.filter((p) => p.roomTypeId === id);
    const plain = own.map((p) => localRatePlanTitle(p.title, room.get(id)!.title));
    namesOfTheirOwn(plain).forEach((name, i) => names.set(own[i]!.id, name));
  }
  const parents = parentsOf(plans);
  const own = plans.filter((p) => !parents.has(p.id));
  const currencies = new Set(plans.map((p) => p.currency));

  const created = await createProperty(
    { ...deps, horizonDays: 0 },
    {
      title: imp.property.title,
      kind: flat ? "single_unit" : "multi_unit",
      // what its rates are in is what its guests pay
      currency: currencies.size === 1 ? plans[0]!.currency : imp.property.currency,
      timezone: imp.property.timezone ?? zoneOfCountry(imp.property.address?.country),
      ...(imp.property.address ? { address: imp.property.address } : {}),
      ...(flat
        ? {
            sleeps: imp.roomTypes[0]!.occAdults,
            sleepsChildren: imp.roomTypes[0]!.occChildren,
          }
        : {
            roomTypes: [...room.values()].map((r) => ({
              title: r.name,
              countOfRooms: r.countOfRooms,
              occAdults: r.occAdults,
              occChildren: r.occChildren,
            })),
          }),
      ratePlans: own.map((p) => ({
        title: names.get(p.id)!,
        // the one room of a flat has the name of the flat
        ...(flat ? {} : { roomTypeTitle: room.get(p.roomTypeId)!.name }),
        currency: p.currency,
        baseRateMinor: 0,
      })),
    },
  );
  if (!created.ok) return created;
  const { property } = created.value;
  const local = new Map(own.map((p, i) => [p.id, created.value.ratePlans[i]!]));
  // parents first, however long the chain
  let left = plans.filter((p) => parents.has(p.id));
  while (left.length > 0) {
    const next = left.filter((p) => local.has(parents.get(p.id)!.id));
    for (const p of next) {
      const { id: parentId, by } = parents.get(p.id)!;
      const parent = local.get(parentId)!;
      const plan = {
        id: Id.next(),
        propertyId: property.id,
        roomTypeId: parent.roomTypeId,
        title: names.get(p.id)!,
        currency: p.currency,
        parentRatePlanId: parent.id,
      };
      await deps.repo.insertRatePlan({ ...plan, derivedOption: by });
      local.set(p.id, plan);
    }
    left = left.filter((p) => !next.includes(p));
  }
  return ok({
    property,
    roomTypes: imp.roomTypes.map((r, i) => ({
      local: created.value.roomTypes[i]!.id,
      remote: r.id,
    })),
    ratePlans: plans.map((p) => ({ local: local.get(p.id)!.id, remote: p.id })),
  });
}

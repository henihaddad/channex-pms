import { evaluateOwnRows, type Permission } from "@pms/authz";
import { DrizzleIdentityRepository, heldGrants } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

export interface Person {
  id: string;
  name: string;
  roleKey: string | null;
}

/**
 * Who of the team may do something at all, for a list to pick from when a job is given to somebody:
 * those who only ever do their own (`⊙`, spec 02 §2.4) before the ones who run the board.
 */
export async function peopleWho(ctx: ActorCtx, permission: Permission): Promise<Person[]> {
  const now = (await container()).clock.now().toString();
  const graph = { orgId: ctx.orgId, groupProperties: new Map<string, Set<string>>() };
  const may = (await new DrizzleIdentityRepository(ctx.tx).listPeople()).flatMap((p) => {
    const d = evaluateOwnRows({ grants: heldGrants(p.grants), permission, graph, now });
    const person = { id: p.id, name: p.name, roleKey: p.grants[0]?.roleKey ?? null };
    return d.allow ? [{ person, own: Boolean(d.rowFilter) }] : [];
  });
  return [...may.filter((m) => m.own), ...may.filter((m) => !m.own)].map((m) => m.person);
}

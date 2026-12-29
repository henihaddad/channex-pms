import { Id, type Id as IdT, type LocalDate } from "@pms/core";
import { DrizzleOperationsRepository, schema, sql, type Tx } from "@pms/db";
import { identity } from "../auth-flows";

/** Who works at the sample company beside its host, what each of them may do, and since when. */
const PEOPLE = {
  sofia: { name: "Sofia Matos", roleKey: "guest_relations", daysAgo: 418 },
  miguel: { name: "Miguel Faria", roleKey: "finance", daysAgo: 361 },
  ana: { name: "Ana Marques", roleKey: "cleaner", daysAgo: 655 },
  rui: { name: "Rui Tavares", roleKey: "cleaner", daysAgo: 640 },
  ines: { name: "Inês Lopes", roleKey: "cleaner", daysAgo: 522 },
} as const;
const FATIMA = { name: "Fátima Duarte", roleKey: "cleaner", daysAgo: 143 } as const;
type Member = keyof typeof PEOPLE;
/** The user of each of them. */
export type Team = Record<Member | "fatima", string>;

/** The roles that sign in with a password, which `seedLogins` gives them. */
export const STAFF = [...new Set(Object.values(PEOPLE).map((p) => p.roleKey))];

const CREWS: ReadonlyArray<{
  name: string;
  serviceArea: string;
  lat: string;
  lng: string;
  members: readonly Member[];
}> = [
  {
    ...{ name: "Lisbon crew", serviceArea: "Lisbon, Cascais, Sintra, Ericeira" },
    ...{ lat: "38.7223", lng: "-9.1393", members: ["ana", "rui"] },
  },
  {
    ...{ name: "Porto crew", serviceArea: "Porto", lat: "41.1496", lng: "-8.6109" },
    members: ["ines"],
  },
];

/** The host's colleagues, those who clean in their crews, and one of these without an account. */
export async function seedTeam(
  tx: Tx,
  { orgId, userId, today }: { orgId: string; userId: string; today: LocalDate },
): Promise<Team> {
  const people = Object.entries(PEOPLE).map(([key, p]) => ({
    ...{ ...p, key: key as Member, id: Id.next() },
    // no two samples share an address
    email: `${p.name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(" ", ".")}+${orgId.slice(-6)}@example.com`,
  }));
  await tx.insert(schema.user).values(people.map(({ id, name, email }) => ({ id, name, email })));
  await tx.insert(schema.orgMembership).values(people.map((p) => ({ userId: p.id, orgId })));
  await tx.insert(schema.grant).values(
    people.map((p) => ({
      ...{ id: Id.next(), orgId, subjectType: "user", subjectId: p.id, roleKey: p.roleKey },
      ...{ scopeType: "organization", scopeId: orgId, createdBy: userId },
    })),
  );
  // their link opens their cleans in Portuguese (spec 08 §8.7a)
  const fatima = await (
    await identity(tx)
  ).addByLink({
    ...{ orgId: orgId as IdT, name: FATIMA.name, locale: "pt", roleKey: FATIMA.roleKey },
    ...{ phone: null, email: null, addedBy: userId as IdT },
  });
  if (!fatima.ok) throw fatima.error;
  await joined(tx, orgId, [
    ...people.map((p) => ({ id: p.id, day: today.minusDays(p.daysAgo).toString() })),
    { id: fatima.value.user.id, day: today.minusDays(FATIMA.daysAgo).toString() },
  ]);
  const idOf = Object.fromEntries(people.map((p) => [p.key, p.id])) as unknown as Record<
    Member,
    string
  >;
  const ops = new DrizzleOperationsRepository(tx, orgId);
  for (const { members, ...crew } of CREWS) {
    const id = Id.next();
    await ops.insertCrew({ id, ...crew });
    for (const who of members) await ops.addCrewMember(id, idOf[who]);
  }
  return { ...idOf, fatima: fatima.value.user.id };
}

/** Everybody came on a day of their own, and not all of them the minute this ran. */
async function joined(
  tx: Tx,
  orgId: string,
  people: ReadonlyArray<{ id: string; day: string }>,
): Promise<void> {
  const who = sql`jsonb_to_recordset(${JSON.stringify(people)}::jsonb) as x(id uuid, day date)`;
  const at = sql`(x.day + time '09:20') at time zone 'Europe/Lisbon'`;
  await tx.execute(sql`update "user" u set created_at = ${at} from ${who} where u.id = x.id`);
  for (const [table, whose] of [
    [sql`org_membership`, sql`t.user_id`],
    [sql`"grant"`, sql`t.subject_id`],
    [sql`personal_link`, sql`t.user_id`],
  ])
    await tx.execute(
      sql`update ${table} t set created_at = ${at} from ${who} where ${whose} = x.id and t.org_id = ${orgId}`,
    );
}

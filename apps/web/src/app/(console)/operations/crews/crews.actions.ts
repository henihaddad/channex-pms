"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { CleaningHabits } from "@pms/core";
import type { FollowedRegular } from "@pms/db";
import {
  addCrew,
  changeCrew,
  crewMember,
  crewsPage,
  LIST_KINDS,
  saveHabits,
  saveList,
  type CrewChange,
  type CrewsPage,
  type ListInput,
} from "@/server/crews";
import { linksView, type LinksView } from "@/server/links";
import { withPermission } from "@/server/with-permission";

/** Who cleans, how, and what is ticked off (spec 08 §8.6, §8.7), for the operations coordinator. */
const uuid = z.uuid();
const everywhere = { scope: "organization" as const };
const oneCrew = (i: { crewId: string }) => ({ kind: "crew", id: i.crewId });
const name = z.string().trim().min(1).max(80);
/** The board and Today show who cleans, and when. */
const changed = () => {
  revalidatePath("/operations/crews");
  revalidatePath("/operations");
};

export const loadCrewsPage = withPermission<[], CrewsPage & { links: LinksView }>(
  "turnover:read",
  { ...everywhere, audit: false },
  async (ctx) => ({ ...(await crewsPage(ctx)), links: await linksView(ctx) }),
);

export const addCrewAction = withPermission<[string], { crewId: string }>(
  "turnover:assign",
  { ...everywhere, schema: name, subject: (n) => ({ kind: "crew", id: n }) },
  async (ctx, n) => {
    const r = await addCrew(ctx, n);
    changed();
    return r;
  },
);

export const changeCrewAction = withPermission<[CrewChange], void>(
  "turnover:assign",
  {
    ...everywhere,
    schema: z.object({
      crewId: uuid,
      name: name.optional(),
      towns: z.array(z.string().trim().min(1).max(120)).max(500).optional(),
      away: z.boolean().optional(),
    }),
    subject: oneCrew,
  },
  async (ctx, i) => {
    await changeCrew(ctx, i);
    changed();
  },
);

export const crewMemberAction = withPermission<
  [{ crewId: string; userId: string; in: boolean }],
  void
>(
  "turnover:assign",
  {
    ...everywhere,
    schema: z.object({ crewId: uuid, userId: uuid, in: z.boolean() }),
    subject: oneCrew,
  },
  async (ctx, i) => {
    await crewMember(ctx, i);
    changed();
  },
);

const habits = z.object({
  minutes: z.int().min(15).max(720).optional(),
  every: z.int().min(0).max(60).optional(),
  who: uuid.nullable().optional(),
});
export const saveHabitsAction = withPermission<
  [{ propertyId: string | null; said: Partial<CleaningHabits> }],
  FollowedRegular
>(
  "turnover:assign",
  {
    ...everywhere,
    schema: z.object({ propertyId: uuid.nullable(), said: habits }),
    subject: (i) => ({ kind: "cleaning_habits", id: i.propertyId ?? "all" }),
  },
  async (ctx, i) => {
    const followed = await saveHabits(ctx, i.propertyId, i.said);
    changed();
    return followed;
  },
);

export const saveListAction = withPermission<[ListInput], void>(
  "checklist:manage",
  {
    ...everywhere,
    schema: z.object({
      taskType: z.enum([...LIST_KINDS, "departure"]),
      propertyId: uuid.nullable(),
      rows: z
        .array(
          z.object({
            key: z.string().max(200).optional(),
            label: z.string().max(300),
            requiresPhoto: z.boolean(),
          }),
        )
        .max(100),
    }),
    subject: (i) => ({ kind: "checklist", id: `${i.taskType}:${i.propertyId ?? "all"}` }),
  },
  async (ctx, i) => {
    await saveList(ctx, i);
    changed();
  },
);

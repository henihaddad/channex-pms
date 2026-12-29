"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isMailAddress, LINK_LANGUAGES, phoneDigits } from "@pms/core";
import type { FollowedRegular, LeftWork } from "@pms/db";
import {
  addPerson,
  anotherLink,
  changePerson,
  LINK_ROLES,
  mailTheirLink,
  removePerson,
  theirLink,
  type LinkToSend,
  type PersonInput,
} from "@/server/links";
import { withPermission } from "@/server/with-permission";

/**
 * People who work with a link of their own (spec 08 §8.7a, spec 02 RBAC-13). The link itself never
 * stands on the page: it is asked for when it is sent, so the activity log says who had it.
 */
type Answer<T> = (T & { error?: undefined }) | { error: string };
const refused = (error: string) => ({ error });
const everywhere = { scope: "organization" as const, refused };
const about = (kind: string) => (i: { userId: string }) => ({ kind, id: i.userId });
const one = z.object({ userId: z.uuid() });
const details = z.object({
  name: z.string().trim().min(1).max(80),
  roleKey: z.enum(LINK_ROLES),
  language: z.enum(LINK_LANGUAGES),
  phone: z
    .string()
    .refine((v) => phoneDigits(`+${v}`) === v)
    .nullable(),
  email: z.string().trim().refine(isMailAddress).nullable(),
  at: z.union([z.literal("all"), z.array(z.uuid()).max(5000)]).optional(),
});
/** The log says who it was and where they clean, never how they are reached. */
const known = ({ name, roleKey, language, at }: PersonInput) => ({ name, roleKey, language, at });
const changed = () => {
  revalidatePath("/operations/crews");
  revalidatePath("/operations");
};

export const addPersonAction = withPermission<
  [PersonInput & { crewId: string | null }],
  Answer<{ link: LinkToSend; theirs: number }>
>(
  "turnover:assign",
  {
    ...everywhere,
    schema: details.extend({ crewId: z.uuid().nullable() }),
    subject: () => ({ kind: "person_by_link", id: "new" }),
    auditInput: known,
  },
  async (ctx, i) => {
    const added = await addPerson(ctx, i);
    changed();
    return added;
  },
);

export const changePersonAction = withPermission<
  [PersonInput & { userId: string }],
  Answer<{ left: LeftWork | null; followed: FollowedRegular | null }>
>(
  "turnover:assign",
  {
    ...everywhere,
    schema: details.extend(one.shape),
    subject: about("person_by_link"),
    auditInput: known,
  },
  async (ctx, i) => {
    const done = await changePerson(ctx, i);
    changed();
    return done;
  },
);

export const theirLinkAction = withPermission<[{ userId: string }], Answer<{ link: LinkToSend }>>(
  "turnover:assign",
  { ...everywhere, schema: one, subject: about("personal_link") },
  async (ctx, i) => ({ link: await theirLink(ctx, i.userId) }),
);

export const mailLinkAction = withPermission<[{ userId: string }], Answer<{ email: string }>>(
  "turnover:assign",
  { ...everywhere, schema: one, subject: about("personal_link") },
  async (ctx, i) => ({ email: await mailTheirLink(ctx, i.userId) }),
);

export const newLinkAction = withPermission<[{ userId: string }], Answer<{ link: LinkToSend }>>(
  "turnover:assign",
  { ...everywhere, schema: one, subject: about("new_link") },
  async (ctx, i) => {
    const link = await anotherLink(ctx, i.userId);
    changed();
    return { link };
  },
);

export const removePersonAction = withPermission<[{ userId: string }], Answer<{ left: LeftWork }>>(
  "turnover:assign",
  { ...everywhere, schema: one, subject: about("gone_by_link") },
  async (ctx, i) => {
    const left = await removePerson(ctx, i.userId);
    changed();
    return { left };
  },
);

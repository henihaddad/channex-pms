"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import type { LeftWork } from "@pms/db";
import { LOCALES } from "@/i18n/request";
import {
  changeRole,
  invite,
  inviteAgain,
  removeMember,
  team,
  TEAM_ROLES,
  withdrawInvitation,
  type Team,
  type TeamRole,
} from "@/server/team";
import { withPermission } from "@/server/with-permission";

const PAGE = "/settings/members";
const refused = (error: string) => ({ error });
type Answer<T> = (T & { error?: undefined }) | { error: string };

/** Read loader: permission-checked and row-scoped, not audited (reads of non-PII are not events). */
export const loadTeam = withPermission<[], Team>(
  "member:read",
  { scope: "organization", audit: false },
  (ctx) => team(ctx),
);

const inviteSchema = z.object({
  email: z.email(),
  roleKey: z.enum(TEAM_ROLES),
  locale: z.enum(LOCALES),
});

export interface InviteState {
  error?: string;
  sent?: string;
}

export const inviteMember = withPermission<[InviteState, FormData], InviteState>(
  "member:invite",
  {
    scope: "organization",
    subject: () => ({ kind: "invitation", id: "new" }),
    auditInput: (_prev, fd) => ({ email: fd.get("email"), roleKey: fd.get("roleKey") }),
    refused,
  },
  async (ctx, _prev, fd) => {
    const t = await getTranslations("members");
    const asked = inviteSchema.safeParse(Object.fromEntries(fd));
    if (!asked.success) {
      const bad = asked.error.issues.some((i) => i.path[0] === "email");
      return { error: t(bad ? "errors.email" : "errors.pick") };
    }
    await invite(ctx, asked.data);
    revalidatePath(PAGE);
    return { sent: t("sent", { email: asked.data.email }) };
  },
);

export const changeRoleAction = withPermission<
  [{ grantId: string; roleKey: TeamRole }],
  Answer<{ left: LeftWork }>
>(
  "member:update_role",
  {
    scope: "organization",
    schema: z.object({ grantId: z.uuid(), roleKey: z.enum(TEAM_ROLES) }),
    subject: (i) => ({ kind: "grant", id: i.grantId }),
    refused,
  },
  async (ctx, i) => {
    const left = await changeRole(ctx, i.grantId, i.roleKey);
    revalidatePath(PAGE);
    return { left };
  },
);

export const removeMemberAction = withPermission<[{ grantId: string }], Answer<{ left: LeftWork }>>(
  "member:remove",
  {
    scope: "organization",
    schema: z.object({ grantId: z.uuid() }),
    subject: (i) => ({ kind: "grant", id: i.grantId }),
    refused,
  },
  async (ctx, i) => {
    const left = await removeMember(ctx, i.grantId);
    revalidatePath(PAGE);
    return { left };
  },
);

const aboutInvitation = {
  scope: "organization" as const,
  schema: z.object({ id: z.uuid() }),
  subject: (i: { id: string }) => ({ kind: "invitation", id: i.id }),
  refused,
};

export const inviteAgainAction = withPermission<[{ id: string }], Answer<{ email: string }>>(
  "member:invite",
  aboutInvitation,
  async (ctx, i) => {
    const email = await inviteAgain(ctx, i.id);
    revalidatePath(PAGE);
    return { email };
  },
);

export const withdrawInvitationAction = withPermission<[{ id: string }], Answer<{ email: string }>>(
  "member:invite",
  aboutInvitation,
  async (ctx, i) => {
    const email = await withdrawInvitation(ctx, i.id);
    revalidatePath(PAGE);
    return { email };
  },
);

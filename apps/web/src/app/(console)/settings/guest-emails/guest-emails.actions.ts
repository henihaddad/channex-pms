"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  exampleLetter,
  GUEST_LANGUAGES,
  GUEST_TEMPLATES,
  isMailAddress,
  isPhone,
  parseHostContact,
  type ExamplePlace,
  type HostContact,
} from "@pms/core";
import { DrizzleLetterheadRepository } from "@pms/db";
import { mailAddress } from "@pms/runtime";
import { container } from "@/server/container";
import { currentUserEmail } from "@/server/inbox";
import { portfolioToday } from "@/server/portfolio-day";
import { rightsOf } from "@/server/rights";
import { withPermission } from "@/server/with-permission";

export interface GuestEmailsPage {
  contact: HostContact;
  places: Array<ExamplePlace & { id: string }>;
  mayChange: boolean;
  /** Does this server send mail at all, and from which address. */
  sends: boolean;
  from: string;
  you: string | null;
  today: string;
  appUrl: string;
}

export const loadGuestEmails = withPermission<[], GuestEmailsPage>(
  "org:read",
  { scope: "organization", audit: false },
  async (ctx) => {
    const c = await container();
    const heads = new DrizzleLetterheadRepository(ctx.tx, ctx.orgId);
    return {
      contact: await heads.contact(),
      places: await heads.places(),
      mayChange: (await rightsOf(ctx))("org:update"),
      sends: c.mails,
      from: mailAddress(c.config.MAIL_FROM).address,
      you: await currentUserEmail(ctx),
      today: await portfolioToday(ctx),
      appUrl: c.config.NEXT_PUBLIC_APP_URL,
    };
  },
);

const contactInput = z.object({
  email: z.string().trim().max(254),
  phone: z.string().trim().max(40),
  signature: z.string().trim().max(80),
});
type ContactInput = z.infer<typeof contactInput>;

/** What is wrong with a typed contact; an empty field is a choice, not a mistake. */
const wrong = (i: ContactInput): Array<"email" | "phone"> => [
  ...(i.email && !isMailAddress(i.email) ? (["email"] as const) : []),
  ...(i.phone && !isPhone(i.phone) ? (["phone"] as const) : []),
];

export const saveGuestContact = withPermission<
  [ContactInput],
  { ok: true } | { ok: false; wrong: Array<"email" | "phone"> }
>(
  "org:update",
  {
    scope: "organization",
    subject: () => ({ kind: "organization", id: "guest_contact" }),
    schema: contactInput,
  },
  async (ctx, i) => {
    const bad = wrong(i);
    if (bad.length > 0) return { ok: false, wrong: bad };
    await new DrizzleLetterheadRepository(ctx.tx, ctx.orgId).saveContact(parseHostContact(i));
    revalidatePath("/settings/guest-emails");
    return { ok: true };
  },
);

const copyInput = z.object({
  template: z.enum(GUEST_TEMPLATES),
  changed: z.boolean(),
  language: z.enum(GUEST_LANGUAGES),
  propertyId: z.uuid(),
  contact: contactInput,
});

/** The example on the screen, in the mailbox of whoever asks: only ever to their own address. */
export const sendMeALetter = withPermission.outside<
  [z.infer<typeof copyInput>],
  { to: string; place: ExamplePlace; today: string } | null,
  { sentTo: string | null }
>(
  "org:read",
  {
    scope: "organization",
    subject: (i) => ({ kind: "mail_template", id: i.template }),
    schema: copyInput,
    redact: ["contact"],
  },
  async (ctx, i) => {
    const place = (await new DrizzleLetterheadRepository(ctx.tx, ctx.orgId).places()).find(
      (p) => p.id === i.propertyId,
    );
    const to = await currentUserEmail(ctx);
    return place && to
      ? {
          to,
          place: { ...place, contact: parseHostContact(i.contact) },
          today: await portfolioToday(ctx),
        }
      : null;
  },
  async (found, _after, i) => {
    const c = await container();
    if (!found || !c.mails) return { sentTo: null };
    const { today, place, to } = found;
    const appUrl = c.config.NEXT_PUBLIC_APP_URL;
    await c.mailer.send({
      to,
      ...exampleLetter(i.template, i.language, place, { today, appUrl, changed: i.changed }),
    });
    return { sentTo: to };
  },
);

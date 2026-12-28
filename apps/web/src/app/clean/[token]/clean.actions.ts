"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CLEANER_LANGUAGES } from "@pms/core";
import { DrizzleCleaningRepository } from "@pms/db";
import {
  cleanerPage,
  declineClean,
  reportFromClean,
  stepClean,
  tickClean,
  type CleanOutcome,
} from "@pms/jobs";
import type { BrowserSubscription } from "@/lib/phone-browser";
import { asCleaner, fromTheTeam, type AtWork } from "@/server/clean-link";
import { keepOn, subscriptionShape, switchOff, switchOn, type SwitchedOn } from "@/server/phone";
import { publicAction } from "@/server/public";

/**
 * What a cleaner does on their page (spec 08 §8.7a). Every call names the address, and through it
 * the person: a job that is not theirs is answered with "gone", whatever id the browser sends.
 */
const id = z.string().uuid();
const words = z.array(z.string().max(200)).max(200);
const ticked = z.object({ taskId: id, done: words, needed: words.optional() });
const step = z.object({
  taskId: id,
  to: z.enum(["accepted", "on_site", "done"]),
  done: words.optional(),
  needed: words.optional(),
});
const no = z.object({ taskId: id, why: z.string().max(2000).optional() });
const problem = z.object({
  taskId: id,
  what: z.string().trim().min(1).max(5000),
  photos: z.array(id).max(40),
});

const repo = ({ deps, tx, orgId }: AtWork) => new DrizzleCleaningRepository(tx, orgId, deps.crypto);

/** "I'll do it", "I'm there", "Finished", and back again when it was pressed by mistake. */
export const stepCleanAction = publicAction<[string, z.infer<typeof step>], CleanOutcome>(
  "cleaner_link",
  async (token, raw) => {
    const i = step.parse(raw);
    const r = await asCleaner(token, ({ deps, tx, orgId, cleaner }) =>
      stepClean(deps, tx, orgId, cleaner.id, i),
    );
    revalidatePath(`/clean/${token}`);
    return r ?? { ok: false, code: "gone" };
  },
);

/** "Yes" to everything that is new on the page. */
export const acceptAllAction = publicAction<[string], void>("cleaner_link", async (token) => {
  await asCleaner(token, async ({ deps, tx, orgId, cleaner }) => {
    const page = await cleanerPage(deps, tx, orgId, cleaner.id);
    for (const job of page?.jobs ?? [])
      if (job.state === "assigned")
        await stepClean(deps, tx, orgId, cleaner.id, { taskId: job.id, to: "accepted" });
  });
  revalidatePath(`/clean/${token}`);
});

/** Keeps what is ticked while the work goes on. */
export const tickCleanAction = publicAction<[string, z.infer<typeof ticked>], boolean>(
  "cleaner_link",
  async (token, raw) => {
    const i = ticked.parse(raw);
    return (
      (await asCleaner(token, ({ deps, tx, orgId, cleaner }) =>
        tickClean(deps, tx, orgId, cleaner.id, i),
      )) ?? false
    );
  },
);

/** "I can't": the clean is nobody's again and the team hears it at once (CLN-5). */
export const declineCleanAction = publicAction<[string, z.infer<typeof no>], boolean>(
  "cleaner_link",
  async (token, raw) => {
    const { taskId, why } = no.parse(raw);
    const said = await asCleaner(token, ({ deps, tx, orgId, cleaner }) =>
      declineClean(deps, tx, orgId, cleaner, { taskId, ...(why ? { why } : {}) }),
    );
    revalidatePath(`/clean/${token}`);
    return said ?? false;
  },
);

/** Something broken or missing goes to the maintenance list, with the photos taken for it. */
export const reportProblemAction = publicAction<[string, z.infer<typeof problem>], boolean>(
  "cleaner_link",
  async (token, raw) => {
    const i = problem.parse(raw);
    const told = await asCleaner(token, async (at) =>
      // theirs, or it was: somebody may have taken the job over in the meantime
      (await repo(at).lockJob(i.taskId, at.cleaner.id))
        ? reportFromClean(at.deps, at.tx, at.orgId, at.cleaner, i)
        : null,
    );
    revalidatePath(`/clean/${token}`);
    return Boolean(told);
  },
);

/** The language of the page, and of every mail from now on. */
export const cleanerLanguageAction = publicAction<[string, string], void>(
  "cleaner_link",
  async (token, raw) => {
    const language = z.enum(CLEANER_LANGUAGES).parse(raw);
    await asCleaner(token, (at) => {
      const { name, email, phone } = at.cleaner;
      return repo(at).change(at.cleaner.id, { name, email, phone, language });
    });
    revalidatePath(`/clean/${token}`);
  },
);

/** "Opened": a person's browser says so, not a link preview, and not the team's. */
export const cleanerOpenedAction = publicAction<[string], void>("cleaner_link", async (token) => {
  if (await fromTheTeam()) return;
  await asCleaner(token, (at) => repo(at).seen(at.cleaner.id, at.deps.clock.now().toString()));
});

/** Their phone rings from now on: when a clean is new, changed or called off (spec 09 §9.13). */
export const cleanerPhoneOnAction = publicAction<[string, BrowserSubscription], SwitchedOn>(
  "cleaner_link",
  async (token, raw) =>
    (await asCleaner(token, ({ tx, orgId, cleaner }) =>
      switchOn(tx, orgId, { kind: "cleaner", id: cleaner.id }, subscriptionShape.parse(raw)),
    )) ?? { on: false },
);

/** A phone that was on says where it is now, on the page's new address as well. */
export const keepCleanerPhoneAction = publicAction<[string, BrowserSubscription], boolean>(
  "cleaner_link",
  async (token, raw) =>
    (await asCleaner(token, ({ tx, orgId, cleaner }) =>
      keepOn(tx, orgId, { kind: "cleaner", id: cleaner.id }, subscriptionShape.parse(raw)),
    )) ?? false,
);

export const cleanerPhoneOffAction = publicAction<[string, string], void>(
  "cleaner_link",
  async (token, raw) => {
    const endpoint = z.string().max(2_000).parse(raw);
    await asCleaner(token, ({ tx, orgId, cleaner }) => switchOff(tx, orgId, cleaner.id, endpoint));
  },
);

"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DrizzleOperationsRepository } from "@pms/db";
import { cleanPage, type CleanPage } from "@/server/clean-page";
import { takePhotoAway } from "@/server/clean-photos";
import { askAbout, type LinkToSend } from "@/server/links";
import { officeSays } from "@/server/ops";
import { withPermission } from "@/server/with-permission";

/** What the office does on the page of one clean (spec 08 OPS-20). */
const everywhere = { scope: "organization" as const };
const about = (kind: string) => (i: { taskId: string }) => ({ kind, id: i.taskId });
const changed = () => {
  revalidatePath("/operations");
  revalidatePath("/operations/cleans/[id]", "page");
};

export const loadCleanPage = withPermission<[string], CleanPage>(
  "turnover:read",
  { ...everywhere, schema: z.uuid(), audit: false },
  (ctx, id) => cleanPage(ctx, id),
);

const said = (fd: FormData) =>
  z
    .object({ taskId: z.uuid(), to: z.enum(["done", "inspected"]) })
    .parse({ taskId: fd.get("taskId"), to: fd.get("to") });
export const officeSaysAction = withPermission<[FormData], void>(
  "turnover:update",
  { ...everywhere, subject: (fd) => about("turnover_task")(said(fd)), auditInput: said },
  async (ctx, fd) => {
    await officeSays(ctx, said(fd));
    changed();
  },
);

/** What whoever cleans should know. The words stay out of the activity log, which is never erased. */
export const noteOnCleanAction = withPermission<[{ taskId: string; note: string }], void>(
  "turnover:update",
  {
    ...everywhere,
    schema: z.object({ taskId: z.uuid(), note: z.string().trim().max(2000) }),
    subject: about("turnover_task"),
    redact: ["note"],
  },
  async (ctx, { taskId, note }) => {
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).noteOnClean(taskId, note || null);
    changed();
  },
);

/** "Can you clean …?", with the link that answers it: the log says whose link was opened. */
export const askAboutAction = withPermission<
  [{ taskId: string; userId: string }],
  { link: LinkToSend; error?: undefined } | { error: string }
>(
  "turnover:assign",
  {
    ...everywhere,
    schema: z.object({ taskId: z.uuid(), userId: z.uuid() }),
    subject: (i) => ({ kind: "personal_link", id: i.userId }),
    refused: (error) => ({ error }),
  },
  async (ctx, i) => ({ link: await askAbout(ctx, i) }),
);

export const takePhotoAwayAction = withPermission<[{ taskId: string; id: string }], void>(
  "turnover:assign",
  {
    ...everywhere,
    schema: z.object({ taskId: z.uuid(), id: z.uuid() }),
    subject: about("clean_photo"),
  },
  async (ctx, i) => {
    await takePhotoAway(ctx, i);
    changed();
  },
);

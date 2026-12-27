"use server";

import { revalidatePath } from "next/cache";
import { goTo, withPermission } from "@/server/with-permission";
import { hideOpportunity, takeOpportunities, undoOpportunities } from "@/server/opportunities";

const HOME = "/opportunities";
const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "");
const oneListing = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: str(fd, "propertyId") }),
};

/** Back to the page, which says what the press did and offers to take it back. */
function told(id: string | null, changed = 0) {
  revalidatePath("/", "layout");
  if (!id) return goTo(`${HOME}?gone=1`);
  return goTo(`${HOME}?did=${id}${changed > 0 ? `&changed=${String(changed)}` : ""}`);
}

/** One button, one listing (spec 11 §11.8). */
export const takeAction = withPermission<[FormData], void>(
  "ari:bulk_execute",
  oneListing,
  async (ctx, fd) =>
    told((await takeOpportunities(ctx, [str(fd, "seen")], [str(fd, "propertyId")])).id),
);

/** "Do all" of one kind: every row the person saw, and nothing that changed since. */
export const takeAllAction = withPermission<[FormData], void>(
  "ari:bulk_execute",
  { scope: "organization" },
  async (ctx, fd) => {
    const r = await takeOpportunities(ctx, fd.getAll("seen").map(String));
    return told(r.id, r.changed);
  },
);

export const hideAction = withPermission<[FormData], void>(
  "ari:bulk_execute",
  oneListing,
  async (ctx, fd) => told(await hideOpportunity(ctx, str(fd, "key"), str(fd, "propertyId"))),
);

/** Take back one press: every listing it touched, or what it hid. */
export const undoAction = withPermission<[FormData], void>(
  "ari:bulk_execute",
  { scope: "organization" },
  async (ctx, fd) => {
    await undoOpportunities(ctx, str(fd, "press"));
    revalidatePath("/", "layout");
    return goTo(`${HOME}?undone=1`);
  },
);

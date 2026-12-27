"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { publicAction } from "@/server/public";
import { deleteSample, leaveSample, openSample, switchOrg } from "@/server/sample";

/*
 * Which organization a person works in is a property of the person, not of a tenant: these check
 * the session and the membership themselves (server/sample.ts), like signing out does.
 */

/** "Explore with sample data" (spec 12 §12.3b). */
export const openSampleAction = publicAction<[FormData], void>("auth", async () => {
  await openSample();
  revalidatePath("/", "layout");
  redirect("/");
});

export const leaveSampleAction = publicAction<[FormData], void>("auth", async () => {
  await leaveSample();
  revalidatePath("/", "layout");
  redirect("/");
});

export const deleteSampleAction = publicAction<[FormData], void>("auth", async () => {
  await deleteSample();
  revalidatePath("/", "layout");
  redirect("/");
});

export const switchOrgAction = publicAction<[FormData], void>("auth", async (fd) => {
  await switchOrg(String(fd.get("orgId") ?? ""));
  revalidatePath("/", "layout");
  redirect("/");
});

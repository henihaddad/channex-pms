import { forbidden, redirect } from "next/navigation";
import { myRights } from "@/server/my-rights";
import { firstSettings } from "../nav";

/** The settings hub opens on the first page the person can open. */
export default async function SettingsPage() {
  const first = firstSettings((await myRights()).may);
  if (!first) forbidden();
  redirect(first);
}

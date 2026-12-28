import { redirect } from "next/navigation";
import { currentAccess } from "@/server/access";
import { firstSettingsPage } from "../places";

/** The settings hub opens on the organization tab, or on the first one the reader can open. */
export default async function SettingsPage() {
  const access = await currentAccess();
  redirect((access && firstSettingsPage(access)) ?? "/settings/organization");
}

import { redirect } from "next/navigation";
import { opens, SETTINGS } from "@/lib/console-map";
import { myRights } from "@/server/my-rights";

/** The settings hub opens on the organization, or on the first page that opens for them. */
export default async function SettingsPage() {
  const rights = await myRights();
  redirect(SETTINGS.find((page) => opens(rights, page)) ?? SETTINGS[0]);
}

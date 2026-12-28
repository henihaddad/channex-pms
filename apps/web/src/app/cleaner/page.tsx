import { forbidden, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ClientMessages } from "@/components/client-messages";
import { SessionKeepAlive } from "@/components/session-keep-alive";
import { currentSession } from "@/server/session";
import { myWork } from "@/server/my-work";
import { MyDayApp } from "./my-day-app";

export async function generateMetadata() {
  const t = await getTranslations("cleaner");
  return { title: t("title") };
}

/**
 * My day (spec 08 §8.7), for cleaners and maintenance technicians: a phone in a stairwell, in
 * their own language, that keeps working without a signal (OPS-6).
 */
export default async function CleanerPage() {
  const session = await currentSession();
  if (!session) redirect("/login?next=/cleaner");
  const work = await myWork();
  if (!work) forbidden();
  return (
    <>
      <SessionKeepAlive />
      <ClientMessages namespaces={["cleaner", "operations.severity", "repairs.there"]}>
        <MyDayApp work={work} />
      </ClientMessages>
    </>
  );
}

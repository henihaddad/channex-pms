import { notFound } from "next/navigation";
import { myWork } from "@/server/my-work";
import { MyDayApp } from "../my-day-app";

export { generateMetadata } from "../page";

/**
 * The same day for somebody without an account (spec 08 §8.7a): the link is all it takes. The key is
 * read where the rights are (`server/link.ts`), so this page only has to know whether it opened one.
 */
export default async function PersonalPage() {
  const work = await myWork();
  if (!work?.byLink) notFound();
  return <MyDayApp work={work} />;
}

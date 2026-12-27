"use client";

import { createContext, use, useOptimistic, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { announce, Select, useToast } from "@/components/ui";
import { day } from "@/lib/format";
import type { Person } from "@/server/today";
import { assignCleanAction } from "./operations.actions";

interface Clean {
  taskId: string;
  place: string;
  date: string;
}
interface Desk {
  people: readonly Person[];
  me: string;
  give: (clean: Clean, cleanerId: string | null) => Promise<void>;
}
const DeskContext = createContext<Desk | null>(null);

/** Everything on the board that gives a clean to somebody: one message at a time, with its undo. */
export function Assigning({
  people,
  me,
  children,
}: {
  people: readonly Person[];
  me: string;
  children: ReactNode;
}) {
  const t = useTranslations("operations.board");
  const tt = useTranslations("today");
  const locale = useLocale();
  const router = useRouter();
  const [toast, show] = useToast();
  const names = new Map(people.map((p) => [p.id, p.name]));

  const give = async (clean: Clean, cleanerId: string | null, undoing = false): Promise<void> => {
    try {
      const r = await assignCleanAction({ taskId: clean.taskId, cleanerId });
      router.refresh();
      if (r === null) return show({ text: t("tooLate"), error: true });
      const said = t("given", {
        place: clean.place,
        day: day(clean.date, locale),
        who: cleanerId === null ? t("nobody") : (names.get(cleanerId) ?? ""),
      });
      announce(said);
      show({
        text: said,
        ...(undoing
          ? {}
          : { action: { label: tt("undo"), run: () => void give(clean, r.was, true) } }),
      });
    } catch {
      show({ text: tt("failed"), error: true });
    }
  };
  return (
    <DeskContext value={{ people, me, give }}>
      {children}
      {toast}
    </DeskContext>
  );
}

/** Who does one clean. Choosing somebody is all there is to do. */
export function Assignee({
  clean,
  cleanerId,
  cleanerName,
  accepted,
}: {
  clean: Clean;
  cleanerId: string | null;
  cleanerName: string | null;
  /** They said yes: it can go to somebody else, not to nobody. */
  accepted: boolean;
}) {
  const t = useTranslations("operations.board");
  const tt = useTranslations("today");
  const locale = useLocale();
  const { people, me, give } = use(DeskContext)!;
  const [who, setWho] = useOptimistic(cleanerId);
  const [, start] = useTransition();
  const stranger = who !== null && !people.some((p) => p.id === who);
  return (
    <Select
      size="sm"
      value={who ?? ""}
      onChange={(v) =>
        start(async () => {
          setWho(v === "" ? null : v);
          await give(clean, v === "" ? null : v);
        })
      }
      aria-label={tt("cleaners.who", { place: clean.place, day: day(clean.date, locale) })}
      testId="assignee"
    >
      {accepted ? null : <option value="">{t("nobodyYet")}</option>}
      {/* somebody who has left the crews since still has it */}
      {stranger ? <option value={who}>{cleanerName ?? ""}</option> : null}
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.id === me ? tt("you", { name: p.name }) : p.name}
        </option>
      ))}
    </Select>
  );
}

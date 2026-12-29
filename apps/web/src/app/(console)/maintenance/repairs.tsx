"use client";

import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { RepairRow } from "@pms/db";
import { Dotted } from "@/components/dotted";
import { useGuestsThere } from "@/components/guests-there";
import {
  announce,
  Button,
  Card,
  Chip,
  cn,
  EmptyState,
  PageHeader,
  Select,
  useToast,
} from "@/components/ui";
import { dateThere, dayMonth, elapsed, money } from "@/lib/format";
import { placeName } from "@/lib/place";
import type { RepairsPage } from "@/server/repairs";
import { ReportDialog } from "./report-dialog";
import { RepairSheet } from "./repair-sheet";
import { backOnSaleAction, giveRepairAction } from "./repairs.actions";

const MONTH_MS = 30 * 86_400_000;
const VIAS = ["guest", "cleaner", "owner"] as const;
const placeOf = (r: RepairRow) => placeName(r.propertyTitle, r.unitName);

export type Say = ReturnType<typeof useToast>[1];

/**
 * Every repair (spec 08 §8.8): what is broken, who has it, and what to do about the room and the
 * bill. Persona: the operations coordinator; finance and viewers read along.
 */
export function Repairs({
  page,
  title,
  lead,
  now,
  focus,
}: {
  page: RepairsPage;
  title: string;
  lead: string;
  now: string;
  /** The repair a link leads to: it is open when the page appears. */
  focus: string | null;
}) {
  const t = useTranslations("repairs");
  const router = useRouter();
  const [toast, say] = useToast();
  const [open, setOpen] = useState<string | null>(focus);
  const { repairs, can } = page;
  const chosen = repairs.find((r) => r.id === open) ?? null;
  const close = () => {
    setOpen(null);
    // the address no longer names it, so coming back does not open it again
    if (focus) router.replace("/maintenance", { scroll: false });
  };
  const toFix = repairs.filter((r) => r.state !== "closed");
  const done = repairs.filter((r) => r.state === "closed");
  const stillOff = done.filter((r) => r.block !== null);
  const lately = done.filter(
    (r) => r.block === null && Date.parse(r.closedAt ?? "") > Date.parse(now) - MONTH_MS,
  );
  const list = (rows: RepairRow[], testId: string, end?: (r: RepairRow) => ReactNode) => (
    <ul className="-my-3 divide-y divide-border" data-testid={testId}>
      {rows.map((r) => (
        <Row key={r.id} r={r} page={page} now={now} onOpen={() => setOpen(r.id)} say={say}>
          {end?.(r)}
        </Row>
      ))}
    </ul>
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={title}
        description={lead}
        actions={
          can.report && page.places.length > 0 ? (
            <Button variant="primary" onClick={() => setOpen("new")} data-testid="report">
              {t("report")}
            </Button>
          ) : undefined
        }
      />
      {stillOff.length > 0 ? (
        <Card title={t("stillOff")}>
          {list(stillOff, "repairs-still-off", (r) =>
            can.block ? <PutBack r={r} say={say} /> : null,
          )}
        </Card>
      ) : null}
      <Card title={t("toFix")}>
        {toFix.length > 0 ? (
          list(toFix, "issues")
        ) : (
          <EmptyState title={t("nothing")} description={t("nothingHint")} />
        )}
      </Card>
      {lately.length > 0 ? <Card title={t("lately")}>{list(lately, "repairs-done")}</Card> : null}
      {open === "new" ? <ReportDialog page={page} onClose={close} say={say} /> : null}
      {chosen ? (
        <RepairSheet key={chosen.id} r={chosen} can={can} now={now} onClose={close} say={say} />
      ) : null}
      {toast}
    </div>
  );
}

function Row({
  r,
  page,
  now,
  onOpen,
  say,
  children,
}: {
  r: RepairRow;
  page: RepairsPage;
  now: string;
  onOpen: () => void;
  say: Say;
  children?: ReactNode;
}) {
  const t = useTranslations("repairs");
  const to = useTranslations("operations");
  const locale = useLocale();
  const inThere = useGuestsThere();
  const place = placeOf(r);
  const closed = r.state === "closed";
  const via = VIAS.find((v) => v === r.reportedVia) ?? "staff";
  return (
    <li
      className={cn(
        "grid items-center gap-x-4 gap-y-2 py-3 text-sm",
        closed
          ? "grid-cols-[minmax(0,1fr)_auto]"
          : "grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_13rem_6.5rem]",
      )}
      data-repair={r.id}
      data-state={r.state}
    >
      <div className={cn("min-w-0", closed ? "" : "col-span-2 sm:col-span-1")}>
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("open", { what: r.description, place })}
          aria-haspopup="dialog"
          className="line-clamp-2 max-w-full cursor-pointer text-start font-semibold text-foreground underline-offset-2 hover:underline pointer-coarse:min-h-11"
          data-testid="repair-open"
        >
          <Urgency severity={closed ? "normal" : r.severity} />
          <bdi>{r.description}</bdi>
        </button>
        <p className="mt-0.5 text-xs text-muted">
          <Dotted
            parts={[
              place,
              to(`board.via.${via}`),
              closed && r.closedAt
                ? dayMonth(dateThere(r.closedAt, r.zone), locale)
                : elapsed(r.createdAt, new Date(now), locale),
              r.photos.length > 0 && t("photos", { n: r.photos.length }),
              r.stays && inThere(r.stays, r.zone, new Date(now).getTime()),
              closed && r.assigneeName,
              r.vendor,
              r.costMinor !== null &&
                to("costIs", { amount: money(r.costMinor, r.currency, locale) }),
              r.block && (
                <span className="font-medium text-warning-soft-foreground">
                  {t("offUntil", { day: dayMonth(r.block.until, locale) })}
                </span>
              ),
            ]}
          />
        </p>
      </div>
      {closed ? null : (
        <>
          {page.can.assign ? (
            <Who r={r} page={page} say={say} />
          ) : (
            <span className="text-muted">
              <bdi>{r.assigneeName ?? to("board.nobodyYet")}</bdi>
            </span>
          )}
          <span className="justify-self-end">
            <Chip size="sm" color={r.state === "open" ? "warning" : "info"}>
              {to(`board.issue.${r.state}`)}
            </Chip>
          </span>
        </>
      )}
      {children}
    </li>
  );
}

/** Only what is out of the ordinary is said: most repairs are neither urgent nor idle. */
export function Urgency({ severity }: { severity: string }) {
  const t = useTranslations("operations.severity");
  if (severity !== "urgent" && severity !== "high" && severity !== "low") return null;
  return (
    <Chip
      size="sm"
      color={severity === "urgent" ? "danger" : severity === "high" ? "warning" : "default"}
      className="me-2 align-[0.1em]"
    >
      {t(severity)}
    </Chip>
  );
}

/** Who has the repair. Choosing somebody is all there is to do; the message carries the way back. */
function Who({ r, page, say }: { r: RepairRow; page: RepairsPage; say: Say }) {
  const t = useTranslations("repairs");
  const to = useTranslations("operations.board");
  const tt = useTranslations("today");
  const router = useRouter();
  const [who, setWho] = useOptimistic(r.assigneeId);
  const [, start] = useTransition();
  const place = placeOf(r);
  const names = new Map(page.people.map((p) => [p.id, p.name]));

  const give = async (person: string | null, undoing = false): Promise<void> => {
    try {
      const a = await giveRepairAction({ issueId: r.id, to: person });
      router.refresh();
      if (a === null) return say({ text: t("tooLate"), error: true });
      if ("error" in a) return say({ text: a.error, error: true });
      const text =
        person === null
          ? t("takenBack", { place })
          : t("given", { place, who: names.get(person) ?? r.assigneeName ?? "" });
      announce(text);
      say({
        text,
        ...(undoing ? {} : { action: { label: tt("undo"), run: () => void give(a.was, true) } }),
      });
    } catch {
      say({ text: t("errors.failed"), error: true });
    }
  };
  return (
    <Select
      size="sm"
      value={who ?? ""}
      onChange={(v) =>
        start(async () => {
          setWho(v === "" ? null : v);
          await give(v === "" ? null : v);
        })
      }
      aria-label={t("who", { what: r.description, place })}
      testId="repair-who"
    >
      <option value="">{to("nobodyYet")}</option>
      {/* somebody who has left since still has it */}
      {who !== null && !names.has(who) ? <option value={who}>{r.assigneeName ?? ""}</option> : null}
      {page.people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.id === page.me ? tt("you", { name: p.name }) : p.name}
        </option>
      ))}
    </Select>
  );
}

function PutBack({ r, say }: { r: RepairRow; say: Say }) {
  const t = useTranslations("repairs");
  const router = useRouter();
  const [busy, start] = useTransition();
  const place = placeOf(r);
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={busy}
      aria-label={t("putBackLabel", { place })}
      data-testid="put-back"
      onClick={() =>
        start(async () => {
          try {
            const done = await backOnSaleAction({ issueId: r.id });
            say({ text: done ? t("putBackDone", { place }) : t("putBackGone") });
            router.refresh();
          } catch {
            say({ text: t("errors.failed"), error: true });
          }
        })
      }
    >
      {t("putBack")}
    </Button>
  );
}

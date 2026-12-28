import type { ReactNode } from "react";
import type { ChannelReport } from "@pms/db";
import { Refreshing } from "@/components/refreshing";
import { Alert, Checkbox, ConfirmSubmit, Description } from "@/components/ui";
import { moment } from "@/lib/format";
import { cancelForCardAction, reportCardAction, tellNoShowAction } from "../reservations.actions";
import type { ReservationView } from "../reservations.actions";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * What Booking.com can be told about a booking from here, and what it answered (spec 08 §8.4):
 * the guest never came, their card does not work, cancel because of the card. Each says what the
 * channel does with it before it is sent; a refusal says why and leaves the button.
 */
interface ToldProps {
  told: ReservationView["told"];
  channel: string;
  /** How the guest is called. */
  name: string;
  timezone: string;
  locale: string;
  hidden: ReactNode;
  t: T;
}

const WHY = new Set(["not_supported", "not_found", "unreachable"]);

function Refused({ report, channel, t }: { report: ChannelReport; channel: string; t: T }) {
  const why = report.error ?? "";
  return (
    <Alert tone="error" live={false} data-testid="report-refused">
      {t("told.refused", {
        channel,
        why: WHY.has(why) ? t(`told.why.${why}`) : why,
      })}
    </Alert>
  );
}

/** Under the room nobody came to: whether the channel knows, or the button that tells it. */
export function ToldNoShow(p: ToldProps) {
  const { told, channel, name, t } = p;
  const last = told.reports.find((r) => r.kind === "no_show");
  return (
    <div className="flex w-full flex-col items-start gap-2 text-sm">
      {last?.state === "refused" ? <Refused report={last} channel={channel} t={t} /> : null}
      {last && last.state !== "refused" ? (
        <Description>
          {t(last.state === "sending" ? "told.noShow.sending" : "told.noShow.accepted", {
            channel,
            name,
          })}
          <Refreshing active={last.state === "sending"} />
        </Description>
      ) : told.open.noShow && told.can.absent ? (
        <form action={tellNoShowAction}>
          {p.hidden}
          <ConfirmSubmit
            variant="secondary"
            title={t("told.noShow.title", { channel, name })}
            body={
              <span className="flex flex-col gap-3">
                <span>{t("told.noShow.body", { channel })}</span>
                <Checkbox name="waiveFee">{t("told.waive")}</Checkbox>
              </span>
            }
            confirmLabel={t("told.tell", { channel })}
            cancelLabel={t("told.notNow")}
            testId="tell-no-show"
          >
            {t("told.tell", { channel })}
          </ConfirmSubmit>
        </form>
      ) : null}
    </div>
  );
}

/** Among the actions: the card that does not work, until the booking is paid for or cancelled. */
export function ToldCard(p: ToldProps) {
  const { told, channel, name, t } = p;
  const card = told.reports.find((r) => r.kind === "invalid_card");
  const cancel = told.reports.find((r) => r.kind === "cancel_invalid_card");
  const last = cancel ?? card;
  const again = told.open.cancelForCard;
  const at = (iso: string) => moment(iso, p.locale, p.timezone);
  if (!told.open.invalidCard && !last) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="card-report" data-state={last?.state ?? ""}>
      {last?.state === "refused" ? <Refused report={last} channel={channel} t={t} /> : null}
      {told.open.invalidCard && told.can.card ? (
        <form action={reportCardAction}>
          {p.hidden}
          <ConfirmSubmit
            variant="secondary"
            size="md"
            className="w-full"
            title={t("told.card.title", { channel })}
            body={t("told.card.body", { channel, name })}
            confirmLabel={t("told.tell", { channel })}
            cancelLabel={t("told.notNow")}
            testId="report-card"
          >
            {t("told.card.action")}
          </ConfirmSubmit>
        </form>
      ) : null}
      {again?.open && told.can.cancel ? (
        <form action={cancelForCardAction}>
          {p.hidden}
          <ConfirmSubmit
            size="md"
            className="w-full"
            title={t("told.cancel.title", { name })}
            body={t("told.cancel.body", { channel, name })}
            confirmLabel={t("actions.cancel")}
            cancelLabel={t("keepReservation")}
            testId="cancel-for-card"
          >
            {t("told.cancel.action")}
          </ConfirmSubmit>
        </form>
      ) : null}
      {last && last.state !== "refused" ? (
        <Description>
          {last.state === "sending"
            ? t(cancel ? "told.cancel.sending" : "told.card.sending", { channel })
            : cancel
              ? t("told.cancel.accepted", { channel })
              : again?.open
                ? t("told.card.open", { channel, name, when: at(last.at) })
                : t("told.card.accepted", { channel, name, when: at(again?.from ?? last.at) })}
          <Refreshing active={last.state === "sending"} />
        </Description>
      ) : null}
    </div>
  );
}

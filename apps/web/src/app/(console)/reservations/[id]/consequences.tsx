import type { CancelCost, NoShowCost } from "@pms/jobs";
import { Checkbox } from "@/components/ui";

type T = (key: string, values?: Record<string, string | number>) => string;

/**
 * What a cancellation or a no-show does, said before it is done (spec 08 §8.4): the nights, the
 * fee the property's own policy asks for, what goes back to the guest, and a tick to let it go.
 */
export function CancelWords({
  cost,
  name,
  canTell,
  leavesCode,
  cur,
  t,
}: {
  cost: CancelCost | null;
  name: string;
  /** A door goes on opening with this guest's own code until somebody takes it off. */
  leavesCode: boolean;
  /** We know the guest's address. */
  canTell: boolean;
  cur: (minor: number) => string;
  t: T;
}) {
  const paid = cost?.backWaivedMinor ?? 0;
  return (
    <span className="flex flex-col gap-2">
      <span>{t("cancelConfirmBody")}</span>
      {leavesCode ? <span>{t("leavesCode")}</span> : null}
      {cost ? (
        <span data-testid="cancel-money">
          {cost.feeMinor === 0
            ? t("cancelMoney.free")
            : paid === 0
              ? t("cancelMoney.owes", { name, fee: cur(cost.feeMinor) })
              : cost.feeMinor > paid
                ? t("cancelMoney.rest", {
                    name,
                    fee: cur(cost.feeMinor),
                    paid: cur(paid),
                    rest: cur(cost.feeMinor - paid),
                  })
                : t("cancelMoney.keep", { fee: cur(cost.feeMinor) })}
          {cost.backMinor > 0
            ? ` ${t("cancelMoney.back", { name, back: cur(cost.backMinor) })}`
            : ""}
        </span>
      ) : null}
      {cost && cost.feeMinor > 0 ? (
        <Checkbox
          name="waiveFee"
          testId="waive-fee"
          description={paid > 0 ? t("cancelMoney.waiveBack", { name, back: cur(paid) }) : null}
        >
          {t("cancelMoney.waive")}
        </Checkbox>
      ) : null}
      {canTell ? (
        <Checkbox
          name="tell"
          defaultChecked
          testId="tell-guest"
          description={t("cancelMoney.tellHint")}
        >
          {t("cancelMoney.tell", { name })}
        </Checkbox>
      ) : null}
    </span>
  );
}

export function NoShowWords({
  cost,
  name,
  channel,
  tell,
  leavesCode,
  cur,
  t,
}: {
  cost: NoShowCost;
  name: string;
  channel: string;
  /** The channel can be told in the same go (Booking.com, for two days). */
  tell: boolean;
  leavesCode: boolean;
  cur: (minor: number) => string;
  t: T;
}) {
  return (
    <span className="flex flex-col gap-2">
      <span>{t("noShowBody")}</span>
      {leavesCode ? <span>{t("leavesCode")}</span> : null}
      <span data-testid="no-show-money">
        {cost.channelPays
          ? t("absent.channel", { channel })
          : cost.feeMinor === 0
            ? t("absent.owesNothing", { name })
            : cost.notChargedMinor === 0
              ? t("absent.owesAll", { name, fee: cur(cost.feeMinor) })
              : t("absent.owes", {
                  name,
                  fee: cur(cost.feeMinor),
                  off: cur(cost.notChargedMinor),
                })}
      </span>
      {(cost.channelPays && tell) || (!cost.channelPays && cost.feeMinor > 0) ? (
        <Checkbox name="waiveFee" testId="waive-no-show">
          {t(cost.channelPays ? "told.waive" : "absent.waive")}
        </Checkbox>
      ) : null}
      {tell ? (
        <Checkbox name="tell" defaultChecked testId="tell-channel" description={t("told.tooHint")}>
          {t("told.too", { channel })}
        </Checkbox>
      ) : null}
    </span>
  );
}

import {
  amountText,
  type Clock,
  type Crypto,
  type DomainEvent,
  type Id,
  type Mailer,
  withoutEnding,
} from "@pms/core";
import {
  asSystem,
  DrizzleLetterheadRepository,
  DrizzleOwnerRepository,
  DrizzlePlatformRepository,
  enqueueOutbox,
  portfolioDayOf,
  rawRows,
  sql,
  type Db,
  type Tx,
} from "@pms/db";

/**
 * Mails to the people who own or run places. Each is asked for in the transaction that gives the
 * reason for it and written once that is committed (ADR-0007), so a mail service that is down
 * never undoes the change, and never swallows the mail either. The outbox holds ids and figures:
 * who it goes to is read when it is sent.
 */
export type AccountNotice =
  | { template: "owner_statement"; statementId: string }
  | { template: "billing_payment_failed"; amountMinor: number; currency: string }
  | { template: "billing_dunning"; attempt: number }
  | { template: "billing_suspended" }
  | { template: "account_closing"; userId: string; closedBy: string; until: string }
  | { template: "break_glass_notice"; userId: string; reason: string };

export interface AccountMailDeps {
  db: Db;
  crypto: Crypto;
  clock: Clock;
  mailer: Mailer;
  appUrl?: string;
}

type AccountMail = Parameters<Mailer["send"]>[0];

export async function askAccountMail(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  notice: AccountNotice,
): Promise<void> {
  const about =
    notice.template === "owner_statement"
      ? notice.statementId
      : "userId" in notice
        ? notice.userId
        : orgId;
  const now = deps.clock.now();
  await enqueueOutbox(tx, {
    type: "account.mail",
    orgId: orgId as Id,
    aggregate: { kind: notice.template, id: about as Id },
    payload: { ...notice },
    occurredAt: now.toString(),
    dedupeKey: `account.mail:${notice.template}:${about}:${String(now.epochMilliseconds)}`,
  });
}

/** The name an organization writes under, and the language it works in for people we know none of. */
export async function organizationVoice(
  tx: Tx,
  orgId: string,
): Promise<{ brand: string; locale: string }> {
  const [o] = await rawRows<{ brand: string; locale: string }>(
    tx,
    sql`select name as brand, locale from organization where id = ${orgId}`,
  );
  return o ?? { brand: "", locale: "en" };
}

async function accountMail(
  deps: AccountMailDeps,
  tx: Tx,
  orgId: string,
  n: AccountNotice,
): Promise<AccountMail | null> {
  const page = (path: string): string => `${withoutEnding(deps.appUrl ?? "", "/")}${path}`;
  if (n.template === "owner_statement") {
    const repo = new DrizzleOwnerRepository(tx, orgId, deps.crypto);
    const st = await repo.statement(n.statementId);
    const owner = st && (await repo.owner(st.ownerId));
    if (!st || !owner?.email) return null;
    const heads = new DrizzleLetterheadRepository(tx, orgId);
    const head = await heads.forProperty(st.propertyId);
    const contact = head?.contact.email;
    return {
      to: owner.email,
      template: n.template,
      locale: owner.locale,
      params: {
        ...(head ? { brand: head.brand } : {}),
        ...(head?.colour ? { colour: head.colour } : {}),
        ...(contact ? { replyTo: contact } : {}),
        period: st.periodFrom.slice(0, 7),
        property: st.propertyTitle,
        netDue: amountText(Number(st.totals.netDue ?? 0), st.currency, owner.locale),
        portalUrl: page(`/owner/statements/${n.statementId}`),
      },
    };
  }
  if (n.template === "break_glass_notice") {
    const [u] = await rawRows<{ email: string; locale: string }>(
      tx,
      sql`select email, locale from "user" where id = ${n.userId}`,
    );
    return u
      ? { to: u.email, template: n.template, locale: u.locale, params: { reason: n.reason } }
      : null;
  }
  if (n.template === "account_closing") {
    const [u] = await rawRows<{ email: string; locale: string; org: string; by: string | null }>(
      tx,
      sql`select u.email, u.locale, o.name as org,
            (select name from "user" where id = ${n.closedBy}) as by
          from "user" u, organization o where u.id = ${n.userId} and o.id = ${orgId}`,
    );
    if (!u) return null;
    return {
      to: u.email,
      template: n.template,
      locale: u.locale,
      params: {
        org: u.org,
        until: await portfolioDayOf(tx, orgId, n.until),
        ...(u.by ? { by: u.by } : {}),
        url: page("/settings/billing"),
      },
    };
  }
  const to = (await new DrizzlePlatformRepository(tx, orgId, deps.crypto).subscription())
    ?.billingEmail;
  if (!to) return null;
  const { locale } = await organizationVoice(tx, orgId);
  const url = page("/settings/billing");
  switch (n.template) {
    case "billing_payment_failed":
      return {
        to,
        template: n.template,
        locale,
        params: { amount: amountText(n.amountMinor, n.currency, locale), url },
      };
    case "billing_dunning":
      return { to, template: n.template, locale, params: { attempt: String(n.attempt), url } };
    case "billing_suspended":
      return { to, template: n.template, locale, params: { url } };
  }
}

/** Consumer of `account.mail`; false when there is nobody (any more) to write to. */
export async function sendAccountMail(deps: AccountMailDeps, event: DomainEvent): Promise<boolean> {
  const mail = await asSystem(deps.db, event.orgId, (tx) =>
    accountMail(deps, tx, event.orgId, event.payload as AccountNotice),
  );
  if (!mail) return false;
  await deps.mailer.send(mail);
  return true;
}

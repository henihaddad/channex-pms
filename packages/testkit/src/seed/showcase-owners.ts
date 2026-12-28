import { FakePayoutProvider, LocalDate } from "@pms/core";
import { asSystem, DrizzleMessagingRepository, DrizzleOwnerRepository, sql } from "@pms/db";
import {
  executePayout,
  generateStatement,
  initiatePayout,
  sendStatement,
  textPdf,
  writeStatementLine,
  type OwnerDeps,
} from "@pms/jobs";
import { dayFrom, listingOf, type Kit } from "./showcase-kit.js";

/** The showcase moves no money and sends no mail. */
export const ownerDeps = (k: Kit): OwnerDeps => ({
  db: k.db,
  clock: k.clock,
  crypto: k.crypto,
  log: k.log,
  mailer: k.mailer,
  payouts: new FakePayoutProvider(),
  appUrl: k.appUrl,
});

/** The first day of the month `back` months before the one it is now. */
const monthStart = (k: Kit, back: number): LocalDate => {
  let d = LocalDate.parse(`${k.today.toString().slice(0, 7)}-01`);
  for (let i = 0; i < back; i++) d = LocalDate.parse(`${d.minusDays(1).toString().slice(0, 7)}-01`);
  return d;
};

/**
 * The statements of the month before last: sent and paid out, except for the one its owner asked
 * about. The answer stands under it, and what was promised is on the draft of last month.
 */
export async function seedStatements(k: Kit): Promise<void> {
  const deps = ownerDeps(k);
  const [from, to] = [monthStart(k, 2), monthStart(k, 1)];
  const villa = listingOf(k, "lagos");
  const agreements = await asSystem(k.db, k.orgId, async (tx) => {
    const owners = new DrizzleOwnerRepository(tx, k.orgId, k.crypto);
    const pool = await owners.createExpense({
      propertyId: villa.id,
      unitId: null,
      date: from.plusDays(27).toString(),
      category: "maintenance",
      vendor: "Piscinas do Sul",
      description: "Pool service, monthly",
      amountMinor: 22_000,
      currency: "EUR",
      rebillable: true,
      rebillReason: null,
      submittedBy: k.owner.id,
      maintenanceIssueId: null,
    });
    await owners.approveExpense(pool, k.owner.id, false);
    await owners.keepReceipt(
      pool,
      villa.id,
      {
        name: "piscinas-do-sul.pdf",
        type: "application/pdf",
        bytes: textPdf(
          [
            "Piscinas do Sul",
            "Receipt 871",
            "",
            "Pool service, one month                       178.86 EUR",
            "VAT 23 %                                       41.14 EUR",
            "Total                                         220.00 EUR",
            "",
            "Invented for the showcase: not a real receipt.",
          ],
          { title: "Receipt 871" },
        ),
      },
      k.owner.id,
    );
    for (const o of await owners.listOwners())
      await owners.setPayoutDetails(o.id, "PT50000201231234567890154");
    return owners.listAgreements();
  });

  // written on the second of last month, paid three days later
  const [sent, paid] = [to.plusDays(1), to.plusDays(4)].map((d) => `${d.toString()}T09:30:00Z`);
  let asked = "";
  for (const a of agreements) {
    const period = { from: from.toString(), to: to.toString() };
    const st = await generateStatement(deps, k.orgId, a.agreementKey, period);
    if (!st) continue;
    await asSystem(k.db, k.orgId, (tx) =>
      new DrizzleOwnerRepository(tx, k.orgId, k.crypto).approve(st.id, k.owner.id),
    );
    await sendStatement(deps, k.orgId, st.id);
    if (a.propertyId === villa.id) asked = st.id;
    else if (st.netDue > 0) {
      const { payoutId, awaitingApproval } = await asSystem(k.db, k.orgId, (tx) =>
        initiatePayout(tx, k.orgId, k.crypto, {
          statementId: st.id,
          method: "manual",
          initiatedBy: k.owner.id,
          reference: `SEPA ${st.id.slice(-6)}`,
          providerKind: "manual",
        }),
      );
      if (!awaitingApproval) await executePayout(deps, k.orgId, payoutId);
    }
    await asSystem(k.db, k.orgId, async (tx) => {
      await tx.execute(
        sql`update owner_statement set approved_at = ${sent}, sent_at = ${sent},
              paid_at = case when paid_at is null then null else ${paid}::timestamptz end where id = ${st.id}`,
      );
      await tx.execute(
        sql`update owner_payout set created_at = ${paid}, paid_at = case when paid_at is null then null else ${paid}::timestamptz end
            where statement_id = ${st.id}`,
      );
    });
  }
  if (asked !== "") await askedAbout(k, deps, asked);
}

/** The owner asks about a cost, the manager answers, and the money goes back on the next statement. */
async function askedAbout(k: Kit, deps: OwnerDeps, statementId: string): Promise<void> {
  const [question, answer] = [`${dayFrom(k, -2)}T18:42:00Z`, `${dayFrom(k, -1)}T09:14:00Z`];
  await asSystem(k.db, k.orgId, async (tx) => {
    const owners = new DrizzleOwnerRepository(tx, k.orgId, k.crypto);
    const inbox = new DrizzleMessagingRepository(tx, k.orgId, k.crypto);
    const st = (await owners.statement(statementId))!;
    const { threadId } = await inbox.upsertFromProvider(
      st.propertyId,
      {
        id: `dispute:${statementId}`,
        provider: "owner",
        guestName: st.ownerName,
        kind: "inquiry",
        state: "open",
        updatedAt: question,
        messages: [
          {
            id: `dispute:${statementId}:1`,
            direction: "inbound",
            authorType: "guest",
            body: "Thank you for the statement. The pool service is there for the whole month, but the pool was closed from the 15th. Can you check that?",
            sentAt: question,
          },
        ],
      },
      question,
    );
    await inbox.setTags(threadId, ["dispute", `statement:${statementId.slice(-6)}`]);
    await owners.setDispute(statementId, "open", threadId);
    await inbox.queueGuestMessage(threadId, {
      authorType: "staff",
      authorId: k.owner.id,
      body: "You are right, they charged the full month by mistake. You get half of it back, 110 euros, on the next statement.",
      sentAt: answer,
    });
  });
  await writeStatementLine(deps, k.orgId, {
    statementId,
    text: "Pool service: two weeks charged by mistake",
    amountMinor: 11_000,
    by: k.owner.id,
  });
}

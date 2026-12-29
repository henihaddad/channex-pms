import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ACCOUNT_WORDS } from "./account-words.js";
import { contrast, hexColour, hostPalette, inkOn } from "./colour.js";
import { exampleLetter } from "./example.js";
import { longDay, plainDay, stayDates, weekDay } from "./fill.js";
import { GUEST_TEMPLATES } from "./guest-letters.js";
import { GUEST_WORDS } from "./guest-words.js";
import { LINK_WORDS, linkChat } from "./link-words.js";
import { letterAsMessage } from "./message.js";
import { GUEST_LANGUAGES, ACCOUNT_LANGUAGES, LINK_LANGUAGES } from "./types.js";
import { MAIL_TEMPLATES, writeMail } from "./write.js";

const house = { appUrl: "https://app.example.com", product: "OTAbridge" };

const booking = {
  name: "Clara",
  brand: "Saudade Stays",
  property: "Alfama Loft",
  address: "Rua dos Remédios 12, Lisboa",
  arrival: "2027-04-12",
  departure: "2027-04-21",
  checkIn: "15:00",
  checkOut: "11:00",
  reference: "OTA-7K2M9Q",
  total: "€966.60",
  portalUrl: "https://app.example.com/guest?token=abc",
};

/** Something for every template, so that each one is written in full. */
const PARAMS: Record<string, Record<string, string>> = {
  booking_confirmation: {
    ...booking,
    paid: "€289.80",
    toPay: JSON.stringify([
      { on: "2027-03-05", amount: "€300.00" },
      { on: "2027-04-05", amount: "€376.80" },
    ]),
    onSite: "€20.00",
    ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n",
  },
  booking_cancelled: { ...booking, fee: "€100.00", back: "€189.80" },
  booking_abandoned: { ...booking, url: "https://app.example.com/book/1?arrival=2027-04-12" },
  payment_received: {
    ...booking,
    amount: "€289.80",
    nextAmount: "€676.80",
    nextDate: "2027-04-05",
  },
  payment_soon: {
    ...booking,
    amount: "€676.80",
    dueOn: "2027-04-05",
    card: "Visa •••• 4242",
    url: "https://app.example.com/pay/tok",
  },
  payment_due: {
    ...booking,
    amount: "€676.80",
    dueOn: "2027-04-05",
    note: "As agreed on the phone.",
    url: "https://app.example.com/pay/tok",
  },
  payment_returned: {
    ...booking,
    amount: "€289.80",
    sent: "1",
    url: "https://app.example.com/book/1?arrival=2027-04-12",
  },
  payment_reminder: {
    ...booking,
    amount: "€676.80",
    dueOn: "2027-04-05",
    url: "https://app.example.com/pay/tok",
  },
  payment_declined: {
    ...booking,
    amount: "€676.80",
    dueOn: "2027-04-05",
    url: "https://app.example.com/pay/tok",
  },
  deposit_due: {
    ...booking,
    amount: "€200.00",
    how: "hold",
    returnOn: "2027-04-22",
    url: "https://app.example.com/pay/tok",
  },
  deposit_held: { ...booking, amount: "€200.00", how: "hold", returnOn: "2027-04-22" },
  deposit_settled: {
    ...booking,
    amount: "€200.00",
    how: "charge",
    returnOn: "2027-04-22",
    kept: "€45.00",
    back: "€155.00",
    reason: "The lamp in the bedroom",
  },
  guest_message: { ...booking, body: "Hi Clara,\nthe key is under the mat." },
  magic_link: { token: "t0k", minutes: "15" },
  invitation: {
    org: "Saudade Stays",
    orgId: "o1",
    token: "t0k",
    until: "2027-01-03",
    role: "Cleaner",
    by: "Maya Costa",
  },
  personal_link: {
    name: "Rosa Lima",
    org: "Saudade Stays",
    work: "cleans",
    url: "https://app.example.com/cleaner/K3y",
  },
  owner_statement: {
    brand: "Saudade Stays",
    period: "2027-04",
    property: "Alfama Loft",
    netDue: "€1,234.00",
    portalUrl: "https://app.example.com/owner/statements/1",
  },
  scheduled_report: {
    brand: "Saudade Stays",
    subject: "Arrivals · Mon 12 April 2027",
    title: "Arrivals",
    period: "Mon 12 April 2027",
    property: "Alfama Loft",
    cadence: "daily",
    facts: JSON.stringify([{ label: "Returning guests", value: "3" }]),
    table: JSON.stringify([
      {
        columns: [{ label: "Guest" }, { label: "Nights", figure: true }],
        rows: [["Clara Dubois", "9"]],
        totals: [["Total", "9"]],
      },
    ]),
    shown: "20",
    rows: "24",
    url: "https://app.example.com/reports/arrivals?from=2027-04-12&to=2027-04-12",
    change: "https://app.example.com/reports#mails",
    filename: "arrivals-2027-04-12",
    attachment: "data:text/csv;base64,YSxi",
  },
  billing_payment_failed: { amount: "€49.00", url: "https://app.example.com/settings/billing" },
  billing_dunning: { attempt: "2", url: "https://app.example.com/settings/billing" },
  billing_suspended: { url: "https://app.example.com/settings/billing" },
  account_closing: {
    org: "Saudade Stays",
    until: "2027-01-28",
    by: "Maya",
    url: "https://app.example.com/settings/billing",
  },
  break_glass_notice: { reason: "Calendar shows yesterday" },
  automation_test: { rule: "Before arrival", body: "Hi Clara", missing: "guest.phone" },
  notices: {
    org: "Saudade Stays",
    subject: "New booking: Alfama Loft, and 1 more",
    items: JSON.stringify([
      {
        title: "New booking: Alfama Loft",
        text: "Camille L. · 4–8 January · 4 nights · €540 · Airbnb",
        url: "https://app.example.com/n/1",
      },
      {
        title: "Marc D. wrote to you",
        text: "Is there a cot?",
        url: "https://app.example.com/n/2",
      },
    ]),
    url: "https://app.example.com/n",
    choose: "https://app.example.com/settings/notifications",
  },
};

const holes = (o: unknown, path = ""): Array<[string, string]> =>
  typeof o === "string"
    ? [
        [
          path,
          [...o.matchAll(/\{(\w+)\}/g)]
            .map((m) => m[1])
            .sort()
            .join(","),
        ],
      ]
    : Object.entries(o as object).flatMap(([k, v]) => holes(v, `${path}.${k}`));

describe("the words of the letters", () => {
  const plurals = (rows: Array<[string, string]>) => rows.filter(([k]) => !k.startsWith(".nights"));

  it.each(GUEST_LANGUAGES)("guests, %s: every sentence with the same places to fill", (l) => {
    expect(plurals(holes(GUEST_WORDS[l]))).toEqual(plurals(holes(GUEST_WORDS.en)));
  });

  it.each(ACCOUNT_LANGUAGES)("accounts, %s: every sentence with the same places to fill", (l) => {
    expect(holes(ACCOUNT_WORDS[l])).toEqual(holes(ACCOUNT_WORDS.en));
  });

  it.each(LINK_LANGUAGES)("a link of somebody's own, %s: the same places to fill", (l) => {
    expect(holes(LINK_WORDS[l])).toEqual(holes(LINK_WORDS.en));
  });

  it("no sentence was left in English", () => {
    const lines = (o: unknown): string[] =>
      typeof o === "string" ? [o] : Object.values(o as object).flatMap(lines);
    for (const [words, languages] of [
      [GUEST_WORDS, GUEST_LANGUAGES],
      [ACCOUNT_WORDS, ACCOUNT_LANGUAGES],
      [LINK_WORDS, LINK_LANGUAGES],
    ] as const) {
      const english = new Set(lines(words.en).filter((s) => s.split(" ").length > 3));
      for (const l of languages)
        if (l !== "en")
          expect(
            lines((words as Record<string, unknown>)[l]).filter((s) => english.has(s)),
          ).toEqual([]);
    }
  });
});

describe("the letters a host looks at before there is a booking", () => {
  const place = {
    brand: "Saudade Stays",
    property: "Alfama Loft",
    photo: "https://img.example/loft.jpg",
    colour: "#0f766e",
    contact: { email: "hello@saudade.example", phone: "+351 210 000 000", signature: "Maya" },
    address: { street: "Rua dos Remédios 12", city: "Lisboa" },
    currency: "EUR",
    checkIn: "15:00",
    checkOut: "11:00",
  };
  const at = { today: "2027-04-01", appUrl: "https://app.example.com" };

  it.each(GUEST_TEMPLATES)("%s carries all that the real one does", (t) => {
    const e = exampleLetter(t, "en", place, at);
    const real = Object.keys(PARAMS[t]!).filter((k) => !["note", "onSite", "address"].includes(k));
    const mine = Object.keys(e.params);
    // where nothing is booked there is no number and no page of its own
    const none = ["booking_abandoned", "payment_returned"].includes(t)
      ? ["reference", "portalUrl", "checkIn", "checkOut", "total"]
      : [];
    const asked: Record<string, string[]> = {
      booking_confirmation: [],
      default: ["checkIn", "checkOut", "total"],
    };
    const skip = new Set([...none, ...(asked[t] ?? asked.default!)]);
    expect(mine).toEqual(expect.arrayContaining(real.filter((k) => !skip.has(k))));
    for (const l of GUEST_LANGUAGES) {
      const m = writeMail(exampleLetter(t, l, place, at), house);
      expect(m.html + m.text).not.toMatch(/undefined|NaN|Invalid Date/);
      expect(m.replyTo).toBe("hello@saudade.example");
    }
  });

  it("counts in the small change of every currency", () => {
    const total = (currency: string) =>
      exampleLetter("booking_confirmation", "en", { ...place, currency }, at).params.total;
    expect([total("EUR"), total("TND"), total("JPY")].map((x) => x!.replace(/\s/g, " "))).toEqual([
      "€640.00",
      "TND 640.000",
      "JP¥64,000",
    ]);
  });
});

describe("writeMail", () => {
  it("knows every template of the test and nothing else", () => {
    expect([...MAIL_TEMPLATES].sort()).toEqual(Object.keys(PARAMS).sort());
  });

  it.each(MAIL_TEMPLATES.flatMap((t) => GUEST_LANGUAGES.map((l) => [t, l] as const)))(
    "%s in %s is complete",
    (template, locale) => {
      const m = writeMail({ template, locale, params: PARAMS[template]! }, house);
      for (const part of [m.subject, m.html, m.text, m.fromName]) {
        expect(part.trim()).not.toBe("");
        expect(part).not.toMatch(/undefined|Invalid Date|NaN|\{\w+\}/);
      }
      // nothing in Arabic asks a mailbox to draw marks it may not know
      expect(m.subject + m.text).not.toMatch(/[\u2068\u2069]/);
      expect(m.html).toContain(
        locale === "ar"
          ? '<html lang="ar" dir="rtl">'
          : `lang="${m.html.match(/lang="(\w+)"/)![1]!}"`,
      );
      expect(m.html.length).toBeLessThan(90_000); // Gmail cuts a mail at 102 kB
    },
  );

  it("a confirmation says when, where, what it costs and what is still to pay", () => {
    const m = writeMail(
      { template: "booking_confirmation", locale: "en", params: PARAMS.booking_confirmation! },
      house,
    );
    expect(m.subject).toBe("You are booked: Alfama Loft, 12–21 April");
    expect(m.fromName).toBe("Saudade Stays");
    expect(m.text).toContain("Hi Clara,");
    expect(m.text).toContain("Check-in: Monday, 12 April 2027, from 15:00");
    expect(m.text).toContain("Check-out: Wednesday, 21 April 2027, until 11:00");
    expect(m.text).toContain("Stay: 9 nights");
    expect(m.text).toContain("Booking number: OTA-7K2M9Q");
    expect(m.text).toContain("Total, taxes and fees included: €966.60");
    expect(m.text).toContain("Already paid: €289.80");
    expect(m.text).toContain("To pay by 5 March 2027: €300.00");
    expect(m.text).toContain("To pay by 5 April 2027: €376.80");
    expect(m.text).toContain("To pay at the place: €20.00");
    expect(m.text).toContain("https://app.example.com/guest?token=abc");
    expect(m.files).toEqual([
      {
        filename: "OTA-7K2M9Q.ics",
        contentType: "text/calendar; charset=utf-8; method=PUBLISH",
        content: btoa("BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"),
      },
    ]);
  });

  it("news is a list with a page for each, and one piece of news is the letter itself", () => {
    const send = (items: unknown, subject: string) =>
      writeMail(
        {
          template: "notices",
          locale: "en",
          params: { ...PARAMS.notices!, subject, items: JSON.stringify(items) },
        },
        house,
      );
    const two = writeMail({ template: "notices", locale: "en", params: PARAMS.notices! }, house);
    expect(two.subject).toBe("New booking: Alfama Loft, and 1 more");
    expect(two.text).toContain("OTAbridge · Saudade Stays\n\nNew for you");
    expect(two.text).toContain(
      "Marc D. wrote to you\nIs there a cot?\nhttps://app.example.com/n/2",
    );
    expect(two.text).toContain("Open OTAbridge:\nhttps://app.example.com/n\n");
    expect(two.html).toContain('href="https://app.example.com/n/1"');
    expect(two.html).toContain('href="https://app.example.com/settings/notifications"');

    const one = send(
      [
        {
          title: "Marc D. wrote to you",
          text: '<img src=x onerror="alert(1)"> hello',
          url: "https://app.example.com/n/2",
        },
      ],
      "Marc D. wrote to you",
    );
    expect(one.text).toContain("Marc D. wrote to you\n\n");
    expect(one.text).toContain("Open:\nhttps://app.example.com/n/2");
    expect(one.text).not.toContain("New for you");
    expect(one.html).not.toContain("<img src=x");
    // what a list may hold is titles and addresses; the rest is left out, and no address runs a script
    const odd = send(
      [
        null,
        3,
        { title: "x" },
        { title: "Two", url: "javascript:alert(1)" },
        { title: "a", url: 1 },
      ],
      "s",
    );
    expect(odd.html).not.toContain("javascript:");
    expect(send("nonsense", "s").text).toContain("New for you");
    // whoever works with a link of their own is written to in two languages the console has not got
    const pt = writeMail({ template: "notices", locale: "pt-PT", params: PARAMS.notices! }, house);
    expect(pt.text).toContain("Novidades para si");
    expect(pt.text).toContain("Abrir OTAbridge:");
    expect(pt.html).toContain('<html lang="pt"');
  });

  it("changed dates are not told as a new booking", () => {
    const m = writeMail(
      {
        template: "booking_confirmation",
        locale: "de-AT",
        params: { ...PARAMS.booking_confirmation!, changed: "1", cardKept: "1" },
      },
      house,
    );
    expect(m.subject).toBe("Ihre neuen Reisedaten: Alfama Loft, 12.–21. April");
    expect(m.text).toContain("Diese E-Mail ersetzt die vorherige.");
    expect(m.text).toContain("Abbuchung von Ihrer Karte am 5. April 2027: €376.80");
  });

  it("a guest hears which card is charged, when and with what, and how else to pay", () => {
    const say = (locale: string, params: Record<string, string> = {}) =>
      writeMail(
        { template: "payment_soon", locale, params: { ...PARAMS.payment_soon!, ...params } },
        house,
      );
    const m = say("en");
    expect(m.subject).toBe("Your card is charged on 5 April 2027: €676.80 for Alfama Loft");
    expect(m.text).toContain(
      "On 5 April 2027 we take €676.80 from your card, Visa •••• 4242, for your stay at Alfama Loft, 12–21 April. You do not need to do anything.",
    );
    expect(m.text).toContain("Pay another way:\nhttps://app.example.com/pay/tok");
    // the bank did not say which card it is
    expect(say("en", { card: "" }).text).toContain(
      "we take €676.80 from the card you left with us for your stay",
    );
    expect(say("de").text).toContain(
      "Am 5. April 2027 buchen wir €676.80 von Ihrer Karte Visa •••• 4242 ab, für Ihren Aufenthalt",
    );
  });

  it("the host's own colour, name and address for answers", () => {
    const m = writeMail(
      {
        template: "payment_due",
        locale: "en",
        params: {
          ...PARAMS.payment_due!,
          colour: "#FFD400",
          signature: "Maya from Saudade",
          phone: "+351 210 000 000",
          replyTo: "hello@saudade.example",
        },
      },
      house,
    );
    expect(m.html).toContain("background:#ffd400");
    expect(m.html).toMatch(/color:#141716">Pay €676.80/);
    expect(m.text).toContain("Kind regards,\nMaya from Saudade\n+351 210 000 000");
    expect(m.text).toContain("You can answer this email directly.");
    expect(m.replyTo).toBe("hello@saudade.example");
  });

  it("without an address for answers, the reader is told where to write", () => {
    const m = writeMail(
      { template: "payment_due", locale: "en", params: PARAMS.payment_due! },
      house,
    );
    expect(m.replyTo).toBeNull();
    expect(m.text).toContain(
      "Write to us on your booking page instead.\nhttps://app.example.com/guest?token=abc",
    );
  });

  it("a deposit is asked for by what really happens to it, and answered by what became of it", () => {
    const say = (template: string, params: Record<string, string>) =>
      writeMail({ template, locale: "en", params: { ...PARAMS.deposit_due!, ...params } }, house);
    const due = say("deposit_due", {});
    expect(due.subject).toBe("Deposit for your stay at Alfama Loft: €200.00");
    expect(due.text).toContain(
      "The amount is only blocked on your card, not taken. If nothing is broken we let it go by 22 April 2027.",
    );
    expect(due.text).toContain("Leave the deposit:\nhttps://app.example.com/pay/tok");
    expect(say("deposit_due", { how: "charge" }).text).toContain(
      "The amount is taken from your card and, if nothing is broken, goes back to it by 22 April 2027.",
    );
    const refused = say("deposit_due", { refused: "1" });
    expect(refused.subject).toBe("Reminder: deposit for your stay at Alfama Loft, €200.00");
    expect(refused.text).toContain("Your bank refused the deposit on the card you left with us.");
    expect(say("deposit_held", {}).text).toContain("Nothing was taken.");
    const back = say("deposit_settled", { how: "charge" });
    expect(back.text).toContain("We have sent your deposit of €200.00");
    const kept = say("deposit_settled", { kept: "€45.00", back: "€155.00", reason: "The <lamp>" });
    expect(kept.text).toContain("we kept €45.00 of your deposit of €200.00. This is why:");
    expect(kept.text).toContain("The <lamp>");
    expect(kept.html).toContain("The &lt;lamp&gt;");
    expect(kept.text).toContain("The rest, €155.00, is free again on your card.");
    expect(say("deposit_settled", { kept: "€200.00", reason: "x" }).text).not.toContain("The rest");
  });

  it("a confirmation names the deposit beside the price", () => {
    const m = writeMail(
      {
        template: "booking_confirmation",
        locale: "en",
        params: { ...PARAMS.booking_confirmation!, deposit: "€200.00", depositOn: "2027-04-10" },
      },
      house,
    );
    expect(m.text).toContain(
      "Damage deposit, from 10 April 2027: €200.00, given back after your stay",
    );
  });

  it("a message keeps its lines, and its links work", () => {
    const m = writeMail(
      {
        template: "guest_message",
        locale: "fr",
        params: {
          ...booking,
          body: "Bonjour,\r\nle plan : https://example.com/plan?a=1&b=2.\nÀ demain <3",
        },
      },
      house,
    );
    expect(m.subject).toBe("Message au sujet de votre séjour à Alfama Loft");
    expect(m.personal).toBe(true);
    expect(m.html).toContain('<a href="https://example.com/plan?a=1&amp;b=2"');
    expect(m.html).toContain("À demain &lt;3");
    expect(m.html).toContain("Bonjour,<br>le plan");
    expect(m.html).toContain("https://app.example.com/guest?token=abc#messages");
  });

  it("where no card can be charged, the host's own words say how to pay", () => {
    const { url: _url, ...rest } = PARAMS.payment_due!;
    const howToPay = "By transfer to PT50 0002 0123 <b>.\nPayPal: https://paypal.me/saudade";
    const due = writeMail(
      { template: "payment_due", locale: "en", params: { ...rest, howToPay } },
      house,
    );
    expect(due.text).toContain(
      "How to pay:\nBy transfer to PT50 0002 0123 <b>.\nPayPal: https://paypal.me/saudade",
    );
    expect(due.html).toContain("PT50 0002 0123 &lt;b&gt;.<br>PayPal: ");
    expect(due.html).toContain('<a href="https://paypal.me/saudade"');
    // no button that leads nowhere, and no word about a card
    expect(due.text).not.toMatch(/by card|Pay €/);
    const confirmed = writeMail(
      {
        template: "booking_confirmation",
        locale: "fr",
        params: { ...PARAMS.booking_confirmation!, howToPay },
      },
      house,
    );
    expect(confirmed.text).toContain("Comment payer");
    expect(confirmed.text).toContain("PayPal: https://paypal.me/saudade");
  });

  it("a report travels as a file with a readable name", () => {
    const m = writeMail(
      { template: "scheduled_report", locale: "en", params: PARAMS.scheduled_report! },
      house,
    );
    expect(m.subject).toBe("Arrivals · Mon 12 April 2027");
    expect(m.files).toEqual([
      {
        filename: "arrivals-2027-04-12.csv",
        contentType: "text/csv; charset=utf-8",
        content: "YSxi",
      },
    ]);
    const kind = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const excel = writeMail(
      {
        template: "scheduled_report",
        locale: "en",
        params: { ...PARAMS.scheduled_report!, attachment: `data:${kind};base64,YSxi` },
      },
      house,
    );
    expect(excel.files).toEqual([
      { filename: "arrivals-2027-04-12.xlsx", contentType: kind, content: "YSxi" },
    ]);
  });

  it("a table that is not what was agreed is left out, and the letter still goes", () => {
    for (const table of [
      "{",
      "[]",
      '[{"columns":[]}]',
      '[{"columns":[],"rows":[[1]],"totals":[]}]',
    ]) {
      const m = writeMail(
        {
          template: "scheduled_report",
          locale: "en",
          params: { ...PARAMS.scheduled_report!, table, facts: "{" },
        },
        house,
      );
      expect(m.html).not.toContain('role="table"');
      expect(m.text).toContain("Mon 12 April 2027");
    }
  });

  it("the links of sign-in and invitation carry their token, and nothing else does", () => {
    const signIn = writeMail(
      { template: "magic_link", locale: "en", params: PARAMS.magic_link! },
      house,
    );
    expect(signIn.text).toContain("https://app.example.com/api/v1/auth/magic?token=t0k");
    // whoever holds an old link gets to the page that sends another one of its kind
    const leads = (purpose: string) =>
      writeMail(
        { template: "magic_link", locale: "en", params: { ...PARAMS.magic_link!, purpose } },
        house,
      );
    expect(leads("login").text).toContain("magic?token=t0k&from=login");
    expect(leads("login").html).toContain("magic?token=t0k&amp;from=login");
    expect(leads("owner_portal").text).not.toContain("from=");
    const invited = writeMail(
      { template: "invitation", locale: "ar", params: PARAMS.invitation! },
      house,
    );
    expect(invited.text).toContain("https://app.example.com/invite/o1/t0k");
    expect(invited.html).toContain("<bdi>Saudade Stays</bdi>");
  });

  it("the way in of somebody without an account says whose it is and what it opens", () => {
    const url = "https://app.example.com/cleaner/K3y";
    const m = writeMail(
      { template: "personal_link", locale: "pt-PT", params: PARAMS.personal_link! },
      house,
    );
    expect(m.fromName).toBe("Saudade Stays");
    expect(m.subject).toBe("As suas limpezas para Saudade Stays");
    expect(m.text).toContain(`Abrir a minha página:\n${url}`);
    expect(m.text).not.toContain("OTAbridge");
    // the address is on a line of its own, without the marks that keep a Latin name in its direction
    const who = { name: "Rosa", org: "Saudade Stays", url };
    expect(linkChat("ar", "repairs", who).split("\n")).toEqual([
      expect.stringContaining("⁨Rosa⁩"),
      url,
    ]);
    expect(linkChat("fr", "cleans", who).replaceAll("\u00a0", " ")).toBe(
      `Bonjour Rosa, voici vos ménages pour Saudade Stays : les jours, les heures et comment entrer. Pas besoin de compte ni de mot de passe.\n${url}`,
    );
  });

  it("refuses a template nobody wrote", () => {
    expect(() => writeMail({ template: "nope", locale: "en", params: {} }, house)).toThrow(/nope/);
  });

  it("nothing from outside becomes markup, a header or a link to elsewhere", () => {
    const nasty = fc.oneof(
      fc.string({ maxLength: 60 }),
      fc.constantFrom(
        '<script>alert("x")</script>',
        "a\r\nBcc: someone@example.com",
        "javascript:alert(1)",
        '"><img src=x onerror=alert(1)>',
      ),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...MAIL_TEMPLATES),
        fc.constantFrom(...GUEST_LANGUAGES),
        nasty,
        nasty,
        nasty,
        (template, locale, name, property, link) => {
          const m = writeMail(
            {
              template,
              locale,
              params: {
                ...PARAMS[template]!,
                name,
                property,
                brand: name,
                body: property,
                note: property,
                org: name,
                rule: name,
                url: link,
                photo: link,
                replyTo: link,
              },
            },
            house,
          );
          expect(m.subject).not.toMatch(/[\r\n]/);
          expect(m.fromName).not.toMatch(/[\r\n]/);
          expect(m.html).not.toMatch(/<script|<img src=x|onerror=alert\(1\)>/i);
          expect(m.html).not.toMatch(/(href|src)="(?!https?:)/);
          expect(m.replyTo === null || /^[^\s<>]+@[^\s<>]+$/.test(m.replyTo)).toBe(true);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("a letter as a message in a channel's conversation", () => {
  const asked = GUEST_TEMPLATES.filter((t) => /^(payment|deposit)_/.test(t));

  it("keeps the words and drops what only a mail needs", () => {
    expect(
      letterAsMessage("payment_due", "en", {
        ...PARAMS.payment_due,
        howToPay: "By transfer to PT50 0002 0123 1234 5678 9015 4.",
      }),
    ).toBe(
      [
        "Hi Clara,",
        "€676.80 to pay by 5 April 2027. This is for your stay at Alfama Loft, 12–21 April.",
        "As agreed on the phone.",
        "How to pay:\nBy transfer to PT50 0002 0123 1234 5678 9015 4.",
        "Pay €676.80:\nhttps://app.example.com/pay/tok\nYou pay by card on a secure page. It takes a minute and needs no account.",
        "Kind regards,\nSaudade Stays",
      ].join("\n\n"),
    );
    // a title that ends by itself gets no second stop
    expect(letterAsMessage("deposit_held", "en", PARAMS.deposit_held!)).not.toMatch(/[.!?]\./);
  });

  it.each(asked.flatMap((t) => GUEST_LANGUAGES.map((l) => [t, l] as const)))(
    "%s in %s names no mail and no button, and its address stands alone",
    (template, locale) => {
      const text = letterAsMessage(template, locale, PARAMS[template]!);
      expect(text).not.toMatch(/undefined|NaN|Invalid Date|\{\w+\}|[\u2068\u2069]/);
      expect(text).not.toContain(PARAMS[template]!.reference);
      expect(text).toContain("Saudade Stays");
      expect(text).not.toMatch(
        /e-?mail|courriel|correo|button|bouton|botón|botão|pulsante|schaltfläche|knop|بريد|زر/i,
      );
      for (const line of text.split("\n").filter((x) => x.includes("https://")))
        expect(line).toMatch(/^https:\/\/\S+$/);
      expect(text.length).toBeLessThan(1500);
    },
  );
});

describe("colours and dates", () => {
  it("reads a colour however it was typed", () => {
    expect(hexColour("#0AF")).toBe("#00aaff");
    expect(hexColour("0f766e")).toBe("#0f766e");
    expect(hexColour(" #0F766E ")).toBe("#0f766e");
    expect(hexColour("teal")).toBeNull();
    expect(hexColour(undefined)).toBeNull();
  });

  it("the words on a button read on any colour (WCAG 1.4.3)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffff }), (n) => {
        const c = `#${n.toString(16).padStart(6, "0")}`;
        expect(contrast(inkOn(c), c)).toBeGreaterThanOrEqual(4.5);
      }),
    );
  });

  it("a page in any host's colour can still be read (WCAG 1.4.3)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffff }), (n) => {
        const p = hostPalette(n.toString(16).padStart(6, "0"))!;
        expect(contrast(p.ink, p.accent)).toBeGreaterThanOrEqual(4.5);
        for (const ground of ["#ffffff", "#f4f5f4"])
          expect(contrast(p.words, ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.softWords, p.soft)).toBeGreaterThanOrEqual(4.5);
      }),
    );
    // dark enough as it is: the words keep the very colour the host picked
    expect(hostPalette("#7c2d12")).toMatchObject({ accent: "#7c2d12", words: "#7c2d12" });
    expect(hostPalette("red</style><script>")).toBeNull();
  });

  it("writes the dates of a stay the way each language does", () => {
    expect(stayDates("2027-04-12", "2027-04-21", "en")).toBe("12–21 April");
    expect(stayDates("2027-04-28", "2027-05-03", "en")).toBe("28 April – 3 May");
    expect(stayDates("2026-12-30", "2027-01-02", "en")).toBe("30 December 2026 – 2 January 2027");
    expect(stayDates("2027-04-12", "2027-04-21", "pt")).toBe("12–21 de abril");
    expect(stayDates("2027-05-01", "2027-05-04", "fr")).toBe("1er–4 mai");
    expect(longDay("2027-05-01", "fr")).toBe("samedi 1er mai 2027");
    expect(weekDay("2027-05-01", "fr")).toBe("samedi 1er mai");
    expect(plainDay("2027-05-01", "fr")).toBe("1er mai 2027");
    expect(stayDates("2027-04-12", undefined, "en")).toBe("12 April 2027");
    expect(stayDates(undefined, undefined, "en")).toBe("");
  });
});

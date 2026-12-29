/**
 * Spec 11 §11.5: a night belongs to a place, so the day it is comes from the clock of a listing and
 * never from the server's. These are the ways the day in London has got into the code before.
 */
const ask =
  "This is the day in London. Ask where: listingToday(…) for one listing, portfolioToday(…) for all of them, dayThere(…) in SQL, localTime(ms, zone).date or dateThere(iso, zone) for a moment (spec 11 §11.5).";
const first10 =
  "CallExpression[callee.property.name='slice'][arguments.0.value=0][arguments.1.value=10]";

export const dayInLondon = [
  {
    selector: "CallExpression[callee.property.name='today'][arguments.0.value='UTC']",
    message: ask,
  },
  {
    // new Date().toISOString().slice(0, 10)
    selector: `${first10}[callee.object.callee.object.type='NewExpression'][callee.object.callee.object.arguments.length=0]`,
    message: ask,
  },
  {
    // clock.now().toString().slice(0, 10)
    selector: `${first10}[callee.object.callee.object.callee.property.name='now']`,
    message: ask,
  },
  {
    // nowIso.slice(0, 10), generatedAt.slice(0, 10)
    selector: `${first10}[callee.object.name=/^(now|nowIso|\\w+At)$/]`,
    message: ask,
  },
  {
    // row.createdAt.slice(0, 10)
    selector: `${first10}[callee.object.property.name=/^(now|nowIso|\\w+At)$/]`,
    message: ask,
  },
  {
    // created_at::date, coalesce(received_at, inserted_at)::date, now()::date
    selector: "TemplateElement[value.raw=/(_at|\\bnow\\(\\))\\)*::date\\b/i]",
    message:
      "A moment cut to a day is the day in London. Use dayThere(moment) for the day at the listing (spec 11 §11.5).",
  },
  {
    selector: "TemplateElement[value.raw=/\\bcurrent_date\\b/i]",
    message:
      "current_date is the day of the database server. Use todayThere(nowIso) for the day at the listing, or pass a day (spec 11 §11.5).",
  },
];

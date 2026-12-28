/** Parts of an address, which may have been cut off in a mail or typed by hand. */

/** Whether this can be the id of something. */
export const isId = (raw: unknown): raw is string =>
  typeof raw === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw);

/** Whether this is a day of the calendar, written 2027-02-28. */
export const isDay = (raw: unknown): raw is string => {
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const at = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(raw);
};

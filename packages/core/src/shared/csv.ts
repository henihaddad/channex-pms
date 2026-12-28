/**
 * One cell of a CSV file, always in quotes.
 *
 * Excel, Numbers and Sheets run a text that begins like a formula when somebody opens the file, and
 * a guest's name is typed by the guest: `=HYPERLINK("https://…","Refund")`. Such a text gets an
 * apostrophe in front, which all three show as plain text. Amounts ("-12.50 EUR"), shares and phone
 * numbers begin with a sign too and stay what they are.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  const text = value === null || value === undefined ? "" : String(value);
  const runs = /^[=@\t\r]|^[+-](?![\d\s()./,-]*(%| [A-Z]{3})?$)/.test(text);
  return `"${(runs ? `'${text}` : text).replace(/"/g, '""')}"`;
}

/** One line of a CSV file, without its end. */
export const csvLine = (values: readonly Parameters<typeof csvCell>[0][]): string =>
  values.map(csvCell).join(",");

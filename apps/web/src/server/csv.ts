import { csvText, type CsvCell } from "@pms/core";

/** A list as a file for a spreadsheet: the first row names the columns. */
export function csvFile(name: string, rows: ReadonlyArray<readonly CsvCell[]>): Response {
  return new Response(csvText(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}.csv"`,
    },
  });
}

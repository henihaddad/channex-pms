import { csvText, type CsvCell } from "@pms/core";
import type { ReportFile } from "@pms/jobs";

/** A file somebody downloads, under its own name. */
export const fileResponse = ({ name, type, content }: ReportFile): Response =>
  new Response(typeof content === "string" ? content : Buffer.from(content), {
    headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"` },
  });

/** A list as a file for a spreadsheet: the first row names the columns. */
export const csvFile = (name: string, rows: ReadonlyArray<readonly CsvCell[]>): Response =>
  fileResponse({
    name: `${name}.csv`,
    type: "text/csv; charset=utf-8",
    content: csvText(rows),
  });

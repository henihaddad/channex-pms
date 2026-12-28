import { isReportKey } from "@pms/core";
import { isReportFormat } from "@pms/jobs";
import type { Said } from "@/lib/report-address";
import { fileResponse } from "@/server/csv";
import { notFound } from "@/server/errors";
import { assertQuota } from "@/server/quota";
import { fileOf, readReport } from "@/server/reports";
import { withPermission } from "@/server/with-permission";

interface Asked {
  report: string;
  format: string;
  said: Said;
}

/**
 * A report as a file (spec 11 §11.3; personas: bookkeeper, portfolio manager): `city_tax.xlsx`,
 * `.csv` or `.pdf`, with the same words in the address as its page. Taking it out of the console
 * needs `export:execute`, and reading it the report's own permission; both are in the audit log.
 */
export const GET = withPermission.route<Asked>(
  "export:execute",
  {
    scope: "organization",
    input: (req, { id }) => {
      const [report = "", format = ""] = String(id).split(".");
      return { report, format, said: Object.fromEntries(req.nextUrl.searchParams) };
    },
    subject: ({ report }) => ({ kind: "report", id: report }),
  },
  async (ctx, { report, format, said }) => {
    if (!isReportKey(report) || !isReportFormat(format)) throw notFound();
    await assertQuota(ctx, "export");
    return fileResponse(fileOf(await readReport(ctx, report, said), format));
  },
);

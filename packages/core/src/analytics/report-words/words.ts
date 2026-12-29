import type { ReportPeriod } from "../periods.js";
import type { ColumnKey, ReportFactKey, ReportGroup, ReportKey, ReportWord } from "../reports.js";

export interface ReportText {
  name: string;
  /** What it answers, in one line under its name. */
  about: string;
  /** What is in the numbers and what is not. */
  counted: string;
}

/**
 * Everything a report says besides its data. One source for the page, the files and the mails,
 * because the worker that sends them cannot read the messages of the web app.
 */
export interface ReportWords {
  groups: Record<ReportGroup, string>;
  reports: Record<ReportKey, ReportText>;
  columns: Record<ColumnKey, string>;
  words: Record<ReportWord, string>;
  facts: Record<ReportFactKey, string>;
  periods: Record<ReportPeriod, string>;
  /** Bookings that came without a channel. */
  direct: string;
  /** A guest whose country nobody told us. */
  unknown: string;
  total: string;
  allProperties: string;
  /** The sheet beside the table that says what it is. */
  sheet: {
    name: string;
    report: string;
    period: string;
    property: string;
    /** In front of what somebody narrowed a list down to: "Guest payments · Cash". */
    only: string;
    made: string;
    counted: string;
  };
  /** Where the period holds nothing: on paper and in a mail. */
  nothing: string;
}

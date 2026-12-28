/** A repair, from the report to the bill (spec 08 §8.8). */
export const ISSUE_STATES = ["open", "assigned", "in_progress", "closed"] as const;
export type IssueState = (typeof ISSUE_STATES)[number];

/** Most urgent first. */
export const ISSUE_SEVERITIES = ["urgent", "high", "normal", "low"] as const;
export type IssueSeverity = (typeof ISSUE_SEVERITIES)[number];

export const isIssueState = (x: unknown): x is IssueState =>
  (ISSUE_STATES as readonly unknown[]).includes(x);

/**
 * Where a repair stands once somebody was given it, or it was taken back from them: nobody has to
 * keep the two in step by hand (OPS-10). Work that began, or is done, stays what it is.
 */
export function issueStands(
  said: IssueState,
  givenTo: { person: string | null; vendor: string | null },
): IssueState {
  const given = givenTo.person !== null || givenTo.vendor !== null;
  if (said === "open" && given) return "assigned";
  if (said === "assigned" && !given) return "open";
  return said;
}

/**
 * What the person who repairs may say about their own job: that they began, and that it is done. What
 * is done stays done; whoever runs the board opens it again.
 */
export const repairSteps = (state: IssueState): readonly IssueState[] => {
  if (state === "closed") return [];
  return state === "in_progress" ? ["closed"] : ["in_progress", "closed"];
};

/** Who bears a cost: as the agreement with the owner says, or somebody else for a reason. */
export type CostBearer = "agreement" | "owner" | "manager";

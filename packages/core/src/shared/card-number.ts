/** How the numbers of the large networks begin, and how long they are. */
const CARDS =
  /^(?:4\d{15}|5[1-5]\d{14}|2[2-7]\d{14}|3[47]\d{13}|3[068]\d{12}|6(?:011|5\d\d|4[4-9]\d)\d{12}|35\d{14}|62\d{14,17})$/;
const LONGEST = 19;

/** The check digit every card number ends with (ISO/IEC 7812). */
function adds(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    const twice = i % 2 === 1 ? d * 2 : d;
    sum += twice > 9 ? twice - 9 : twice;
  }
  return sum % 10 === 0;
}

/**
 * The text with every card number in it masked but for its last four digits (PCI-1). Guests type
 * their card into a message or a wish, and no field for that is safe: we must not keep it. A phone
 * number or a booking code stays as it is.
 */
export function maskCardNumbers(text: string): string {
  const groups = [...text.matchAll(/\d+/g)].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
  }));
  let out = "";
  let done = 0;
  for (const [i, group] of groups.entries()) {
    // part of the card that was masked just now
    const card = group.from < done ? null : cardFrom(text, groups, i);
    if (!card) continue;
    out += `${text.slice(done, group.from)}**** ${card.digits.slice(-4)}`;
    done = groups[card.last]!.to;
  }
  return out + text.slice(done);
}

/** The card that begins with this group of digits, and its last group; an expiry date may follow it. */
function cardFrom(
  text: string,
  groups: ReadonlyArray<{ from: number; to: number }>,
  first: number,
): { digits: string; last: number } | null {
  let digits = "";
  for (let i = first; i < groups.length; i++) {
    const { from, to } = groups[i]!;
    const between = i === first ? "" : text.slice(groups[i - 1]!.to, from);
    if ((i > first && between !== " " && between !== "-") || digits.length + to - from > LONGEST)
      return null;
    digits += text.slice(from, to);
    if (CARDS.test(digits) && adds(digits)) return { digits, last: i };
  }
  return null;
}

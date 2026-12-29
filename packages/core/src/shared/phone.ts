/**
 * Telephone numbers as a chat takes them: digits alone, with the code of the country in front
 * (ITU-T E.164). A number without its country reaches nobody, or a stranger.
 */

/** What is dialled before a number of that country from abroad. No code begins with another one. */
const CODES = new Map(
  (
    "AD376 AE971 AF93 AG1 AI1 AL355 AM374 AO244 AR54 AS1 AT43 AU61 AW297 AX358 AZ994 BA387 BB1 " +
    "BD880 BE32 BF226 BG359 BH973 BI257 BJ229 BL590 BM1 BN673 BO591 BQ599 BR55 BS1 BT975 BW267 " +
    "BY375 BZ501 CA1 CD243 CF236 CG242 CH41 CI225 CK682 CL56 CM237 CN86 CO57 CR506 CU53 CV238 " +
    "CW599 CY357 CZ420 DE49 DJ253 DK45 DM1 DO1 DZ213 EC593 EE372 EG20 EH212 ER291 ES34 ET251 " +
    "FI358 FJ679 FK500 FM691 FO298 FR33 GA241 GB44 GD1 GE995 GF594 GG44 GH233 GI350 GL299 GM220 " +
    "GN224 GP590 GQ240 GR30 GT502 GU1 GW245 GY592 HK852 HN504 HR385 HT509 HU36 ID62 IE353 IL972 " +
    "IM44 IN91 IQ964 IR98 IS354 IT39 JE44 JM1 JO962 JP81 KE254 KG996 KH855 KI686 KM269 KN1 KP850 " +
    "KR82 KW965 KY1 KZ7 LA856 LB961 LC1 LI423 LK94 LR231 LS266 LT370 LU352 LV371 LY218 MA212 " +
    "MC377 MD373 ME382 MF590 MG261 MH692 MK389 ML223 MM95 MN976 MO853 MP1 MQ596 MR222 MS1 MT356 " +
    "MU230 MV960 MW265 MX52 MY60 MZ258 NA264 NC687 NE227 NG234 NI505 NL31 NO47 NP977 NR674 NU683 " +
    "NZ64 OM968 PA507 PE51 PF689 PG675 PH63 PK92 PL48 PM508 PR1 PS970 PT351 PW680 PY595 QA974 " +
    "RE262 RO40 RS381 RU7 RW250 SA966 SB677 SC248 SD249 SE46 SG65 SH290 SI386 SK421 SL232 SM378 " +
    "SN221 SO252 SR597 SS211 ST239 SV503 SX1 SY963 SZ268 TC1 TD235 TG228 TH66 TJ992 TK690 TL670 " +
    "TM993 TN216 TO676 TR90 TT1 TV688 TW886 TZ255 UA380 UG256 US1 UY598 UZ998 VA39 VC1 VE58 VG1 " +
    "VI1 VN84 VU678 WF681 WS685 XK383 YE967 YT262 ZA27 ZM260 ZW263"
  )
    .split(" ")
    .map((x): [string, string] => [x.slice(0, 2), x.slice(2)]),
);
/** Where the zero at the start belongs to the number, from abroad too. */
const KEEP_THEIR_ZERO: ReadonlySet<string> = new Set([
  "39",
  "225",
  "226",
  "229",
  "241",
  "242",
  "378",
]);

/** "351" for Portugal; null for a country nobody can call. */
export const callingCode = (country: string): string | null =>
  CODES.get(country.toUpperCase()) ?? null;

const codeOf = (digits: string): string | null => {
  for (const code of CODES.values()) if (digits.startsWith(code)) return code;
  return null;
};

/**
 * "+351 912 345 678" or "00351…" as digits; null for what cannot be called from everywhere. "+33 06
 * 12 34 56 78" is what people write who are used to the zero, which is left out from abroad.
 */
export function phoneDigits(raw: string): string | null {
  const typed = raw
    .replace(/\(0\)/g, "")
    // spaces, brackets, dots, dashes, and the marks a text in Arabic brings along
    .replace(/[\s().\-/\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const all = typed.startsWith("+") ? typed.slice(1) : typed.startsWith("00") ? typed.slice(2) : "";
  const code = codeOf(all);
  if (!/^\d+$/.test(all) || code === null) return null;
  const rest = all.slice(code.length);
  const theirs = KEEP_THEIR_ZERO.has(code) ? rest : rest.replace(/^0+/, "");
  return theirs.length >= 4 && code.length + theirs.length <= 15 ? code + theirs : null;
}

/** Whether somebody left it at the country's code, which was there before they began. */
export const onlyCallingCode = (raw: string): boolean =>
  /^(\+\d{0,3})?$/.test(raw.replace(/\s/g, ""));

/** The digits as people read them: "+351 912 345 678". */
export function phoneText(digits: string): string {
  const code = codeOf(digits) ?? "";
  return `+${code} ${digits.slice(code.length).replace(/(\d{3})(?=\d{2})/g, "$1 ")}`.trim();
}

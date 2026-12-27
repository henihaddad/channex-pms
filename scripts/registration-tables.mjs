#!/usr/bin/env node
// Rebuilds the code tables that guest registration files are written with (spec 10 §10.6a).
//
//   node scripts/registration-tables.mjs <folder>
//
// The folder holds the authorities' own downloads, under these names:
//   COMUNI.csv, STATI.csv  https://alloggiatiweb.poliziadistato.it (Supporto Tecnico, Tabelle)
//   siba.html              https://siba.ssi.gov.pt/s/documentacao/DocPaisesNH.aspx
//   ine.xlsx               https://www.ine.es/daco/daco42/codmun/diccionario26.xlsx
//   iso.json               codes.json of the npm package i18n-iso-countries (ISO 3166-1)
//
// It writes packages/core/src/places/*.generated.ts and
// packages/core/src/check-in/codes.generated.ts. Nothing here runs in the product.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node scripts/registration-tables.mjs <folder with the downloads>");
  process.exit(1);
}
const root = join(import.meta.dirname, "..");
const read = (name) => readFileSync(join(dir, name));
const lines = (name) =>
  read(name)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter(Boolean);

// ---- ISO 3166-1, and Kosovo's user-assigned code -------------------------------------------
const iso = [
  ...new Map([...JSON.parse(read("iso.json")).map(([a2, a3]) => [a2, a3]), ["XK", "XKX"]]),
].sort(([a], [b]) => (a < b ? -1 : 1));

// ---- SIBA: the codes its table accepts (Germany is "D", Kosovo "RKS") ----------------------
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const siba = [
  ...decode(decode(read("siba.html").toString("utf8"))).matchAll(
    /<Codigo_ICAO>\s*([A-Z]{1,3})\s*<\/Codigo_ICAO>/g,
  ),
].map((m) => m[1]);

// ---- Alloggiati Web: states ----------------------------------------------------------------
const fold = (s) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z]+/g, " ")
    .trim();
// where the police's name is not the name CLDR gives the country in Italian
const POLICE_NAMES = {
  AI: "ANGUILLA (ISOLA)",
  BH: "BAHREIN",
  BM: "BERMUDE",
  BN: "BRUNEI DARUSSALAM",
  KY: "CAYMAN (ISOLE)",
  CX: "CHRISTMAS",
  CC: "COCOS",
  CG: "CONGO",
  FO: "FAER OER",
  RU: "FEDERAZIONE RUSSA",
  GF: "GUAYANA FRANCESE",
  VI: "ISOLE VERGINI",
  RE: "LA REUNION",
  MY: "MALAYSIA",
  FK: "MALVINE",
  IM: "MAN",
  MH: "MARSHALL",
  MU: "MAURIZIO",
  FM: "MICRONESIA STATI FEDERALI",
  MM: "MYANMAR (BIRMANIA)",
  NF: "NORFOLK",
  PW: "PALAU REPUBBLICA",
  PS: "PALESTINA",
  PG: "PAPUASIA N.GUINEA",
  PN: "PITCAIRN",
  PF: "POLINESIA",
  PR: "PUERTO RICO",
  SK: "REPUBBLICA SLOVACCA",
  KN: "S. CHRISTOPHER E NEVIS",
  EH: "SAHARA SPAGNOLO",
  LC: "SAINT LUCIA",
  PM: "SAINT PIERRE ET MIQUELON",
  SB: "SALOMONE",
  SH: "SANT'ELENA",
  ST: "SAO TOME' E PRINCIPE",
  LK: "SRI LANKA (CEYLON)",
  VA: "STATO DELLA CITTA' DEL VATICANO",
  SS: "SUD SUDAN",
  SZ: "SWAZILAND",
  TL: "TIMOR",
  TC: "TURKS",
  VG: "VERGINI BRITANNICHE (ISOLE)",
  WF: "WALLIS",
  CD: "REPUBBLICA DEMOCRATICA DEL CONGO",
  CZ: "REPUBBLICA CECA",
  GS: "GEORGIA SUD E ISOLE SANDWICH AUSTRALI",
  HK: "HONG KONG",
  MO: "MACAO",
  US: "STATI UNITI D'AMERICA",
};
const states = new Map();
for (const line of lines("STATI.csv").slice(1)) {
  const [code, name, , end] = line.split(",");
  if (!end) states.set(fold(name), code);
}
const italian = new Intl.DisplayNames(["it"], { type: "region" });
const alloggiati = [];
const without = [];
for (const [a2] of iso) {
  const code = states.get(fold(POLICE_NAMES[a2] ?? italian.of(a2) ?? ""));
  if (code) alloggiati.push([a2, code]);
  else without.push(`${a2} ${italian.of(a2)}`);
}
const used = new Set(alloggiati.map(([, c]) => c));
console.log("no code at Alloggiati Web:", without.join(", "));
console.log(
  "states nobody maps to:",
  [...states]
    .filter(([, c]) => !used.has(c))
    .map(([n]) => n)
    .join(", "),
);

// ---- Alloggiati Web: comuni, the ones that have ceased too (people were born there) --------
const comuni = lines("COMUNI.csv")
  .slice(1)
  .map((line) => {
    const [code, name, province, end = ""] = line.split(",");
    const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(end);
    return [code, name, province, ...(m ? [`${m[3]}-${m[2]}-${m[1]}`] : [])].join("|");
  });

// ---- INE: Spanish municipalities -----------------------------------------------------------
/** The files of a zip archive, by name. */
function unzip(buffer) {
  const out = new Map();
  let at = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const count = buffer.readUInt16LE(at + 10);
  at = buffer.readUInt32LE(at + 16);
  for (let i = 0; i < count; i++) {
    const [method, size, nameLength, extra, comment, local] = [
      buffer.readUInt16LE(at + 10),
      buffer.readUInt32LE(at + 20),
      buffer.readUInt16LE(at + 28),
      buffer.readUInt16LE(at + 30),
      buffer.readUInt16LE(at + 32),
      buffer.readUInt32LE(at + 42),
    ];
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + size);
    out.set(name, () => (method === 8 ? inflateRawSync(body) : body).toString("utf8"));
    at += 46 + nameLength + extra + comment;
  }
  return out;
}
const text = (xml) =>
  decode([...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]).join(""))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"');
const book = unzip(read("ine.xlsx"));
const shared = [
  ...book
    .get("xl/sharedStrings.xml")()
    .matchAll(/<si>(.*?)<\/si>/gs),
].map((m) => text(m[1]));
const sheet = [...book.keys()].find((n) => n.startsWith("xl/worksheets/sheet"));
const municipios = [];
for (const [, row] of book
  .get(sheet)()
  .matchAll(/<row[^>]*>(.*?)<\/row>/gs)) {
  const cells = [...row.matchAll(/<c([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].map(([, attrs, body]) => {
    const v = /<v>([^<]*)<\/v>/.exec(body ?? "")?.[1];
    return v === undefined ? text(body ?? "") : attrs.includes('t="s"') ? shared[Number(v)] : v;
  });
  const [, province, municipality, , name] = cells;
  if (/^\d{2}$/.test(province ?? "") && /^\d{3}$/.test(municipality ?? ""))
    municipios.push(`${province}${municipality}|${name}`);
}

// ---- written out ---------------------------------------------------------------------------
const head = (source) =>
  `// Written by scripts/registration-tables.mjs. Do not edit.\n// Source: ${source}\n`;
const wrap = (words, width = 96) => {
  const out = [""];
  for (const w of words)
    if (out.at(-1).length + w.length + 1 > width) out.push(w);
    else out[out.length - 1] += (out.at(-1) ? " " : "") + w;
  return out.join("\n");
};
writeFileSync(
  join(root, "packages/core/src/check-in/codes.generated.ts"),
  `${head("ISO 3166-1; siba.ssi.gov.pt, table of countries; alloggiatiweb.poliziadistato.it, STATI")}
/** alpha-2:alpha-3 */
export const ISO_COUNTRIES: string = \`
${wrap(iso.map(([a, b]) => `${a}:${b}`))}\`;

/** The country codes SIBA accepts. */
export const SIBA_COUNTRIES: string = \`
${wrap(siba)}\`;

/** alpha-2:code of the state at Alloggiati Web */
export const ALLOGGIATI_STATES: string = \`
${wrap(alloggiati.map(([a, b]) => `${a}:${b}`))}\`;
`,
);
writeFileSync(
  join(root, "packages/core/src/places/italy.generated.ts"),
  `${head("alloggiatiweb.poliziadistato.it, COMUNI")}
/** code|name|province|last day, one comune a line; the last day only where it has ceased. */
export const COMUNI: string = \`
${comuni.join("\n")}\`;
`,
);
writeFileSync(
  join(root, "packages/core/src/places/spain.generated.ts"),
  `${head("ine.es, Relación de municipios y códigos a 1 de enero de 2026")}
/** code|name, one municipality a line; the first two digits are the province. */
export const MUNICIPIOS: string = \`
${municipios.join("\n")}\`;
`,
);
console.log({
  iso: iso.length,
  siba: siba.length,
  states: alloggiati.length,
  comuni: comuni.length,
  municipios: municipios.length,
});

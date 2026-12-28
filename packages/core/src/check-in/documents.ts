import { documentKey } from "./text.js";

const LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

/** A Spanish DNI: eight digits and the letter that goes with them. */
export function isDni(number: string): boolean {
  const m = /^(\d{1,8})([A-Z])$/.exec(documentKey(number));
  return m !== null && LETTERS[Number(m[1]) % 23] === m[2];
}

/** The number of a foreigner in Spain: X, Y or Z, seven digits and the letter. */
export function isNie(number: string): boolean {
  const m = /^([XYZ])(\d{7})([A-Z])$/.exec(documentKey(number));
  return m !== null && LETTERS[Number(`${"XYZ".indexOf(m[1]!)}${m[2]!}`) % 23] === m[3];
}

/** DNI with its leading zeros, as the ministry's check wants it. */
export const dniKey = (number: string): string => documentKey(number).padStart(9, "0");

/** The nine characters of the card itself: `ABC123456` on a DNI, `E12345678` on a residence card. */
export const isSupport = (number: string): boolean => /^[A-Z0-9]{9}$/.test(documentKey(number));

/** A Portuguese tax number: nine digits, the last one checks the others. */
export function isNif(number: string): boolean {
  if (!/^\d{9}$/.test(number)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(number[i]) * (9 - i);
  const check = 11 - (sum % 11);
  return Number(number[8]) === (check > 9 ? 0 : check);
}

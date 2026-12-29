/**
 * The letters the product writes (spec 09 §9.5a): what a letter is made of, whoever reads it.
 * Building a letter and drawing it are apart: `write.ts` finds the words for a template, `html.ts`
 * and `text.ts` draw any letter. Nothing here knows how a mail is sent.
 */

/** The languages guests are written to in: the same as the inbox's own answers (spec 09 §9.2a). */
export const GUEST_LANGUAGES = ["en", "fr", "es", "pt", "it", "de", "nl", "ar"] as const;
export type GuestLanguage = (typeof GUEST_LANGUAGES)[number];

/** The languages of the console, for the people who work in it and for owners. */
export const ACCOUNT_LANGUAGES = ["en", "fr", "ar"] as const;
export type AccountLanguage = (typeof ACCOUNT_LANGUAGES)[number];

/**
 * The languages of whoever works with a link of their own (spec 08 §8.7a): their page is small
 * enough to be whole in two more, and so is what reaches them.
 */
export const LINK_LANGUAGES = ["en", "fr", "es", "pt", "ar"] as const;
export type LinkLanguage = (typeof LINK_LANGUAGES)[number];

/** One arrival or departure: its word, the day and the hour. */
export interface LetterDay {
  label: string;
  day: string;
  time: string;
}

export interface LetterFact {
  label: string;
  value: string;
  /** The figure a reader looks for first. */
  strong?: boolean;
  /** A code, a phone number or an address of the web: read left to right in every language. */
  ltr?: boolean;
}

/** One piece of news among several, with the page it leads to. */
export interface LetterItem {
  title: string;
  /** What it is about, or somebody's own first words: shown in the direction they are written in. */
  text: string;
  url: string;
}

/** The rows of a report, or the first of them. A phone shows each row as a small card. */
export interface LetterTable {
  /** Figures stand under each other at the end of their column. */
  columns: Array<{ label: string; figure?: boolean }>;
  rows: string[][];
  /** Under the rows, one line for each currency. */
  totals: string[][];
}

/** A line of the small print, with the page it speaks of. */
export interface LetterNote {
  text: string;
  link?: { label: string; url: string };
}

export interface LetterFile {
  filename: string;
  /** With its parameters, as a mail header takes it: `text/calendar; charset=utf-8; method=PUBLISH`. */
  contentType: string;
  /** Base64. */
  content: string;
}

export interface Letter {
  language: GuestLanguage;
  subject: string;
  /** What an inbox shows after the subject. */
  preview: string;
  /** Whose letter it is: the host for their guests, the product for its accounts. */
  sender: string;
  /** Under the sender's name at the top: the place the letter is about. */
  about?: string;
  /** The sender's own colour, `#rrggbb`, for the button. */
  colour?: string;
  /** A picture of the place: a full address, or none. */
  photo?: string;
  title: string;
  hello?: string;
  lead: string[];
  /** Somebody's own words, kept line by line. */
  quote?: string;
  days?: [LetterDay, LetterDay];
  facts?: LetterFact[];
  items?: LetterItem[];
  table?: LetterTable;
  /** Somebody's own words on how to do a thing, under a heading and kept line by line. */
  howTo?: { title: string; words: string };
  button?: { label: string; url: string };
  after?: string[];
  /** The end of a letter from one person to another: "Kind regards," and the name under it. */
  regards?: { words: string; name: string; phone?: string };
  /** Why the reader gets this, and where an answer goes. */
  footer: LetterNote[];
  files?: LetterFile[];
}

/** A letter ready for a transport. */
export interface WrittenMail {
  subject: string;
  html: string;
  text: string;
  /** The name a mailbox shows; the address stays the one the server sends from. */
  fromName: string;
  replyTo: string | null;
  files: LetterFile[];
  /** Written by a person, so an "out of office" may answer it. */
  personal: boolean;
}

/** Where the form lives: a guest opens it with the token of their stay. */
export const CHECK_IN_LINK = "/guest/check-in?token=";

/** Whether a message takes its reader to the online check-in. */
export const hasCheckInLink = (text: string): boolean => text.includes(CHECK_IN_LINK);

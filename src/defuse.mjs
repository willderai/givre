// Text a page controls (its title, link and button labels, the text itself) is handed to a role
// inside a data banner. A page must not be able to close the banner early or fake its own. The
// banner markers are all square-bracketed lines, so every bracket in page text is defused: NFKC
// folds full-width and compatibility brackets and letters to ASCII, zero-width and other format
// (Cf) characters are dropped, and then each "[" and "]" becomes "(" and ")". Whatever spelling a
// marker takes (extra spaces, zero-width characters, a newline inside), it needs a bracket.
// Look-alike letters from other scripts do not change that: no bracket, no marker.

/** `text` with format characters removed, NFKC-normalised and every square bracket turned into a parenthesis. */
export function defuse(text) {
  return String(text ?? "").normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\[/g, "(").replace(/\]/g, ")");
}

/** Normalised for matching only (labels against stop words): NFKC, no format characters. */
export const normaliseText = text => String(text ?? "").normalize("NFKC").replace(/\p{Cf}/gu, "");

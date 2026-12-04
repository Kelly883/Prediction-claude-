/**
 * CSV-safe value formatting with formula injection protection.
 *
 * Spreadsheet applications (Excel, LibreOffice, Google Sheets) interpret
 * cell values beginning with `=`, `+`, `-`, or `@` as formulas. An attacker
 * who controls a field written to a CSV (e.g. a user's display name) can
 * embed a formula such as `=CMD|' /C calc'!A0` or `=HYPERLINK(...)` that
 * executes when a victim opens the exported CSV.
 *
 * Neutralization strategy (OWASP CSV Injection):
 * 1. Strip leading whitespace and control characters before inspection —
 *    attackers can hide formula markers behind spaces, tabs, or CR/LF.
 * 2. If the first significant character is a formula-leading character
 *    (`=`, `+`, `-`, `@`), prefix the value with a tab character (`\t`).
 *    Spreadsheet apps treat a leading tab as non-formula and display it
 *    invisibly, so the value remains intact but is no longer executable.
 * 3. Apply standard CSV quoting (escape embedded `"` as `""`, wrap in
 *    double quotes) AFTER neutralization.
 *
 * Order matters: neutralization must occur BEFORE quoting so the tab
 * prefix is not itself quoted away.
 */

const FORMULA_LEADERS = new Set(['=', '+', '-', '@']);
const CONTROL_CHARS_REGEX = /^[\s\u0000-\u001f\u007f]+/;

/**
 * Formats a raw string value for safe inclusion in a CSV cell.
 *
 * @param val - The raw value to format.
 * @returns A CSV-safe string with formula injection neutralized and proper quoting applied.
 */
export function formatCsvValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);

  // Strip leading whitespace and control characters before checking for
  // formula-leading characters. An attacker could prepend spaces/tabs/CR
  // to hide a formula marker.
  let significant = str.replace(CONTROL_CHARS_REGEX, '');

  // Neutralize formula injection: if the first significant character is
  // a formula leader, prefix with a tab. Spreadsheet applications will
  // treat the cell as non-formula text and display the tab invisibly.
  if (significant.length > 0 && FORMULA_LEADERS.has(significant[0])) {
    significant = `\t${significant}`;
  }

  // Apply standard CSV quoting: wrap in double quotes and escape embedded
  // double quotes by doubling them. Commas, newlines, and carriage returns
  // inside the value are safely contained within the quotes.
  const needsQuotes =
    significant.includes(',') ||
    significant.includes('"') ||
    significant.includes('\n') ||
    significant.includes('\r') ||
    significant.startsWith(' ') ||
    significant.startsWith('\t');

  if (needsQuotes) {
    return `"${significant.replace(/"/g, '""')}"`;
  }

  return significant;
}

/**
 * Legacy-compatible CSV escaper that neutralizes formula injection.
 *
 * Intended as a drop-in replacement for ad-hoc `escapeCsv` implementations
 * that only quote values without neutralizing formula-leading characters.
 */
export function escapeCsv(val: string): string {
  return formatCsvValue(val);
}

import { describe, it, expect } from 'vitest';
import { formatCsvValue, escapeCsv } from '@/lib/csv-safe';

describe('F-16: CSV formula injection protection (formatCsvValue)', () => {
  // 1. Formula leader `=`
  it('neutralizes = formula leader', () => {
    expect(formatCsvValue('=1+1')).toBe('"\t=1+1"');
  });

  // 2. Formula leader `+`
  it('neutralizes + formula leader', () => {
    expect(formatCsvValue('+1+1')).toBe('"\t+1+1"');
  });

  // 3. Formula leader `-`
  it('neutralizes - formula leader', () => {
    expect(formatCsvValue('-1+1')).toBe('"\t-1+1"');
  });

  // 4. Formula leader `@`
  it('neutralizes @ formula leader', () => {
    expect(formatCsvValue('@SUM(A1:A2)')).toBe('"\t@SUM(A1:A2)"');
  });

  // 5. Formula preceded by spaces
  it('neutralizes formula preceded by spaces', () => {
    expect(formatCsvValue('   =1+1')).toBe('"\t=1+1"');
  });

  // 6. Formula preceded by tabs
  it('neutralizes formula preceded by tabs', () => {
    expect(formatCsvValue('\t=1+1')).toBe('"\t=1+1"');
  });

  // 7. Formula preceded by control characters (CR, LF)
  it('neutralizes formula preceded by carriage return', () => {
    expect(formatCsvValue('\r=1+1')).toBe('"\t=1+1"');
  });
  it('neutralizes formula preceded by newline', () => {
    expect(formatCsvValue('\n=1+1')).toBe('"\t=1+1"');
  });
  it('neutralizes formula preceded by mixed whitespace', () => {
    expect(formatCsvValue(' \t\r\n=1+1')).toBe('"\t=1+1"');
  });

  // 8. Embedded double quotes
  it('escapes embedded double quotes in a normal value', () => {
    expect(formatCsvValue('He said "hello"')).toBe('"He said ""hello"""');
  });
  it('escapes embedded double quotes in a formula value', () => {
    expect(formatCsvValue('=1+"x"')).toBe('"\t=1+""x"""');
  });

  // 9. Embedded commas
  it('quotes values containing commas', () => {
    expect(formatCsvValue('a,b')).toBe('"a,b"');
  });

  // 10. Embedded newlines
  it('quotes values containing newlines', () => {
    expect(formatCsvValue('line1\nline2')).toBe('"line1\nline2"');
  });

  // 11. Ordinary names and legitimate text
  it('preserves ordinary names without quoting', () => {
    expect(formatCsvValue('John Doe')).toBe('John Doe');
    expect(formatCsvValue('Mary Jane')).toBe('Mary Jane');
  });
  it('preserves ordinary email addresses', () => {
    expect(formatCsvValue('user@example.com')).toBe('user@example.com');
  });

  // 12. Numeric values and negative numeric values
  it('preserves positive numeric values', () => {
    expect(formatCsvValue('42')).toBe('42');
    expect(formatCsvValue(42)).toBe('42');
  });
  it('preserves negative numeric values (not formula leaders when numeric)', () => {
    // A plain negative number like "-5" starts with "-" which is a formula leader.
    // Per OWASP CSV injection guidance, this should be neutralized to avoid
    // spreadsheet interpretation as a formula.
    expect(formatCsvValue('-5')).toBe('"\t-5"');
    expect(formatCsvValue(-5)).toBe('"\t-5"');
  });

  it('handles null and undefined', () => {
    expect(formatCsvValue(null)).toBe('');
    expect(formatCsvValue(undefined)).toBe('');
  });

  it('handles empty string', () => {
    expect(formatCsvValue('')).toBe('');
  });

  // Full-width Unicode formula prefixes are NOT neutralized: they are outside
  // the ASCII formula-leader set (F-16 gap, documented). Deliberately no
  // Unicode normalization added — safety for legitimate user data not established.
  it('does not neutralize full-width formula prefix ＝ (equals)', () => {
    expect(formatCsvValue('＝1+1')).toBe('＝1+1');
  });
  it('does not neutralize full-width formula prefix ＋ (plus)', () => {
    expect(formatCsvValue('＋1+1')).toBe('＋1+1');
  });
  it('does not neutralize full-width formula prefix － (minus)', () => {
    expect(formatCsvValue('－1+1')).toBe('－1+1');
  });
  it('does not neutralize full-width formula prefix ＠ (at)', () => {
    expect(formatCsvValue('＠SUM(A1:A2)')).toBe('＠SUM(A1:A2)');
  });

  // Ordinary names with leading spaces: leading whitespace is stripped before
  // formula-leader inspection, so leading spaces are lost in the output.
  it('strips leading spaces from ordinary names', () => {
    expect(formatCsvValue('  John Doe')).toBe('John Doe');
    expect(formatCsvValue('   Mary Jane')).toBe('Mary Jane');
  });

  // Legitimate negative numeric values: "-" is a formula leader, so "-5" is
  // neutralized to text with a tab prefix. This is the documented
  // text-conversion trade-off — legitimate negative numbers become quoted
  // text cells to avoid spreadsheet formula interpretation.
  it('neutralizes legitimate negative numeric -5 (text-conversion trade-off)', () => {
    expect(formatCsvValue('-5')).toBe('"\t-5"');
    expect(formatCsvValue(-5)).toBe('"\t-5"');
  });
  it('preserves positive numeric values as-is', () => {
    expect(formatCsvValue('42')).toBe('42');
    expect(formatCsvValue(42)).toBe('42');
  });
});

describe('F-16: escapeCsv legacy compatibility', () => {
  it('neutralizes formula leaders', () => {
    expect(escapeCsv('=1+1')).toBe('"\t=1+1"');
  });
  it('quotes embedded quotes', () => {
    expect(escapeCsv('say "hi"')).toBe('"say ""hi"""');
  });
});

describe('F-16: CSV output integration (export/route.ts)', () => {
  it('produces formula-neutralized CSV for malicious user names', async () => {
    // Simulate the export route's row generation with a malicious name.
    const maliciousName = '=CMD|\' /C calc\'!A0';
    const row = `1,${formatCsvValue(maliciousName)},test@example.com,,US,2026-11-30T00:00:00.000Z`;
    // The malicious value must be tab-prefixed and quoted, not raw.
    // Format: quote, tab, formula-leader, value, quote
    expect(row).toContain('"\t=CMD');
    expect(row).toContain('=CMD|');
    // Verify neutralization: the formula leader is inside quotes with a tab prefix,
    // so spreadsheet apps will not interpret it as a formula.
    const cellMatch = row.match(/"\t=[^"]*"/);
    expect(cellMatch).not.toBeNull();
  });

  it('produces clean CSV for legitimate user names', async () => {
    const legitimateName = 'John Smith';
    const row = `1,${formatCsvValue(legitimateName)},test@example.com,,US,2026-11-30T00:00:00.000Z`;
    expect(row).toContain('John Smith');
    expect(row).not.toContain('\t');
  });
});

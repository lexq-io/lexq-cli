/**
 * Writes a whole number, such as a count, with the same thousands separator in every locale:
 * 12345 becomes 12,345. A German locale would write it as 12.345, the way the CLI writes a
 * decimal.
 */
export function formatCount(count: number): string {
  return count.toLocaleString('en-US');
}

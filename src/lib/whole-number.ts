/**
 * Reads the value of an option that takes a whole number, such as `--max-records`.
 *
 * `Number('10k')` is NaN, which JSON writes as null. LexQ then used its default of 1,000 records,
 * as if the option were not there. It also cut a fraction off, so `--traffic-rate 33.3` became 33.
 */
export function wholeNumber(flag: string, value: string): number {
  const number = Number(value);
  if (Number.isInteger(number) && number >= 1) return number;
  throw new Error(`${flag} takes a whole number of at least 1, not ${JSON.stringify(value)}.`);
}

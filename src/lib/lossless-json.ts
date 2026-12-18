import {
  LosslessNumber,
  parse as losslessParse,
  stringify as losslessStringify,
} from 'lossless-json';

/**
 * JSON reading and writing that keeps every number exactly as it was written.
 *
 * The LexQ engine stores policy numbers as arbitrary-precision decimals: rule condition values,
 * action parameters, and the facts you send to the execution API. It returns a request's facts
 * and contexts with the text they were sent in, so `1.50` comes back as `1.50`. Read with
 * `JSON.parse` or `Number()`, `1.50` would print as `1.5` and `0.0000001` as `1e-7`, and a
 * 34-digit value would be rounded to the 17 or so significant digits an IEEE-754 double holds,
 * with no error.
 *
 * So every JSON hop that can carry a number from LexQ or from you uses {@link parseJson} and
 * {@link stringifyJson} instead: HTTP request and response bodies, `--json` and `--file` inputs,
 * tool arguments that carry JSON as text, stdout, stderr, and MCP tool results. A command's JSON
 * output writes each number as LexQ wrote it, and a number you write in JSON is sent as you wrote
 * it. A tool argument sent as a JSON number reaches the tool already parsed, so its text is not
 * kept.
 *
 * ## What you get back
 *
 * A number keeps its plain `number` type only when JavaScript writes it back with the same
 * text, as it does for `100` or `0.25`. Any other literal comes back as a `LosslessNumber`,
 * which holds the original text: `1.50`, `100.0`, `0.0000001`, `1E5`, or a value a double
 * cannot hold. A floating-point value the engine writes as `40.0` is one of these.
 *
 * A `LosslessNumber` is not a `number`. `String(x)`, template literals and `Array.join` give
 * you the exact text, but arithmetic silently rounds or throws, and `x.toFixed()` does not
 * exist. Pass these values through as they are. A ratio LexQ computes as a floating-point value,
 * such as a match rate, may be converted with `Number(x)` to format it for a table. Do not
 * convert an exact decimal: `Number(x)` rounds it, and throws when it is outside a double's range.
 */
const parseNumber = (value: string): number | LosslessNumber => {
  const parsed = parseFloat(value);
  return String(parsed) === value ? parsed : new LosslessNumber(value);
};

/**
 * Parses JSON text. A number comes back as a `number` only when JavaScript writes it back with
 * the same text. Any other literal comes back as a `LosslessNumber` that holds its text.
 */
export const parseJson = (text: string): unknown => losslessParse(text, undefined, parseNumber);

/**
 * Serializes to JSON, writing preserved numbers back as plain number literals.
 *
 * Use this rather than `JSON.stringify` anywhere a value may have come from {@link parseJson}.
 * The native one turns a preserved number into an object, which breaks both the wire format and
 * `lexq ... --json | jq`.
 */
export const stringifyJson = (value: unknown, space?: number | string): string | undefined =>
  losslessStringify(value, undefined, space);

/** Type guard for a preserved number. Check this before any generic object branch. */
export const isLosslessNumber = (value: unknown): value is LosslessNumber =>
  value instanceof LosslessNumber;

export { LosslessNumber };

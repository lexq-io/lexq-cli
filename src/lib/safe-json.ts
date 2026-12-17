import { stringifyJson } from '@/lib/lossless-json';

/**
 * Characters a terminal or a text renderer acts on: the C0 controls, DEL and the C1 controls
 * (U+009B starts a control sequence like ESC [), the line and paragraph separators, and the
 * text-direction marks, embeddings, overrides and isolates. JSON escapes the C0 controls inside
 * strings, and they are matched here as well so that the result does not rely on that.
 */
// eslint-disable-next-line no-control-regex -- the C0 controls are among the characters it matches
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * A value written by a user, such as a rule name or an action parameter, as JSON text that is safe
 * to print. Every character UNSAFE matches is written as a \u escape, so the text cannot drive the
 * terminal, start a new line, or carry a raw text-direction control. Inside a JSON string such an
 * escape stands for the same character, and a preserved number keeps every digit.
 */
export function safeJson(value: unknown): string {
  const json = stringifyJson(value) ?? String(value);
  return json.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

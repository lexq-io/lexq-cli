import { stringifyJson } from '@/lib/lossless-json';

/**
 * Characters a terminal or a text renderer acts on: the C0 controls, DEL and the C1 controls
 * (U+009B starts a control sequence like ESC [), the line and paragraph separators, and the
 * text-direction marks, embeddings, overrides and isolates. JSON escapes the C0 controls inside
 * strings, and they are matched here as well so that the result does not rely on that.
 */
// eslint-disable-next-line no-control-regex -- the C0 controls are among the characters it matches
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const escape = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

/**
 * Text printed inside a line, such as a fact key in a warning. Every character UNSAFE matches
 * becomes a \u escape, a line feed too, so the text cannot start a line of its own.
 */
export function safeLine(text: string): string {
  return text.replace(UNSAFE, escape);
}

/**
 * JSON text or a table cell. Line feeds stay: JSON is indented with them, and a table prints a
 * line feed in a cell as a second line inside the cell's borders. Every other character UNSAFE
 * matches is escaped. Inside a JSON string the escape stands for the same character, so the
 * value reads back unchanged.
 */
export function safeBlock(text: string): string {
  return text.replace(UNSAFE, (c) => (c === '\n' ? c : escape(c)));
}

/**
 * A file printed to a terminal. Line feeds and tabs stay, and so does a carriage return right
 * before a line feed, the line ending RFC 4180 gives CSV. Any other carriage return is escaped:
 * it moves the cursor back to the start of the line, and what follows prints over the line.
 */
export function safeFile(text: string): string {
  return text.replace(UNSAFE, (c, offset: number) =>
    c === '\n' || c === '\t' || (c === '\r' && text[offset + 1] === '\n') ? c : escape(c),
  );
}

/**
 * A value written by a user, such as a rule name or an action parameter, as JSON text that is safe
 * to print. Every character UNSAFE matches is written as a \u escape, so the text cannot drive the
 * terminal, start a new line, or carry a raw text-direction control. Inside a JSON string such an
 * escape stands for the same character, and a preserved number keeps every digit.
 */
export function safeJson(value: unknown): string {
  return safeLine(stringifyJson(value) ?? String(value));
}

/** A path segment the URL parser leaves as it is. `.` and `..` match too, and are refused on their own. */
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/** What the URL parser drops from anywhere in a URL: tabs and line breaks. */
const DROPPED = /[\t\n\r]/g;

/**
 * A request path with each value in a segment of its own, as in
 * apiPath`policy-groups/${groupId}/versions`.
 *
 * A `/` in a value would add segments. The URL parser removes a `.` segment, and a `..` segment
 * together with the one before it, also when the dots are written as `%2e`. It reads `\` as `/` and
 * ends the path at `?` or `#`. It also drops tabs and line breaks, so they are dropped here too, and
 * what is left is checked as it would be sent. A value is refused, before the request is sent, when
 * what is left is empty, is `.` or `..`, or has a character other than A-Z, a-z, 0-9, `-`, `_`, `.`
 * or `~`.
 */
export function apiPath(strings: TemplateStringsArray, ...values: unknown[]): string {
  let path = strings[0] ?? '';
  values.forEach((value, i) => {
    const segment = String(value).replace(DROPPED, '');
    if (!SEGMENT.test(segment) || segment === '.' || segment === '..') {
      throw new Error(
        "Each ID or key in a request path must be made of A-Z, a-z, 0-9, '-', '_', '.' and '~', and cannot be empty, '.' or '..'. Pass IDs and keys exactly as LexQ returned them.",
      );
    }
    path += segment + (strings[i + 1] ?? '');
  });
  return path;
}

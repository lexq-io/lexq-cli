/**
 * What `printError` prints for a failed command. The stdio MCP server returns the same when a
 * tool's request to LexQ fails.
 *
 * A refusal from LexQ gives its code, message and HTTP status. When the error envelope carries
 * `data`, such as the traces of a dry run whose action failed, it is added unchanged as `data`.
 *
 * Write the result with `stringifyJson`: `data` may hold numbers that `JSON.stringify` would
 * turn into objects.
 */
export function errorOutput(error: unknown): Record<string, unknown> {
  if (error instanceof Error && 'errorCode' in error) {
    const apiErr = error as Error & {
      errorCode: string | null;
      statusCode: number;
      data?: unknown;
    };
    return {
      error: apiErr.errorCode ?? 'UNKNOWN',
      message: apiErr.message,
      status: apiErr.statusCode,
      ...(apiErr.data === undefined ? {} : { data: apiErr.data }),
    };
  }
  if (error instanceof Error) return { error: 'CLI_ERROR', message: error.message };
  return { error: 'UNKNOWN', message: String(error) };
}

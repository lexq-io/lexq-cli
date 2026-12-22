/**
 * Ends the process after stdout and stderr have been written out.
 *
 * On a pipe, `process.exit()` alone drops what the pipe has not taken yet. An error with a long
 * `data` field, or the `--dry-run` preview of a long body, was cut off in the middle of its JSON.
 */
export async function exit(code: number): Promise<never> {
  await Promise.all([written(process.stdout), written(process.stderr)]);
  // eslint-disable-next-line no-restricted-properties
  process.exit(code);
}

/** Resolves when what was written to `stream` so far is out, or when its reader has gone. */
function written(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    stream.once('error', () => resolve());
    stream.write('', () => resolve());
  });
}

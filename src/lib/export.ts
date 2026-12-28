import { fstatSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import type { Command } from 'commander';
import { apiRequest, type ApiClientOptions } from '@/lib/api-client';
import type { OutputFormat } from '@/lib/output';
import { printDone } from '@/lib/print';
import { safeFile } from '@/lib/safe-json';
import { ExportFormat as ExportFormatName } from '@/types/enums';

export type ExportFormat = Lowercase<(typeof ExportFormatName)[number]>;

/**
 * The export formats the server accepts, in a stable order.
 *
 * The server owns this vocabulary and delivers it in the contract manifest. A list
 * written out here would go on passing every check while the server moved on without
 * it, and the hand-written copies had already drifted: the four MCP tools split two
 * and two over which of the two values came first.
 *
 * The manifest carries constant names (`CSV`); the request parameter is the lowercase
 * form, a rule the server enforces.
 *
 * The order is settled here rather than taken from the manifest. Which formats exist
 * is the server's call; the order they are listed in is this package's, and sorting
 * means a third format arrives without anyone having to decide where it goes.
 */
export const EXPORT_FORMATS = ExportFormatName.map((name) => name.toLowerCase()).sort() as [
  ExportFormat,
  ...ExportFormat[],
];

/**
 * Read the `--as` value, rejecting anything that is not an export format.
 *
 * The earlier form fell back to `json` for any unrecognized value, which quietly
 * contradicted the command's own default: `lexq facts export --as CSV` announced csv
 * and delivered json. A typo should not change the file you get.
 */
function parseFormat(value: unknown): ExportFormat {
  if (typeof value === 'string' && (EXPORT_FORMATS as readonly string[]).includes(value)) {
    return value as ExportFormat;
  }
  throw new Error(
    `Unsupported export format: ${String(value)}. Use ${EXPORT_FORMATS.join(' or ')}.`,
  );
}

/**
 * Read the file format of an export or a dataset template from the command's `--as`.
 *
 * `--as` alone sets it. When the call suggests another format, the command still runs and says
 * on stderr which format the file has. Neither case below fails: each is a valid call, and the
 * file it writes does not change.
 *
 * - The `--output` name ends in `.csv` or `.json`, and the file holds the other one.
 *   `lexq facts export --output facts.json` writes CSV, the command's default. A name that
 *   matches the format needs no note.
 * - The name says nothing, `--format` was given, and `--as` was not. `--format` belongs to
 *   the root program and sets how results are printed. Commander accepts it on these
 *   commands, which do not read it, and `--format json` here usually means the file.
 */
export function fileFormat(command: Command): ExportFormat {
  const opts = command.opts();
  const format = parseFormat(opts.as);
  const extension =
    typeof opts.output === 'string' ? extname(opts.output).slice(1).toLowerCase() : '';
  let root = command;
  while (root.parent) root = root.parent;

  if ((EXPORT_FORMATS as readonly string[]).includes(extension)) {
    if (extension !== format) {
      console.error(
        `Note: ${opts.output} will hold ${format}. Pass --as ${extension} to write ${extension}.`,
      );
    }
  } else if (
    root.getOptionValueSource('format') === 'cli' &&
    command.getOptionValueSource('as') !== 'cli'
  ) {
    console.error(
      `Note: --format sets how results are printed, not the file. This file is ${format}; choose ${EXPORT_FORMATS.join(' or ')} with --as.`,
    );
  }
  return format;
}

/**
 * Fetch an export or a dataset template and either write it to a file or print it.
 *
 * These endpoints return a file, not the usual `{ result, data }` envelope, so the body
 * arrives here as text, with any byte-order mark it starts with, and is not re-serialized. A
 * serializer would put a quote before that mark, which tells Excel the file is UTF-8, and would
 * wrap JSON in a second layer of quoting.
 *
 * `printFormat` is the root `--format`, which decides how a written file is reported, and
 * `savedLabel` is what that report says before the file's path.
 */
export async function runExport(
  path: string,
  format: ExportFormat,
  options: ApiClientOptions & {
    params?: Record<string, string>;
    output?: string;
    printFormat: OutputFormat;
    savedLabel?: string;
  },
): Promise<void> {
  const { output, params, printFormat, savedLabel = 'Exported to', ...clientOptions } = options;

  const body = await apiRequest<string>('GET', path, {
    ...clientOptions,
    params: { ...params, format },
    keepByteOrderMark: true,
  });

  // A non-string body means the response was not recognized as a file. Writing it would
  // silently produce `{}`, which is what this command did before the transport learned to
  // read the body.
  if (typeof body !== 'string') {
    throw new Error(`LexQ did not return a file (${path}).`);
  }

  if (output) {
    writeFileSync(output, body, 'utf-8');
    printDone(printFormat, `${savedLabel} ${output}`);
    return;
  }

  // Piped or redirected, the file is printed unescaped. On a terminal, characters that would
  // drive it, other than tabs and line endings, are printed as \u escapes.
  const text = body.endsWith('\n') ? body : body + '\n';
  await writeOut(process.stdout.isTTY ? safeFile(text) : text);
}

/**
 * Write `text` to stdout and wait until it is out.
 *
 * A reader that has seen enough closes the pipe, as in `lexq facts export | head -1`. That is
 * not a failure of the command. Any other failed write is.
 *
 * When stdout is redirected to a file, the stream that Node.js opens for it drops the rest of a
 * write that a full disk cut short, without an error. `writeFileSync` reports it.
 */
async function writeOut(text: string): Promise<void> {
  if (fstatSync(process.stdout.fd).isFile()) {
    writeFileSync(process.stdout.fd, text, 'utf-8');
    return;
  }
  await new Promise<void>((resolve, reject) => {
    process.stdout.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE') resolve();
      else reject(error);
    });
    process.stdout.write(text, (error) => {
      if (!error) resolve();
    });
  });
}

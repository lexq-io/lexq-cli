import Table from 'cli-table3';
import { InvalidArgumentError } from 'commander';
import { errorOutput } from '@/lib/error-output';
import { stringifyJson } from '@/lib/lossless-json';
import { safeBlock, safeLine } from '@/lib/safe-json';
import type { UnregisteredFact } from '@/types/api';
import { ValueType } from '@/types/enums';
import { FACT_KEY_PATTERN } from '@/types/facts';

/** How a command prints its result. The format of an exported file is `--as`, not this. */
export const OUTPUT_FORMATS = ['json', 'table'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/**
 * Read the root `--format` value, rejecting anything that is not an output format.
 *
 * Commands check only for `table` and print JSON otherwise, so without this check
 * `--format csv` and `--format tabel` would print JSON without a word. `csv` is a file
 * format, which the commands that write a file take as `--as`.
 */
export function parseOutputFormat(value: string): OutputFormat {
  if ((OUTPUT_FORMATS as readonly string[]).includes(value)) return value as OutputFormat;
  throw new InvalidArgumentError(
    `Use ${OUTPUT_FORMATS.join(' or ')}. The format of an exported file is chosen with --as.`,
  );
}

export { printDone, printJson } from '@/lib/print';

/**
 * Builds the group cell of a history table. Group names only have to be unique among groups
 * that are not deleted, so a deleted group and a newer one can share a name. A deleted group's
 * name gets a `(deleted)` prefix. Cells are truncated at the end, so the prefix stays.
 */
export function groupLabel(name: string | null, archivedAt: string | null | undefined): string {
  const label = name ?? '–';
  return archivedAt ? `(deleted) ${label}` : label;
}

/**
 * Prints rows as a table. `truncate` is the most characters a cell keeps, except in the column
 * that `except` names. An ID goes there: the next command needs all of it.
 */
export function printTable<Header extends string>(
  headers: Header[],
  rows: string[][],
  options?: { truncate?: number; except?: NoInfer<Header> },
): void {
  const table = new Table({
    head: headers,
    style: { head: ['cyan'] },
    wordWrap: true,
  });

  // A cell is escaped before it is cut, so the cut applies to the text that is printed.
  const limit = options?.truncate;
  const whole = headers.findIndex((header) => header === options?.except);
  for (const row of rows) {
    table.push(
      row.map((cell, column) => {
        const text = safeBlock(String(cell ?? ''));
        return limit && column !== whole && text.length > limit
          ? text.substring(0, limit) + '…'
          : text;
      }),
    );
  }

  console.log(table.toString());
}

/** Prints a failed command's error to stderr, in {@link errorOutput}'s shape. */
export function printError(error: unknown): void {
  console.error(safeBlock(stringifyJson(errorOutput(error), 2) ?? ''));
}

/** A display name that POSIX shells, PowerShell and cmd.exe all read as written between double quotes. */
const PLAIN_NAME = /^[\p{L}\p{N} ]+$/u;

/**
 * Unregistered-fact warning. Goes to stderr so it never pollutes JSON on stdout,
 * and is advisory only. Includes a copy-paste create hint.
 *
 * The hint is printed only when a shell would read each value in it as written: a key
 * FACT_KEY_PATTERN accepts, a name of letters, numbers and spaces, and a type from ValueType.
 * A key outside FACT_KEY_PATTERN, such as one with a leading underscore, cannot be registered
 * anyway. Every fact still gets its own line, hint or not.
 */
export function printUnregisteredFactsWarning(facts: UnregisteredFact[]): void {
  if (facts.length === 0) return;
  const s = facts.length === 1 ? '' : 's';
  console.error(
    `\n⚠ ${facts.length} undefined fact${s} referenced — register to enable validation:`,
  );
  for (const f of facts) {
    const type = f.inferredType ?? f.candidateTypes?.[0] ?? 'STRING';
    const note = f.conflict ? ` (ambiguous: ${f.candidateTypes?.join(' | ') ?? '?'})` : '';
    console.error(safeLine(`  • ${f.key} → ${type}${note}`));
    if (
      FACT_KEY_PATTERN.test(f.key) &&
      PLAIN_NAME.test(f.suggestedName) &&
      (ValueType as readonly string[]).includes(type)
    ) {
      console.error(
        `      lexq facts create --key ${f.key} --name "${f.suggestedName}" --type ${type}`,
      );
    }
  }
  console.error('');
}

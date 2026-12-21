import { stringifyJson } from '@/lib/lossless-json';
import type { OutputFormat } from '@/lib/output';
import { safeBlock, safeLine } from '@/lib/safe-json';

// Kept apart from output.ts, which loads the table library: the export helper uses printDone, and
// the MCP library (`@lexq/cli/mcp`) bundles the export helper for its list of export formats.

/**
 * Every command's JSON output. Numbers are printed as they came from the engine, and characters
 * that would drive the terminal are printed as JSON escapes.
 */
export function printJson(data: unknown): void {
  console.log(safeBlock(stringifyJson(data, 2) ?? String(data)));
}

/**
 * The result of a change that returns no data, such as a delete or a deploy. JSON output is
 * `{"message": ...}`, so that stdout holds one JSON document. Table output is the message after a
 * check mark.
 */
export function printDone(format: OutputFormat, message: string): void {
  if (format === 'table') console.log(`✓ ${safeLine(message)}`);
  else printJson({ message });
}

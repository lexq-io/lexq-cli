import { createInterface } from 'node:readline';
import { safeLine } from '@/lib/safe-json';

/**
 * Whether there is a person to ask: stdin is a terminal, and so is stderr, where the question is
 * written. An agent or a script usually runs a command with stdin as a pipe, or closed.
 */
function canAsk(): boolean {
  return process.stdin.isTTY === true && process.stderr.isTTY === true;
}

/**
 * The first line of stdin. On a terminal, `question` is written to stderr first, so it stays out
 * of the JSON on stdout. Resolves with null when no line comes: Ctrl+D or Ctrl+C at the prompt,
 * or a pipe that ends with no line in it. A last line without a line feed still counts.
 */
export function readLine(question: string): Promise<string | null> {
  const ask = canAsk();
  const rl = createInterface({
    input: process.stdin,
    output: ask ? process.stderr : undefined,
    terminal: ask,
  });
  return new Promise((resolve) => {
    rl.once('line', (line) => {
      resolve(line);
      rl.close();
    });
    // After a line, this runs from the close above, when the promise is already settled.
    rl.once('close', () => resolve(null));
    if (ask) {
      // The question can hold an ID as it was typed, so characters that drive a terminal are escaped.
      rl.setPrompt(safeLine(question));
      rl.prompt();
    }
  });
}

/**
 * Asks before a change, and throws unless the answer is y. With `skip` (`--force`, or `--dry-run`,
 * which sends nothing) it does not ask. Without a terminal it throws at once, instead of waiting
 * for an answer that will not come.
 */
export async function confirm(question: string, skip: boolean | undefined): Promise<void> {
  if (skip) return;
  if (!canAsk()) {
    throw new Error(
      'This command asks for confirmation, and there is no terminal to ask on. Pass --force to run it without asking.',
    );
  }
  const answer = await readLine(`${question} [y/N] `);
  if (answer?.trim().toLowerCase() !== 'y') throw new Error('Canceled. Nothing was changed.');
}

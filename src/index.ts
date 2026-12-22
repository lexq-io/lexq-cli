import { createCli } from './cli';
import { exit } from './lib/exit';
import { printError } from './lib/output';

async function main(): Promise<void> {
  const program = createCli();

  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    printError(error);
    await exit(1);
  }
}

main();

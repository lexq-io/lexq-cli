import { type Command } from 'commander';
import dedent from 'dedent';
import { apiRequest, apiRequestWithMeta } from '@/lib/api-client';
import { formatValueDomainMismatchWarning } from '@/lib/value-domain-warning';
import { EXPORT_FORMATS, fileFormat, runExport } from '@/lib/export';
import type { PageResponse, UnregisteredFact } from '@/types/api';
import { printJson, printTable, printError, type OutputFormat } from '@/lib/output';
import { isLosslessNumber, parseJson } from '@/lib/lossless-json';
import type {
  CreateFactRequest,
  UpdateFactRequest,
  FactSchemaResponse,
  ValueDomain,
} from '@/types/facts';
import { ValueType } from '@/types/enums';
import { apiPath } from '@/lib/api-path';

export function registerFactCommands(program: Command): void {
  const facts = program
    .command('facts')
    .description('Manage fact definitions (schema)')
    .addHelpText(
      'after',
      dedent`

        Facts are input variables passed during policy execution.
        Define them here so rules can reference them in conditions and actions.

        Commands:
          list             List all fact definitions
          unregistered     List facts referenced by a version but not yet defined
          create           Register a new fact
          update           Update fact metadata
          delete           Remove a fact definition
          export           Export fact definitions as CSV or JSON
          action-metadata  Show action runtime fact metadata

        Every tenant starts with userId and userTags, and with the system facts
        isBlocked and blockReason, which only the BLOCK action writes.
      `,
    );

  // ── list ──
  facts
    .command('list')
    .description('List fact definitions')
    .option('--keyword <keyword>', 'Filter by keyword')
    .option('--page <number>', 'Page number', '0')
    .option('--size <number>', 'Page size', '20')
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const params: Record<string, string> = { page: opts.page, size: opts.size };
        if (opts.keyword) params.keyword = opts.keyword;

        const data = await apiRequest<PageResponse<FactSchemaResponse>>('GET', 'schema/facts', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          params,
        });

        if (format === 'table') {
          printTable(
            ['ID', 'Key', 'Name', 'Type', 'System', 'Required', 'PII'],
            data.content.map((f) => [
              f.id,
              f.key,
              f.name,
              f.type,
              f.isSystem ? '✓' : '–',
              f.isRequired ? '✓' : '–',
              f.isPii ? '✓' : '–',
            ]),
            { truncate: 28 },
          );
          console.log(`\n${data.totalElements} total · page ${data.pageNo + 1}/${data.totalPages}`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── unregistered ──
  facts
    .command('unregistered')
    .description('List facts referenced by a version but not yet defined')
    .requiredOption('--group-id <groupId>', 'Policy group ID')
    .requiredOption('--version-id <versionId>', 'Policy version ID')
    .addHelpText(
      'after',
      dedent`

        Facts used in a version's rules that have no definition yet (read-only).
        Keys a rule only reads do not block publish/deploy; register them to enable
        validation. A SET_FACT or MUTATE_FACT targetVar must already be registered:
        saving or publishing fails with ACT-032 otherwise.

        Example:
          $ lexq facts unregistered --group-id <gid> --version-id <vid> --format table
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const format: OutputFormat = globalOpts.format ?? 'json';

        const data = await apiRequest<UnregisteredFact[]>(
          'GET',
          apiPath`policy-groups/${opts.groupId}/versions/${opts.versionId}/unregistered-facts`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
          },
        );

        if (format === 'table') {
          printTable(
            ['Key', 'Type', 'Suggested Name', 'Conflict', 'Sources'],
            data.map((f) => [
              f.key,
              f.inferredType ?? f.candidateTypes?.join('|') ?? '?',
              f.suggestedName,
              f.conflict ? '✓' : '–',
              f.sources.map((s) => `${s.kind}:${s.field}`).join(', '),
            ]),
            { truncate: 28 },
          );
          console.log(`\n${data.length} unregistered`);
        } else {
          printJson(data);
        }
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── create ──
  facts
    .command('create')
    .description('Create a new fact definition')
    .option('--key <key>', 'Fact key (letters, numbers, underscores)')
    .option('--name <n>', 'Display name')
    .option('--type <type>', `Value type: ${ValueType.join(', ')}`)
    .option('--description <desc>', 'Description')
    .option('--required', 'Mark as required', false)
    .option('--pii', 'Mark as PII — value is masked on every read surface', false)
    .option('--allowed-values <csv>', 'Comma-separated list of accepted values')
    .option('--min <number>', 'Lower bound, inclusive (numeric types only)')
    .option('--max <number>', 'Upper bound, inclusive (numeric types only)')
    .option('--json <body>', 'Full request body as JSON (overrides other options)')
    .addHelpText(
      'after',
      dedent`

        Examples:
          $ lexq facts create --key customerTier --name "Customer Tier" --type STRING
          $ lexq facts create --key orderTotal --name "Order Total" --type NUMBER --required

          $ lexq facts create --json '{
              "key": "userRegion",
              "name": "User Region",
              "type": "STRING",
              "description": "ISO country code",
              "isRequired": false
            }'

          $ lexq facts create --key riskScore --name "Risk Score" --type NUMBER --min 0 --max 100
          $ lexq facts create --key tier --name "Tier" --type STRING \
              --allowed-values "GOLD, SILVER, BRONZE"

        Value Types: ${ValueType.join(', ')}
        Key Format:  starts with a letter, then letters, numbers, and underscores.
                     Casing is yours to choose (e.g., paymentAmount, payment_amount)

        Value Domain: --allowed-values, --min, and --max say which values the fact accepts.
                      A rule can then only compare against those values, and the console turns
                      the rule editor into a dropdown instead of a free text box.
                      STRING types take --allowed-values. NUMBER types take all three.
                      BOOLEAN takes none — it has only two values to begin with.
                      For list types the value domain applies to each element.
                      Leave them out for no value domain.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body: CreateFactRequest = opts.json
          ? (parseJson(opts.json) as CreateFactRequest)
          : buildCreateBody(opts);

        const data = await apiRequest<FactSchemaResponse>('POST', 'schema/facts', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          body,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── update ──
  facts
    .command('update')
    .description('Update a fact definition')
    .requiredOption('--id <factId>', 'Fact definition ID')
    .option('--name <n>', 'Display name')
    .option('--description <desc>', 'Description (pass "" to remove it)')
    .option('--required', 'Mark as required')
    .option('--no-required', 'Mark as not required')
    .option('--pii', 'Mark as PII (enables masking)')
    .option('--no-pii', 'Unmark as PII (disables masking — value becomes visible)')
    .option('--type <type>', `Value type: ${ValueType.join(', ')}`)
    .option('--allowed-values <csv>', 'Comma-separated list of accepted values')
    .option('--min <number>', 'Lower bound, inclusive (numeric types only)')
    .option('--max <number>', 'Upper bound, inclusive (numeric types only)')
    .option('--clear-value-domain', 'Remove the value domain entirely')
    .option('--json <body>', 'Full request body as JSON (overrides other options)')
    .addHelpText(
      'after',
      dedent`

        System facts (isBlocked, blockReason) accept changes to name, description, the PII flag,
        and the value domain. --required is ignored, and the type cannot change (FD-003).

        Examples:
          $ lexq facts update --id <factId> --name "Updated Name" --required
          $ lexq facts update --id <factId> --min 0 --max 100
          $ lexq facts update --id <factId> --clear-value-domain

        Only the flags you pass are changed. Leaving out --allowed-values, --min, and --max
        leaves the value domain alone; --clear-value-domain removes it.

        Narrowing the value domain never blocks the update and does not rewrite rules. When rules
        compare this fact with a value the new value domain excludes, a warning on stderr lists them
        by version: drafts and the versions currently deployed.

        Pass --type when the accepted values are numbers and you are not also naming the type,
        so "10" is sent as a number rather than a string. --json settles it either way.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();
        const body: UpdateFactRequest = opts.json
          ? (parseJson(opts.json) as UpdateFactRequest)
          : buildUpdateBody(opts);

        const { data, meta } = await apiRequestWithMeta<FactSchemaResponse>(
          'PUT',
          apiPath`schema/facts/${opts.id}`,
          {
            apiKey: globalOpts.apiKey,
            baseUrl: globalOpts.baseUrl,
            dryRun: globalOpts.dryRun,
            verbose: globalOpts.verbose,
            body,
          },
        );
        printJson(data);
        // stderr, so piping the JSON on stdout still works.
        const warning = formatValueDomainMismatchWarning(meta);
        if (warning) console.error(`\n${warning}\n`);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── delete ──
  facts
    .command('delete')
    .description('Delete a fact definition')
    .requiredOption('--id <factId>', 'Fact definition ID')
    .option('--force', 'Skip confirmation prompt')
    .addHelpText(
      'after',
      dedent`

        System facts cannot be deleted. Use --force to skip the confirmation prompt.
      `,
    )
    .action(async (opts) => {
      try {
        const globalOpts = program.opts();

        if (!opts.force) {
          const { createInterface } = await import('node:readline/promises');
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question(`Delete fact ${opts.id}? [y/N] `);
          rl.close();
          if (answer.toLowerCase() !== 'y') {
            console.log('Canceled.');
            return;
          }
        }

        await apiRequest<void>('DELETE', apiPath`schema/facts/${opts.id}`, {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        console.log(`✓ Fact ${opts.id} deleted.`);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  // ── action-metadata ──
  // ── export ──
  facts
    .command('export')
    .description('Export the fact catalog')
    .option('--as <fmt>', `Exported file format: ${EXPORT_FORMATS.join(' or ')}`, 'csv')
    .option('--keyword <keyword>', 'Filter by key or name')
    .option('--output <path>', 'Output file path')
    .addHelpText(
      'after',
      dedent`

        The two formats carry different things. CSV is the catalog as it stands, system
        facts included, for reading in a spreadsheet. JSON matches the shape that
        batch create accepts, so it can be fed straight back in — which is why it leaves
        out the fields that endpoint does not take.

        Examples:
          $ lexq facts export --output facts.csv
          $ lexq facts export --as json --output facts.json
          $ lexq facts export --keyword user --as json
      `,
    )
    .action(async (opts, command) => {
      try {
        const globalOpts = program.opts();

        await runExport('schema/facts/export', fileFormat(command), {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
          output: opts.output,
          params: opts.keyword ? { keyword: opts.keyword as string } : undefined,
        });
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });

  facts
    .command('action-metadata')
    .description('Get action runtime fact metadata')
    .addHelpText(
      'after',
      dedent`

        Shows, for each action type, the facts it reads from an execution request. factRequired
        is true when that request must send the fact, and dynamic is true when an action
        parameter, named by parameterKey, says which fact it is.
      `,
    )
    .action(async () => {
      try {
        const globalOpts = program.opts();
        const data = await apiRequest<unknown>('GET', 'schema/action-metadata', {
          apiKey: globalOpts.apiKey,
          baseUrl: globalOpts.baseUrl,
          dryRun: globalOpts.dryRun,
          verbose: globalOpts.verbose,
        });
        printJson(data);
      } catch (error) {
        printError(error);
        process.exit(1);
      }
    });
}

function buildCreateBody(opts: Record<string, string | boolean | undefined>): CreateFactRequest {
  if (!opts.key || !opts.name || !opts.type)
    throw new Error('--key, --name, and --type are required (or use --json).');
  const body: CreateFactRequest = {
    key: opts.key as string,
    name: opts.name as string,
    type: opts.type as CreateFactRequest['type'],
    isRequired: opts.required === true,
    isPii: opts.pii === true,
  };
  if (opts.description) body.description = opts.description as string;

  const domain = buildValueDomain(opts, opts.type as string);
  if (domain) body.valueDomain = domain;
  return body;
}

function buildUpdateBody(opts: Record<string, string | boolean | undefined>): UpdateFactRequest {
  const body: UpdateFactRequest = {};
  if (opts.name) body.name = opts.name as string;
  if (opts.description !== undefined) body.description = opts.description as string;
  if (opts.type) body.type = opts.type as UpdateFactRequest['type'];
  if (typeof opts.required === 'boolean') body.isRequired = opts.required;
  if (typeof opts.pii === 'boolean') body.isPii = opts.pii;

  if (opts.clearValueDomain === true) {
    if (hasDomainFlag(opts)) {
      throw new Error(
        '--clear-value-domain cannot be combined with --allowed-values, --min, or --max.',
      );
    }
    // An empty object is what removes the value domain. Omitting the field leaves it alone.
    body.valueDomain = {};
    return body;
  }

  const domain = buildValueDomain(opts, opts.type as string);
  if (domain) body.valueDomain = domain;
  return body;
}

function hasDomainFlag(opts: Record<string, string | boolean | undefined>): boolean {
  return opts.allowedValues !== undefined || opts.min !== undefined || opts.max !== undefined;
}

/**
 * Puts a 0 before a leading point, so `.5` reads as 0.5. `--min`, `--max` and `--allowed-values`
 * take a number typed in a shell, not JSON text. parseJson read `.5` as 0.5 until lossless-json
 * 4.3.2, which refuses a number with no digit before the point, as JSON does. `-.5` did not read
 * as a number before either, and is left as is.
 */
function withLeadingZero(text: string): string {
  return text.startsWith('.') ? `0${text}` : text;
}

/**
 * Read one numeric literal and keep its text, except for the 0 that {@link withLeadingZero} adds
 * before a leading point.
 *
 * `Number()` folds a 34-digit literal and turns an empty string into zero. This goes through the
 * same parser the API client uses, so `0.10` is sent as `0.10` and a literal beyond double
 * precision keeps every digit.
 */
function parseNumericLiteral(text: string, flag: string): unknown {
  let parsed: unknown;
  try {
    parsed = parseJson(withLeadingZero(text));
  } catch {
    throw new Error(`${flag} must be a number, got: ${text}`);
  }
  if (typeof parsed !== 'number' && !isLosslessNumber(parsed)) {
    throw new Error(`${flag} must be a number, got: ${text}`);
  }
  return parsed;
}

/**
 * Turn one comma-separated entry into the value to send.
 *
 * `numeric` is known on create, where `--type` is required. On update it may be absent, and then
 * a literal that reads as a number becomes one. Pass `--json` when that guess is wrong — for
 * example when a STRING fact accepts "100".
 */
function asDomainValue(text: string, numeric: boolean | undefined): unknown {
  if (numeric === true) return parseNumericLiteral(text, '--allowed-values');
  if (numeric === false) return text;
  try {
    const parsed = parseJson(withLeadingZero(text));
    return typeof parsed === 'number' || isLosslessNumber(parsed) ? parsed : text;
  } catch {
    return text;
  }
}

/** Build the value domain from the flags, or `undefined` when none was given. */
function buildValueDomain(
  opts: Record<string, string | boolean | undefined>,
  type: string | undefined,
): ValueDomain | undefined {
  if (!hasDomainFlag(opts)) return undefined;

  const numeric = type === undefined ? undefined : type === 'NUMBER' || type === 'LIST_NUMBER';
  const domain: ValueDomain = {};

  if (opts.allowedValues !== undefined) {
    domain.allowedValues = (opts.allowedValues as string)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .map((part) => asDomainValue(part, numeric));
  }
  if (opts.min !== undefined) domain.min = parseNumericLiteral(opts.min as string, '--min');
  if (opts.max !== undefined) domain.max = parseNumericLiteral(opts.max as string, '--max');
  return domain;
}

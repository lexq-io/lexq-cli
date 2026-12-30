import { z } from 'zod';
import { apiRequestWithMeta, type ApiClientOptions } from '@/lib/api-client';
import { loadConfig } from '@/lib/config';
import { CONSOLE_URL } from '@/lib/console';
import { errorOutput } from '@/lib/error-output';
import { formatCount } from '@/lib/format-count';
import { stringifyJson } from '@/lib/lossless-json';
import { safeJson, safeLine } from '@/lib/safe-json';
import { formatValueDomainMismatchWarning } from '@/lib/value-domain-warning';
import type { ResponseMeta } from '@/types/api';

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

/**
 * Function signature for making API calls.
 * Injected into tool registration functions for testability and reuse.
 *
 * - lexq serve --mcp (stdio) builds one from its command-line options, environment variables and
 *   ~/.lexq/config.json.
 * - A host serving these tools over HTTP passes its own CallApi.
 *
 * A CallApi should tell a file from an envelope with isFileResponse, read JSON bodies with
 * parseJson, and build its successes with successResult. One that passes successResult the same
 * data, meta, and status as the local server returns the same text for each success.
 */
export type CallApi = (
  method: string,
  path: string,
  opts?: {
    body?: unknown;
    params?: Record<string, string>;
    upload?: { content: string; filename: string; fieldName: string };
  },
) => Promise<McpToolResult>;

/*
 * Tool annotations: the three hints a client reads to decide whether to ask before a tool runs.
 * Every tool sets all three to true or false. A hint left out takes the protocol default: a tool
 * is open-world unless it says otherwise, and a tool that is not read-only is destructive unless
 * it says otherwise. The Claude connector directory also checks each tool for the hint that
 * applies.
 *
 * openWorldHint is false in all three: these tools work only inside the caller's LexQ
 * organization. A tool that sends to an address the caller chooses sets it to true.
 */

/**
 * Reads or computes and changes nothing. Dry runs and single-decision replays are reads even
 * though they are POST requests: they save neither the input nor the result and do not count
 * toward the plan's usage. A dry run does record that the version was dry-run, which the deploy
 * gate reads.
 */
export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Creates something new and leaves everything that already exists as it was. */
export const ADDITIVE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/**
 * Deletes, overwrites, or cancels something, changes live traffic, cannot be undone (publishing a
 * version, acknowledging a verification, sending a test webhook), or counts toward the plan's
 * usage (simulations and window replays).
 */
export const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

/** READ_ONLY, ADDITIVE, or DESTRUCTIVE, or one of them with a hint changed. */
interface ToolHints {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly openWorldHint: boolean;
}

/**
 * The title and annotations of a tool, to spread into its registerTool config. The protocol has
 * two fields for a tool's title, `title` and `annotations.title`. Both get the same string, so a
 * client shows the same name whichever field it reads.
 */
export function titled(title: string, hints: ToolHints) {
  return { title, annotations: { ...hints, title } };
}

/**
 * Arguments that an MCP client adds to every tool for its own use and sends to the server with the
 * tool's own. They are dropped, not refused. Gemini CLI adds `wait_for_previous`, which orders the
 * calls of one turn.
 */
const CLIENT_ARGUMENTS = ['wait_for_previous'];

function dropClientArguments(args: unknown): unknown {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return args;
  return Object.fromEntries(
    Object.entries(args).filter(([name]) => !CLIENT_ARGUMENTS.includes(name)),
  );
}

/**
 * The input of a tool that takes arguments. A call with an argument that neither `shape` nor
 * CLIENT_ARGUMENTS lists is refused with an error that names the argument, and the tool does not
 * run. With z.object() the argument would be dropped and the tool would run without it:
 * lexq_deploy_live called with `dryRun: true` would deploy.
 *
 * An object inside `shape` has to be a z.strictObject() as well. With z.object(),
 * lexq_facts_update would drop a misspelled `allowedValues` from `valueDomain`, and the {} that
 * is left would remove the value domain.
 *
 * A tool that takes no arguments uses `z.object({})` instead. It has no argument to misspell.
 */
export function toolInput<Shape extends z.ZodRawShape>(
  shape: Shape,
  params?: Parameters<typeof z.strictObject>[1],
) {
  return z.preprocess(dropClientArguments, z.strictObject(shape, params));
}

/**
 * An argument that holds an ID. An ID is an opaque string, so only its characters are checked.
 *
 * An empty ID is refused, since an empty optional ID counts as not sent: lexq_history_list would
 * return the history of every group, and lexq_webhook_subscriptions_save would create a
 * subscription instead of updating one.
 */
export const ID = z
  .string()
  .regex(
    /^[A-Za-z0-9_-]+$/,
    "Pass the ID exactly as LexQ returned it. It has only letters, digits, '-' and '_'.",
  );

/** The root options that `lexq serve --mcp` was started with. */
export type ServeOptions = Pick<ApiClientOptions, 'apiKey' | 'baseUrl' | 'verbose'>;

/**
 * Where the stdio MCP server sends requests. The options it was started with come first, then
 * environment variables, then ~/.lexq/config.json. An empty variable counts as unset, so it does
 * not hide the stored value. An empty option is used as given, as in any other command: it fails
 * instead of falling back to another key or base URL. The same variables the test suites use let
 * Inspector, CI and a client's env block target any environment without touching the config file.
 */
export function localApiOptions(options: ServeOptions): ApiClientOptions {
  const stored = loadConfig();
  return {
    baseUrl: options.baseUrl ?? (process.env.PARTNER_BASE_URL || stored.baseUrl),
    apiKey: options.apiKey ?? (process.env.LEXQ_API_KEY || stored.apiKey),
    verbose: options.verbose,
  };
}

/**
 * Creates a CallApi that uses the key and base URL localApiOptions gives.
 * Used by the CLI's stdio MCP server.
 */
export function createCallApiFromConfig(options: ServeOptions): CallApi {
  return async (method, path, opts) => {
    try {
      // Inline content goes as text/plain, the same as the hosted server sends it. The
      // response is read like any other, so a refused upload comes back as an error.
      let form: FormData | undefined;
      if (opts?.upload) {
        form = new FormData();
        const blob = new Blob([opts.upload.content], { type: 'text/plain' });
        form.append(opts.upload.fieldName, blob, opts.upload.filename);
      }

      const { data, meta, status } = await apiRequestWithMeta(method, path, {
        ...localApiOptions(options),
        body: opts?.body,
        form,
        params: opts?.params,
      });
      return successResult(data, meta, status);
    } catch (error) {
      // The same fields a failed command prints: the code, the message, the HTTP status when the
      // error has one, and the envelope's data when LexQ sent one.
      return {
        content: [{ type: 'text', text: stringifyJson(errorOutput(error), 2) ?? '' }],
        isError: true,
      };
    }
  };
}

/**
 * The `meta` keys that this package has a warning for, each with the function that writes its
 * warning, in the order their warnings appear in the tool result.
 */
const META_WARNINGS = new Map<string, (meta: unknown) => string | null>([
  ['unregisteredFacts', formatUnregisteredFactWarning],
  ['valueDomainMismatch', formatValueDomainMismatchWarning],
]);

/**
 * The tool result for a request the API accepted. The stdio server's CallApi builds its successes
 * with this, and a host serving these tools should too.
 *
 * `data` is the response's `data` without the envelope around it, or the text of a file (an
 * export or a dataset template). A string goes back as it came: written as JSON, a file would
 * arrive as one quoted line with its line breaks and quotes escaped. A success without data, such
 * as a publish or a rollback, returns its HTTP status. Each warning that `meta` carries follows as
 * its own text block. The `meta` keys that this package has no warning for follow last, as JSON in
 * one text block that starts with `meta:`, so a key the API adds later still reaches the agent.
 */
export function successResult(data: unknown, meta: unknown, status: number): McpToolResult {
  const text =
    data === undefined
      ? JSON.stringify({ status, message: 'No content.' }, null, 2)
      : typeof data === 'string'
        ? data
        : (stringifyJson(data, 2) ?? '');
  const content: McpToolResult['content'] = [{ type: 'text', text }];
  for (const format of META_WARNINGS.values()) {
    const warning = format(meta);
    if (warning) content.push({ type: 'text', text: warning });
  }
  const others =
    meta && typeof meta === 'object'
      ? Object.entries(meta).filter(([key]) => !META_WARNINGS.has(key))
      : [];
  if (others.length > 0) {
    content.push({ type: 'text', text: `meta: ${stringifyJson(Object.fromEntries(others), 2)}` });
  }
  return { content };
}

export function paginationParams(page?: number, size?: number): Record<string, string> {
  const params: Record<string, string> = {};
  if (page !== undefined) params.page = String(page);
  if (size !== undefined) params.size = String(size);
  return params;
}

/**
 * The longest export a tool returns, in characters. claude.ai and Claude Desktop accept a tool
 * result of up to about 150,000 characters. lexq_verify_status shortens an answer longer than
 * MAX_EXPORT_CHARS.
 */
export const MAX_EXPORT_CHARS = 100_000;

/** Ends the description of each tool that returns an export. */
export const EXPORT_LIMIT_NOTE = `An export longer than ${formatCount(MAX_EXPORT_CHARS)} characters is refused.`;

/**
 * Returns an export, or refuses one longer than MAX_EXPORT_CHARS. An export is a whole file, and a
 * cut one reads as the whole thing, so it is refused rather than cut. `command` is the CLI command
 * that downloads the same file. `narrower` says how to ask for less, where the tool can.
 */
export function limitExport(
  result: McpToolResult,
  command: string,
  narrower?: string,
): McpToolResult {
  if (result.isError) return result;
  const length = result.content.reduce((sum, block) => sum + block.text.length, 0);
  if (length <= MAX_EXPORT_CHARS) return result;
  const text = [
    `The export is ${formatCount(length)} characters long, and this tool returns at most ${formatCount(MAX_EXPORT_CHARS)}.`,
    narrower,
    `To get the whole file, download it from the LexQ console (${CONSOLE_URL}) or with \`${command}\`.`,
  ]
    .filter(Boolean)
    .join(' ');
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Builds a salient, actionable warning from a response's meta when it reports facts that
 * rules reference but the schema does not define. Returns null when there is nothing to warn.
 *
 * Shared by every CallApi (the stdio server here, and any host through @lexq/cli/mcp) so the
 * agent-facing text is identical on every server. A publish and a deploy return
 * meta.unregisteredFacts as a rule save does, so the text must not assume that a rule was just
 * saved.
 *
 * Each value goes into the suggested call as a JSON string, so a quote in it cannot end the
 * string, and no value can start a line of its own.
 */
export function formatUnregisteredFactWarning(meta: unknown): string | null {
  const facts = (meta as ResponseMeta | null | undefined)?.unregisteredFacts ?? [];
  if (facts.length === 0) return null;

  const lines = facts.map((f) => {
    const key = safeJson(f.key);
    const name = safeJson(f.suggestedName);
    if (f.inferredType) {
      return safeLine(
        `  • ${f.key} (${f.inferredType}) — register: lexq_facts_create({ key: ${key}, name: ${name}, type: ${safeJson(f.inferredType)} })`,
      );
    }
    const choices = f.candidateTypes?.join(' | ') ?? 'STRING | NUMBER | BOOLEAN';
    return safeLine(
      `  • ${f.key} (ambiguous) — pick a type (${choices}), then lexq_facts_create({ key: ${key}, name: ${name}, type: <chosen> })`,
    );
  });

  return [
    `⚠ The rules this call examined reference ${facts.length} fact(s) not defined in the schema. The call succeeded, but the engine does not check request values for these keys against a type or value domain, and lexq_requirements lists them with type UNKNOWN.`,
    ...lines,
    `A published version checks request values against the facts that were registered when it was published. To have values for these keys checked, register these facts, then publish and deploy this version, or a clone of it if it is already published. Call lexq_facts_unregistered to review the version's full list.`,
  ].join('\n');
}

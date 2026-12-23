import { loadConfig } from './config';
import { exit } from './exit';
import { parseJson, stringifyJson } from './lossless-json';
import type { ApiResponse, ResponseMeta } from '@/types/api';

export interface ApiClientOptions {
  apiKey?: string;
  baseUrl?: string;
  dryRun?: boolean;
  verbose?: boolean;
}

export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode: string | null,
    message: string,
    /**
     * The `data` of LexQ's error envelope, when it sends one. When a dry run fails because one of
     * its actions failed, it holds the dry run's `executionTraces` and `decisionTraces`.
     */
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * The error thrown, before anything is sent, when there is no API key.
 *
 * Exported for `auth whoami`, which looks for the key itself.
 */
export function notAuthenticated(): ApiError {
  return new ApiError(401, 'AUTH', 'Not authenticated. Run "lexq auth login" first.');
}

/**
 * The `data` of an error envelope. A body that is not LexQ's error envelope gives none, even when
 * it has a `data` field.
 */
function errorData(json: Partial<ApiResponse<unknown>> | undefined): unknown {
  return json?.result === 'ERROR' ? (json.data ?? undefined) : undefined;
}

type RequestOptions = ApiClientOptions & {
  body?: unknown;
  /** A multipart body, sent in place of `body`. fetch writes the boundary into Content-Type. */
  form?: FormData;
  params?: Record<string, string>;
  /** Keep the byte-order mark a file response starts with. See {@link readFileText}. */
  keepByteOrderMark?: boolean;
};

/**
 * A file response as text. `Response.text()` drops a byte-order mark at the start. That mark
 * tells Excel a CSV export is UTF-8, so a file the CLI writes out keeps it. An MCP tool's text is
 * read, not opened in a spreadsheet, and leaves it out.
 */
async function readFileText(response: Response, keepByteOrderMark = false): Promise<string> {
  if (!keepByteOrderMark) return response.text();
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
}

/** One line per field of a multipart body. A file shows its name, size and type, never its bytes. */
function describeForm(form: FormData): string[] {
  return [...form.entries()].map(([name, value]) =>
    typeof value === 'string'
      ? `  ${name}: ${value}`
      : `  ${name}: ${value.name} (${value.size} bytes, ${value.type})`,
  );
}

/** What a key is made of: ASCII letters, digits and marks, with no space. */
const KEY_CHARACTERS = /^[\x21-\x7e]+$/;

/** The hosts that can use http://, as `URL.hostname` writes them. All three are this computer. */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

async function doFetch(method: string, path: string, options: RequestOptions): Promise<Response> {
  const config = loadConfig();
  const baseUrl = options.baseUrl ?? config.baseUrl;
  const apiKey = (options.apiKey ?? config.apiKey)?.trim();

  if (!apiKey) throw notAuthenticated();
  // fetch refuses a key with a line break inside, and its error repeats the whole key.
  if (!KEY_CHARACTERS.test(apiKey)) {
    throw new Error(
      'The API key has a character that no key has, such as a space, a line break or an accented letter, so nothing was sent. Check the key you passed, or save it again with "lexq auth login".',
    );
  }

  const url = new URL(path, baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  // The key goes in a header, and http:// sends headers unencrypted.
  if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.includes(url.hostname)) {
    throw new Error(
      `The base URL must start with https://, so nothing was sent to ${url.protocol}//${url.host}. Only localhost, 127.0.0.1 and [::1] can use http://.`,
    );
  }
  if (options.params) {
    for (const [key, value] of Object.entries(options.params)) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value);
    }
  }

  const headers: Record<string, string> = { 'X-API-KEY': apiKey, Accept: 'application/json' };
  if (options.body && !options.form) headers['Content-Type'] = 'application/json';

  if (options.dryRun) {
    const masked =
      apiKey.length > 8
        ? apiKey.substring(0, 4) + '****' + apiKey.substring(apiKey.length - 4)
        : '****';
    console.log(`${method} ${url.toString()}`);
    console.log('Headers:');
    console.log(`  X-API-KEY: ${masked}`);
    console.log(`  Content-Type: ${options.form ? 'multipart/form-data' : 'application/json'}`);
    if (options.form) {
      console.log('Body:');
      for (const line of describeForm(options.form)) console.log(line);
    } else if (options.body) {
      console.log('Body:');
      // What is printed here must be what would be sent.
      console.log(`  ${stringifyJson(options.body, 2) ?? ''}`);
    }
    console.log('\n(Use without --dry-run to execute)');
    await exit(0);
  }

  if (options.verbose) {
    console.error(`→ ${method} ${url.toString()}`);
    if (options.form) for (const line of describeForm(options.form)) console.error(line);
  }
  const startTime = Date.now();
  const response = await fetch(url.toString(), {
    method,
    headers,
    body: options.form ?? (options.body ? stringifyJson(options.body) : undefined),
    // The LexQ API does not redirect https:// requests. Followed, a redirect would take the key to
    // any host it names, and a 301 or 302 would turn a POST into a GET.
    redirect: 'manual',
  });
  if (options.verbose) {
    console.error(`← ${response.status} ${response.statusText} (${Date.now() - startTime}ms)`);
  }
  return response;
}

/**
 * Does this response carry a file rather than an API envelope?
 *
 * Export endpoints set `Content-Disposition: attachment` for every format they emit.
 * Everything else on this API is enveloped.
 *
 * Exported so that a host serving the MCP tools can tell a file from an envelope the same way the
 * local server does.
 */
export function isFileResponse(response: Response): boolean {
  const disposition = response.headers.get('content-disposition') ?? '';
  if (disposition.toLowerCase().includes('attachment')) return true;

  // Fallback for any endpoint that returns a file without announcing it in
  // Content-Disposition.
  const contentType = response.headers.get('content-type') ?? '';
  return contentType.includes('text/csv') || contentType.includes('application/octet-stream');
}

function assertOk<T>(response: Response, json: ApiResponse<T>): void {
  if (json.result !== 'SUCCESS') {
    throw new ApiError(
      response.status,
      json.errorCode,
      json.message ?? `Request failed with status ${response.status}`,
      errorData(json),
    );
  }
}

/**
 * The error for a refused request. The API refuses with an envelope that carries a code and a
 * message. An intermediary between the caller and the API (a proxy or gateway, possibly the
 * caller's own) can refuse with a page of its own or with no body at all, and then the status is
 * all there is to report. A redirect is refused here too, with the address it names.
 */
async function refusal(response: Response): Promise<ApiError> {
  const location = response.status < 400 ? response.headers.get('location') : null;
  if (location) {
    await response.body?.cancel();
    return new ApiError(
      response.status,
      null,
      `The server redirected the request to ${location}, and the CLI does not follow redirects. Check the base URL.`,
    );
  }

  let json: Partial<ApiResponse<unknown>> | undefined;
  try {
    json = parseJson(await response.text()) as Partial<ApiResponse<unknown>>;
  } catch {
    // not JSON
  }
  return new ApiError(
    response.status,
    json?.errorCode ?? null,
    json?.message ?? `Request failed with status ${response.status}`,
    errorData(json),
  );
}

export async function apiRequest<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { data } = await apiRequestWithMeta<T>(method, path, options);
  return data;
}

export async function apiRequestWithMeta<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<{ data: T; meta: ResponseMeta | null; status: number }> {
  const response = await doFetch(method, path, options);

  // Status first. Read as a file, as no content or as an envelope, a proxy's error page or an
  // empty 413 would pass for a result.
  if (!response.ok) throw await refusal(response);

  // File responses (export endpoints) — no envelope, no meta.
  //
  // Content-Disposition is the signal, not Content-Type. Exports come back as both
  // text/csv and application/json, so keying on the type misses the JSON ones and they
  // fall through to the envelope branch below, where `result !== 'SUCCESS'` throws on a
  // perfectly good 200.
  //
  // The body is read here rather than handed back as a Response. A Response has no own
  // enumerable properties, so a caller that stringifies it writes `{}` to the file.
  if (isFileResponse(response)) {
    const text = await readFileText(response, options.keepByteOrderMark);
    return { data: text as unknown as T, meta: null, status: response.status };
  }

  const contentType = response.headers.get('content-type') ?? '';

  // No-content responses (DELETE 204 and friends) — no envelope, no meta.
  if (response.status === 204 || contentType === '') {
    return { data: undefined as T, meta: null, status: response.status };
  }

  // response.json() would rewrite numbers, so an envelope is read with parseJson: here, or in
  // refusal() when the request was refused.
  const json = parseJson(await response.text()) as ApiResponse<T>;
  assertOk(response, json);
  return { data: json.data, meta: json.meta ?? null, status: response.status };
}

/**
 * The fake Anthropic service of the E2E stack: answers the Messages endpoint
 * the Assistant calls (`POST /v1/messages`), plus `/__control/*` hooks for specs
 * (see `tests/e2e/README.md`). It never opens an outbound connection, and all
 * state is in memory for one stack.
 *
 * A reply is steered per test: `POST /__control/steer` registers what to answer
 * for any request that carries a `user_id` (the app's `metadata.user_id`, the
 * opaque id of the User the call is for), or whose body contains a marker (a
 * `uniquePrefix` in test-controlled text the app sends). Unsteered requests get
 * the default reply for their structured-output schema.
 *
 * Env: `PORT`; `ANTHROPIC_API_KEY`, the key it accepts.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const PORT = Number(process.env.PORT ?? 8080);
const API_KEY = process.env.ANTHROPIC_API_KEY;
if (!API_KEY) throw new Error('ANTHROPIC_API_KEY is required');

interface Usage {
  input_tokens: number;
  output_tokens: number;
}

/** What to answer for requests of `user_id`, or that contain `marker`; exactly one of the two is set. */
interface Steering {
  marker?: string;
  user_id?: string;
  /** The reply's text; an object or array is sent as its JSON, as structured output arrives. */
  reply?: Json;
  /** Defaults to `end_turn`. */
  stop_reason?: string;
  /** Answer with this HTTP status and an Anthropic error body instead of a message. */
  status?: number;
  /** Hold the answer this long. */
  delay_ms?: number;
  usage?: Usage;
}

interface RecordedRequest {
  id: string;
  received_at: string;
  /** The steering marker or user id it matched, or null for a default reply. */
  marker: string | null;
  /** The HTTP status it was answered with. */
  status: number;
  /** The request body, with each image's base64 data replaced by its size. */
  body: Json;
  images: { media_type: string; bytes: number }[];
}

const DEFAULT_USAGE: Usage = { input_tokens: 1000, output_tokens: 100 };

/**
 * Default replies by the property names of the request's structured-output
 * schema, sorted. A call with a new schema gets its entry here.
 */
const DEFAULT_REPLIES: { properties: string[]; reply: Json }[] = [
  {
    properties: ['description', 'source', 'subject', 'text', 'title'],
    reply: { title: 'Fake analysis', source: [], subject: ['fake'], description: 'An image the fake Assistant did not look at.', text: '' },
  },
  {
    properties: ['answer', 'reason'],
    reply: { answer: true, reason: 'The fake Assistant says yes to every Question.' },
  },
  {
    properties: ['automation', 'problems'],
    reply: {
      problems: [],
      automation: { name: 'Fake automation', triggerType: 'upload', steps: [{ type: 'tag', config: { tags: ['fake'] } }] },
    },
  },
];

const steerings: Steering[] = [];
const recorded: RecordedRequest[] = [];

const json = (body: Json, status = 200) => Response.json(body, { status });

function errorBody(status: number, message: string): Response {
  const type =
    status === 401 ? 'authentication_error' : status === 404 ? 'not_found_error' : status < 500 ? 'invalid_request_error' : 'api_error';
  return json({ type: 'error', error: { type, message }, request_id: `req_fake_${crypto.randomUUID()}` }, status);
}

/** The body as logged: image data replaced by its decoded size, which keeps the log small. */
function withoutImageData(body: Json, images: RecordedRequest['images']): Json {
  if (Array.isArray(body)) return body.map((item) => withoutImageData(item, images));
  if (body === null || typeof body !== 'object') return body;
  const source = body.source;
  if (body.type === 'image' && source && typeof source === 'object' && !Array.isArray(source) && typeof source.data === 'string') {
    const bytes = Buffer.from(source.data, 'base64').byteLength;
    images.push({ media_type: String(source.media_type), bytes });
    return { ...body, source: { ...source, data: `[${bytes} bytes]` } };
  }
  return Object.fromEntries(Object.entries(body).map(([key, value]) => [key, withoutImageData(value, images)]));
}

function schemaProperties(body: JsonObject): string[] {
  const config = body.output_config as JsonObject | undefined;
  const format = config?.format as JsonObject | undefined;
  const schema = format?.schema as JsonObject | undefined;
  const properties = schema?.properties;
  return properties && typeof properties === 'object' && !Array.isArray(properties) ? Object.keys(properties).sort() : [];
}

function defaultReply(body: JsonObject): Json {
  const properties = schemaProperties(body).join(',');
  return DEFAULT_REPLIES.find((entry) => entry.properties.join(',') === properties)?.reply ?? 'OK';
}

/** The SDK sends the key as a Bearer token; `x-api-key` is the API's other accepted header. */
function authorized(request: Request): boolean {
  return request.headers.get('authorization') === `Bearer ${API_KEY}` || request.headers.get('x-api-key') === API_KEY;
}

async function messages(request: Request): Promise<Response> {
  if (!authorized(request)) return errorBody(401, 'invalid API key');
  const body = (await request.json()) as JsonObject;
  const text = JSON.stringify(body);
  const metadata = body.metadata as JsonObject | undefined;
  // The newest steering wins, so a test can re-steer its own marker or User.
  const steering = steerings.findLast((entry) => (entry.user_id ? metadata?.user_id === entry.user_id : text.includes(entry.marker ?? '')));
  const images: RecordedRequest['images'] = [];
  const entry: RecordedRequest = {
    id: `msg_fake_${crypto.randomUUID()}`,
    received_at: new Date().toISOString(),
    marker: steering ? (steering.user_id ?? steering.marker ?? null) : null,
    status: steering?.status ?? 200,
    body: withoutImageData(body, images),
    images,
  };
  recorded.push(entry);

  if (steering?.delay_ms) await Bun.sleep(steering.delay_ms);
  if (steering?.status && steering.status !== 200) return errorBody(steering.status, 'fake failure');

  const reply = steering?.reply ?? defaultReply(body);
  const usage = steering?.usage ?? DEFAULT_USAGE;
  return json({
    id: entry.id,
    type: 'message',
    role: 'assistant',
    model: body.model ?? null,
    content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }],
    stop_reason: steering?.stop_reason ?? 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { ...usage, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  });
}

async function controlRoute(request: Request, path: string): Promise<Response> {
  if (path === '/__control/health') return json({ ok: true });
  if (path === '/__control/requests' && request.method === 'GET') return json({ requests: recorded as unknown as Json });
  if (path === '/__control/steer' && request.method === 'POST') {
    const steering = (await request.json()) as Steering;
    if (!steering.marker === !steering.user_id) return errorBody(400, 'exactly one of marker and user_id is required');
    steerings.push(steering);
    return json({ ok: true });
  }
  return errorBody(404, 'Not found');
}

Bun.serve({
  port: PORT,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/__control/')) return controlRoute(request, path);
    if (path === '/v1/messages' && request.method === 'POST') return messages(request);
    return errorBody(404, `Not found: ${request.method} ${path}`);
  },
});

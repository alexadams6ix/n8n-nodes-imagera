// A small copy of the Imagera API for tests: same paths, same answers, no cost.
// A sign in the prompt decides what happens: [slow] never finishes, [fail], [fail once], [busy] has no free place at first,
// [lost] starts the run but its first answer never arrives.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

export const KEY = 'ima_sk_test_' + '0'.repeat(64);
const MODELS = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)));
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64',
);

export async function startApi(port = 0) {
	const log = [];
	const runs = new Map();
	const keys = new Map();
	const uploads = new Map();
	let busy = 0;
	let origin = '';

	const server = createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		const bytes = Buffer.concat(chunks);
		const url = new URL(request.url, origin);
		const { pathname } = url;
		const isJson = (request.headers['content-type'] ?? '').includes('json');
		const body = isJson && bytes.length ? JSON.parse(bytes) : undefined;
		log.push({ method: request.method, path: pathname, query: Object.fromEntries(url.searchParams), headers: request.headers, body });

		const send = (status, data, headers = {}) => {
			response.writeHead(status, { 'content-type': status < 400 ? 'application/json' : 'application/problem+json', ...headers });
			response.end(JSON.stringify(data));
		};
		const problem = (status, code, detail, extra = {}, headers = {}) =>
			send(status, { type: `https://api.imagera.ai/errors/${code}`, title: code, status, detail, code, ...extra }, headers);

		if (pathname.startsWith('/files/')) {
			response.writeHead(200, { 'content-type': 'image/png' });
			return response.end(PNG);
		}
		if (pathname.startsWith('/put/')) {
			uploads.set(pathname, { type: request.headers['content-type'], bytes });
			response.writeHead(200);
			return response.end();
		}
		if (request.headers.authorization !== `Key ${KEY}`) {
			return problem(401, 'unauthorized', 'The API key is missing or wrong.', { retryable: false });
		}
		if (pathname === '/v1/requests') return send(200, { data: [] });
		if (pathname === '/v1/models') {
			const wanted = MODELS.filter(
				(model) =>
					model.output_type === url.searchParams.get('output_type') &&
					model.name.toLowerCase().includes((url.searchParams.get('q') ?? '').toLowerCase()),
			).map(({ input_schema: _schema, price_table: _table, ...model }) => model);
			const locked = { id: 'locked', name: 'Locked', description: 'Needs the signed agreement (18 or older).', output_type: 'image' };
			return send(200, { data: [...wanted, locked], next_cursor: null, total: wanted.length + 1 });
		}
		const model = MODELS.find((entry) => pathname === `/v1/models/${entry.id}`);
		if (model) return send(200, model);
		if (pathname === '/v1/files') {
			const id = uploads.size + 1;
			return send(201, {
				url: `${origin}/files/upload-${id}.png`,
				upload_url: `${origin}/put/${id}?signature=abc`,
				method: 'PUT',
				headers: { 'content-type': body.content_type },
				max_bytes: 1000,
				expires_at: '2027-01-02T00:00:00Z',
			});
		}

		const [, action, id] = pathname.match(/^\/v1\/(queue|estimate)\/([^/]+)$/) ?? [];
		if (action && request.method === 'POST') {
			const { input_schema: schema, output_type: output } = MODELS.find((entry) => entry.id === id) ?? {};
			if (!schema) return problem(404, 'model_not_found', `No model ${id}.`);
			const errors = [
				...Object.keys(body).filter((key) => !schema.properties[key]).map((key) => ({ path: `/${key}`, rule: 'additionalProperties', message: 'is not an input of this model' })),
				...schema.required.filter((key) => body[key] === undefined).map((key) => ({ path: `/${key}`, rule: 'required', message: 'is required' })),
				...Object.entries(body).filter(([key, value]) => {
					const field = schema.properties[key];
					if (!field) return false;
					if (field.enum) return !field.enum.includes(value);
					if (field.type === 'array') return !Array.isArray(value);
					if (field.type === 'integer' || field.type === 'number') return typeof value !== 'number';
					return typeof value !== field.type;
				}).map(([key]) => ({ path: `/${key}`, rule: 'type', message: 'has the wrong type' })),
			];
			if (errors.length) return problem(422, 'invalid_request', 'The input does not fit the model.', { errors, retryable: false });
			if (action === 'estimate') return send(200, { model: id, usd: 0.056, held_usd: 0.07, currency: 'usd', credits: 25 });

			const text = String(body.prompt ?? body.text);
			if (text.includes('[busy]') && busy++ === 0) {
				return problem(429, 'concurrency_limit_reached', 'Too many runs at once.', { retryable: true }, { 'retry-after': '1' });
			}
			const key = request.headers['idempotency-key'];
			const known = keys.get(key);
			if (known) {
				if (known.body !== JSON.stringify(body)) return problem(422, 'invalid_request', 'Same key, different body.');
				return send(202, known.answer, { 'idempotency-replayed': 'true' });
			}
			const requestId = `req_${runs.size + 1}`;
			const failedBefore = [...runs.values()].some((run) => run.text === text);
			const fails = text.includes('[fail]') || (text.includes('[fail once]') && !failedBefore);
			runs.set(requestId, { id, output, text, fails, looks: 0, cancelled: false });
			const answer = { request_id: requestId, status: 'IN_QUEUE', model: id };
			if (key) keys.set(key, { body: JSON.stringify(body), answer });
			if (text.includes('[lost]')) return request.socket.destroy();
			return send(202, answer);
		}

		const [, requestId, rest] = pathname.match(/^\/v1\/queue\/requests\/([^/]+)(\/status|\/cancel)?$/) ?? [];
		const run = runs.get(requestId);
		if (!run) return problem(404, 'not_found', 'No such request.');
		if (rest === '/cancel') {
			if (run.looks > 0) return problem(409, 'cannot_cancel', 'The run has already started.', { retryable: false });
			run.cancelled = true;
			return send(200, { request_id: requestId, status: 'CANCELLED', model: run.id });
		}
		if (rest === '/status') run.looks += 1;
		const status = run.cancelled ? 'CANCELLED' : run.text.includes('[slow]') || run.looks < 2 ? 'IN_PROGRESS' : run.fails ? 'FAILED' : 'COMPLETED';
		if (rest === '/status') {
			return send(200, {
				request_id: requestId,
				status,
				model: run.id,
				...(status === 'COMPLETED' && { cost: { usd: 0.056, currency: 'usd', status: 'settled' } }),
				...(status === 'FAILED' && { error: { code: 'generation_failed', message: 'The model could not finish.' } }),
			});
		}
		const list = { image: 'images', video: 'videos', audio: 'audio' }[run.output];
		return send(200, {
			request_id: requestId,
			status,
			model: run.id,
			[list]: [1, 2].map((n) => ({ url: `${origin}/files/${requestId}-${n}.png?signature=abc`, file_name: `${requestId}-${n}.png`, content_type: 'image/png' })),
			...(run.text.includes('[last frame]') && { extras: { last_frame: { url: `${origin}/files/${requestId}-last.png?signature=abc`, file_name: 'last.png', content_type: 'image/png' } } }),
		});
	});

	await new Promise((ready) => server.listen(port, '127.0.0.1', ready));
	origin = `http://127.0.0.1:${server.address().port}`;
	return { origin, log, runs, uploads, stop: () => server.close() };
}

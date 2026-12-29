// Runs the built node against the local copy of the API. Build first: npm run build && npm test
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';

import { KEY, startApi } from './api.mjs';

const require = createRequire(import.meta.url);
const { Imagera } = require('../dist/nodes/Imagera/Imagera.node.js');
const { toMapperFields, toModelInput } = require('../dist/nodes/Imagera/models.js');
const node = new Imagera();
let api;
before(async () => (api = await startApi()));
after(() => api.stop());

/** The part of n8n that the node talks to. */
function n8n(parameters, { items = [{ json: {} }], execution = String(Math.random()), key = KEY, goOn = false } = {}) {
	const request = async (options, headers = {}) => {
		const url = new URL(options.url);
		for (const [name, value] of Object.entries(options.qs ?? {})) url.searchParams.set(name, value);
		const isBytes = Buffer.isBuffer(options.body);
		const answer = await fetch(url, {
			method: options.method,
			headers: { ...(options.body && !isBytes && { 'content-type': 'application/json' }), ...options.headers, ...headers },
			body: isBytes ? options.body : options.body && JSON.stringify(options.body),
		});
		if (!answer.ok && !options.ignoreHttpStatusErrors) throw new Error(`HTTP ${answer.status}`);
		const body = options.encoding === 'arraybuffer' ? Buffer.from(await answer.arrayBuffer()) : await answer.json().catch(() => '');
		return options.returnFullResponse ? { body, statusCode: answer.status, headers: Object.fromEntries(answer.headers) } : body;
	};
	const read = (name, fallback) => name.split('.').reduce((value, part) => value?.[part], parameters) ?? fallback;
	return {
		getInputData: () => items,
		getNode: () => ({ id: 'node-1', name: 'Imagera', type: 'imagera', typeVersion: 1, position: [0, 0], parameters: {} }),
		getNodeParameter: (name, _item, fallback) => read(name, fallback),
		getCurrentNodeParameter: (name) => read(name),
		getCredentials: async () => ({ apiKey: key, baseUrl: api.origin }),
		getExecutionId: () => execution,
		getInstanceId: () => 'instance-1',
		getExecutionCancelSignal: () => undefined,
		evaluateExpression: () => 0,
		continueOnFail: () => goOn,
		helpers: {
			httpRequest: (options) => request(options),
			httpRequestWithAuthentication: (_type, options) => request(options, { authorization: `Key ${key}` }),
			prepareBinaryData: async (bytes, fileName, mimeType) => ({ data: bytes.toString('base64'), fileName, mimeType }),
			assertBinaryData: () => ({ mimeType: 'image/png', fileName: 'shoe.png' }),
			getBinaryDataBuffer: async () => items[0].file,
		},
	};
}
const run = async (parameters, options) => (await node.execute.call(n8n(parameters, options)))[0];
const generate = (model, value, options = {}) => ({ resource: 'image', operation: 'generate', model, settings: { value }, options });
const posts = (model) => api.log.filter((entry) => entry.method === 'POST' && entry.path === `/v1/queue/${model}`);

test('generates, waits and returns the addresses', async () => {
	const [item] = await run(generate('seedream-5-5', { prompt: 'a red shoe on sand', size: '2K', aspect_ratio: null, output_format: '' }));
	assert.equal(item.json.status, 'COMPLETED');
	assert.equal(item.json.urls.length, 2);
	assert.equal(item.json.url, item.json.urls[0]);
	assert.equal(item.json.cost.usd, 0.056);
	assert.deepEqual(posts('seedream-5-5').at(-1).body, { prompt: 'a red shoe on sand', size: '2K' });
	assert.deepEqual(item.pairedItem, { item: 0 });
});

test('cuts a list of addresses, also when an address holds a comma', async () => {
	const image_urls = 'https://a.example/one,two.png, https://a.example/three.png';
	await run(generate('seedream-5-5-edit', { prompt: 'make it blue', image_urls }));
	assert.deepEqual(posts('seedream-5-5-edit').at(-1).body.image_urls, ['https://a.example/one,two.png', 'https://a.example/three.png']);
	await run(generate('seedream-5-5-edit', { prompt: 'make it blue', image_urls: ['https://a.example/x.png'] }));
	assert.deepEqual(posts('seedream-5-5-edit').at(-1).body.image_urls, ['https://a.example/x.png']);
});

test('adds the files as binary data and never sends the key to a file link', async () => {
	const [item] = await run(generate('seedream-5-5', { prompt: 'download me' }, { download: true }));
	assert.deepEqual(Object.keys(item.binary), ['data', 'data_1']);
	assert.equal(item.binary.data.mimeType, 'image/png');
	assert.match(item.binary.data.fileName, /^req_\d+-1\.png$/);
	const outside = api.log.filter((entry) => /^\/(files|put)\//.test(entry.path));
	assert.ok(outside.length > 0 && outside.every((entry) => !entry.headers.authorization));
});

test('n8n repeats the node: the first run comes back and nothing is started twice', async () => {
	const work = generate('seedream-5-5', { prompt: 'once only' });
	const [first] = await run(work, { execution: '77' });
	const [again] = await run(work, { execution: '77' });
	assert.equal(again.json.request_id, first.json.request_id);
	const [other] = await run(work, { execution: '78' });
	assert.notEqual(other.json.request_id, first.json.request_id);
});

test('n8n repeats the node after a failed run: a new run starts', async () => {
	const work = generate('seedream-5-5', { prompt: 'a try [fail once]' });
	await assert.rejects(run(work, { execution: '80' }), /could not finish.*Request ID: req_/);
	const [item] = await run(work, { execution: '80' });
	assert.equal(item.json.status, 'COMPLETED');
});

test('the answer gets lost on the way: the node asks again and pays once', async () => {
	const [item] = await run(generate('seedream-5-5', { prompt: 'a letter [lost]' }));
	assert.equal(item.json.status, 'COMPLETED');
	assert.equal([...api.runs.values()].filter((entry) => entry.text === 'a letter [lost]').length, 1);
});

test('waits for a free place when too many runs are going on', async () => {
	const [item] = await run(generate('seedream-5-5', { prompt: 'a street [busy]' }));
	assert.equal(item.json.status, 'COMPLETED');
});

test('wrong input: the message names the field and nothing is retried', async () => {
	const before = posts('seedream-5-5-edit').length;
	await assert.rejects(run(generate('seedream-5-5-edit', { prompt: 'no picture' })), (error) => {
		assert.match(error.message, /does not fit the model/);
		assert.match(error.description, /image_urls: is required/);
		return true;
	});
	assert.equal(posts('seedream-5-5-edit').length, before + 1);
});

test('a wrong key says where to get one, and "continue on fail" keeps the other items', async () => {
	await assert.rejects(run(generate('seedream-5-5', { prompt: 'hello there' }), { key: 'wrong' }), (error) => {
		assert.match(error.description, /platform\.imagera\.ai\/keys/);
		return true;
	});
	const [item] = await run(generate('seedream-5-5', { prompt: 'a wall [fail]' }), { goOn: true });
	assert.match(item.json.error, /could not finish/);
});

test('without waiting it returns the request ID, and Run > Get fetches the result later', async () => {
	const [started] = await run(generate('happywan', { prompt: 'waves at sunset' }, { wait: false }));
	assert.equal(started.json.status, 'IN_QUEUE');
	const get = { resource: 'run', operation: 'get', requestId: ` ${started.json.request_id} ` };
	assert.equal((await run(get))[0].json.status, 'IN_PROGRESS');
	const [done] = await run(get);
	assert.equal(done.json.status, 'COMPLETED');
	assert.equal(done.json.videos.length, 2);
});

test('a file beside the result comes last, as an address and as a file', async () => {
	const [{ json, binary }] = await run(generate('happywan', { prompt: 'a kite [last frame]' }, { download: true }));
	assert.equal(json.urls.length, 3);
	assert.match(json.urls[2], /-last\.png/);
	assert.equal(json.url, json.videos[0].url);
	assert.equal(binary.data_2.fileName, 'last.png');
});

test('gives up after the timeout and names the request', async () => {
	await assert.rejects(run(generate('happywan', { prompt: 'a river [slow]' }, { timeoutMinutes: 0.05 })), /Still running.*req_/);
});

test('cancels a waiting run, and says why a started run cannot be cancelled', async () => {
	const [first] = await run(generate('happywan', { prompt: 'cancel this one' }, { wait: false }));
	const cancel = { resource: 'run', operation: 'cancel', requestId: first.json.request_id };
	assert.equal((await run(cancel))[0].json.status, 'CANCELLED');
	const [second] = await run(generate('happywan', { prompt: 'too late for this' }, { wait: false }));
	await run({ resource: 'run', operation: 'get', requestId: second.json.request_id });
	await assert.rejects(run({ ...cancel, requestId: second.json.request_id }), /already started/);
});

test('get price runs nothing', async () => {
	const before = api.runs.size;
	const [item] = await run({ ...generate('seedream-5-5', { prompt: 'what does it cost' }), operation: 'getPrice' });
	assert.equal(item.json.usd, 0.056);
	assert.equal(item.json.held_usd, 0.07);
	assert.equal(api.runs.size, before);
});

test('uploads a file from n8n and refuses one that is too large', async () => {
	const upload = { resource: 'file', operation: 'upload', binaryPropertyName: 'data' };
	const [item] = await run(upload, { items: [{ json: {}, file: Buffer.from('small file') }] });
	assert.match(item.json.url, /\/files\/upload-/);
	assert.equal([...api.uploads.values()].at(-1).bytes.toString(), 'small file');
	await assert.rejects(run(upload, { items: [{ json: {}, file: Buffer.alloc(2000) }] }), /too large/);
});

test('the model list follows the resource and leaves out models that need a signed agreement', async () => {
	const { results } = await node.methods.listSearch.getModels.call(n8n({ resource: 'image' }), 'seedream');
	assert.deepEqual(results.map((model) => model.value), ['seedream-5-5', 'seedream-5-5-edit']);
	const videos = await node.methods.listSearch.getModels.call(n8n({ resource: 'video' }));
	assert.deepEqual(videos.results.map((model) => model.value), ['happywan', 'happywan-image-to-video']);
});

test('each model shows its own settings, required ones first', async () => {
	const { fields } = await node.methods.resourceMapping.getModelFields.call(n8n({ resource: 'image', model: 'seedream-5-5-edit' }));
	const byId = Object.fromEntries(fields.map((field) => [field.id, field]));
	assert.deepEqual(fields.slice(0, 2).map((field) => field.required), [true, true]);
	assert.equal(byId.image_urls.displayName, 'Image URLs (separate with commas)');
	assert.equal(byId.size.type, 'options');
	assert.equal(byId.size.displayName, 'Size (default: 1K)');
	assert.equal(byId.size.removed, false);
	assert.equal(byId.output_format.removed, true);
	assert.equal(byId.nsfw_checker, undefined);
	const none = await node.methods.resourceMapping.getModelFields.call(n8n({ resource: 'image', model: '' }));
	assert.equal(none.fields.length, 0);
});

test('choices keep their own type, and an empty choice is not offered', () => {
	const schema = { properties: { duration: { type: ['integer', 'string'], enum: [5, 10, 'auto'] }, pose_mode: { type: 'string', enum: ['', 'a-pose'] } } };
	const [duration, pose] = toMapperFields(schema);
	assert.deepEqual(duration.options.map((option) => option.value), [5, 10, 'auto']);
	assert.deepEqual(pose.options.map((option) => option.value), ['a-pose']);
	assert.deepEqual(toModelInput({ duration: '10', pose_mode: '' }, schema), { duration: 10 });
	assert.deepEqual(toModelInput({ duration: 'auto' }, schema), { duration: 'auto' });
});

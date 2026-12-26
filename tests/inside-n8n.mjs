// Runs a real workflow inside a real n8n.
import assert from 'node:assert/strict';

import { api, n8n, nodes } from './setup.mjs';

/** Runs a workflow and returns a function that gives the items a node put out. */
async function run(id) {
	const output = await n8n('execute', `--id=${id}`, '--rawOutput');
	const { resultData } = JSON.parse(output.slice(output.indexOf('{'))).data;
	assert.equal(resultData.error, undefined, JSON.stringify(resultData.error));
	return (name) => resultData.runData[name][0].data.main[0];
}

try {
	const result = await run('imageraTest');

	assert.equal(result('Picture').length, 2);
	assert.equal(result('Picture')[1].json.status, 'COMPLETED');
	assert.equal(result('Picture')[0].binary.data.mimeType, 'image/png');
	assert.match(result('Upload')[1].json.url, /upload-2/);
	assert.equal(result('Edit')[1].json.urls.length, 2);
	assert.equal(result('Video')[1].json.videos.length, 2);

	const started = (model) => [...api.runs.values()].filter((run) => run.id === model).map((run) => run.text);
	assert.deepEqual(started('seedream-5-5'), ['a red shoe number 0', 'a blue hat number 1']);
	// Each edit fails once. n8n repeats the node, and only what failed is started again.
	assert.deepEqual(started('seedream-5-5-edit'), ['item 0 [fail once]', 'item 0 [fail once]', 'item 1 [fail once]', 'item 1 [fail once]']);
	// The answer to the first request gets lost. The run must not be started, or paid, twice.
	assert.deepEqual(started('happywan'), ['film 0 [lost]', 'film 1 [lost]']);

	const [film] = (await run('imageraExample'))('Make the video');
	assert.equal(film.json.videos.length, 2);
	assert.ok(film.binary.data);
	const { body } = api.log.filter((entry) => entry.path === '/v1/queue/happywan-image-to-video').at(-1);
	assert.match(body.image_urls[0], /\/files\/req_/);
	assert.match(body.prompt, /^The camera moves slowly/);

	console.log(`ok: the example and ${nodes.length} nodes ran inside n8n ${(await n8n('--version')).trim()}, ${api.log.length} requests`);
} finally {
	api.stop();
}

// Installs the built node into an n8n of its own and prepares a workflow that uses the local copy of the API.
// Needs n8n on the path (npm install -g n8n) and a build (npm run build).
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { KEY, startApi } from './api.mjs';

const { toMapperFields } = createRequire(import.meta.url)('../dist/nodes/Imagera/models.js');
const models = JSON.parse(readFileSync(new URL('./models.json', import.meta.url)));
const home = resolve('.n8n-test');
export const env = { ...process.env, N8N_USER_FOLDER: home, N8N_DIAGNOSTICS_ENABLED: 'false', N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'false' };
export const n8n = async (...args) => (await promisify(execFile)('n8n', args, { env, maxBuffer: 1e8 })).stdout;

rmSync(home, { recursive: true, force: true });
const place = join(home, '.n8n', 'custom', 'node_modules', 'n8n-nodes-imagera');
mkdirSync(place, { recursive: true });
cpSync('dist', join(place, 'dist'), { recursive: true });
cpSync('package.json', join(place, 'package.json'));

export const api = await startApi();
const imagera = (name, x, parameters, more = {}) => ({
	id: name.toLowerCase().replace(/\W/g, '-'),
	name,
	type: 'CUSTOM.imagera',
	typeVersion: 1,
	position: [x, 0],
	parameters,
	credentials: { imageraApi: { id: 'imagera-test', name: 'Imagera test' } },
	...more,
});
const generate = (resource, model, value, options = {}) => ({
	resource,
	operation: 'generate',
	model: { __rl: true, mode: 'list', value: model },
	settings: {
		mappingMode: 'defineBelow',
		value,
		matchingColumns: [],
		schema: toMapperFields(models.find((entry) => entry.id === model).input_schema),
	},
	options,
});
export const nodes = [
	{ id: 'start', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
	{
		id: 'ideas',
		name: 'Ideas',
		type: 'n8n-nodes-base.set',
		typeVersion: 3.4,
		position: [130, 0],
		parameters: { mode: 'raw', jsonOutput: '{ "idea": ["a red shoe", "a blue hat"] }', options: {} },
	},
	{
		id: 'split',
		name: 'One Item per Idea',
		type: 'n8n-nodes-base.splitOut',
		typeVersion: 1,
		position: [260, 0],
		parameters: { fieldToSplitOut: 'idea', options: {} },
	},
	imagera('Picture', 400, generate('image', 'seedream-5-5', { prompt: '={{ $json.idea }} number {{ $itemIndex }}', size: '2K' }, { download: true })),
	imagera('Upload', 600, { resource: 'file', operation: 'upload', binaryPropertyName: 'data' }),
	imagera(
		'Edit',
		800,
		generate('image', 'seedream-5-5-edit', { prompt: 'fail once, item {{ $itemIndex }}'.replace(/^/, '='), image_urls: '={{ $json.url }}' }),
		{ retryOnFail: true, maxTries: 3, waitBetweenTries: 100 },
	),
	imagera('Video', 1000, generate('video', 'happywan', { prompt: '=lost answer {{ $itemIndex }}', duration: 5 })),
];
const connections = Object.fromEntries(
	nodes.slice(0, -1).map((node, i) => [node.name, { main: [[{ node: nodes[i + 1].name, type: 'main', index: 0 }]] }]),
);
writeFileSync(join(home, 'workflow.json'), JSON.stringify([{ id: 'imageraTest', name: 'Imagera test', active: false, nodes, connections, settings: {} }]));
writeFileSync(
	join(home, 'credentials.json'),
	JSON.stringify([{ id: 'imagera-test', name: 'Imagera test', type: 'imageraApi', data: { apiKey: KEY, baseUrl: api.origin } }]),
);
await n8n('import:credentials', `--input=${join(home, 'credentials.json')}`);
await n8n('import:workflow', `--input=${join(home, 'workflow.json')}`);

// The example of the readme, with the names that a node from a local folder has.
const example = JSON.parse(readFileSync(new URL('../examples/picture-then-video.json', import.meta.url)));
for (const node of example.nodes.filter((entry) => entry.type === 'n8n-nodes-imagera.imagera')) {
	Object.assign(node, { type: 'CUSTOM.imagera', credentials: { imageraApi: { id: 'imagera-test', name: 'Imagera test' } } });
}
writeFileSync(join(home, 'example.json'), JSON.stringify([{ ...example, id: 'imageraExample', active: false }]));
await n8n('import:workflow', `--input=${join(home, 'example.json')}`);

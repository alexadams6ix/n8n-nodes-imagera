import type { IDataObject, IExecuteFunctions, IN8nHttpFullResponse, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError, sleep } from 'n8n-workflow';

import { imageraRequest, toNodeError } from './api';

const FINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);

export interface RunOptions {
	wait: boolean;
	timeoutMinutes: number;
	download: boolean;
	tags?: string;
}

/**
 * The same key for the same work in the same execution. When n8n repeats a node after a lost connection
 * ("Retry On Fail"), the API answers with the first run again and charges once.
 */
function idempotencyKey(
	this: IExecuteFunctions,
	model: string,
	input: IDataObject,
	itemIndex: number,
	attempt: number,
): string {
	let hash = 5381;
	for (const letter of JSON.stringify([model, input])) {
		hash = ((hash * 33) ^ (letter.codePointAt(0) ?? 0)) >>> 0;
	}
	const round = this.evaluateExpression('{{ $runIndex }}', itemIndex);
	return [this.getInstanceId(), this.getExecutionId(), this.getNode().id, round, itemIndex, hash.toString(36), attempt]
		.join('-')
		.slice(-255);
}

async function waitUntilFinal(
	this: IExecuteFunctions,
	requestId: string,
	timeoutMinutes: number,
	itemIndex: number,
): Promise<IDataObject> {
	const giveUpAt = Date.now() + timeoutMinutes * 60_000;
	for (let pause = 2_000; ; pause = Math.min(pause * 1.25, 10_000)) {
		const { body } = await imageraRequest.call(
			this,
			'GET',
			`/v1/queue/requests/${encodeURIComponent(requestId)}/status`,
			{ itemIndex },
		);
		if (FINAL.has(String(body.status))) return body;
		if (Date.now() + pause > giveUpAt) {
			throw new NodeOperationError(
				this.getNode(),
				`Still running after ${timeoutMinutes} minutes. Request ID: ${requestId}`,
				{
					itemIndex,
					description:
						'The run goes on without this node. Fetch it later with Resource "Run", Operation "Get" and this request ID, or raise "Timeout (Minutes)" in the options.',
				},
			);
		}
		if (this.getExecutionCancelSignal()?.aborted) {
			throw new NodeOperationError(this.getNode(), `The execution was stopped. Request ID: ${requestId}`, {
				itemIndex,
			});
		}
		await sleep(pause);
	}
}

function fileName(url: string, position: number): string {
	const last = decodeURIComponent(url.split('?')[0].split('/').pop() ?? '');
	return last || `imagera-${position + 1}`;
}

/** A finished run as one n8n item: the API's answer, the addresses of its files and, if wanted, the files. */
async function toItem(
	this: IExecuteFunctions,
	result: IDataObject,
	itemIndex: number,
	download: boolean,
): Promise<INodeExecutionData> {
	type MediaFile = { url: string; content_type?: string; file_name?: string };
	const files = [
		...['images', 'videos', 'audio', 'files'].flatMap((key) => (result[key] as MediaFile[] | undefined) ?? []),
		// What a model makes beside its result when asked, such as the last frame of a clip.
		...Object.values((result.extras as Record<string, MediaFile> | undefined) ?? {}),
	];
	const item: INodeExecutionData = {
		json: { ...result, url: files[0]?.url ?? null, urls: files.map((file) => file.url) },
		pairedItem: { item: itemIndex },
	};
	if (!download) return item;
	item.binary = {};
	for (const [position, file] of files.entries()) {
		// The link is signed. The API key is not sent along.
		const answer = (await this.helpers.httpRequest({
			method: 'GET',
			url: file.url,
			encoding: 'arraybuffer',
			returnFullResponse: true,
			timeout: 300_000,
		})) as IN8nHttpFullResponse;
		item.binary[position === 0 ? 'data' : `data_${position}`] = await this.helpers.prepareBinaryData(
			Buffer.from(answer.body as unknown as ArrayBuffer),
			file.file_name ?? fileName(file.url, position),
			file.content_type ?? String(answer.headers['content-type'] ?? ''),
		);
	}
	return item;
}

export async function getRun(
	this: IExecuteFunctions,
	requestId: string,
	itemIndex: number,
	download: boolean,
): Promise<INodeExecutionData> {
	const path = `/v1/queue/requests/${encodeURIComponent(requestId)}`;
	const { body: state } = await imageraRequest.call(this, 'GET', `${path}/status`, { itemIndex });
	if (state.status !== 'COMPLETED') return { json: state, pairedItem: { item: itemIndex } };
	const { body: result } = await imageraRequest.call(this, 'GET', path, { itemIndex });
	return await toItem.call(this, { ...result, cost: state.cost ?? null }, itemIndex, download);
}

export async function runModel(
	this: IExecuteFunctions,
	model: string,
	input: IDataObject,
	itemIndex: number,
	options: RunOptions,
): Promise<INodeExecutionData> {
	for (let attempt = 1; ; attempt++) {
		const headers: IDataObject = {
			'Idempotency-Key': idempotencyKey.call(this, model, input, itemIndex, attempt),
		};
		if (options.tags) headers['Imagera-Tags'] = options.tags;
		const started = await imageraRequest.call(this, 'POST', `/v1/queue/${encodeURIComponent(model)}`, {
			body: input,
			headers,
			itemIndex,
			// Too many runs at once: wait for a free place as long as we would wait for a result.
			patienceMs: options.timeoutMinutes * 60_000,
		});
		const requestId = String(started.body.request_id);
		if (!options.wait) return { json: started.body, pairedItem: { item: itemIndex } };

		const state = await waitUntilFinal.call(this, requestId, options.timeoutMinutes, itemIndex);
		if (state.status === 'COMPLETED') return await getRun.call(this, requestId, itemIndex, options.download);
		// A failed run that came back from the last try: this time start a new one.
		if (started.headers['idempotency-replayed'] === 'true' && attempt < 5) continue;
		const { code, message } = (state.error ?? {}) as { code?: string; message?: string };
		const ending = `The run ended as ${String(state.status)}. Request ID: ${requestId}`;
		throw toNodeError(this, { code, detail: message ? `${message} ${ending}` : ending }, 500, itemIndex);
	}
}

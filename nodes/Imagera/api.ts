import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

import { version } from '../../package.json';

const DEFAULT_BASE_URL = 'https://api.imagera.ai';
const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

const HINTS: Record<string, string> = {
	unauthorized:
		'Check the key in your Imagera credential. Keys are made at https://platform.imagera.ai/keys.',
	insufficient_balance: 'Add funds at https://platform.imagera.ai/billing and run the node again.',
	insufficient_credits: 'Add funds at https://platform.imagera.ai/billing and run the node again.',
	idempotency_conflict: 'The first try is still being accepted. Run the node again in a moment.',
};

export interface Reply {
	status: number;
	headers: IDataObject;
	body: IDataObject;
}

interface RequestOptions {
	body?: IDataObject;
	qs?: IDataObject;
	headers?: IDataObject;
	itemIndex?: number;
	/** How long to keep trying while the API is busy. */
	patienceMs?: number;
}

/** The API explains every error in the same form: title, detail, code and, for wrong input, one line per field. */
export function toNodeError(
	context: IExecuteFunctions | ILoadOptionsFunctions,
	problem: IDataObject,
	status: number,
	itemIndex?: number,
): NodeApiError {
	const fields = ((problem.errors as Array<{ path?: string; message: string }> | undefined) ?? [])
		.map(({ path, message }) => (path ? `${path.replace(/^\//, '')}: ${message}` : message))
		.join('\n');
	return new NodeApiError(context.getNode(), problem as JsonObject, {
		message: String(problem.detail ?? problem.message ?? problem.title ?? `Imagera answered with status ${status}`),
		description: fields || HINTS[String(problem.code)],
		httpCode: String(status),
		itemIndex,
	});
}

/** Milliseconds until the next try, or undefined when another try cannot help. */
function pauseBeforeRetry(reply: Reply | undefined, attempt: number): number | undefined {
	const growing = Math.min(1000 * 2 ** attempt, 15_000);
	if (!reply) return attempt < 4 ? growing : undefined;
	const waiting = reply.status === 409 && reply.body.code === 'idempotency_conflict';
	if (!waiting && (!RETRY_STATUS.has(reply.status) || reply.body.retryable === false)) return undefined;
	const asked = Number(reply.headers['retry-after']);
	return asked > 0 ? asked * 1000 : growing;
}

export async function imageraRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	path: string,
	options: RequestOptions = {},
): Promise<Reply> {
	const { baseUrl } = await this.getCredentials('imageraApi');
	const request: IHttpRequestOptions = {
		method,
		url: `${String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')}${path}`,
		headers: { 'User-Agent': `n8n-nodes-imagera/${version}`, ...options.headers },
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		timeout: 60_000,
	};
	if (options.qs) request.qs = options.qs;
	if (options.body) request.body = options.body;

	const giveUpAt = Date.now() + (options.patienceMs ?? 60_000);
	for (let attempt = 0; ; attempt++) {
		let reply: Reply | undefined;
		let failure: unknown;
		try {
			const answer = (await this.helpers.httpRequestWithAuthentication.call(
				this,
				'imageraApi',
				request,
			)) as IN8nHttpFullResponse;
			const body = answer.body && typeof answer.body === 'object' ? (answer.body as IDataObject) : {};
			reply = { status: answer.statusCode, headers: answer.headers as IDataObject, body };
			if (reply.status < 400) return reply;
		} catch (error) {
			failure = error;
		}

		const pause = pauseBeforeRetry(reply, attempt);
		if (pause === undefined || Date.now() + pause > giveUpAt) {
			if (reply) throw toNodeError(this, reply.body, reply.status, options.itemIndex);
			throw new NodeApiError(this.getNode(), failure as JsonObject, {
				message: 'Could not reach the Imagera API',
				itemIndex: options.itemIndex,
			});
		}
		await sleep(pause);
	}
}

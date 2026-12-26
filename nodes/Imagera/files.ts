import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { imageraRequest } from './api';

/** Asks the API for a place, puts the bytes there and returns the link that models can read. */
export async function uploadFile(
	this: IExecuteFunctions,
	binaryPropertyName: string,
	itemIndex: number,
): Promise<IDataObject> {
	const file = this.helpers.assertBinaryData(itemIndex, binaryPropertyName);
	const bytes = await this.helpers.getBinaryDataBuffer(itemIndex, binaryPropertyName);
	const { body: place } = await imageraRequest.call(this, 'POST', '/v1/files', {
		body: { content_type: file.mimeType },
		itemIndex,
	});

	const limit = Number(place.max_bytes);
	if (limit > 0 && bytes.length > limit) {
		throw new NodeOperationError(
			this.getNode(),
			`The file is too large: ${Math.ceil(bytes.length / 1e6)} MB, the limit is ${Math.floor(limit / 1e6)} MB`,
			{ itemIndex },
		);
	}

	// The upload link is signed. The API key is not sent along.
	await this.helpers.httpRequest({
		method: 'PUT',
		url: String(place.upload_url),
		headers: place.headers as IDataObject,
		body: bytes,
		timeout: 300_000,
	});
	return {
		url: place.url as string,
		content_type: file.mimeType,
		file_name: file.fileName ?? null,
		expires_at: (place.expires_at as string | undefined) ?? null,
	};
}

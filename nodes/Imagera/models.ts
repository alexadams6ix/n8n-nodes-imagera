import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	ResourceMapperField,
	ResourceMapperFields,
} from 'n8n-workflow';

import { imageraRequest } from './api';

interface Field {
	type?: string | string[];
	enum?: Array<string | number>;
	default?: unknown;
	items?: { type?: string };
}

export interface InputSchema {
	properties: Record<string, Field>;
	required?: string[];
}

/** Shown from the start, because they decide the look and the price. All other optional settings wait under "Add field". */
const SHOWN = new Set(['prompt', 'aspect_ratio', 'size', 'resolution', 'duration', 'image_urls']);
/** The content filter stays on. */
const HIDDEN = new Set(['enable_safety_checker', 'nsfw_checker', 'safety_tolerance']);
const UPPER: Record<string, string> = { url: 'URL', urls: 'URLs', id: 'ID', fps: 'FPS', bpm: 'BPM', '3d': '3D' };

const isList = (field: Field) => field.type === 'array';
const isTextList = (field: Field) => isList(field) && field.items?.type !== 'object';

function label(key: string, field: Field): string {
	const words = key
		.split('_')
		.map((word) => UPPER[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
		.join(' ');
	if (isTextList(field)) return `${words} (separate with commas)`;
	if (isList(field)) return `${words} (JSON list)`;
	const preset = field.default;
	return preset === undefined || preset === null || preset === '' || typeof preset === 'object'
		? words
		: `${words} (default: ${String(preset)})`;
}

function fieldType(field: Field): ResourceMapperField['type'] {
	if (field.enum) return 'options';
	if (isTextList(field)) return 'string';
	if (isList(field)) return 'array';
	if (field.type === 'boolean') return 'boolean';
	if (field.type === 'integer' || field.type === 'number') return 'number';
	return 'string';
}

export function toMapperFields(schema: InputSchema): ResourceMapperField[] {
	const required = new Set(schema.required ?? []);
	return Object.entries(schema.properties)
		.filter(([key]) => !HIDDEN.has(key))
		.map(([key, field]) => ({
			id: key,
			displayName: label(key, field),
			required: required.has(key),
			defaultMatch: false,
			canBeUsedToMatch: false,
			display: true,
			type: fieldType(field),
			// Some models have an empty choice that means "leave it to the model". That is what an empty field does.
			options: field.enum?.filter((value) => value !== '').map((value) => ({ name: String(value), value })),
			removed: !required.has(key) && !SHOWN.has(key),
		}))
		.sort((a, b) => Number(b.required) - Number(a.required));
}

/** A URL may hold a comma, so a list is only cut at line ends and in front of the next address. */
function toList(value: unknown): unknown[] {
	if (Array.isArray(value)) return value;
	const text = String(value).trim();
	if (text.startsWith('[')) {
		try {
			return JSON.parse(text) as unknown[];
		} catch {
			// Not JSON after all: read it as plain text below.
		}
	}
	const separator = /https?:\/\//.test(text) ? /\s*[\n\r]+\s*|\s*,\s*(?=https?:\/\/)/ : /\s*[\n\r,]+\s*/;
	return text.split(separator).filter(Boolean);
}

/** The settings of the node as the model wants them: empty fields left out, lists cut, numbers as numbers. */
export function toModelInput(values: IDataObject | null | undefined, schema: InputSchema): IDataObject {
	const input: IDataObject = {};
	for (const [key, value] of Object.entries(values ?? {})) {
		const field = schema.properties[key];
		if (!field || value === null || value === undefined || value === '') continue;
		if (isList(field)) {
			const list = toList(value);
			if (list.length > 0) input[key] = list as IDataObject[];
		} else if (field.enum) {
			input[key] = field.enum.find((option) => String(option) === String(value)) ?? (value as string);
		} else if (field.type === 'integer' || field.type === 'number') {
			input[key] = Number(value);
		} else {
			input[key] = value as IDataObject;
		}
	}
	return input;
}

export async function getModels(
	this: ILoadOptionsFunctions,
	filter?: string,
	paginationToken?: string,
): Promise<INodeListSearchResult> {
	const qs: IDataObject = { output_type: this.getCurrentNodeParameter('resource') as string, limit: 100 };
	if (filter) qs.q = filter;
	if (paginationToken) qs.cursor = paginationToken;
	const { body } = await imageraRequest.call(this, 'GET', '/v1/models', { qs });
	return {
		results: (body.data as IDataObject[])
			// These need an agreement that is signed on imagera.ai first.
			.filter((model) => !/18 or older/.test(String(model.description)))
			.map((model) => ({
				name: String(model.name),
				value: String(model.id),
				description: String(model.description ?? ''),
				url: String(model.docs_url ?? 'https://platform.imagera.ai/models'),
			})),
		paginationToken: (body.next_cursor as string | null) ?? undefined,
	};
}

export async function getModelFields(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
	const model = this.getCurrentNodeParameter('model', { extractValue: true }) as string;
	if (!model) return { fields: [], emptyFieldsNotice: 'Choose a model first' };
	const { body } = await imageraRequest.call(this, 'GET', `/v1/models/${encodeURIComponent(model)}`);
	return { fields: toMapperFields(body.input_schema as unknown as InputSchema) };
}

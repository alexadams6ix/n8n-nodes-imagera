import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { imageraRequest } from './api';
import { uploadFile } from './files';
import type { InputSchema } from './models';
import { getModelFields, getModels, toModelInput } from './models';
import { getRun, runModel } from './runs';

/** One entry per kind of output. The value is the API's own word for it. */
const OUTPUTS = [
	{ value: 'image', noun: 'an image', model: 'seedream-5-5', label: 'Seedream 5.5' },
	{ value: 'video', noun: 'a video', model: 'happywan', label: 'HappyWan' },
	{ value: 'audio', noun: 'speech, music or a sound', model: 'elevenlabs-v4', label: 'ElevenLabs v4' },
	{
		value: 'model3d',
		noun: 'a 3D model',
		model: 'imagera-3d-hi3d-3-0-from-image',
		label: 'Hi3D 3.0 — From Image',
	},
];
const OUTPUT_VALUES = OUTPUTS.map((output) => output.value);

const operations: INodeProperties[] = OUTPUTS.map(({ value, noun }) => ({
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	displayOptions: { show: { resource: [value] } },
	options: [
		{
			name: 'Generate',
			value: 'generate',
			description: `Make ${noun} with the model you choose`,
			action: `Generate ${noun}`,
		},
		{
			name: 'Get Price',
			value: 'getPrice',
			description: 'Get the exact price in dollars without running anything',
			action: `Get the price of ${noun}`,
		},
	],
	default: 'generate',
}));

const models: INodeProperties[] = OUTPUTS.map(({ value, model, label }) => ({
	displayName: 'Model',
	name: 'model',
	type: 'resourceLocator',
	displayOptions: { show: { resource: [value] } },
	default: { mode: 'list', value: model, cachedResultName: label },
	required: true,
	description: 'The model that does the work. Its own settings appear below.',
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: { searchListMethod: 'getModels', searchable: true },
		},
		{ displayName: 'ID', name: 'id', type: 'string', placeholder: `e.g. ${model}` },
	],
}));

export class Imagera implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Imagera',
		name: 'imagera',
		icon: { light: 'file:../../icons/imagera.svg', dark: 'file:../../icons/imagera.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Make images, videos, voices, music and 3D models with 400 AI models',
		defaults: { name: 'Imagera' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'imageraApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: '3D Model', value: 'model3d' },
					{ name: 'Audio', value: 'audio' },
					{ name: 'File', value: 'file' },
					{ name: 'Image', value: 'image' },
					{ name: 'Run', value: 'run' },
					{ name: 'Video', value: 'video' },
				],
				default: 'image',
			},
			...operations,
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['file'] } },
				options: [
					{
						name: 'Upload',
						value: 'upload',
						description: 'Upload a file from n8n and get a link that every model can read',
						action: 'Upload a file',
					},
				],
				default: 'upload',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['run'] } },
				options: [
					{
						name: 'Cancel',
						value: 'cancel',
						description: 'Cancel a run that is still waiting in the queue',
						action: 'Cancel a run',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get the state of a run and, once it is finished, its files',
						action: 'Get a run',
					},
				],
				default: 'get',
			},
			...models,
			{
				displayName: 'Settings',
				name: 'settings',
				type: 'resourceMapper',
				noDataExpression: true,
				displayOptions: { show: { resource: OUTPUT_VALUES } },
				default: { mappingMode: 'defineBelow', value: null },
				required: true,
				typeOptions: {
					loadOptionsDependsOn: ['resource', 'model.value'],
					resourceMapper: {
						resourceMapperMethod: 'getModelFields',
						mode: 'add',
						fieldWords: { singular: 'setting', plural: 'settings' },
						addAllFields: false,
						multiKeyMatch: false,
						supportAutoMap: false,
						noFieldsError: 'No settings found for this model',
					},
				},
			},
			{
				displayName: 'Request ID',
				name: 'requestId',
				type: 'string',
				displayOptions: { show: { resource: ['run'] } },
				default: '',
				required: true,
				placeholder: 'e.g. {{ $json.request_id }}',
				description: 'The request_id that Generate returned',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				displayOptions: { show: { resource: ['file'] } },
				default: 'data',
				required: true,
				hint: 'The name of the input field that holds the file',
				description: 'Images up to 50 MB, videos up to 100 MB, sound up to 50 MB. The link works for 7 days.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: OUTPUT_VALUES, operation: ['generate'] } },
				options: [
					{
						displayName: 'Download Files',
						name: 'download',
						type: 'boolean',
						default: false,
						description: 'Whether to add the finished files to the item as binary data',
					},
					{
						displayName: 'Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'e.g. shop,instagram',
						description: 'Up to 10 labels for your own cost report, separated with commas',
					},
					{
						displayName: 'Timeout (Minutes)',
						name: 'timeoutMinutes',
						type: 'number',
						typeOptions: { minValue: 1 },
						default: 20,
						description: 'How long to wait for the result. The run itself is not stopped.',
					},
					{
						displayName: 'Wait for Result',
						name: 'wait',
						type: 'boolean',
						default: true,
						description:
							'Whether to wait until the files are ready. If off, the node returns a request ID for Run > Get.',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: ['run'], operation: ['get'] } },
				options: [
					{
						displayName: 'Download Files',
						name: 'download',
						type: 'boolean',
						default: false,
						description: 'Whether to add the finished files to the item as binary data',
					},
				],
			},
		],
	};

	methods = {
		listSearch: { getModels },
		resourceMapping: { getModelFields },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const schemas = new Map<string, InputSchema>();

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'file') {
					const json = await uploadFile.call(this, this.getNodeParameter('binaryPropertyName', i) as string, i);
					returnData.push({ json, pairedItem: { item: i } });
					continue;
				}

				if (resource === 'run') {
					const requestId = (this.getNodeParameter('requestId', i) as string).trim();
					if (operation === 'cancel') {
						const path = `/v1/queue/requests/${encodeURIComponent(requestId)}/cancel`;
						const { body } = await imageraRequest.call(this, 'PUT', path, { itemIndex: i });
						returnData.push({ json: body, pairedItem: { item: i } });
					} else {
						const download = this.getNodeParameter('options.download', i, false) as boolean;
						returnData.push(await getRun.call(this, requestId, i, download));
					}
					continue;
				}

				const model = this.getNodeParameter('model', i, '', { extractValue: true }) as string;
				let schema = schemas.get(model);
				if (!schema) {
					const path = `/v1/models/${encodeURIComponent(model)}`;
					const { body } = await imageraRequest.call(this, 'GET', path, { itemIndex: i });
					schema = body.input_schema as unknown as InputSchema;
					schemas.set(model, schema);
				}
				const values = this.getNodeParameter('settings.value', i, {}) as IDataObject | null;
				const input = toModelInput(values, schema);

				if (operation === 'getPrice') {
					const path = `/v1/estimate/${encodeURIComponent(model)}`;
					const { body } = await imageraRequest.call(this, 'POST', path, { body: input, itemIndex: i });
					returnData.push({ json: body, pairedItem: { item: i } });
					continue;
				}

				const options = this.getNodeParameter('options', i, {}) as IDataObject;
				returnData.push(
					await runModel.call(this, model, input, i, {
						wait: options.wait !== false,
						timeoutMinutes: Number(options.timeoutMinutes ?? 20),
						download: options.download === true,
						tags: options.tags as string | undefined,
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					const { message, description } = error as { message: string; description?: string };
					returnData.push({ json: { error: message, description: description ?? null }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

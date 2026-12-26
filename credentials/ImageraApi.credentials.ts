import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class ImageraApi implements ICredentialType {
	name = 'imageraApi';

	displayName = 'Imagera API';

	icon: Icon = { light: 'file:../icons/imagera.svg', dark: 'file:../icons/imagera.dark.svg' };

	documentationUrl = 'https://platform.imagera.ai/docs/authentication';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'Create a key at <a href="https://platform.imagera.ai/keys">platform.imagera.ai/keys</a>. A test key answers with sample files and costs nothing.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'hidden',
			default: 'https://api.imagera.ai',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Key {{$credentials.apiKey}}',
			},
		},
	};

	// Reads the newest request of the account: free, and a wrong key answers 401.
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl || "https://api.imagera.ai"}}',
			url: '/v1/requests',
			qs: { limit: 1 },
			headers: { 'User-Agent': 'n8n-nodes-imagera' },
		},
	};
}

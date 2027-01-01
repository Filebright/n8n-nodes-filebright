import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class FilebrightApi implements ICredentialType {
	name = 'filebrightApi';

	displayName = 'Filebright (Apify) API';

	icon = {
		light: 'file:../nodes/Filebright/filebright.svg',
		dark: 'file:../nodes/Filebright/filebright.dark.svg',
	} as const;

	documentationUrl = 'https://docs.apify.com/platform/integrations/api#api-token';

	properties: INodeProperties[] = [
		{
			displayName:
				'Filebright runs on Apify, so it uses your Apify account. Create a free account, then create a token in <a href="https://console.apify.com/settings/integrations" target="_blank">Apify settings</a> and paste it here.',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Apify API Token',
			name: 'apiToken',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiToken}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.apify.com',
			url: '/v2/users/me',
		},
	};
}

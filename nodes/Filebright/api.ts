import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

const API = 'https://api.apify.com/v2';
const WAIT_SECONDS = 60;
const TRIES = 5;

type FileStream = Awaited<ReturnType<IExecuteFunctions['helpers']['getBinaryStream']>>;

export interface Run extends IDataObject {
	id: string;
	status: string;
	statusMessage?: string;
	defaultDatasetId: string;
	defaultKeyValueStoreId: string;
}

/**
 * n8n cancels every request of a stopped workflow, even those sent after the stop. Tidying up must still get through,
 * or a stopped workflow would leave a paid run going.
 */
function evenWhenStopped(context: IExecuteFunctions): IExecuteFunctions {
	return Object.create(context, { getExecutionCancelSignal: { value: () => undefined } }) as IExecuteFunctions;
}

async function request(
	this: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	extra: Partial<IHttpRequestOptions> = {},
) {
	const options: IHttpRequestOptions = {
		method,
		url: API + path,
		json: true,
		...extra,
		headers: { 'x-apify-integration-platform': 'n8n', ...extra.headers },
	};
	// Reading is safe to repeat. Starting a run is not, because it could be charged twice.
	for (let attempt = 1; ; attempt++) {
		try {
			return await this.helpers.httpRequestWithAuthentication.call(this, 'filebrightApi', options);
		} catch (error) {
			const status = Number(error.httpCode ?? error.response?.status ?? error.status ?? 0);
			const passing = !status || status === 429 || status >= 500;
			if (method !== 'GET' || !passing || attempt === TRIES || this.getExecutionCancelSignal()?.aborted) {
				const help = advice(status);
				if (help) throw new NodeOperationError(this.getNode(), help.message, { description: help.description });
				throw new NodeApiError(this.getNode(), error as JsonObject);
			}
			await sleep(500 * 2 ** attempt);
		}
	}
}

/** Plain advice for the replies people are most likely to meet. */
function advice(status: number) {
	if (status === 401) {
		return {
			message: 'Apify did not accept the API token',
			description: 'Create a new token in Apify Console > Settings > API & Integrations, and paste it into the Filebright credential.',
		};
	}
	if (status === 402) {
		return {
			message: 'Your Apify account has run out of credit',
			description: 'Add credit or raise your usage limit in Apify Console > Billing, then run this node again.',
		};
	}
	return undefined;
}

export async function createStore(this: IExecuteFunctions): Promise<string> {
	return (await request.call(this, 'POST', '/key-value-stores')).data.id as string;
}

export async function deleteStore(this: IExecuteFunctions, id: string): Promise<void> {
	try {
		await request.call(evenWhenStopped(this), 'DELETE', `/key-value-stores/${id}`);
	} catch {
		// Apify removes unnamed storage by itself after a few days, so the finished work is not thrown away over this.
		this.logger.warn(`Filebright could not delete its temporary Apify storage ${id}`);
	}
}

/** Puts a file from n8n into the user's own private Apify storage, and returns its address. */
export async function upload(
	this: IExecuteFunctions,
	store: string,
	itemIndex: number,
	property: string,
	used: Set<string>,
): Promise<string> {
	const info = this.helpers.assertBinaryData(itemIndex, property);
	let name = (info.fileName ?? '').replace(/[^\w.-]+/g, '-').slice(-120);
	if (!name) name = 'file';
	if (!name.includes('.') && info.fileExtension) name += `.${info.fileExtension}`;
	if (used.has(name)) name = `${itemIndex}-${name}`; // two files with one name must not replace each other
	used.add(name);
	const url = `/key-value-stores/${store}/records/${name}`;
	let body: Buffer | FileStream;
	let size: number;
	if (info.id) {
		size = (await this.helpers.getBinaryMetadata(info.id)).fileSize;
		body = await this.helpers.getBinaryStream(info.id);
	} else {
		body = await this.helpers.getBinaryDataBuffer(itemIndex, property);
		size = body.length;
	}
	if (!size) {
		throw new NodeOperationError(this.getNode(), `The file in '${property}' is empty [Item ${itemIndex}]`, { itemIndex });
	}
	await request.call(this, 'PUT', url, {
		body,
		json: false,
		disableFollowRedirect: true, // following redirects would keep a copy of the whole file in memory
		headers: { 'Content-Type': info.mimeType || 'application/octet-stream', 'Content-Length': String(size) },
	});
	return API + url;
}

/** Starts a tool and waits for it. If the workflow is stopped, the tool is stopped too, so it costs nothing more. */
export async function runTool(this: IExecuteFunctions, tool: string, input: IDataObject, maxCost?: number): Promise<Run> {
	const qs: IDataObject = {};
	if (maxCost) qs.maxTotalChargeUsd = maxCost;
	let run = (await request.call(this, 'POST', `/acts/filebright~${tool}/runs`, { body: input, qs })).data as Run;
	const signal = this.getExecutionCancelSignal();
	const stop = () => {
		request.call(evenWhenStopped(this), 'POST', `/actor-runs/${run.id}/abort`).catch(() => {
			this.logger.warn(`Filebright could not stop the Apify run ${run.id}`);
		});
	};
	if (signal?.aborted) stop();
	signal?.addEventListener('abort', stop, { once: true });
	try {
		while (['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(run.status)) {
			if (signal?.aborted) throw new NodeOperationError(this.getNode(), 'The workflow was stopped');
			run = (
				await request.call(this, 'GET', `/actor-runs/${run.id}`, {
					qs: { waitForFinish: WAIT_SECONDS },
					timeout: (WAIT_SECONDS + 30) * 1000,
				})
			).data as Run;
		}
	} finally {
		signal?.removeEventListener('abort', stop);
	}
	if (run.status !== 'SUCCEEDED') {
		const what = { 'TIMED-OUT': 'ran out of time', ABORTED: 'was stopped' }[run.status] ?? 'did not finish';
		throw new NodeOperationError(this.getNode(), `The Filebright run ${what}`, {
			description: `${run.statusMessage ? `${run.statusMessage} ` : ''}See what happened at https://console.apify.com/actors/runs/${run.id}`,
		});
	}
	return run;
}

export async function getRows(this: IExecuteFunctions, run: Run): Promise<IDataObject[]> {
	const rows: IDataObject[] = [];
	const limit = 1000;
	for (;;) {
		const page = (await request.call(this, 'GET', `/datasets/${run.defaultDatasetId}/items`, {
			qs: { offset: rows.length, limit },
		})) as IDataObject[];
		rows.push(...page);
		if (page.length < limit) return rows;
	}
}

/** The summary of a run lists the Word files, subtitles and so on that it made. */
export async function getMadeFiles(this: IExecuteFunctions, run: Run): Promise<string[]> {
	const summary = await request.call(this, 'GET', `/key-value-stores/${run.defaultKeyValueStoreId}/records/OUTPUT`);
	return ((summary?.files ?? []) as IDataObject[]).map((f) => f.url as string);
}

/** Brings a finished file into n8n without holding all of it in memory. */
export async function fetchFile(this: IExecuteFunctions, url: string, name: string, mimeType?: string) {
	const key = new URL(url);
	if (key.origin !== new URL(API).origin) {
		throw new NodeOperationError(this.getNode(), `The download link for '${name}' is not an Apify link`);
	}
	const stream = (await request.call(this, 'GET', key.pathname.replace(/^\/v2/, '') + key.search, {
		encoding: 'stream',
		json: false,
	})) as FileStream;
	return await this.helpers.prepareBinaryData(stream, name, mimeType);
}

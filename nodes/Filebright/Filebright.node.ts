import type {
	IBinaryKeyData,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { createStore, deleteStore, fetchFile, getMadeFiles, getRows, runTool, upload } from './api';
import { properties } from './properties';

const TOOLS: Record<string, string> = {
	convertVideo: 'video-converter',
	downloadFiles: 'bulk-file-downloader',
	readText: 'image-to-text-ocr',
	transcribe: 'audio-to-text',
};

/** Input items that need the same settings share one run, which is quicker and cheaper than one run each. */
interface Job {
	settings: IDataObject;
	maxCost?: number;
	/** Each link, with the input items that asked for it */
	links: Map<string, number[]>;
	items: number[];
	stores: Set<string>;
	/** What the uploaded files were called before their names were made safe for storage */
	names: Map<string, string>;
}

interface Choices {
	operation: string;
	textOutput: string;
	downloadOutput: string;
	outputFiles: boolean;
	simplify: boolean;
	wantsFiles: boolean;
}

function splitLinks(value: unknown): string[] {
	const parts = Array.isArray(value) ? value : [value];
	return parts
		.flatMap((v) => (typeof v === 'string' ? v.split(/[\s,]+(?=https?:\/\/)/i) : []))
		.map((v) => v.trim().replace(/,$/, ''))
		.filter((v) => v);
}

function readLinks(this: IExecuteFunctions, name: string, label: string, i: number): string[] {
	const links = splitLinks(this.getNodeParameter(name, i));
	const wrong = links.find((l) => !/^https?:\/\/\S+$/i.test(l));
	if (!links.length || wrong) {
		throw new NodeOperationError(
			this.getNode(),
			wrong ? `'${wrong.slice(0, 100)}' in '${label}' is not a link [Item ${i}]` : `'${label}' is empty [Item ${i}]`,
			{ itemIndex: i, description: 'Links must start with http:// or https://.' },
		);
	}
	return links;
}

function readSettings(this: IExecuteFunctions, operation: string, i: number): { settings: IDataObject; maxCost?: number } {
	const { maxCost, fast, ...options } = this.getNodeParameter('options', i, {}) as IDataObject;
	const settings: IDataObject = {};
	for (const [key, value] of Object.entries(options)) if (value !== '') settings[key] = value;
	if (operation === 'convertVideo') {
		settings.convertTo = this.getNodeParameter('convertTo', i) as string;
		settings.quality = this.getNodeParameter('quality', i) as string;
		if (fast) settings.speed = 'fast';
	} else if (operation === 'downloadFiles') {
		settings.saveAs = this.getNodeParameter('downloadOutput', i) as string;
	} else {
		const extra = this.getNodeParameter(operation === 'transcribe' ? 'audioFiles' : 'textFiles', i, []) as string[];
		for (const name of extra) settings[name] = true;
	}
	return { settings, maxCost: maxCost as number | undefined };
}

/** The number in a name such as word-0002-minutes.docx says which file of the run it was made from. */
function madeFrom(url: string): { field: string; file: number; name: string } | undefined {
	const key = decodeURIComponent(new URL(url).pathname.split('/records/')[1] ?? '');
	const [, kind, number, stem] = /^([a-z]+)-(\d{4,})-(.+)$/.exec(key) ?? [];
	if (!kind || kind === 'text') return undefined; // the plain text is already in the item
	return { field: kind === 'subtitles' ? stem.split('.').pop()! : kind, file: Number(number) - 1, name: stem };
}

function joinPages(pages: IDataObject[]): IDataObject {
	const read = pages.filter((p) => p.page);
	const sure = read.map((p) => p.confidence).filter((c): c is number => typeof c === 'number');
	const [first] = pages;
	return {
		fileName: first.fileName,
		text: read.length ? read.map((p) => p.text).filter((t) => t).join('\n\n') : null,
		pagesRead: read.length,
		totalPages: first.totalPages,
		wordCount: read.reduce((sum, p) => sum + Number(p.wordCount ?? 0), 0),
		confidence: sure.length ? Math.round((10 * sure.reduce((a, b) => a + b, 0)) / sure.length) / 10 : null,
		pagesCharged: pages.filter((p) => p.charged).length,
		...(read.some((p) => p.tables) ? { tables: read.flatMap((p) => (p.tables as IDataObject[]) ?? []) } : {}),
		error: pages.map((p) => p.error).find((e) => e) ?? null,
		fileUrl: first.fileUrl,
	};
}

async function collect(this: IExecuteFunctions, job: Job, run: Awaited<ReturnType<typeof runTool>>, choices: Choices): Promise<INodeExecutionData[]> {
	const { operation } = choices;
	const rows = await getRows.call(this, run);
	const links = [...job.links.keys()];
	const out: INodeExecutionData[] = [];
	for (const row of rows) {
		const original = job.names.get(String(row.fileUrl ?? row.sourceUrl));
		if (!original || !row.fileName) continue;
		const ending = /\.\w+$/.exec(String(row.fileName))?.[0] ?? '';
		row.fileName = operation === 'convertVideo' ? original.replace(/\.\w+$/, '') + ending : original;
	}
	const ours = (url: unknown) => [...job.stores].some((s) => String(url).includes(`/key-value-stores/${s}/`));
	const add = (json: IDataObject, source: unknown, binary?: IBinaryKeyData) => {
		const from = job.links.get(String(source)) ?? job.items;
		for (const key of ['fileUrl', 'sourceUrl']) if (ours(json[key])) json[key] = null; // that copy is about to be deleted
		out.push({ json, pairedItem: from.map((item) => ({ item })), ...(binary ? { binary } : {}) });
	};

	if (operation === 'downloadFiles' && choices.downloadOutput === 'zip') {
		const zips = [...new Set(rows.map((r) => r.downloadUrl).filter((u): u is string => !!u))];
		const missed = rows.filter((r) => !r.downloadUrl);
		for (const [n, url] of (zips.length ? zips : [null]).entries()) {
			const inside = rows.filter((r) => url && r.downloadUrl === url);
			const name = zips.length > 1 ? `files-${n + 1}.zip` : 'files.zip';
			const json: IDataObject = {
				fileName: url ? name : null,
				filesSaved: inside.length,
				filesNotSaved: n ? 0 : missed.length,
				downloadUrl: url,
				files: [...inside, ...(n ? [] : missed)],
			};
			add(json, null, url && choices.outputFiles ? { data: await fetchFile.call(this, url, name, 'application/zip') } : undefined);
		}
		return out;
	}

	if (operation === 'downloadFiles' || operation === 'convertVideo') {
		for (const row of rows) {
			const url = row.downloadUrl as string | null;
			const binary = url && choices.outputFiles
				? { data: await fetchFile.call(this, url, String(row.fileName), (row.fileType as string) || undefined) }
				: undefined;
			add(row, row.sourceUrl, binary);
		}
		return out;
	}

	const made = new Map<string, IBinaryKeyData>();
	if (choices.wantsFiles) {
		for (const url of await getMadeFiles.call(this, run)) {
			const file = madeFrom(url);
			if (!file) continue;
			const link = links[file.file];
			const source = rows.find((r) => r.fileUrl === link)?.fileName;
			const ending = /\.\w+$/.exec(file.name)?.[0] ?? '';
			const name = source ? String(source).replace(/\.\w+$/, '') + ending : file.name;
			made.set(link, { ...made.get(link), [file.field]: await fetchFile.call(this, url, name) });
		}
	}
	if (operation === 'transcribe') {
		for (const row of rows) {
			const link = row.fileUrl;
			if (choices.simplify) {
				delete row.segments;
				delete row.words;
			}
			add(row, link, made.get(String(link)));
		}
		return out;
	}
	for (const link of new Set(rows.map((r) => String(r.fileUrl)))) {
		const pages = rows.filter((r) => String(r.fileUrl) === link);
		const list = choices.textOutput === 'page' ? pages : [joinPages(pages)];
		list.forEach((json, n) => add(json, link, n ? undefined : made.get(link)));
	}
	return out;
}

export class Filebright implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Filebright',
		name: 'filebright',
		icon: { light: 'file:filebright.svg', dark: 'file:filebright.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle:
			'={{ ({ transcribe: "transcribe: audio", readText: "read: text", downloadFiles: "download: files", convertVideo: "convert: video" })[$parameter["operation"]] }}',
		description: 'Transcribe audio, read text from images and PDFs, download files in bulk, and convert or compress video',
		defaults: { name: 'Filebright' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'filebrightApi', required: true }],
		properties,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const operation = this.getNodeParameter('operation', 0) as string;
		const jobs = new Map<string, Job>();
		const results: INodeExecutionData[] = [];
		let store: string | undefined;
		const uploaded = new Set<string>();

		const failed = (error: Error, from: number[]) => {
			for (const item of from) results.push({ json: { error: error.message }, pairedItem: { item } });
		};

		try {
			for (let i = 0; i < items.length; i++) {
				try {
					const { settings, maxCost } = readSettings.call(this, operation, i);
					const source = this.getNodeParameter('source', i) as string;
					let links: string[] = [];
					let original: string | undefined;
					if (source === 'binary') {
						const property = this.getNodeParameter('binaryProperty', i) as string;
						original = this.helpers.assertBinaryData(i, property).fileName;
						store ??= await createStore.call(this);
						const url = await upload.call(this, store, i, property, uploaded);
						if (operation === 'downloadFiles') settings.listFile = url;
						else links = [url];
					} else if (source === 'list') {
						[settings.listFile] = readLinks.call(this, 'listLink', 'Spreadsheet Link', i);
					} else if (source === 'pages') {
						settings.pageUrls = readLinks.call(this, 'pageLinks', 'Web Page Addresses', i);
						settings.pageFileTypes = this.getNodeParameter('pageFileTypes', i) as string[];
					} else {
						links = readLinks.call(this, 'links', 'File Links', i);
					}
					const key = JSON.stringify([settings, maxCost]);
					const job: Job = jobs.get(key) ?? { settings, maxCost, links: new Map(), items: [], stores: new Set(), names: new Map() };
					jobs.set(key, job);
					job.items.push(i);
					if (source === 'binary') job.stores.add(store!);
					if (original && links.length) job.names.set(links[0], original);
					for (const link of new Set(links)) job.links.set(link, [...(job.links.get(link) ?? []), i]);
				} catch (error) {
					if (!this.continueOnFail()) throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
					failed(error, [i]);
				}
			}

			for (const job of jobs.values()) {
				try {
					const input: IDataObject = { ...job.settings, fileUrls: [...job.links.keys()] };
					if (job.stores.size) input.uploadStorages = [...job.stores];
					const run = await runTool.call(this, TOOLS[operation], input, job.maxCost);
					const [first] = job.items;
					const extra = operation === 'transcribe' ? 'audioFiles' : 'textFiles';
					results.push(
						...(await collect.call(this, job, run, {
							operation,
							textOutput: this.getNodeParameter('textOutput', first, 'file') as string,
							downloadOutput: this.getNodeParameter('downloadOutput', first, 'files') as string,
							outputFiles: this.getNodeParameter('outputFiles', first, true) as boolean,
							simplify: this.getNodeParameter('simplify', first, true) as boolean,
							wantsFiles: (this.getNodeParameter(extra, first, []) as string[]).length > 0,
						})),
					);
				} catch (error) {
					if (!this.continueOnFail()) throw new NodeOperationError(this.getNode(), error, { itemIndex: job.items[0] });
					failed(error, job.items);
				}
			}
		} finally {
			if (store) await deleteStore.call(this, store);
		}
		return [results];
	}
}

// Installs this package in a real n8n and runs every operation against Apify. Needs APIFY_TOKEN. Costs a few cents.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'n8n-'));
const nodes = join(home, '.n8n', 'nodes');
mkdirSync(nodes, { recursive: true });
const tarball = join(process.cwd(), readdirSync('.').find((f) => f.endsWith('.tgz')));
writeFileSync(join(nodes, 'package.json'), '{"name":"installed-nodes","private":true}');
execFileSync('npm', ['install', tarball, '--legacy-peer-deps', '--no-audit', '--no-fund', '--ignore-scripts', '--omit=peer'], { cwd: nodes, stdio: 'inherit' });

const env = { ...process.env, N8N_USER_FOLDER: home, N8N_ENCRYPTION_KEY: 'live-test', N8N_DIAGNOSTICS_ENABLED: 'false', N8N_DEFAULT_BINARY_DATA_MODE: 'filesystem' };
const n8n = (...args) => execFileSync('n8n', args, { env, encoding: 'utf8', maxBuffer: 1e9 });
const save = (name, data) => (writeFileSync(join(home, name), JSON.stringify(data)), join(home, name));

const clip = process.env.CLIP ?? 'https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/moon_mapping_1080p30.mp4';
const pdf = process.env.PDF ?? 'https://www.irs.gov/pub/irs-pdf/fw9.pdf';
const speech = process.env.SPEECH ?? 'https://commons.wikimedia.org/wiki/Special:FilePath/A_Warm_Welcome_for_the_Space_Stations_New_Crew_on_This_Week_%40NASA_April_10%2C_2020.webm';
const cost = { maxCost: 0.1 };
// Each later step takes the file made by an earlier one, so uploads from n8n are tested too.
const steps = [
	['Cut', { operation: 'convertVideo', links: speech, convertTo: 'mp3', options: { ...cost, endTime: '0:40' } }, 'data'],
	['Transcribe', { operation: 'transcribe', source: 'binary', audioFiles: ['makeWordFile', 'makeSubtitles'], options: cost }, 'srt'],
	['Download', { operation: 'downloadFiles', links: pdf, options: cost }, 'data'],
	['Read', { operation: 'readText', source: 'binary', textFiles: ['makeWordFile'], options: { ...cost, pages: '1' } }, 'word'],
	['Convert', { operation: 'convertVideo', links: clip, convertTo: 'mp4', options: { ...cost, endTime: '0:05', shape: 'vertical', fast: true } }, 'data'],
];
const list = [{ id: 'start', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} }];
const connections = {};
for (const [name, parameters] of steps) {
	connections[list.at(-1).name] = { main: [[{ node: name, type: 'main', index: 0 }]] };
	list.push({ id: name, name, type: 'n8n-nodes-filebright.filebright', typeVersion: 1, position: [200 * list.length, 0], parameters, credentials: { filebrightApi: { id: 'live', name: 'live' } } });
}
n8n('import:credentials', `--input=${save('c.json', [{ id: 'live', name: 'live', type: 'filebrightApi', data: { apiToken: process.env.APIFY_TOKEN } }])}`);
n8n('import:workflow', `--input=${save('w.json', [{ id: 'live', name: 'live', active: false, settings: {}, nodes: list, connections }])}`);
let text;
try {
	text = n8n('execute', '--id=live', '--rawOutput');
} catch (error) {
	text = error.stdout;
}
const begins = text.search(/^\{/m);
if (begins < 0) throw new Error(`n8n gave no result: ${text.slice(-2000)}`);
const { resultData } = JSON.parse(text.slice(begins).split('\nError executing')[0]).data;
let good = !resultData.error;
if (resultData.error) console.log('STOPPED:', resultData.error.message, resultData.error.description ?? '');
for (const [name, , wanted] of steps) {
	const item = resultData.runData[name]?.[0]?.data?.main?.[0]?.[0];
	const ok = !!item && !item.json.error && !!item.binary?.[wanted];
	good &&= ok;
	const files = Object.entries(item?.binary ?? {}).map(([k, f]) => `${k}: ${f.fileName} ${f.fileSize}`);
	console.log(ok ? 'PASS' : 'FAIL', name, '|', (item?.json.text ?? item?.json.fileName ?? item?.json.error ?? '').toString().slice(0, 120), '|', files.join(', '));
}
process.exit(good ? 0 : 1);

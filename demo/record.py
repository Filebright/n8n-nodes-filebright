"""Records the demo video: installs the published package in a real n8n, then uses every operation and the AI tool.

Needs n8n running on localhost:5678 with an empty database, Chrome, ffmpeg, a virtual screen in DISPLAY, and APIFY_TOKEN.
"""
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = 'http://localhost:5678'
TOKEN = os.environ['APIFY_TOKEN']
MODEL = os.environ.get('MODEL', 'qwen2.5:3b')
OUT = os.environ.get('OUT', 'demo.mp4')
NASA = 'https://commons.wikimedia.org/wiki/Special:FilePath/A_Warm_Welcome_for_the_Space_Stations_New_Crew_on_This_Week_%40NASA_April_10%2C_2020.webm'
SPEECH = 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav'
SCAN = 'https://raw.githubusercontent.com/tesseract-ocr/test/main/testing/phototest.tif'
PICTURES = '\n'.join([
	'https://commons.wikimedia.org/wiki/Special:FilePath/The_Blue_Marble_(remastered).jpg?width=1280',
	'https://commons.wikimedia.org/wiki/Special:FilePath/Aldrin_Apollo_11_original.jpg?width=1280',
])
# The pointer and the captions are drawn on the page, because the real pointer of a virtual screen does not move.
OVERLAY = '''(() => {
	if (window !== top) return;
	const ready = () => {
		if (document.getElementById('demo-pointer')) return;
		const p = document.createElement('div'); p.id = 'demo-pointer';
		p.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M5 2l14 11-6.5 1L16 21l-3 1.3-3.4-7L5 19z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>';
		p.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(800px,450px)';
		const c = document.createElement('div'); c.id = 'demo-caption';
		c.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483646;pointer-events:none;background:#2243FF;color:#fff;font:600 21px/1.35 system-ui,sans-serif;padding:11px 22px;border-radius:12px;box-shadow:0 6px 24px #0004;white-space:nowrap';
		c.hidden = true;
		document.documentElement.append(p, c);
		const old = sessionStorage.getItem('demo-caption'); if (old) { c.textContent = old; c.hidden = false; }
		addEventListener('mousemove', (e) => { p.style.transform = `translate(${e.clientX - 5}px,${e.clientY - 2}px)`; }, true);
		addEventListener('mousedown', () => { p.style.filter = 'drop-shadow(0 0 7px #2243FF)'; }, true);
		addEventListener('mouseup', () => { setTimeout(() => { p.style.filter = ''; }, 250); }, true);
	};
	document.documentElement ? ready() : addEventListener('DOMContentLoaded', ready);
	addEventListener('DOMContentLoaded', ready);
})()'''

play = sync_playwright().start()
play.selectors.set_test_id_attribute('data-test-id')
profile = Path(tempfile.mkdtemp())
(profile / 'Default').mkdir()
# Chrome must never offer to save, or show, the token
(profile / 'Default' / 'Preferences').write_text(json.dumps({'credentials_enable_service': False, 'profile': {'password_manager_enabled': False}}))
context = play.chromium.launch_persistent_context(
	str(profile), channel='chrome', headless=False, no_viewport=True,
	args=['--window-position=0,0', '--window-size=1600,900', '--no-first-run', '--test-type', *os.environ.get('CHROME_ARGS', '').split()],
	ignore_default_args=['--enable-automation'],
)
context.add_init_script(OVERLAY)
page = context.pages[0]
page.set_default_timeout(20_000)
where = [800, 450]
began = None


def say(text: str, pause: float = 1.6) -> None:
	print(f'{time.time() - began:6.1f}s  {text}', flush=True)
	page.evaluate('''(t) => { sessionStorage.setItem('demo-caption', t); const c = document.getElementById('demo-caption'); if (c) { c.textContent = t; c.hidden = false; } }''', text)
	time.sleep(pause)


def click(target, pause: float = .8) -> None:
	target = target.first
	target.scroll_into_view_if_needed()
	box = target.bounding_box()
	x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
	for n in range(1, 19):  # slows down near the end, like a hand
		part = 1 - (1 - n / 18) ** 3
		page.mouse.move(where[0] + (x - where[0]) * part, where[1] + (y - where[1]) * part)
		time.sleep(.022)
	where[:] = x, y
	time.sleep(.15)
	target.click()
	time.sleep(pause)


def find(name: str):
	return page.get_by_test_id(name)


def fill(target, text: str) -> None:
	click(target, .2)
	target.first.fill(text)
	time.sleep(.9)


def finished(seconds: int = 150) -> None:
	"""Waits for the step to end, and stops the recording if it failed."""
	panel = find('output-panel')
	end = time.time() + seconds
	busy = panel.get_by_text('Executing node', exact=False)
	try:
		busy.first.wait_for(timeout=4000)
	except Exception:  # it was over before we could look
		print('        (no wait seen)')
	while busy.count():
		if time.time() > end:
			raise SystemExit('the step took too long')
		time.sleep(.3)
	time.sleep(.5)
	if panel.get_by_text('Error details').count():
		raise SystemExit('the step failed')


def run_step(text: str, done: str) -> None:
	say(text, .3)
	click(find('node-execute-button'), 0)
	where[:] = 1330, 620  # out of the way of the result
	page.mouse.move(*where, steps=12)
	finished()
	say(done, 1)


def choose(field: str, option: str) -> None:
	click(find(f'parameter-input-{field}'))
	click(page.get_by_test_id('parameter-input-item').filter(has_text=option).locator('visible=true'))


def rest(method: str, path: str, data=None):
	answer = getattr(context.request, method)(URL + path, **({'data': data} if data else {}))
	assert answer.ok, (path, answer.status, answer.text()[:300])
	return answer.json()['data']


# Before the recording: an account, and the free local AI model for the last part
rest('post', '/rest/owner/setup', {'email': 'demo@example.com', 'firstName': 'Filebright', 'lastName': 'Demo', 'password': 'Only-for-this-demo-1'})
page.goto(URL + '/home/workflows')
time.sleep(5)


def create(path: str, data: dict) -> dict:
	return page.evaluate('''async ([path, data]) => { const r = await fetch(path, {method: 'POST', headers: {'content-type': 'application/json', 'browser-id': localStorage.getItem('n8n-browserId') || ''}, body: JSON.stringify(data)}); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j).slice(0, 300)); return j.data; }''', [path, data])


local_model = create('/rest/credentials', {'name': 'Local Ollama', 'type': 'ollamaApi', 'data': {'baseUrl': os.environ.get('OLLAMA', 'http://127.0.0.1:11434')}})['id']
page.goto(URL + '/settings/community-nodes')
time.sleep(4)

video = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '25', '-video_size', '1600x900',
	'-i', os.environ['DISPLAY'], '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT], stdin=subprocess.PIPE)
began = time.time()
problem = None
try:
	time.sleep(1)
	say('Filebright for n8n: audio to text, text from images, bulk downloads and video conversion', 3)
	say('1. Install n8n-nodes-filebright from npm')
	click(page.get_by_role('button', name='Install a community node'))
	box = page.locator('input[name=packageNameInput]')
	click(box, .2)
	page.keyboard.type('n8n-nodes-filebright', delay=45)
	click(find('user-agreement-checkbox'))
	click(find('install-community-package-button'))
	find('communityPackageInstall-modal').wait_for(state='hidden', timeout=120_000)
	find('community-package-card').first.wait_for()
	say('Installed from npm: version ' + os.environ.get('VERSION', '0.1.1'), 3)

	page.goto(URL + '/workflow/new')
	find('canvas-plus-button').first.wait_for()
	time.sleep(1)
	say('2. Create a workflow and add the Filebright node')
	click(find('canvas-plus-button'))
	page.keyboard.type('filebright', delay=70)
	time.sleep(1)
	click(find('node-creator-item-name').filter(has_text='Filebright'), 2.5)
	click(page.get_by_text('Transcribe audio or video', exact=True), 2)

	say('3. Set up the credential. First with a wrong token, to show the test')
	click(page.get_by_text('Connect to Filebright (Apify)'), 1.5)
	key = find('editCredential-modal').locator('input[type=password]')
	fill(key, 'not-a-real-token')
	click(find('credential-save-button'), 2)
	shown = find('editCredential-modal')
	if not shown.count():
		click(find('credential-edit-button'), 2)
	shown.get_by_text("Couldn", exact=False).first.wait_for()
	say('The wrong token is refused', 2.5)
	say('Now with a working token', .5)
	key = find('editCredential-modal').locator('input[type=password]')
	fill(key, TOKEN)
	click(find('credential-save-button'), 2)
	if not find('editCredential-modal').count():
		click(find('credential-edit-button'), 2)
	find('editCredential-modal').get_by_text('Connection tested successfully').wait_for()
	say('Connection tested successfully', 3)
	if find('editCredential-modal').count():
		click(page.get_by_test_id('dialog-close-button').locator('visible=true'), 1)

	say('4. Transcribe Audio: turn a recorded speech into text')
	fill(find('parameter-input-links').locator('textarea'), SPEECH)
	run_step('Running on Apify...', 'The text, plus a transcript with speakers and times')
	time.sleep(4)

	choose('operation', 'Read Text')
	say('5. Read Text: get the words out of a scanned page')
	fill(find('parameter-input-links').locator('textarea'), SCAN)
	run_step('Running on Apify...', 'The text on the scan, ready for the next node')
	time.sleep(4)

	choose('operation', 'Download Files')
	say('6. Download Files: save files from a list of links')
	fill(find('parameter-input-links').locator('textarea'), PICTURES)
	run_step('Running on Apify...', 'Each file comes out as its own item')
	time.sleep(1)
	click(find('output-panel').get_by_role('button', name='View'), 4)
	click(find('output-panel').get_by_text('Back to list'), 1)

	choose('operation', 'Convert Video')
	say('7. Convert Video: save the sound of a video as MP3')
	fill(find('parameter-input-links').locator('textarea'), NASA)
	choose('convertTo', 'MP3 Sound')
	run_step('Running on Apify...', 'The MP3 is in the output, ready to send or save')
	time.sleep(3)
	click(find('ndv-close-button'), 1)

	flow = {
		'name': 'AI agent', 'settings': {},
		'nodes': [
			{'name': 'When chat message received', 'type': '@n8n/n8n-nodes-langchain.chatTrigger', 'typeVersion': 1.1, 'position': [0, 0], 'id': 'c', 'parameters': {'options': {}}, 'webhookId': 'demo'},
			{'name': 'AI Agent', 'type': '@n8n/n8n-nodes-langchain.agent', 'typeVersion': 2, 'position': [240, 0], 'id': 'a',
				'parameters': {'options': {'systemMessage': 'You are a helpful assistant. When you are given a link to an image, use your tool to read it, then answer from what it says. Keep answers short.'}}},
			{'name': 'Ollama Chat Model', 'type': '@n8n/n8n-nodes-langchain.lmChatOllama', 'typeVersion': 1, 'position': [120, 240], 'id': 'm',
				'parameters': {'model': MODEL, 'options': {'temperature': 0}}, 'credentials': {'ollamaApi': {'id': local_model, 'name': 'Local Ollama'}}},
		],
		'connections': {
			'When chat message received': {'main': [[{'node': 'AI Agent', 'type': 'main', 'index': 0}]]},
			'Ollama Chat Model': {'ai_languageModel': [[{'node': 'AI Agent', 'type': 'ai_languageModel', 'index': 0}]]},
		},
	}
	agent = create('/rest/workflows', flow)
	page.goto(f'{URL}/workflow/{agent["id"]}')
	page.locator('[data-test-id=canvas-node]', has_text='AI Agent').first.wait_for()
	time.sleep(1)
	say('8. Use it as a tool: here is an AI agent with a chat and a model', 2)
	click(page.locator('[data-test-id=canvas-node-input-handle]', has_text='Tool').get_by_test_id('canvas-handle-plus'), 1.5)
	page.keyboard.type('filebright', delay=70)
	time.sleep(1)
	click(find('node-creator-item-name').filter(has_text='Filebright'), 2.5)
	choose('operation', 'Read Text')
	say('The AI fills in the link to the file itself', .5)
	page.mouse.move(*[v + 4 for v in where])
	find('parameter-input-links').first.hover()
	click(find('from-ai-override-button'), 3)
	click(find('ndv-close-button'), 1)
	say('Ask the agent about a scanned image', .5)
	click(page.get_by_role('button', name='Open chat'), 1.5)
	fill(page.get_by_placeholder('message', exact=False), f'What does this scan say? {SCAN}')
	page.keyboard.press('Enter')
	say('The agent calls Filebright, then answers from the text', 1)
	answer = page.locator('.chat-message-from-bot')
	answer.first.wait_for(timeout=150_000)
	end = time.time() + 60
	while time.time() < end and len(answer.last.inner_text()) < 40:
		time.sleep(.5)
	time.sleep(4)
	say('That is Filebright for n8n. Thank you for reviewing it', 4)
except BaseException as error:
	problem = error
	page.screenshot(path='problem.png')
video.send_signal(signal.SIGINT)
video.wait()
context.close()
if problem:
	print('FAILED:', repr(problem)[:600])
	sys.exit(1)

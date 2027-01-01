# n8n-nodes-filebright

An n8n node for everyday file jobs. Give it a file from any other node, or a link, and it gives you back text or a new file that the next node can use.

- **Transcribe Audio**: turn speech in audio or video into text, with speakers, Word files and subtitles
- **Read Text**: get the text from images, scans and PDFs, with Word, Excel and searchable PDF files
- **Download Files**: save many files from links, a spreadsheet or web pages, one by one or in a ZIP
- **Convert Video**: convert, compress, cut or crop video, or save only the sound

You don't need FFmpeg, an OCR program or any other software on your n8n server.

## Install

In n8n, open **Settings > Community Nodes > Install** and enter `n8n-nodes-filebright`. See the [n8n guide to community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

## Connect your account

The work is done by the [Filebright tools on Apify](https://apify.com/filebright), using your own Apify account.

1. Create a free account at [apify.com](https://apify.com).
2. Open [**Settings > API & Integrations**](https://console.apify.com/settings/integrations) in Apify Console, press **Create a new token**, and copy it.
3. In n8n, create a **Filebright (Apify) API** credential and paste the token.

## What it costs

The node is free. Apify charges your account for what you use, and its free plan comes with some credit each month. Current prices are on each tool's page:

| Operation | Charged by | Tool |
| --- | --- | --- |
| Transcribe Audio | Minute with speech in it | [Audio to Text](https://apify.com/filebright/audio-to-text) |
| Read Text | Page read | [Image and PDF to Text](https://apify.com/filebright/image-to-text-ocr) |
| Download Files | File saved, and size above 10 MB | [Bulk File Downloader](https://apify.com/filebright/bulk-file-downloader) |
| Convert Video | Minute of video or sound | [Video Converter](https://apify.com/filebright/video-converter) |

Files that fail are free. To set a limit, add the **Maximum Cost (USD)** option. If you stop the workflow, the work on Apify stops too.

## Use it

**File From Previous Node** takes the file from nodes such as Google Drive, Gmail, Telegram, Webhook or Read Files From Disk. **Links** takes one link per line, or an expression.

Some things to build:

- **Meeting notes**: Google Drive Trigger → Google Drive (download) → Filebright (Transcribe Audio) → an AI node that writes a summary → Slack
- **Receipts to a spreadsheet**: Gmail Trigger → Filebright (Read Text) → an AI node that picks out the shop, date and total → Google Sheets
- **Product pictures**: Google Sheets → Filebright (Download Files) → Google Drive (upload)
- **Videos for social media**: Google Drive → Filebright (Convert Video, shape Vertical 9:16) → upload

There is a ready-made workflow to import in [`examples/transcribe-and-convert.json`](https://github.com/Filebright/n8n-nodes-filebright/blob/main/examples/transcribe-and-convert.json).

AI agents can use the node as a tool. Give them links rather than files.

## Good to know

- Each item that comes out is linked to the item it came from. Items with the same settings are sent together, which is quicker.
- A file that can't be read does not stop the workflow. It comes out with the reason in `error`, and you are not charged for it.
- Files you send from n8n go to a private storage in your own Apify account, and that copy is deleted when the job ends. Results stay in your Apify account until Apify removes them.
- For very big files, turn off **Put Files in Output** to get download links instead.

## Compatibility

Tested with n8n 2.50.

## Help

Found a fault or missing something? [Open an issue](https://github.com/Filebright/n8n-nodes-filebright/issues).

## Licence

[MIT](LICENSE.md)

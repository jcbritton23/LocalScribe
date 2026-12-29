# LocalScribe

I’m John Britton, a clinical psychology doctoral student. I built LocalScribe so clinicians can dictate or type rough notes and turn them into a draft they can review and edit. The AI that writes the draft runs on the clinician’s computer. LocalScribe is free, and the code is open source.

## Get LocalScribe

- **Mac** · [Open the latest release](https://github.com/jcbritton23/LocalScribe/releases/latest) and download the file ending in `.dmg` under Assets.
- **Windows** · [Install from the Microsoft Store](https://apps.microsoft.com/detail/9N4MJ1CPJ3X6). The Store version is older than the code here.
- **Getting started** · [See examples](https://localscribe.co/) or visit the [support hub](https://localscribe.co/support-hub/).

## What changed after clinicians tried it

I beta-tested LocalScribe with nine clinicians and clinical trainees. A long report could take time to draft, and someone revising a report might only need to change one section. I added a queue for multiple drafts and a way to refine an existing report without starting over. LocalScribe has since reached more than 400 downloads across Windows and macOS.

## Choosing a model for clinical writing

I tested several models and fine-tuned two versions on fictional clinical data. Some capabilities improved, but the models also invented details much more often. For the app I shipped, I chose stronger base models, made the instructions adjustable and built in a way to use the clinician’s own documents to guide the draft.

## How it works

I used React for the interface and Tauri to package the app for Windows and macOS. The app can transcribe audio and read text from scanned documents locally. A separate download adds the language model that drafts notes and reports.

One challenge was running that model on the computer a clinician already owns. The app checks available memory before loading the model or starting a large draft. It warns the user when memory is low and stops the operation if too little is available.

[Earlier Mac releases](https://github.com/LocalScribe/localscribe-releases/releases) · [About me and contact](https://localscribe.co/contact/#about-builder)

## Before you use it

**Not intended for use as a medical device. A clinician must review every draft.** LocalScribe produces drafts that can be wrong, incomplete, or invented by the model. It does not diagnose, treat, or make clinical decisions, and it is not a substitute for professional judgment. You are responsible for everything you sign.

Licensed under the [Apache License 2.0](LICENSE). Third-party software and models are listed in [LICENSES.md](LICENSES.md) and [NOTICE](NOTICE).

## What it does today

- Drafts notes and reports from the text you enter, dictation transcripts, and attached documents, using built-in templates (for example SOAP, DAP, BIRP, intake report, psychological and neuropsychological evaluation, treatment plan, referral letter) that you can edit and save.
- Live dictation and transcription of audio files with Whisper models run through whisper.cpp. You can use the recommended models or choose your own whisper.cpp (`ggml-*.bin`) file in Settings > Dictation.
- Attachments: PDF, DOCX, spreadsheets, HTML, and images (PNG, JPEG, single-page TIFF). Text in images is read on your computer with Tesseract, which struggles with blurry photos and small print, and can contain mistakes, so check it against the original. An optional download lets the drafting model read the picture instead. It is far better on tilted or blurry photos, but slower, and it can invent believable values from a picture nobody could read, so LocalScribe turns those away and nothing is saved until the user has checked the text.
- A choice of local language model: the default download, or another GGUF file you already have. Other models are not tested with LocalScribe's templates.
- De-identification templates, writing-style cards, a terminology library, a phrasebook for dictation vocabulary, and a psychological-test reference library.
- Export to PDF and copy to the clipboard.
- App lock (including biometric unlock where the OS supports it), an encrypted local compliance log, and a setting that blocks outbound network requests from the app's interface (on by default).
- Multiple light and dark themes.

## Privacy: what the code shows

- Drafting uses a local `llama-server` process (llama.cpp) bound to `127.0.0.1`. Speech recognition and document processing run in a local Python sidecar on `127.0.0.1`. The app's front end does not call a hosted language-model API.
- The app's network egress guard (`app/src/services/egressGuardService.ts`, `internetAccessGuard.ts`) blocks non-local requests when offline-only mode is on, and also while a note has content, dictation is running, or a draft is generating. Offline-only is the default in `networkService.ts`.
- Network use that exists in the code: downloading models from Hugging Face when you ask for them (`packages/attachments/server/routes/models.py`; the language model is checked against a SHA-256 value) and an update check against `https://localscribe.co/version.json` (`app/src/services/updateService.ts`). There is no license key, trial, or activation step.
- No download happens on its own. Attachments too long to fit are shortened to their beginning, and the app says so. The sidecar still contains an experimental search feature for long attachments; drafting does not use it, and its small model is never downloaded by the app.
- This is a description of the source, not a compliance certification. Whether using LocalScribe is appropriate under HIPAA or any other rule in your setting is your decision. The comments in the code that mention HIPAA are design intent, not a guarantee.

## Architecture

- `app/src`: React and TypeScript front end (MobX stores, Vite).
- `app/src-tauri`: Tauri 2 shell in Rust. It manages the window, secure storage, the compliance log, model scanning, and starts and supervises the native `llama-server` and the Python sidecar.
- `packages/attachments/server`: the FastAPI sidecar for document extraction, OCR, speech-to-text, and an experimental retrieval feature that drafting does not use.
- `packages/ui`: shared design tokens and components.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/STT_ARCHITECTURE.md](docs/STT_ARCHITECTURE.md).

## Change it or build on it

You don't have to be a programmer to start.

**Without code.** In the app you can make your own templates, write your own style instructions, and use a different model. See [Using LocalScribe Templates for More Than Notes](https://localscribe.co/posts/creative-ways-to-use-custom-templates-in-localscribe/). For example, the SOAP Note template describes anything you didn't mention in Objective as within normal limits, which many clinicians prefer. If you'd rather it say "not documented," change that line in the template.

**In the code.** Most changes start in one of these places:

| To change | Look in |
| --- | --- |
| Note and report templates | [`app/src/templates/seeds.ts`](app/src/templates/seeds.ts) |
| What the model is told | [`app/src/prompting`](app/src/prompting) |
| How documents and speech are read | [`packages/attachments/server`](packages/attachments/server) |
| Screens and buttons | [`app/src/components`](app/src/components) |

To see the screens in your browser, install Node.js and pnpm 9. Download this project with the green **Code** button above, open a terminal in its folder, and run:

```sh
pnpm install --frozen-lockfile
pnpm --dir app dev
```

Drafting and dictation need the runtime files listed under [Build from source](#build-from-source).

**With an AI coding assistant.** Give it the project folder and one clear job. For example:

> Read README.md and docs/ARCHITECTURE.md first. Then add a progress note template for speech-language pathology in app/src/templates/seeds.ts, following the pattern of the SOAP Note template. Use only invented clients in examples. Run the tests when you finish and tell me what changed in plain language.

Don't give a cloud coding assistant real client information. If you're new to this, start with [A Clinician's Primer on AI-Assisted Coding](https://localscribe.co/posts/a-clinicians-primer-on-ai-assisted-coding/).

**Sharing your version.** Give it its own name, and check [where its information goes](https://localscribe.co/posts/before-you-build-a-small-clinical-tool-map-the-data-path/) before anyone uses it with clients. To add a change to LocalScribe itself, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Build from source

Prerequisites on both platforms: Node.js (18 or newer; 24 was used to check this repository), pnpm 9, a stable Rust toolchain, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS (Xcode command line tools on macOS; Microsoft C++ Build Tools and WebView2 on Windows). Python 3 is needed for the sidecar (the maintainer's development environment uses 3.12).

```sh
pnpm install --frozen-lockfile
pnpm --dir app typecheck
pnpm --dir app exec vitest run --globals src/tests
pnpm --dir app build            # front end only, output in app/dist
```

The commands above need no runtimes or models. Running the full desktop app needs the runtime files below.

### Runtimes and models that are not in this repository

A fresh clone does not contain these. Put them where the app and scripts look for them (paths are relative to `app/`):

| Component | Where it goes | Where it comes from |
| --- | --- | --- |
| `llama-server` | `llama/mac-universal/` (or `mac-arm64-metal`, `mac-x64-metal`); `llama/win-x64-vulkan/` on Windows. Or set `LOCALSCRIBE_LLAMA_SERVER_PATH`. | Build or download from [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT). On macOS, `pnpm --dir app stage:llama:mac <binary>` copies it into place. |
| whisper.cpp CLI | `bin/whispercpp/<platform>/` | Build from [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT); `scripts/install_whisper_cli_binaries.ps1` copies binaries into place. |
| FFmpeg | `bin/ffmpeg/<platform>/` | Build from [ffmpeg.org](https://ffmpeg.org/) source. `scripts/build_ffmpeg_macos_lgpl.sh` builds an LGPL-only macOS binary (no `--enable-gpl`). A system `ffmpeg` is the alternative. |
| qpdf | `qpdf/<platform>/` or `LOCALSCRIBE_QPDF_PATH` | [qpdf](https://github.com/qpdf/qpdf) (Apache-2.0). |
| Tesseract OCR | `bin/tesseract/mac-universal/` | [tesseract-ocr](https://github.com/tesseract-ocr/tesseract) (Apache-2.0). `scripts/build_tesseract_macos.sh` builds the macOS program with its English language file. On Windows the app also looks in `bin/tesseract/win-x64/`. Otherwise an installed Tesseract is used. |
| Python runtime and sidecar | `runtime/python/*`, `runtime/sidecars/*` | `pnpm --dir app stage:python:mac` or `stage:python:win`, then `build:sidecars:mac` or `build:sidecars:win`. For development you can instead create a venv in `packages/attachments/server/.venv` from `requirements.txt` (and `requirements-rag.txt` for retrieval). |
| Language model | `models/` (or `LOCALSCRIBE_MODELS_DIR`) | The app's model manager downloads a Qwen3.5-4B quantized GGUF from Hugging Face. The model has its own license; check it before use. |
| Speech models | `models/` (the model manager looks in `whispercpp/` below it) | The model manager downloads `distil-whisper/distil-small.en` and `distil-medium.en` GGML files from Hugging Face. |

These paths are also listed in `app/src-tauri/tauri.conf.macos.json` and `tauri.conf.windows.json`; a bundled build fails if the files named there are missing.

### Run the desktop app

- macOS: `scripts/start_macos.sh` (starts the sidecar and Vite, then `pnpm tauri:dev`).
- Windows: `scripts/start_windows.ps1`, or `pnpm --dir app tauri:dev:win`.
- Front end only in a browser: `pnpm --dir app dev` (no native runtimes, so drafting and dictation will not work).

Release builds: `pnpm --dir app tauri:build:mac` or `tauri:build:win`. Code signing and notarization use your own Apple or Microsoft identities; none are included. The MSIX scripts contain `REPLACE-WITH-...` placeholders.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Do not put patient data in issues, pull requests, or test fixtures.

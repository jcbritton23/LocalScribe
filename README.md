# LocalScribe

I’m John Britton, a clinical psychology doctoral student. I built LocalScribe so clinicians can dictate or type rough notes and turn them into a draft they can review and edit. The AI that writes the draft runs on the clinician’s computer.

## Get LocalScribe

- **Windows** · [Install from the Microsoft Store](https://apps.microsoft.com/detail/9N4MJ1CPJ3X6)
- **Mac** · [Open the latest release](https://github.com/LocalScribe/localscribe-releases/releases/latest) and download the file ending in `.dmg` under Assets.
- **Getting started** · [See examples and pricing](https://localscribe.co/) or visit the [support hub](https://localscribe.co/support-hub/).

## What changed after clinicians tried it

I beta-tested LocalScribe with nine clinicians and clinical trainees. A long report could take time to draft, and someone revising a report might only need to change one section. I added a queue for multiple drafts and a way to refine an existing report without starting over. LocalScribe has since reached more than 400 downloads across Windows and macOS.

## Choosing a model for clinical writing

I tested several models and fine-tuned two versions on fictional clinical data. Some capabilities improved, but the models also invented details much more often. For the app I shipped, I chose stronger base models, made the instructions adjustable and built in a way to retrieve relevant passages from the clinician’s documents to guide the draft.

## How it works

I used React for the interface and Tauri to package the app for Windows and macOS. The app can transcribe audio and read text from scanned documents locally. A separate download adds the language model that drafts notes and reports.

One challenge was running that model on the computer a clinician already owns. In [version 1.0.13 for Mac](https://github.com/LocalScribe/localscribe-releases/releases/tag/v1.0.13), the app checks available memory before loading the model or starting a large draft. It warns the user when memory is low and stops the operation if too little is available.

This page covers the product and its development. The application source is private. [Release history](https://github.com/LocalScribe/localscribe-releases/releases) · [About me and contact](https://localscribe.co/contact/#about-builder)

import {
  open as tauriOpenDialog,
  save as tauriSaveDialog,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from '@tauri-apps/plugin-dialog';

const FILE_PICKER_OPEN_EVENT = 'localscribe:file-picker-open';
const FILE_PICKER_CLOSE_EVENT = 'localscribe:file-picker-close';

let activeDialogCount = 0;

function signalPickerOpen() {
  activeDialogCount += 1;
  if (activeDialogCount === 1) {
    window.dispatchEvent(new CustomEvent(FILE_PICKER_OPEN_EVENT));
  }
}

function signalPickerClose() {
  if (activeDialogCount > 0) {
    activeDialogCount -= 1;
  }
  if (activeDialogCount === 0) {
    window.dispatchEvent(new CustomEvent(FILE_PICKER_CLOSE_EVENT));
  }
}

export async function openDialogWithPrivacyGuard(
  options?: OpenDialogOptions
): Promise<Awaited<ReturnType<typeof tauriOpenDialog>>> {
  signalPickerOpen();
  try {
    return await tauriOpenDialog(options);
  } finally {
    signalPickerClose();
  }
}

export async function saveDialogWithPrivacyGuard(options?: SaveDialogOptions): Promise<string | null> {
  signalPickerOpen();
  try {
    return await tauriSaveDialog(options);
  } finally {
    signalPickerClose();
  }
}

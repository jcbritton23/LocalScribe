import { open } from '@tauri-apps/plugin-shell';
import { evaluateInternetAccess } from './internetAccessGuard';

export interface ExternalLinkResult {
  success: boolean;
  title?: string;
  message?: string;
}

export async function openExternalLink(
  url: string,
  actionLabel: string
): Promise<ExternalLinkResult> {
  const gate = evaluateInternetAccess({
    actionLabel,
  });



  if (!gate.allowed) {
    return {
      success: false,
      title: gate.title || 'Internet access blocked',
      message: gate.message || `Unable to ${actionLabel} right now.`,
    };
  }

  try {
    await open(url);
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      title: 'Unable to open link',
      message: `Failed to open external link: ${message}`,
    };
  }
}

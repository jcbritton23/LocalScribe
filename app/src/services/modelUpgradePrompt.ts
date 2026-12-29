export function shouldPromptForModelDownload(state: {
  hasLocalModel: boolean;
  legacyModelCount: number;
  replacementInstalled: boolean;
}): boolean {
  if (state.replacementInstalled) return false;
  return state.legacyModelCount > 0 || !state.hasLocalModel;
}

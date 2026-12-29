// Pure path/name helpers for the "choose another local model" feature.
// Kept free of Tauri and store imports so they can be unit tested on any OS.

/** Compare-safe key: forward slashes, no trailing slash, lower case (Windows and default macOS volumes are case-insensitive). */
export function pathKey(path: string | null | undefined): string {
  return String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = pathKey(a);
  return left !== '' && left === pathKey(b);
}

export function fileNameOf(path: string): string {
  const normalized = String(path || '').replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export function dirOf(path: string): string {
  const normalized = String(path || '').replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '';
}

export function isUnderDir(path: string, dir: string | null | undefined): boolean {
  const base = pathKey(dir);
  if (!base) return false;
  return pathKey(path).startsWith(`${base}/`);
}

/** The recommended LocalScribe model, recognised by file name so a copy elsewhere is still labelled correctly. */
export function isRecommendedModelFile(path: string): boolean {
  return /qwen.*3\.5.*4b.*iq3_xxs/i.test(fileNameOf(path));
}

/** Multimodal projector files are .gguf but are not language models. */
export function isProjectorFile(path: string): boolean {
  return /mmproj/i.test(fileNameOf(path));
}

export function isGgufFile(path: string): boolean {
  return /\.gguf$/i.test(String(path || '').trim());
}

/** Friendly name for a model file: the file name without the .gguf extension. */
export function modelDisplayName(nameOrPath: string): string {
  return fileNameOf(nameOrPath).replace(/\.gguf$/i, '') || 'Unnamed model';
}

/**
 * A path is protected from the old-model cleanup when it is a model the user is using or chose,
 * or when it lives outside LocalScribe's own model folder (when that folder is known).
 */
export function isProtectedFromCleanup(
  path: string,
  options: { protectedPaths: Array<string | null | undefined>; managedModelsDir?: string | null },
): boolean {
  if (options.protectedPaths.some((candidate) => samePath(candidate, path))) return true;
  if (options.managedModelsDir && !isUnderDir(path, options.managedModelsDir)) return true;
  return false;
}

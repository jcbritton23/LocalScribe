import { describe, expect, it } from 'vitest';
import {
  fileNameOf,
  isGgufFile,
  isProjectorFile,
  isProtectedFromCleanup,
  isRecommendedModelFile,
  isUnderDir,
  modelDisplayName,
  samePath,
} from '../services/customModelPaths';

describe('custom model path helpers', () => {
  it('treats Windows and macOS separators and case as the same file', () => {
    expect(samePath('C:\\Models\\Phi.gguf', 'c:/models/phi.GGUF')).toBe(true);
    expect(samePath('/Users/a/x.gguf', '/Users/a/y.gguf')).toBe(false);
    expect(samePath('', '')).toBe(false);
    expect(fileNameOf('C:\\Models\\Phi.gguf')).toBe('Phi.gguf');
    expect(fileNameOf('/Users/a/Phi.gguf')).toBe('Phi.gguf');
  });

  it('recognises model folders without matching sibling folders', () => {
    expect(isUnderDir('C:\\App\\models\\a.gguf', 'c:/app/MODELS')).toBe(true);
    expect(isUnderDir('/app/models-old/a.gguf', '/app/models')).toBe(false);
  });

  it('identifies gguf files, projector files, and the recommended model by file name', () => {
    expect(isGgufFile('/x/A.GGUF')).toBe(true);
    expect(isGgufFile('/x/a.bin')).toBe(false);
    expect(isProjectorFile('/x/mmproj-model-f16.gguf')).toBe(true);
    expect(isRecommendedModelFile('/m/Qwen3.5-4B-IQ3_XXS.gguf')).toBe(true);
    expect(isRecommendedModelFile('/qwen 3.5 4b iq3_xxs/other-model.gguf')).toBe(false);
    expect(modelDisplayName('/m/Llama-3.2-3B-Q4_K_M.gguf')).toBe('Llama-3.2-3B-Q4_K_M');
  });

  it('protects active, chosen, and out-of-folder files from cleanup', () => {
    const opts = { protectedPaths: ['/m/active.gguf'], managedModelsDir: '/m' };
    expect(isProtectedFromCleanup('/M/ACTIVE.gguf', opts)).toBe(true);
    expect(isProtectedFromCleanup('/elsewhere/old.gguf', opts)).toBe(true);
    expect(isProtectedFromCleanup('/m/old.gguf', opts)).toBe(false);
    expect(isProtectedFromCleanup('/m/old.gguf', { protectedPaths: [], managedModelsDir: null })).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';

import {
  chooseStabilityMode,
  defaultStabilityDeviceHistory,
  resolveGenerationMaxTokens,
  shouldHoldAutoRuntimeDowngrade,
  type StabilityDecisionInput,
  type StabilityDeviceHistory,
  type StabilityHardwareSnapshot,
} from '../lib/stability';

function makeHardware(
  overrides: Partial<StabilityHardwareSnapshot> = {},
): StabilityHardwareSnapshot {
  return {
    platform: 'macos',
    logicalCores: 8,
    cpuLoadRatio: undefined,
    processingEngine: 'auto',
    selectedGpuDevice: null,
    gpuDevices: [
      {
        id: 'Metal0',
        name: 'Apple GPU (Metal)',
        vram_total_mb: 16384,
        vram_free_mb: 4498,
      },
    ],
    totalMemoryMb: 16384,
    freeMemoryMb: 4498,
    ...overrides,
  };
}

function makeDecision(
  overrides: Partial<StabilityDecisionInput> = {},
  history?: StabilityDeviceHistory,
) {
  return chooseStabilityMode({
    requestedMode: 'auto',
    hardware: makeHardware(),
    history: history || defaultStabilityDeviceHistory(),
    requestedOutputTokens: 8192,
    modelLayerCount: 36,
    ...overrides,
  });
}

describe('stability auto mode', () => {
  it('keeps a 16 GB-class stronger Mac in Normal when current headroom is decent', () => {
    const decision = makeDecision();
    expect(decision.effectiveMode).toBe('normal');
    expect(decision.contextCapTokens).toBe(65536);
    expect(decision.threadCap).toBe(6);
    expect(decision.gpuLayerCap).toBe(36);
  });

  it('keeps an 8 GB-class lighter Mac in Safer by default without stable history', () => {
    const decision = makeDecision({
      hardware: makeHardware({
        totalMemoryMb: 8192,
        freeMemoryMb: 3400,
        gpuDevices: [
          {
            id: 'Metal0',
            name: 'Apple GPU (Metal)',
            vram_total_mb: 8192,
            vram_free_mb: 3400,
          },
        ],
      }),
    });
    expect(decision.effectiveMode).toBe('safer');
  });

  it('treats a 12 GB Mac as a stronger Mac instead of the lighter tier', () => {
    const decision = makeDecision({
      hardware: makeHardware({
        totalMemoryMb: 12288,
        freeMemoryMb: 5200,
        gpuDevices: [
          {
            id: 'Metal0',
            name: 'Apple GPU (Metal)',
            vram_total_mb: 12288,
            vram_free_mb: 5200,
          },
        ],
      }),
    });

    expect(decision.deviceClass).toBe('mac-strong');
    expect(decision.effectiveMode).toBe('normal');
    expect(decision.contextCapTokens).toBe(65536);
  });

  it('allows a lighter Mac back to Normal after repeated stable runs and healthy memory', () => {
    const decision = makeDecision(
      {
        hardware: makeHardware({
          totalMemoryMb: 8192,
          freeMemoryMb: 4600,
          gpuDevices: [
            {
              id: 'Metal0',
              name: 'Apple GPU (Metal)',
              vram_total_mb: 8192,
              vram_free_mb: 4600,
            },
          ],
        }),
      },
      {
        stableRunCount: 4,
        badEventCount: 0,
        severeEventCount: 0,
      },
    );

    expect(decision.effectiveMode).toBe('normal');
  });

  it('lets an 8 GB Mac opt into larger report context without changing output caps', () => {
    const decision = makeDecision({
      requestedMode: 'normal',
      requestedOutputTokens: 8192,
      preferLargeContextOnLightMac: true,
      hardware: makeHardware({
        totalMemoryMb: 8192,
        freeMemoryMb: 4600,
        gpuDevices: [
          {
            id: 'Metal0',
            name: 'Apple GPU (Metal)',
            vram_total_mb: 8192,
            vram_free_mb: 4600,
          },
        ],
      }),
    });

    expect(decision.deviceClass).toBe('mac-light');
    expect(decision.contextCapTokens).toBe(65536);
    expect(decision.effectiveOutputTokens).toBe(8192);
    expect(decision.gpuLayerCap).toBe(30);
  });

  it('doubles the requested and stability output allowance only for thinking runs', () => {
    const normalRun = makeDecision({
      requestedMode: 'normal',
      requestedOutputTokens: 8192,
    });
    const thinkingRun = makeDecision({
      requestedMode: 'normal',
      requestedOutputTokens: 16384,
      thinkingEnabled: true,
    });

    expect(normalRun.effectiveOutputTokens).toBe(8192);
    expect(thinkingRun.effectiveOutputTokens).toBe(16384);
    expect(resolveGenerationMaxTokens(8192, thinkingRun.effectiveOutputTokens, true)).toBe(16384);
    expect(resolveGenerationMaxTokens(8192, normalRun.effectiveOutputTokens, false)).toBe(8192);
    expect(resolveGenerationMaxTokens(12288, 12288, true)).toBe(12288);
  });

  it('escalates to Safest when current memory is very tight even on a stronger Mac', () => {
    const decision = makeDecision({
      hardware: makeHardware({
        freeMemoryMb: 1800,
        gpuDevices: [
          {
            id: 'Metal0',
            name: 'Apple GPU (Metal)',
            vram_total_mb: 16384,
            vram_free_mb: 1800,
          },
        ],
      }),
    });

    expect(decision.effectiveMode).toBe('safest');
  });

  it('keeps recent severe history active even when current memory looks healthy', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-04T12:00:00.000Z'));

    try {
      const decision = makeDecision(
        undefined,
        {
          stableRunCount: 0,
          badEventCount: 1,
          severeEventCount: 1,
          lastBadEventAt: '2026-04-03T12:00:00.000Z',
          lastBadEventReason: 'near_lockup_generation',
        },
      );

      expect(decision.effectiveMode).toBe('safer');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('does not let stale severe history alone block Normal on a stronger Mac', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-04T12:00:00.000Z'));

    try {
      const decision = makeDecision(
        undefined,
        {
          stableRunCount: 0,
          badEventCount: 11,
          severeEventCount: 6,
          lastBadEventAt: '2026-03-25T11:16:48.089Z',
          lastBadEventReason: 'generation_runtime_error',
        },
      );

      expect(decision.effectiveMode).toBe('normal');
      expect(decision.reasons).toContain(
        'Older instability history is not blocking Normal on this stronger device while current memory/load look workable.',
      );
      expect(decision.reasons).not.toContain('Auto remembered repeated severe instability events on this device.');
      expect(decision.reasons).not.toContain('Auto remembered repeated bad generation events on this device.');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('lets auto recover back to Normal after enough stable runs following a severe event', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-04T12:00:00.000Z'));

    try {
      const decision = makeDecision(
        undefined,
        {
          stableRunCount: 6,
          badEventCount: 1,
          severeEventCount: 1,
          lastBadEventAt: '2026-04-03T12:00:00.000Z',
          lastBadEventReason: 'near_lockup_generation',
        },
      );

      expect(decision.effectiveMode).toBe('normal');
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('keeps stale history as only a light tie-breaker when current pressure is still elevated', () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-04-04T12:00:00.000Z'));

    try {
      const decision = makeDecision(
        {
          hardware: makeHardware({
            cpuLoadRatio: 0.95,
          }),
        },
        {
          stableRunCount: 0,
          badEventCount: 11,
          severeEventCount: 6,
          lastBadEventAt: '2026-03-25T11:16:48.089Z',
          lastBadEventReason: 'generation_runtime_error',
        },
      );

      expect(decision.effectiveMode).toBe('safer');
      expect(decision.reasons).toContain(
        'Older instability history is acting only as a light tie-breaker because current pressure is still elevated.',
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('treats longer Studio CPU runs as a higher-risk combination', () => {
    const decision = makeDecision({
      requestedOutputTokens: 12288,
      hardware: makeHardware({
        processingEngine: 'cpu',
        freeMemoryMb: 3500,
        gpuDevices: [
          {
            id: 'Metal0',
            name: 'Apple GPU (Metal)',
            vram_total_mb: 16384,
            vram_free_mb: 3500,
          },
        ],
      }),
    });

    expect(decision.effectiveMode).toBe('safer');
  });

  it('drops Studio to Safer on a stronger Mac when the system is already under heavy CPU load', () => {
    const decision = makeDecision({
      hardware: makeHardware({
        cpuLoadRatio: 1.4,
      }),
    });

    expect(decision.effectiveMode).toBe('safer');
  });

  it('holds a Normal runtime until the third consecutive Safer recommendation', () => {
    expect(shouldHoldAutoRuntimeDowngrade({
      currentMode: 'normal',
      recommendedMode: 'safer',
      observedCount: 1,
      requiredCount: 3,
    })).toBe(true);

    expect(shouldHoldAutoRuntimeDowngrade({
      currentMode: 'normal',
      recommendedMode: 'safer',
      observedCount: 2,
      requiredCount: 3,
    })).toBe(true);

    expect(shouldHoldAutoRuntimeDowngrade({
      currentMode: 'normal',
      recommendedMode: 'safer',
      observedCount: 3,
      requiredCount: 3,
    })).toBe(false);
  });

  it('does not hold an emergency downgrade to Safest', () => {
    expect(shouldHoldAutoRuntimeDowngrade({
      currentMode: 'normal',
      recommendedMode: 'safest',
      observedCount: 1,
      requiredCount: 3,
    })).toBe(false);
  });
});

// app/src/lib/device.ts

import { invoke } from '@tauri-apps/api/core';

type NetworkInformationLike = {
  effectiveType?: string;
};

type NavigatorWithHardwareHints = Navigator & {
  connection?: NetworkInformationLike;
  deviceMemory?: number;
};

type WebGLInfo =
  | { supported: false }
  | {
    supported: true;
    vendor: string;
    renderer: string;
    version: string;
    shadingLanguageVersion: string;
  };

export interface DetailedDeviceInfo {
  userAgent: string;
  platform: string;
  language: string;
  screenResolution: string;
  colorDepth: number;
  timezone: string;
  hardwareConcurrency: number | string;
  memory: number | string;
  connection: string;
  webgl: WebGLInfo;
}

interface SystemHardwareInfo {
  total_memory_mb?: number | null;
}

export function getDeviceProfile(): string {
  const navigator = window.navigator;
  const screen = window.screen;
  
  // Detect OS
  let os = 'Unknown';
  if (navigator.userAgent.includes('Windows')) os = 'Windows';
  else if (navigator.userAgent.includes('Mac')) os = 'macOS';
  else if (navigator.userAgent.includes('Linux')) os = 'Linux';
  
  // Detect CPU info
  const cpuCores = navigator.hardwareConcurrency || 'Unknown';
  const cpuInfo = `${cpuCores} cores`;
  
  // Detect GPU (simplified)
  const canvas = document.createElement('canvas');
  const gl = getWebGLContext(canvas);
  let gpu = 'Unknown';
  if (gl) {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      if (renderer) {
        // Extract GPU name from renderer string
        const gpuMatch = renderer.match(/(NVIDIA|AMD|Intel|Apple|Mali|Adreno)/i);
        if (gpuMatch) {
          gpu = gpuMatch[0];
        }
      }
    }
  }
  
  // Build profile string
  const parts = [os, cpuInfo];
  if (gpu !== 'Unknown') {
    parts.push(gpu);
  }
  
  return parts.join(' • ');
}

export function getDetailedDeviceInfo(): DetailedDeviceInfo {
  const navigator = window.navigator as NavigatorWithHardwareHints;
  const screen = window.screen;
  
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    screenResolution: `${screen.width}x${screen.height}`,
    colorDepth: screen.colorDepth,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hardwareConcurrency: navigator.hardwareConcurrency,
    memory: navigator.deviceMemory || 'Unknown',
    connection: readConnectionLabel(navigator),
    webgl: getWebGLInfo()
  };
}

export async function loadDetailedDeviceInfo(): Promise<DetailedDeviceInfo> {
  const baseInfo = getDetailedDeviceInfo();

  try {
    const systemInfo = await invoke<SystemHardwareInfo>('get_system_hardware_info');
    if (typeof systemInfo?.total_memory_mb === 'number' && systemInfo.total_memory_mb > 0) {
      return {
        ...baseInfo,
        memory: Math.round((systemInfo.total_memory_mb / 1024) * 10) / 10,
      };
    }
  } catch (error) {
    console.warn('[device] Failed to load native hardware info', error);
  }

  return baseInfo;
}

function getWebGLInfo(): WebGLInfo {
  const canvas = document.createElement('canvas');
  const gl = getWebGLContext(canvas);
	  
  if (!gl) return { supported: false };
  
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    supported: true,
    vendor: gl.getParameter(gl.VENDOR),
    renderer: gl.getParameter(gl.RENDERER),
    version: gl.getParameter(gl.VERSION),
    shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION)
  };
}

function readConnectionLabel(navigator: NavigatorWithHardwareHints): string {
  const effectiveType = navigator.connection?.effectiveType?.trim();
  if (effectiveType) {
    return effectiveType;
  }

  return navigator.onLine ? 'Online' : 'Offline';
}

function getWebGLContext(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
  return (
    (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
    (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null)
  );
}

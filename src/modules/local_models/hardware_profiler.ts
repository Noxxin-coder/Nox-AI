import { execFile } from 'node:child_process';
import { statSync, statfsSync } from 'node:fs';
import { isIP } from 'node:net';
import { platform as osPlatform, arch as osArch, cpus as osCpus, totalmem, freemem, homedir } from 'node:os';
import { join } from 'node:path';

export type AccelerationBackend = 'cuda' | 'metal' | 'vulkan' | 'rocm' | 'cpu';

export interface GpuInfo {
  readonly name: string;
  readonly vendor: string;
  readonly totalVramMb: number;
  readonly freeVramMb: number;
}

export interface HardwareProfile {
  readonly platform: string;
  readonly arch: string;
  readonly cpuModel: string;
  readonly cpuCores: number;
  readonly totalRamMb: number;
  readonly freeRamMb: number;
  readonly freeDiskMb: number;
  readonly gpus: readonly GpuInfo[];
  readonly accelerationBackend: AccelerationBackend;
  readonly detectedAt: string;
}

export interface HardwareProbeDeps {
  probeGpu?: () => Promise<readonly GpuInfo[]>;
  probeDisk?: () => Promise<number>;
  probeOs?: () => Promise<{ platform: string; arch: string; cpuModel: string; cpuCores: number; totalRamMb: number; freeRamMb: number }>;
}

const NVMI_SMI_TIMEOUT_MS = 3000;

function isLoopbackHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1') return true;
  return isIP(clean) === 4 && clean.startsWith('127.');
}

export class HardwareProfiler {
  private readonly deps: Required<HardwareProbeDeps>;
  private cache: HardwareProfile | null = null;
  private cacheExpiry = 0;

  constructor(deps: HardwareProbeDeps = {}) {
    this.deps = {
      probeGpu: deps.probeGpu ?? probeNvidiaGpus,
      probeDisk: deps.probeDisk ?? probeFreeDiskMb,
      probeOs: deps.probeOs ?? probeOsInfo,
    };
  }

  async getProfile(forceRefresh = false): Promise<HardwareProfile> {
    const now = Date.now();
    if (!forceRefresh && this.cache && now < this.cacheExpiry) {
      return this.cache;
    }

    const [os, gpus, freeDiskMb] = await Promise.all([
      this.deps.probeOs(),
      this.deps.probeGpu(),
      this.deps.probeDisk(),
    ]);

    const hasCuda = gpus.some((g) => g.vendor.toLowerCase().includes('nvidia'));
    const hasApple = os.platform === 'darwin' && os.arch === 'arm64'
      || gpus.some((g) => g.vendor.toLowerCase().includes('apple'));
    const hasRocm = gpus.some((g) => g.vendor.toLowerCase().includes('amd') || g.name.toLowerCase().includes('radeon'));
    const hasOtherGpu = gpus.length > 0;
    const accelerationBackend: AccelerationBackend = hasCuda
      ? 'cuda'
      : hasApple
        ? 'metal'
        : hasRocm
          ? 'rocm'
          : hasOtherGpu
            ? 'vulkan'
            : 'cpu';

    const profile: HardwareProfile = {
      platform: os.platform,
      arch: os.arch,
      cpuModel: os.cpuModel,
      cpuCores: os.cpuCores,
      totalRamMb: os.totalRamMb,
      freeRamMb: os.freeRamMb,
      freeDiskMb,
      gpus,
      accelerationBackend,
      detectedAt: new Date(now).toISOString(),
    };

    this.cache = profile;
    this.cacheExpiry = now + 10_000;
    return profile;
  }

  clearCache(): void {
    this.cache = null;
    this.cacheExpiry = 0;
  }
}

async function probeNvidiaGpus(): Promise<readonly GpuInfo[]> {
  try {
    const stdout = await execFilePromise(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { timeout: NVMI_SMI_TIMEOUT_MS },
    );
    return parseNvidiaSmiCsv(stdout);
  } catch {
    return [];
  }
}

/**
 * Parse `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader,nounits`
 * output into structured GPU records. Pure and side-effect free for deterministic tests.
 */
export function parseNvidiaSmiCsv(stdout: string): GpuInfo[] {
  const lines = stdout.trim().split('\n').filter((line) => line.trim().length > 0);
  const gpus: GpuInfo[] = [];
  for (const line of lines) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 3) continue;
    const name = parts[0] || 'Unknown GPU';
    const totalVramMb = Number.parseInt(parts[1], 10) || 0;
    const freeVramMb = Number.parseInt(parts[2], 10) || 0;
    const vendor = name.toLowerCase().includes('nvidia') ? 'NVIDIA' : 'Unknown';
    gpus.push({ name, vendor, totalVramMb, freeVramMb });
  }
  return gpus;
}

async function probeFreeDiskMb(): Promise<number> {
  try {
    const dir = homedir() || process.cwd();
    const stats = statfsSync(dir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return Math.floor(freeBytes / (1024 * 1024));
  } catch {
    try {
      const stats = statSync(homedir() || process.cwd());
      return 0;
    } catch {
      return 0;
    }
  }
}

async function probeOsInfo(): Promise<{
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalRamMb: number;
  freeRamMb: number;
}> {
  const cpuList = osCpus();
  const cpuModel = cpuList.length > 0 ? cpuList[0].model : 'Unknown CPU';
  return {
    platform: osPlatform(),
    arch: osArch(),
    cpuModel,
    cpuCores: cpuList.length,
    totalRamMb: Math.floor(totalmem() / (1024 * 1024)),
    freeRamMb: Math.floor(freemem() / (1024 * 1024)),
  };
}

function execFilePromise(command: string, args: readonly string[], options: { timeout?: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeout ?? NVMI_SMI_TIMEOUT_MS;
    const child = execFile(command, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout ?? '');
    });
    child.unref?.();
  });
}

export { isLoopbackHostname };

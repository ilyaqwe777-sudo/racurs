import { statfsSync } from 'node:fs';

// Keep space for WAL, ordinary writes and recovery. The host can impose a smaller quota.
export function hasSpace(dir, bytes, stats = statfsSync(dir)) {
  const reserve = Math.max(64 * 1024 ** 2, Math.ceil(stats.blocks * stats.bsize * 0.05));
  return stats.bavail * stats.bsize >= reserve + bytes;
}

import { fileURLToPath } from 'node:url';
import { migrate, type MigrateOptions } from '@yoursarthi/common';

/** Absolute path to `services/assessment-service/migrations`, valid from both `src/` and `dist/`. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export function migrateAssessmentDb(options: Omit<MigrateOptions, 'dir'>): Promise<string[]> {
  return migrate({ ...options, dir: MIGRATIONS_DIR });
}

import type {DatabaseSync} from 'node:sqlite';

export const mediaRecoverySetting = 'temporaryMediaRecovery';

export function mediaRecoveryEnabled(db: DatabaseSync) {
  return db.prepare('SELECT value_text FROM system_settings WHERE key=?').get(mediaRecoverySetting)?.value_text === '1';
}

import fs from 'node:fs';
import { openAppDb } from './harness/app-db.js';
import { dbPath } from './harness/env.js';
import { seedDemo } from './harness/seed-demo.js';

/**
 * Build the two databases every test's reset copies from (harness.ts): 'seeded', the demo seed, and 'empty', a fresh
 * install's schema with no logins. Each is made by the app's own code, as the server makes a new database when it
 * starts.
 */
export default async function globalSetup(): Promise<void> {
  for (const which of ['seeded', 'empty']) {
    const file = dbPath(which);
    for (const suffix of ['', '-journal', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
    const app = await openAppDb(file);
    try {
      if (which === 'seeded') await seedDemo(app);
    } finally {
      // Closing folds the write-ahead log back into the file, so the file alone is the whole database.
      await app.close();
    }
  }
}

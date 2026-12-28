import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { ROOT_DIR, loadConfig } from './config.js';
import { openDatabase } from './db/index.js';

// No top-level await in this file or anything it imports. Hostinger's Node.js hosting starts the app through
// LiteSpeed's lsnode.js, which require()s this file, and Node refuses to require() an ES module that awaits at the top
// level (ERR_REQUIRE_ASYNC_MODULE), so the site would only ever answer 503.
async function main(): Promise<void> {
  // Settings come from environment variables. Locally (and on hosts that allow it) a .env file next to package.json
  // can hold them; real environment variables win over it.
  const envFile = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }

  const config = loadConfig();
  const db = await openDatabase(config);
  const app = createApp({ config, db });

  const server = app.listen(config.port, () => {
    console.log(`Quartermaster is listening on port ${config.port} (${config.driver}).`);
  });

  function shutdown(): void {
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e: unknown) => {
  console.error('Quartermaster failed to start:', e);
  process.exit(1);
});

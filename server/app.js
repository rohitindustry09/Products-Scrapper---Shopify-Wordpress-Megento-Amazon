import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { router } from './routes.js';
import { loadPersistedJobs } from './store.js';
import { loadPersistedInventoryJobs } from './inventoryJob.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4173;

// Last-resort safety net: a bug in one request (e.g. a stream error from an
// aborted download) should never take the whole dashboard down for every
// other in-progress job. Logs and keeps running instead of crashing.
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (server kept running):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (server kept running):', reason);
});

const app = express();
// The extension posts whole product lists (descriptions + image links), which can be several MB.
app.use('/api/import', express.json({ limit: '40mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', router);
app.use(express.static(path.join(__dirname, '..', 'legacy', 'public')));

const loadedCount = await loadPersistedJobs();
if (loadedCount > 0) console.log(`Loaded ${loadedCount} previous job(s) from output/jobs/ — their results are available as cache.`);

const inventoryCount = await loadPersistedInventoryJobs();
if (inventoryCount > 0) console.log(`Loaded ${inventoryCount} saved inventory run(s) from output/inventory-jobs/.`);

app.listen(PORT, () => {
  console.log(`\nScraper dashboard running at http://localhost:${PORT}\n`);
});

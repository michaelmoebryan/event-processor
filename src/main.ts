import { existsSync } from 'node:fs';

import { createApplication } from './app.js';
import { loadConfig } from './config.js';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const config = loadConfig();
const application = createApplication(config);
const address = await application.start();

console.log(`Event indexer listening at ${address}`);

const shutdown = async (signal: string): Promise<void> => {
  console.log(`Received ${signal}; shutting down`);
  await application.stop();
  process.exitCode = 0;
};

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});
process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

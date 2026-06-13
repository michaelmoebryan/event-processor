import type { FastifyInstance } from 'fastify';

import { buildServer } from './api/server.js';
import { createViemChainClient } from './chain/viemChainClient.js';
import type { AppConfig } from './config.js';
import { openDatabase, type AppDatabase } from './db/database.js';
import { EventRepository } from './db/eventRepository.js';
import { EventIndexer } from './indexer/eventIndexer.js';

export interface Application {
  server: FastifyInstance;
  indexer: EventIndexer;
  repository: EventRepository;
  start(): Promise<string>;
  stop(): Promise<void>;
}

interface ApplicationOptions {
  logger?: boolean;
}

export const createApplication = (
  config: AppConfig,
  options: ApplicationOptions = {},
): Application => {
  const database: AppDatabase = openDatabase(config.databasePath);
  const repository = new EventRepository(
    database,
    config.expectedChainId,
    config.contractAddress,
  );
  const indexer = new EventIndexer({
    client: createViemChainClient(config.rpcUrl),
    repository,
    chainId: config.expectedChainId,
    contractAddress: config.contractAddress,
    startBlock: config.startBlock,
    confirmations: config.confirmations,
    blockChunkSize: config.blockChunkSize,
    pollIntervalMs: config.pollIntervalMs,
  });
  const server = buildServer({
    repository,
    statusProvider: indexer,
    chainId: config.expectedChainId,
    contractAddress: config.contractAddress,
    startBlock: config.startBlock,
    logger: options.logger ?? true,
  });
  const abortController = new AbortController();
  let worker: Promise<void> | undefined;
  let stopped = false;

  return {
    server,
    indexer,
    repository,
    async start(): Promise<string> {
      let validated = false;
      try {
        await indexer.validate();
        validated = true;
      } catch (error) {
        indexer.markStartupFailure(error);
      }

      const address = await server.listen({
        host: config.host,
        port: config.port,
      });
      if (validated) {
        worker = indexer.start(abortController.signal);
      }
      return address;
    },
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      abortController.abort();
      await worker;
      await server.close();
      database.close();
    },
  };
};

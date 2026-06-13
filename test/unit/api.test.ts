import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';

import { buildServer } from '../../src/api/server.js';
import { openDatabase, type AppDatabase } from '../../src/db/database.js';
import { EventRepository } from '../../src/db/eventRepository.js';
import type { IndexedItemCreatedEvent } from '../../src/events/types.js';
import type { IndexerStatus } from '../../src/indexer/eventIndexer.js';

const chainId = 31_337n;
const contractAddress = '0x1111111111111111111111111111111111111111' as Address;
const creator = '0x2222222222222222222222222222222222222222' as Address;

const event = (
  overrides: Partial<IndexedItemCreatedEvent> = {},
): IndexedItemCreatedEvent => ({
  chainId,
  contractAddress,
  blockNumber: 12n,
  blockHash: `0x${'12'.padStart(64, '0')}` as Hex,
  transactionHash: `0x${'ab'.repeat(32)}` as Hex,
  logIndex: 3,
  itemId: 1n,
  creator,
  name: 'first item',
  createdAt: 1_700_000_000n,
  ...overrides,
});

describe('HTTP API', () => {
  let database: AppDatabase;
  let repository: EventRepository;
  let status: IndexerStatus;

  beforeEach(() => {
    const directory = mkdtempSync(join(tmpdir(), 'event-indexer-api-'));
    database = openDatabase(join(directory, 'events.sqlite'));
    repository = new EventRepository(database, chainId, contractAddress);
    repository.commitBatch(
      [
        event(),
        event({
          blockNumber: 13n,
          blockHash: `0x${'13'.padStart(64, '0')}` as Hex,
          transactionHash: `0x${'cd'.repeat(32)}` as Hex,
          logIndex: 0,
          itemId: 2n,
          name: 'second item',
        }),
      ],
      14n,
      10n,
    );
    status = {
      state: 'healthy',
      consecutiveFailures: 0,
      latestBlock: 15n,
      safeHead: 13n,
      lastIndexedBlock: 13n,
      lastError: null,
    };
  });

  afterEach(() => {
    database.close();
  });

  const createServer = () =>
    buildServer({
      repository,
      statusProvider: {
        getStatus: () => ({ ...status }),
      },
      chainId,
      contractAddress,
      startBlock: 10n,
    });

  it('reports indexing health and lag with decimal-string quantities', async () => {
    const server = createServer();

    const response = await server.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      indexerState: 'healthy',
      chainId: '31337',
      contractAddress,
      latestBlock: '15',
      safeHead: '13',
      lastIndexedBlock: '13',
      lag: '0',
      consecutiveFailures: 0,
      lastError: null,
    });
    await server.close();
  });

  it('returns 503 when repeated failures have degraded the indexer', async () => {
    status = {
      ...status,
      state: 'degraded',
      consecutiveFailures: 5,
      lastError: 'RPC unavailable',
    };
    const server = createServer();

    const response = await server.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'degraded',
      lastError: 'RPC unavailable',
    });
    await server.close();
  });

  it('returns 503 when startup validation failed', async () => {
    status = {
      ...status,
      state: 'failed',
      lastError: 'No contract bytecode found',
    };
    const server = createServer();

    const response = await server.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'failed',
      indexerState: 'failed',
      lastError: 'No contract bytecode found',
    });
    await server.close();
  });

  it('filters and cursor-paginates events', async () => {
    const server = createServer();

    const firstResponse = await server.inject({
      method: 'GET',
      url: `/v1/events?creator=${creator}&fromBlock=12&toBlock=13&sort=asc&limit=1`,
    });
    const firstPage = firstResponse.json<{
      data: Array<{ itemId: string; blockNumber: string }>;
      pagination: { nextCursor: string | null };
    }>();

    expect(firstResponse.statusCode).toBe(200);
    expect(firstPage.data).toHaveLength(1);
    expect(firstPage.data[0]).toMatchObject({
      itemId: '1',
      blockNumber: '12',
    });
    expect(firstPage.pagination.nextCursor).toEqual(expect.any(String));

    const secondResponse = await server.inject({
      method: 'GET',
      url: `/v1/events?creator=${creator}&sort=asc&limit=1&cursor=${encodeURIComponent(firstPage.pagination.nextCursor ?? '')}`,
    });
    const secondPage = secondResponse.json<{
      data: Array<{ itemId: string; blockNumber: string }>;
      pagination: { nextCursor: string | null };
    }>();

    expect(secondPage.data).toHaveLength(1);
    expect(secondPage.data[0]).toMatchObject({
      itemId: '2',
      blockNumber: '13',
    });
    expect(secondPage.pagination.nextCursor).toBeNull();
    await server.close();
  });

  it('returns a stable validation error envelope', async () => {
    const server = createServer();

    const response = await server.inject({
      method: 'GET',
      url: '/v1/events?limit=101&fromBlock=20&toBlock=10',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      code: 'INVALID_REQUEST',
      message: 'Request validation failed',
      details: expect.arrayContaining([
        { field: 'limit', message: 'must be between 1 and 100' },
        {
          field: 'toBlock',
          message: 'must be greater than or equal to fromBlock',
        },
      ]),
    });
    await server.close();
  });

  it('retrieves one canonical event or returns 404', async () => {
    const server = createServer();
    const storedEvent = event();

    const found = await server.inject({
      method: 'GET',
      url: `/v1/events/${storedEvent.transactionHash}/${storedEvent.logIndex}`,
    });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toMatchObject({
      transactionHash: storedEvent.transactionHash,
      logIndex: storedEvent.logIndex,
      itemId: '1',
    });

    const missing = await server.inject({
      method: 'GET',
      url: `/v1/events/${`0x${'ff'.repeat(32)}`}/0`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({
      code: 'EVENT_NOT_FOUND',
      message: 'Event not found',
    });
    await server.close();
  });
});

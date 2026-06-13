import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';

import { openDatabase, type AppDatabase } from '../../src/db/database.js';
import { EventRepository } from '../../src/db/eventRepository.js';
import {
  EventIndexer,
  retryDelayMs,
  type ChainClient,
  type DecodedItemCreatedLog,
} from '../../src/indexer/eventIndexer.js';

const chainId = 31_337n;
const contractAddress = '0x1111111111111111111111111111111111111111' as Address;

class FakeChainClient implements ChainClient {
  public chainId = 31_337n;
  public bytecode: Hex | undefined = '0x6000';
  public latestBlock = 20n;
  public failure: Error | undefined;
  public readonly ranges: Array<[bigint, bigint]> = [];
  public logs: DecodedItemCreatedLog[] = [];
  public delayMs = 0;
  public activeLogRequests = 0;
  public maxActiveLogRequests = 0;

  public async getChainId(): Promise<bigint> {
    return this.chainId;
  }

  public async getBytecode(): Promise<Hex | undefined> {
    return this.bytecode;
  }

  public async getBlockNumber(): Promise<bigint> {
    if (this.failure) {
      throw this.failure;
    }
    return this.latestBlock;
  }

  public async getItemCreatedLogs(
    _address: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<DecodedItemCreatedLog[]> {
    this.ranges.push([fromBlock, toBlock]);
    this.activeLogRequests += 1;
    this.maxActiveLogRequests = Math.max(
      this.maxActiveLogRequests,
      this.activeLogRequests,
    );
    try {
      if (this.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      }
      return this.logs.filter(
        ({ blockNumber }) => blockNumber >= fromBlock && blockNumber <= toBlock,
      );
    } finally {
      this.activeLogRequests -= 1;
    }
  }
}

describe('EventIndexer', () => {
  let database: AppDatabase;
  let repository: EventRepository;
  let client: FakeChainClient;
  let indexer: EventIndexer;

  beforeEach(() => {
    const directory = mkdtempSync(join(tmpdir(), 'event-indexer-'));
    database = openDatabase(join(directory, 'events.sqlite'));
    repository = new EventRepository(database, chainId, contractAddress);
    client = new FakeChainClient();
    indexer = new EventIndexer({
      client,
      repository,
      chainId,
      contractAddress,
      startBlock: 10n,
      confirmations: 2n,
      blockChunkSize: 4n,
      pollIntervalMs: 1_000,
    });
  });

  afterEach(() => {
    database.close();
  });

  it('validates chain identity and deployed bytecode', async () => {
    await expect(indexer.validate()).resolves.toBeUndefined();

    client.chainId = 1n;
    await expect(indexer.validate()).rejects.toThrow(
      'Expected chain 31337 but RPC returned 1',
    );

    client.chainId = chainId;
    client.bytecode = undefined;
    await expect(indexer.validate()).rejects.toThrow('No contract bytecode');
  });

  it('backfills through the confirmed safe head in configured chunks', async () => {
    const result = await indexer.syncOnce();

    expect(client.ranges).toEqual([
      [10n, 13n],
      [14n, 17n],
      [18n, 18n],
    ]);
    expect(result).toEqual({
      latestBlock: 20n,
      safeHead: 18n,
      lastIndexedBlock: 18n,
      indexedEvents: 0,
    });
    expect(repository.getNextBlock(10n)).toBe(19n);
  });

  it('does not index events above the confirmation boundary', async () => {
    client.logs = [
      {
        blockNumber: 18n,
        blockHash: `0x${'18'.padStart(64, '0')}`,
        transactionHash: `0x${'aa'.repeat(32)}`,
        logIndex: 0,
        itemId: 1n,
        creator: '0x2222222222222222222222222222222222222222',
        name: 'confirmed',
        createdAt: 1_700_000_000n,
      },
      {
        blockNumber: 19n,
        blockHash: `0x${'19'.padStart(64, '0')}`,
        transactionHash: `0x${'bb'.repeat(32)}`,
        logIndex: 0,
        itemId: 2n,
        creator: '0x2222222222222222222222222222222222222222',
        name: 'unconfirmed',
        createdAt: 1_700_000_001n,
      },
    ];

    await indexer.syncOnce();

    expect(repository.countEvents()).toBe(1);
    expect(
      repository.listEvents({ sort: 'asc', limit: 10 }).events[0]?.name,
    ).toBe('confirmed');
  });

  it('does not move the checkpoint when the RPC fails', async () => {
    client.failure = new Error('RPC unavailable');

    await expect(indexer.syncOnce()).rejects.toThrow('RPC unavailable');

    expect(repository.getNextBlock(10n)).toBe(10n);
  });

  it('shares one in-flight synchronization across overlapping triggers', async () => {
    client.latestBlock = 10n;
    client.delayMs = 20;
    indexer = new EventIndexer({
      client,
      repository,
      chainId,
      contractAddress,
      startBlock: 10n,
      confirmations: 0n,
      blockChunkSize: 4n,
      pollIntervalMs: 1_000,
    });

    await Promise.all([indexer.syncOnce(), indexer.syncOnce()]);

    expect(client.ranges).toEqual([[10n, 10n]]);
    expect(client.maxActiveLogRequests).toBe(1);
  });

  it('marks health degraded after five consecutive failed cycles', async () => {
    client.failure = new Error('RPC unavailable');

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await indexer.runCycle();
    }

    expect(indexer.getStatus()).toMatchObject({
      state: 'degraded',
      consecutiveFailures: 5,
      lastError: 'RPC unavailable',
    });
  });

  it('records a terminal startup validation failure', () => {
    indexer.markStartupFailure(new Error('wrong contract'));

    expect(indexer.getStatus()).toMatchObject({
      state: 'failed',
      lastError: 'wrong contract',
    });
  });
});

describe('retryDelayMs', () => {
  it('uses capped exponential backoff', () => {
    expect(retryDelayMs(1_000, 1)).toBe(1_000);
    expect(retryDelayMs(1_000, 4)).toBe(8_000);
    expect(retryDelayMs(5_000, 10)).toBe(60_000);
  });
});

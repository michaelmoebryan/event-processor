import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openDatabase, type AppDatabase } from '../../src/db/database.js';
import { EventRepository } from '../../src/db/eventRepository.js';
import type { IndexedItemCreatedEvent } from '../../src/events/types.js';

const chainId = 31_337n;
const contractAddress = '0x1111111111111111111111111111111111111111';

const event = (
  overrides: Partial<IndexedItemCreatedEvent> = {},
): IndexedItemCreatedEvent => ({
  chainId,
  contractAddress,
  blockNumber: 12n,
  blockHash: `0x${'12'.padStart(64, '0')}`,
  transactionHash: `0x${'ab'.repeat(32)}`,
  logIndex: 3,
  itemId: 1n,
  creator: '0x2222222222222222222222222222222222222222',
  name: 'first item',
  createdAt: 1_700_000_000n,
  ...overrides,
});

describe('EventRepository', () => {
  let database: AppDatabase;
  let repository: EventRepository;

  beforeEach(() => {
    const directory = mkdtempSync(join(tmpdir(), 'event-indexer-'));
    database = openDatabase(join(directory, 'events.sqlite'));
    repository = new EventRepository(database, chainId, contractAddress);
  });

  afterEach(() => {
    database.close();
  });

  it('initializes the checkpoint from the configured start block', () => {
    expect(repository.getNextBlock(50n)).toBe(50n);
    expect(repository.getNextBlock(99n)).toBe(50n);
  });

  it('commits events and checkpoint atomically', () => {
    repository.commitBatch([event()], 13n, 10n);

    expect(repository.getNextBlock(10n)).toBe(13n);
    expect(repository.countEvents()).toBe(1);
  });

  it('prevents duplicate processing by transaction hash and log index', () => {
    repository.commitBatch([event(), event()], 13n, 10n);
    repository.commitBatch([event()], 13n, 10n);

    expect(repository.countEvents()).toBe(1);
  });

  it('rolls back event inserts when checkpoint persistence fails', () => {
    expect(() => repository.commitBatch([event()], -1n, 10n)).toThrowError();

    expect(repository.countEvents()).toBe(0);
    expect(repository.getNextBlock(10n)).toBe(10n);
  });

  it('filters, orders, and cursor-paginates stored events', () => {
    repository.commitBatch(
      [
        event(),
        event({
          blockNumber: 13n,
          blockHash: `0x${'13'.padStart(64, '0')}`,
          transactionHash: `0x${'cd'.repeat(32)}`,
          logIndex: 0,
          itemId: 2n,
          creator: '0x3333333333333333333333333333333333333333',
          name: 'second item',
        }),
        event({
          blockNumber: 14n,
          blockHash: `0x${'14'.padStart(64, '0')}`,
          transactionHash: `0x${'ef'.repeat(32)}`,
          logIndex: 1,
          itemId: 3n,
          name: 'third item',
        }),
      ],
      15n,
      10n,
    );

    const firstPage = repository.listEvents({
      creator: event().creator,
      fromBlock: 12n,
      toBlock: 14n,
      sort: 'asc',
      limit: 1,
    });

    expect(firstPage.events.map(({ itemId }) => itemId)).toEqual([1n]);
    expect(firstPage.nextCursor).toEqual({ blockNumber: 12n, logIndex: 3 });
    if (!firstPage.nextCursor) {
      throw new Error('expected first page cursor');
    }

    const secondPage = repository.listEvents({
      creator: event().creator,
      sort: 'asc',
      limit: 2,
      cursor: firstPage.nextCursor,
    });

    expect(secondPage.events.map(({ itemId }) => itemId)).toEqual([3n]);
    expect(secondPage.nextCursor).toBeUndefined();
  });

  it('finds one canonical event by transaction hash and log index', () => {
    const storedEvent = event();
    repository.commitBatch([storedEvent], 13n, 10n);

    expect(
      repository.findEvent(storedEvent.transactionHash, storedEvent.logIndex),
    ).toMatchObject({
      transactionHash: storedEvent.transactionHash,
      logIndex: storedEvent.logIndex,
      itemId: storedEvent.itemId,
    });
  });
});

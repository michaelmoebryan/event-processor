import type { Address, Hex } from 'viem';

import type { AppDatabase } from './database.js';
import type {
  EventPage,
  EventQuery,
  IndexedItemCreatedEvent,
} from '../events/types.js';

interface EventRow {
  chain_id: string;
  contract_address: string;
  block_number: number;
  block_hash: string;
  transaction_hash: string;
  log_index: number;
  item_id: string;
  creator: string;
  name: string;
  created_at: string;
  indexed_at: string;
}

const toDatabaseBlock = (value: bigint): number => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`Block number ${value.toString()} exceeds SQLite range`);
  }
  return number;
};

const mapEvent = (row: EventRow): IndexedItemCreatedEvent => ({
  chainId: BigInt(row.chain_id),
  contractAddress: row.contract_address as Address,
  blockNumber: BigInt(row.block_number),
  blockHash: row.block_hash as Hex,
  transactionHash: row.transaction_hash as Hex,
  logIndex: row.log_index,
  itemId: BigInt(row.item_id),
  creator: row.creator as Address,
  name: row.name,
  createdAt: BigInt(row.created_at),
  indexedAt: row.indexed_at,
});

export class EventRepository {
  private readonly chainId: string;
  private readonly contractAddress: Address;

  public constructor(
    private readonly database: AppDatabase,
    chainId: bigint,
    contractAddress: Address,
  ) {
    this.chainId = chainId.toString();
    this.contractAddress = contractAddress.toLowerCase() as Address;
  }

  public getNextBlock(startBlock: bigint): bigint {
    const existing = this.database
      .prepare(
        `SELECT next_block
         FROM indexer_state
         WHERE chain_id = ? AND contract_address = ?`,
      )
      .get(this.chainId, this.contractAddress) as
      | { next_block: number }
      | undefined;

    if (existing) {
      return BigInt(existing.next_block);
    }

    const now = new Date().toISOString();
    this.database
      .prepare(
        `INSERT INTO indexer_state (
          chain_id,
          contract_address,
          next_block,
          updated_at
        ) VALUES (?, ?, ?, ?)`,
      )
      .run(
        this.chainId,
        this.contractAddress,
        toDatabaseBlock(startBlock),
        now,
      );
    return startBlock;
  }

  public commitBatch(
    events: IndexedItemCreatedEvent[],
    nextBlock: bigint,
    startBlock: bigint,
  ): void {
    const insertEvent = this.database.prepare(
      `INSERT OR IGNORE INTO item_created_events (
        chain_id,
        contract_address,
        block_number,
        block_hash,
        transaction_hash,
        log_index,
        item_id,
        creator,
        name,
        created_at,
        indexed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const updateCheckpoint = this.database.prepare(
      `INSERT INTO indexer_state (
        chain_id,
        contract_address,
        next_block,
        updated_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT (chain_id, contract_address)
      DO UPDATE SET
        next_block = excluded.next_block,
        updated_at = excluded.updated_at`,
    );

    const commit = this.database.transaction(() => {
      const indexedAt = new Date().toISOString();
      for (const item of events) {
        insertEvent.run(
          this.chainId,
          this.contractAddress,
          toDatabaseBlock(item.blockNumber),
          item.blockHash.toLowerCase(),
          item.transactionHash.toLowerCase(),
          item.logIndex,
          item.itemId.toString(),
          item.creator.toLowerCase(),
          item.name,
          item.createdAt.toString(),
          indexedAt,
        );
      }

      updateCheckpoint.run(
        this.chainId,
        this.contractAddress,
        toDatabaseBlock(nextBlock),
        indexedAt,
      );
    });

    if (this.getNextBlock(startBlock) > nextBlock) {
      throw new Error('Checkpoint cannot move backwards');
    }
    commit();
  }

  public countEvents(): number {
    const row = this.database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM item_created_events
         WHERE chain_id = ? AND contract_address = ?`,
      )
      .get(this.chainId, this.contractAddress) as { count: number };
    return row.count;
  }

  public listEvents(query: EventQuery): EventPage {
    const clauses = ['chain_id = ?', 'contract_address = ?'];
    const parameters: Array<string | number> = [
      this.chainId,
      this.contractAddress,
    ];

    if (query.creator) {
      clauses.push('creator = ?');
      parameters.push(query.creator.toLowerCase());
    }
    if (query.itemId !== undefined) {
      clauses.push('item_id = ?');
      parameters.push(query.itemId.toString());
    }
    if (query.fromBlock !== undefined) {
      clauses.push('block_number >= ?');
      parameters.push(toDatabaseBlock(query.fromBlock));
    }
    if (query.toBlock !== undefined) {
      clauses.push('block_number <= ?');
      parameters.push(toDatabaseBlock(query.toBlock));
    }
    if (query.cursor) {
      const comparator = query.sort === 'asc' ? '>' : '<';
      clauses.push(
        `(block_number ${comparator} ? OR
          (block_number = ? AND log_index ${comparator} ?))`,
      );
      const cursorBlock = toDatabaseBlock(query.cursor.blockNumber);
      parameters.push(cursorBlock, cursorBlock, query.cursor.logIndex);
    }

    const direction = query.sort === 'asc' ? 'ASC' : 'DESC';
    parameters.push(query.limit + 1);
    const rows = this.database
      .prepare(
        `SELECT *
         FROM item_created_events
         WHERE ${clauses.join(' AND ')}
         ORDER BY block_number ${direction}, log_index ${direction}
         LIMIT ?`,
      )
      .all(...parameters) as EventRow[];

    const hasMore = rows.length > query.limit;
    if (hasMore) {
      rows.pop();
    }
    const events = rows.map(mapEvent);
    const lastEvent = events.at(-1);

    return {
      events,
      ...(hasMore && lastEvent
        ? {
            nextCursor: {
              blockNumber: lastEvent.blockNumber,
              logIndex: lastEvent.logIndex,
            },
          }
        : {}),
    };
  }

  public findEvent(
    transactionHash: Hex,
    logIndex: number,
  ): IndexedItemCreatedEvent | undefined {
    const row = this.database
      .prepare(
        `SELECT *
         FROM item_created_events
         WHERE chain_id = ?
           AND contract_address = ?
           AND transaction_hash = ?
           AND log_index = ?`,
      )
      .get(
        this.chainId,
        this.contractAddress,
        transactionHash.toLowerCase(),
        logIndex,
      ) as EventRow | undefined;

    return row ? mapEvent(row) : undefined;
  }
}

import { setTimeout as sleep } from 'node:timers/promises';

import type { Address, Hex } from 'viem';

import type { EventRepository } from '../db/eventRepository.js';
import type { IndexedItemCreatedEvent } from '../events/types.js';

export interface DecodedItemCreatedLog {
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
  itemId: bigint;
  creator: Address;
  name: string;
  createdAt: bigint;
}

export interface ChainClient {
  getChainId(): Promise<bigint>;
  getBytecode(address: Address): Promise<Hex | undefined>;
  getBlockNumber(): Promise<bigint>;
  getItemCreatedLogs(
    address: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<DecodedItemCreatedLog[]>;
}

export interface IndexerStatus {
  state: 'starting' | 'healthy' | 'retrying' | 'degraded' | 'failed';
  consecutiveFailures: number;
  latestBlock: bigint | null;
  safeHead: bigint | null;
  lastIndexedBlock: bigint | null;
  lastError: string | null;
}

export interface SyncResult {
  latestBlock: bigint;
  safeHead: bigint | null;
  lastIndexedBlock: bigint | null;
  indexedEvents: number;
}

interface EventIndexerOptions {
  client: ChainClient;
  repository: EventRepository;
  chainId: bigint;
  contractAddress: Address;
  startBlock: bigint;
  confirmations: bigint;
  blockChunkSize: bigint;
  pollIntervalMs: number;
}

const minimum = (left: bigint, right: bigint): bigint =>
  left < right ? left : right;

export const retryDelayMs = (
  pollIntervalMs: number,
  consecutiveFailures: number,
): number => {
  const exponent = Math.max(0, consecutiveFailures - 1);
  return Math.min(pollIntervalMs * 2 ** exponent, 60_000);
};

export class EventIndexer {
  private readonly client: ChainClient;
  private readonly repository: EventRepository;
  private readonly chainId: bigint;
  private readonly contractAddress: Address;
  private readonly startBlock: bigint;
  private readonly confirmations: bigint;
  private readonly blockChunkSize: bigint;
  private readonly pollIntervalMs: number;
  private syncPromise: Promise<SyncResult> | undefined;

  private status: IndexerStatus = {
    state: 'starting',
    consecutiveFailures: 0,
    latestBlock: null,
    safeHead: null,
    lastIndexedBlock: null,
    lastError: null,
  };

  public constructor(options: EventIndexerOptions) {
    this.client = options.client;
    this.repository = options.repository;
    this.chainId = options.chainId;
    this.contractAddress = options.contractAddress;
    this.startBlock = options.startBlock;
    this.confirmations = options.confirmations;
    this.blockChunkSize = options.blockChunkSize;
    this.pollIntervalMs = options.pollIntervalMs;
  }

  public async validate(): Promise<void> {
    const actualChainId = await this.client.getChainId();
    if (actualChainId !== this.chainId) {
      throw new Error(
        `Expected chain ${this.chainId.toString()} but RPC returned ${actualChainId.toString()}`,
      );
    }

    const bytecode = await this.client.getBytecode(this.contractAddress);
    if (!bytecode || bytecode === '0x') {
      throw new Error(`No contract bytecode found at ${this.contractAddress}`);
    }
  }

  public async syncOnce(): Promise<SyncResult> {
    if (this.syncPromise) {
      return this.syncPromise;
    }

    const operation = this.performSync();
    this.syncPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.syncPromise === operation) {
        this.syncPromise = undefined;
      }
    }
  }

  private async performSync(): Promise<SyncResult> {
    const latestBlock = await this.client.getBlockNumber();
    const safeHead =
      latestBlock >= this.confirmations
        ? latestBlock - this.confirmations
        : null;
    let nextBlock = this.repository.getNextBlock(this.startBlock);
    let indexedEvents = 0;

    if (safeHead !== null) {
      while (nextBlock <= safeHead) {
        const toBlock = minimum(nextBlock + this.blockChunkSize - 1n, safeHead);
        const logs = await this.client.getItemCreatedLogs(
          this.contractAddress,
          nextBlock,
          toBlock,
        );
        const events = logs.map<IndexedItemCreatedEvent>((log) => ({
          chainId: this.chainId,
          contractAddress: this.contractAddress,
          ...log,
        }));

        this.repository.commitBatch(events, toBlock + 1n, this.startBlock);
        indexedEvents += events.length;
        nextBlock = toBlock + 1n;
      }
    }

    const lastIndexedBlock =
      nextBlock > this.startBlock ? nextBlock - 1n : null;
    this.status = {
      state: 'healthy',
      consecutiveFailures: 0,
      latestBlock,
      safeHead,
      lastIndexedBlock,
      lastError: null,
    };

    return {
      latestBlock,
      safeHead,
      lastIndexedBlock,
      indexedEvents,
    };
  }

  public async runCycle(): Promise<boolean> {
    try {
      await this.syncOnce();
      return true;
    } catch (error) {
      const consecutiveFailures = this.status.consecutiveFailures + 1;
      this.status = {
        ...this.status,
        state: consecutiveFailures >= 5 ? 'degraded' : 'retrying',
        consecutiveFailures,
        lastError:
          error instanceof Error ? error.message : 'Unknown indexer error',
      };
      return false;
    }
  }

  public async start(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const succeeded = await this.runCycle();
      const delay = succeeded
        ? this.pollIntervalMs
        : retryDelayMs(this.pollIntervalMs, this.status.consecutiveFailures);

      try {
        await sleep(delay, undefined, { signal });
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        throw error;
      }
    }
  }

  public getStatus(): IndexerStatus {
    return { ...this.status };
  }

  public markStartupFailure(error: unknown): void {
    this.status = {
      ...this.status,
      state: 'failed',
      lastError:
        error instanceof Error ? error.message : 'Unknown startup error',
    };
  }
}

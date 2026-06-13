import type { Address, Hex } from 'viem';

export interface IndexedItemCreatedEvent {
  chainId: bigint;
  contractAddress: Address;
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
  itemId: bigint;
  creator: Address;
  name: string;
  createdAt: bigint;
  indexedAt?: string;
}

export interface EventCursor {
  blockNumber: bigint;
  logIndex: number;
}

export interface EventQuery {
  creator?: Address;
  itemId?: bigint;
  fromBlock?: bigint;
  toBlock?: bigint;
  sort: 'asc' | 'desc';
  limit: number;
  cursor?: EventCursor;
}

export interface EventPage {
  events: IndexedItemCreatedEvent[];
  nextCursor?: EventCursor;
}

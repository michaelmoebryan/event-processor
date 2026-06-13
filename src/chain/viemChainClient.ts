import {
  createPublicClient,
  http,
  parseAbiItem,
  type Address,
  type Hex,
} from 'viem';

import type {
  ChainClient,
  DecodedItemCreatedLog,
} from '../indexer/eventIndexer.js';

export const itemCreatedEvent = parseAbiItem(
  'event ItemCreated(uint256 indexed itemId, address indexed creator, string name, uint256 createdAt)',
);

interface RawItemCreatedLog {
  blockNumber: bigint | null;
  blockHash: Hex | null;
  transactionHash: Hex | null;
  logIndex: number | null;
  args: {
    itemId: bigint;
    creator: Address;
    name: string;
    createdAt: bigint;
  };
}

export interface ViemPublicClient {
  getChainId(): Promise<number>;
  getBytecode(parameters: { address: Address }): Promise<Hex | undefined>;
  getBlockNumber(): Promise<bigint>;
  getLogs(parameters: {
    address: Address;
    event: typeof itemCreatedEvent;
    fromBlock: bigint;
    toBlock: bigint;
    strict: true;
  }): Promise<RawItemCreatedLog[]>;
}

export class ViemChainClient implements ChainClient {
  public constructor(private readonly client: ViemPublicClient) {}

  public async getChainId(): Promise<bigint> {
    return BigInt(await this.client.getChainId());
  }

  public getBytecode(address: Address): Promise<Hex | undefined> {
    return this.client.getBytecode({ address });
  }

  public getBlockNumber(): Promise<bigint> {
    return this.client.getBlockNumber();
  }

  public async getItemCreatedLogs(
    address: Address,
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<DecodedItemCreatedLog[]> {
    const logs = await this.client.getLogs({
      address,
      event: itemCreatedEvent,
      fromBlock,
      toBlock,
      strict: true,
    });

    return logs.map((log) => {
      if (
        log.blockNumber === null ||
        log.blockHash === null ||
        log.transactionHash === null ||
        log.logIndex === null
      ) {
        throw new Error('ItemCreated log is missing canonical metadata');
      }

      return {
        blockNumber: log.blockNumber,
        blockHash: log.blockHash,
        transactionHash: log.transactionHash,
        logIndex: log.logIndex,
        itemId: log.args.itemId,
        creator: log.args.creator.toLowerCase() as Address,
        name: log.args.name,
        createdAt: log.args.createdAt,
      };
    });
  }
}

export const createViemChainClient = (rpcUrl: string): ViemChainClient => {
  const publicClient = createPublicClient({
    transport: http(rpcUrl),
  });

  return new ViemChainClient(publicClient);
};

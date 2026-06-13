import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';

import {
  ViemChainClient,
  itemCreatedEvent,
  type ViemPublicClient,
} from '../../src/chain/viemChainClient.js';

const address = '0x1111111111111111111111111111111111111111' as Address;

describe('ViemChainClient', () => {
  it('requests strict ItemCreated logs for the configured range', async () => {
    let request: Record<string, unknown> | undefined;
    const publicClient: ViemPublicClient = {
      getChainId: async () => 31_337,
      getBytecode: async () => '0x6000',
      getBlockNumber: async () => 20n,
      getLogs: async (parameters) => {
        request = parameters;
        return [
          {
            blockNumber: 12n,
            blockHash: `0x${'12'.padStart(64, '0')}` as Hex,
            transactionHash: `0x${'ab'.repeat(32)}` as Hex,
            logIndex: 3,
            args: {
              itemId: 1n,
              creator: '0x2222222222222222222222222222222222222222',
              name: 'first item',
              createdAt: 1_700_000_000n,
            },
          },
        ];
      },
    };

    const client = new ViemChainClient(publicClient);
    const logs = await client.getItemCreatedLogs(address, 10n, 15n);

    expect(request).toEqual({
      address,
      event: itemCreatedEvent,
      fromBlock: 10n,
      toBlock: 15n,
      strict: true,
    });
    expect(logs[0]).toMatchObject({
      blockNumber: 12n,
      logIndex: 3,
      itemId: 1n,
      name: 'first item',
    });
  });

  it('rejects logs missing canonical transaction metadata', async () => {
    const publicClient: ViemPublicClient = {
      getChainId: async () => 31_337,
      getBytecode: async () => '0x6000',
      getBlockNumber: async () => 20n,
      getLogs: async () => [
        {
          blockNumber: 12n,
          blockHash: null,
          transactionHash: null,
          logIndex: null,
          args: {
            itemId: 1n,
            creator: '0x2222222222222222222222222222222222222222',
            name: 'first item',
            createdAt: 1_700_000_000n,
          },
        },
      ],
    };

    const client = new ViemChainClient(publicClient);

    await expect(client.getItemCreatedLogs(address, 10n, 15n)).rejects.toThrow(
      'missing canonical metadata',
    );
  });
});

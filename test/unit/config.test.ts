import { describe, expect, it } from 'vitest';

import { loadConfig } from '../../src/config.js';

const requiredEnvironment = {
  RPC_URL: 'http://127.0.0.1:8545',
  EXPECTED_CHAIN_ID: '31337',
  CONTRACT_ADDRESS: '0x1111111111111111111111111111111111111111',
  START_BLOCK: '10',
};

describe('loadConfig', () => {
  it('loads required values and documented defaults', () => {
    const config = loadConfig(requiredEnvironment);

    expect(config).toEqual({
      rpcUrl: 'http://127.0.0.1:8545',
      expectedChainId: 31_337n,
      contractAddress: '0x1111111111111111111111111111111111111111',
      startBlock: 10n,
      confirmations: 2n,
      blockChunkSize: 2_000n,
      pollIntervalMs: 5_000,
      databasePath: './data/events.sqlite',
      host: '127.0.0.1',
      port: 3_000,
    });
  });

  it('rejects an invalid contract address', () => {
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        CONTRACT_ADDRESS: 'not-an-address',
      }),
    ).toThrow('CONTRACT_ADDRESS');
  });

  it('rejects negative block configuration', () => {
    expect(() =>
      loadConfig({
        ...requiredEnvironment,
        START_BLOCK: '-1',
      }),
    ).toThrow('START_BLOCK');
  });
});

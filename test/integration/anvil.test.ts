import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApplication, type Application } from '../../src/app.js';
import type { AppConfig } from '../../src/config.js';
import { resolveFoundryBinary } from '../../scripts/foundryBinary.js';

const privateKey =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const itemRegistryAbi = parseAbi([
  'function createItem(string name) returns (uint256 itemId)',
]);

const getFreePort = async (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate test port'));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve(port);
        }
      });
    });
  });

const waitFor = async (
  assertion: () => Promise<void>,
  timeoutMs = 10_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw lastError;
};

const waitForRpc = async (rpcUrl: string): Promise<void> => {
  await waitFor(async () => {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_chainId',
        params: [],
      }),
    });
    if (!response.ok) {
      throw new Error('RPC not ready');
    }
  });
};

const deployContract = async (rpcUrl: string): Promise<Address> =>
  new Promise((resolve, reject) => {
    const forge = resolveFoundryBinary('forge');
    const child = spawn(
      forge,
      [
        'script',
        'contracts/script/DeployItemRegistry.s.sol:DeployItemRegistry',
        '--rpc-url',
        rpcUrl,
        '--broadcast',
        '--private-key',
        privateKey,
        '--json',
      ],
      { cwd: process.cwd() },
    );
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`forge script failed: ${errors}`));
        return;
      }

      for (const line of output.trim().split('\n').reverse()) {
        try {
          const parsed = JSON.parse(line) as {
            contract_address?: Address;
          };
          if (parsed.contract_address) {
            resolve(parsed.contract_address.toLowerCase() as Address);
            return;
          }
        } catch {
          // Foundry emits JSON records mixed with diagnostic lines.
        }
      }
      reject(new Error(`Deployment address missing from output: ${output}`));
    });
  });

const mineBlock = async (rpcUrl: string): Promise<void> => {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'anvil_mine',
      params: [1],
    }),
  });
  if (!response.ok) {
    throw new Error('Could not mine Anvil block');
  }
};

describe('Anvil integration', () => {
  let anvil: ChildProcess;
  let application: Application;
  let rpcUrl: string;
  let apiUrl: string;
  let contractAddress: Address;

  beforeAll(async () => {
    const rpcPort = await getFreePort();
    const apiPort = await getFreePort();
    rpcUrl = `http://127.0.0.1:${rpcPort}`;
    apiUrl = `http://127.0.0.1:${apiPort}`;

    anvil = spawn(
      resolveFoundryBinary('anvil'),
      ['--port', rpcPort.toString(), '--chain-id', '31337', '--silent'],
      { cwd: process.cwd() },
    );
    await waitForRpc(rpcUrl);
    contractAddress = await deployContract(rpcUrl);

    const directory = mkdtempSync(join(tmpdir(), 'event-indexer-e2e-'));
    const config: AppConfig = {
      rpcUrl,
      expectedChainId: 31_337n,
      contractAddress,
      startBlock: 1n,
      confirmations: 1n,
      blockChunkSize: 2n,
      pollIntervalMs: 50,
      databasePath: join(directory, 'events.sqlite'),
      host: '127.0.0.1',
      port: apiPort,
    };
    application = createApplication(config, { logger: false });
    await application.start();
  });

  afterAll(async () => {
    await application?.stop();
    anvil?.kill('SIGTERM');
  });

  it('indexes confirmed events and serves them without duplicates', async () => {
    const account = privateKeyToAccount(privateKey);
    const walletClient = createWalletClient({
      account,
      chain: foundry,
      transport: http(rpcUrl),
    });
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl),
    });

    for (const name of ['first item', 'second item']) {
      const hash = await walletClient.writeContract({
        address: contractAddress,
        abi: itemRegistryAbi,
        functionName: 'createItem',
        args: [name],
      });
      await publicClient.waitForTransactionReceipt({ hash });
    }

    await waitFor(async () => {
      const response = await fetch(`${apiUrl}/v1/events?sort=asc&limit=10`);
      const body = (await response.json()) as { data: unknown[] };
      expect(body.data).toHaveLength(1);
    });

    await mineBlock(rpcUrl);

    await waitFor(async () => {
      const response = await fetch(`${apiUrl}/v1/events?sort=asc&limit=10`);
      const body = (await response.json()) as {
        data: Array<{ itemId: string; name: string }>;
      };
      expect(body.data).toMatchObject([
        { itemId: '1', name: 'first item' },
        { itemId: '2', name: 'second item' },
      ]);
    });

    await application.indexer.syncOnce();
    await application.indexer.syncOnce();

    const filteredResponse = await fetch(
      `${apiUrl}/v1/events?itemId=2&sort=asc&limit=10`,
    );
    const filteredBody = (await filteredResponse.json()) as {
      data: Array<{
        itemId: string;
        transactionHash: string;
        logIndex: number;
      }>;
    };
    expect(filteredBody.data).toHaveLength(1);
    expect(filteredBody.data[0]).toMatchObject({
      itemId: '2',
      transactionHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      logIndex: expect.any(Number),
    });
  });
});

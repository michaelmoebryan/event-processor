import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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

import { createApplication, type Application } from '../src/app.js';
import type { AppConfig } from '../src/config.js';
import { resolveFoundryBinary } from './foundryBinary.js';

const privateKey =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const registryAbi = parseAbi([
  'function createItem(string name) returns (uint256 itemId)',
]);
const rpcPort = Number(process.env.DEMO_RPC_PORT ?? 8545);
const apiPort = Number(process.env.DEMO_API_PORT ?? 3000);
const rpcUrl = `http://127.0.0.1:${rpcPort}`;
const apiUrl = `http://127.0.0.1:${apiPort}`;

interface Deployment {
  address: Address;
  blockNumber: bigint;
}

const waitFor = async (
  operation: () => Promise<boolean>,
  description: string,
): Promise<void> => {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      if (await operation()) {
        return;
      }
    } catch {
      // The dependency may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${description}`);
};

const deploy = async (): Promise<Deployment> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      resolveFoundryBinary('forge'),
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
        reject(new Error(`Contract deployment failed: ${errors}`));
        return;
      }

      for (const line of output.trim().split('\n').reverse()) {
        try {
          const record = JSON.parse(line) as {
            contract_address?: Address;
            block_number?: number;
          };
          if (record.contract_address && record.block_number !== undefined) {
            resolve({
              address: record.contract_address.toLowerCase() as Address,
              blockNumber: BigInt(record.block_number),
            });
            return;
          }
        } catch {
          // Foundry emits JSON records mixed with diagnostics.
        }
      }
      reject(new Error('Foundry did not report a deployment address'));
    });
  });

const temporaryDirectory = mkdtempSync(
  join(tmpdir(), 'blockchain-event-indexer-demo-'),
);
let anvil: ChildProcess | undefined;
let application: Application | undefined;
let shuttingDown = false;

const cleanup = async (): Promise<void> => {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await application?.stop();
  anvil?.kill('SIGTERM');
  rmSync(temporaryDirectory, { recursive: true, force: true });
};

try {
  anvil = spawn(
    resolveFoundryBinary('anvil'),
    ['--port', rpcPort.toString(), '--chain-id', '31337', '--silent'],
    { cwd: process.cwd(), stdio: 'ignore' },
  );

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
    return response.ok;
  }, 'Anvil');

  const deployment = await deploy();
  const config: AppConfig = {
    rpcUrl,
    expectedChainId: 31_337n,
    contractAddress: deployment.address,
    startBlock: deployment.blockNumber,
    confirmations: 0n,
    blockChunkSize: 2_000n,
    pollIntervalMs: 250,
    databasePath: join(temporaryDirectory, 'events.sqlite'),
    host: '127.0.0.1',
    port: apiPort,
  };
  application = createApplication(config, { logger: false });
  await application.start();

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

  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    const hash = await walletClient.writeContract({
      address: deployment.address,
      abi: registryAbi,
      functionName: 'createItem',
      args: [name],
    });
    await publicClient.waitForTransactionReceipt({ hash });
  }

  let events: unknown;
  await waitFor(async () => {
    const response = await fetch(`${apiUrl}/v1/events?sort=asc&limit=10`);
    const body = (await response.json()) as { data?: unknown[] };
    if (body.data?.length === 3) {
      events = body;
      return true;
    }
    return false;
  }, 'three indexed events');

  console.log('\nBlockchain event indexer demo is running.\n');
  console.log(`Contract: ${deployment.address}`);
  console.log(`API:      ${apiUrl}`);
  console.log('\nIndexed events:');
  console.log(JSON.stringify(events, null, 2));
  console.log('\nTry:');
  console.log(`curl ${apiUrl}/health`);
  console.log(`curl '${apiUrl}/v1/events?sort=desc&limit=2'`);
  console.log(`curl '${apiUrl}/v1/events?itemId=2'`);
  console.log('\nPress Ctrl+C to stop and remove temporary data.');

  await new Promise<void>((resolve) => {
    const stop = () => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
} finally {
  await cleanup();
}

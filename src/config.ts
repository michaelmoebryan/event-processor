import { isAddress, type Address } from 'viem';

export interface AppConfig {
  rpcUrl: string;
  expectedChainId: bigint;
  contractAddress: Address;
  startBlock: bigint;
  confirmations: bigint;
  blockChunkSize: bigint;
  pollIntervalMs: number;
  databasePath: string;
  host: string;
  port: number;
}

type Environment = Record<string, string | undefined>;

const required = (environment: Environment, key: string): string => {
  const value = environment[key]?.trim();
  if (!value) {
    throw new Error(`${key} is required`);
  }
  return value;
};

const parseBigInt = (value: string, key: string, minimum: bigint): bigint => {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${key} must be a non-negative integer`);
  }

  const parsed = BigInt(value);
  if (parsed < minimum) {
    throw new Error(`${key} must be at least ${minimum.toString()}`);
  }
  return parsed;
};

const parseInteger = (
  value: string,
  key: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number => {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${key} must be an integer`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${key} must be between ${minimum} and ${maximum}`);
  }
  return parsed;
};

export const loadConfig = (
  environment: Environment = process.env,
): AppConfig => {
  const rpcUrl = required(environment, 'RPC_URL');
  try {
    new URL(rpcUrl);
  } catch {
    throw new Error('RPC_URL must be a valid URL');
  }

  const contractAddress = required(environment, 'CONTRACT_ADDRESS');
  if (!isAddress(contractAddress)) {
    throw new Error('CONTRACT_ADDRESS must be a valid Ethereum address');
  }

  return {
    rpcUrl,
    expectedChainId: parseBigInt(
      required(environment, 'EXPECTED_CHAIN_ID'),
      'EXPECTED_CHAIN_ID',
      1n,
    ),
    contractAddress: contractAddress.toLowerCase() as Address,
    startBlock: parseBigInt(
      required(environment, 'START_BLOCK'),
      'START_BLOCK',
      0n,
    ),
    confirmations: parseBigInt(
      environment.CONFIRMATIONS?.trim() || '2',
      'CONFIRMATIONS',
      0n,
    ),
    blockChunkSize: parseBigInt(
      environment.BLOCK_CHUNK_SIZE?.trim() || '2000',
      'BLOCK_CHUNK_SIZE',
      1n,
    ),
    pollIntervalMs: parseInteger(
      environment.POLL_INTERVAL_MS?.trim() || '5000',
      'POLL_INTERVAL_MS',
      1,
    ),
    databasePath: environment.DATABASE_PATH?.trim() || './data/events.sqlite',
    host: environment.HOST?.trim() || '127.0.0.1',
    port: parseInteger(environment.PORT?.trim() || '3000', 'PORT', 1, 65_535),
  };
};

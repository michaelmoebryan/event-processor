import Fastify, { type FastifyInstance } from 'fastify';
import { isAddress, type Address, type Hex } from 'viem';

import type { EventRepository } from '../db/eventRepository.js';
import type {
  EventCursor,
  EventQuery,
  IndexedItemCreatedEvent,
} from '../events/types.js';
import type { IndexerStatus } from '../indexer/eventIndexer.js';

interface StatusProvider {
  getStatus(): IndexerStatus;
}

interface ServerOptions {
  repository: EventRepository;
  statusProvider: StatusProvider;
  chainId: bigint;
  contractAddress: Address;
  startBlock: bigint;
  logger?: boolean;
}

interface ValidationDetail {
  field: string;
  message: string;
}

const serializeQuantity = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

const serializeEvent = (event: IndexedItemCreatedEvent) => ({
  chainId: event.chainId.toString(),
  contractAddress: event.contractAddress,
  blockNumber: event.blockNumber.toString(),
  blockHash: event.blockHash,
  transactionHash: event.transactionHash,
  logIndex: event.logIndex,
  itemId: event.itemId.toString(),
  creator: event.creator,
  name: event.name,
  createdAt: event.createdAt.toString(),
  indexedAt: event.indexedAt ?? null,
});

const encodeCursor = (cursor: EventCursor): string =>
  Buffer.from(
    JSON.stringify({
      blockNumber: cursor.blockNumber.toString(),
      logIndex: cursor.logIndex,
    }),
  ).toString('base64url');

const decodeCursor = (value: string): EventCursor => {
  const parsed = JSON.parse(
    Buffer.from(value, 'base64url').toString('utf8'),
  ) as Record<string, unknown>;

  if (
    typeof parsed.blockNumber !== 'string' ||
    !/^\d+$/.test(parsed.blockNumber) ||
    typeof parsed.logIndex !== 'number' ||
    !Number.isSafeInteger(parsed.logIndex) ||
    parsed.logIndex < 0
  ) {
    throw new Error('invalid cursor payload');
  }

  return {
    blockNumber: BigInt(parsed.blockNumber),
    logIndex: parsed.logIndex,
  };
};

const readString = (
  query: Record<string, unknown>,
  key: string,
): string | undefined => {
  const value = query[key];
  return typeof value === 'string' ? value : undefined;
};

const parseUnsignedBigInt = (
  value: string | undefined,
  field: string,
  details: ValidationDetail[],
): bigint | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!/^\d+$/.test(value)) {
    details.push({ field, message: 'must be a non-negative integer' });
    return undefined;
  }
  return BigInt(value);
};

const parseEventQuery = (
  rawQuery: Record<string, unknown>,
): { query?: EventQuery; details: ValidationDetail[] } => {
  const details: ValidationDetail[] = [];
  const creatorValue = readString(rawQuery, 'creator');
  let creator: Address | undefined;
  if (creatorValue !== undefined) {
    if (!isAddress(creatorValue)) {
      details.push({
        field: 'creator',
        message: 'must be a valid Ethereum address',
      });
    } else {
      creator = creatorValue.toLowerCase() as Address;
    }
  }

  const itemId = parseUnsignedBigInt(
    readString(rawQuery, 'itemId'),
    'itemId',
    details,
  );
  const fromBlock = parseUnsignedBigInt(
    readString(rawQuery, 'fromBlock'),
    'fromBlock',
    details,
  );
  const toBlock = parseUnsignedBigInt(
    readString(rawQuery, 'toBlock'),
    'toBlock',
    details,
  );
  if (fromBlock !== undefined && toBlock !== undefined && toBlock < fromBlock) {
    details.push({
      field: 'toBlock',
      message: 'must be greater than or equal to fromBlock',
    });
  }

  const sortValue = readString(rawQuery, 'sort') ?? 'desc';
  const sort =
    sortValue === 'asc' || sortValue === 'desc' ? sortValue : undefined;
  if (!sort) {
    details.push({ field: 'sort', message: 'must be asc or desc' });
  }

  const limitValue = readString(rawQuery, 'limit') ?? '20';
  const limit = Number(limitValue);
  if (
    !/^\d+$/.test(limitValue) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    details.push({
      field: 'limit',
      message: 'must be between 1 and 100',
    });
  }

  const cursorValue = readString(rawQuery, 'cursor');
  let cursor: EventCursor | undefined;
  if (cursorValue !== undefined) {
    try {
      cursor = decodeCursor(cursorValue);
    } catch {
      details.push({ field: 'cursor', message: 'must be a valid cursor' });
    }
  }

  if (details.length > 0 || !sort) {
    return { details };
  }

  return {
    details,
    query: {
      sort,
      limit,
      ...(creator ? { creator } : {}),
      ...(itemId !== undefined ? { itemId } : {}),
      ...(fromBlock !== undefined ? { fromBlock } : {}),
      ...(toBlock !== undefined ? { toBlock } : {}),
      ...(cursor ? { cursor } : {}),
    },
  };
};

const transactionHashPattern = /^0x[0-9a-fA-F]{64}$/;

export const buildServer = (options: ServerOptions): FastifyInstance => {
  const server = Fastify({ logger: options.logger ?? false });

  server.setErrorHandler((error, _request, reply) => {
    server.log.error(error);
    void reply.status(500).send({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
  });

  server.get('/health', async (_request, reply) => {
    const status = options.statusProvider.getStatus();
    const unavailable =
      status.state === 'degraded' || status.state === 'failed';
    let lag: bigint | null = null;
    if (status.safeHead !== null) {
      if (status.lastIndexedBlock === null) {
        lag =
          status.safeHead >= options.startBlock
            ? status.safeHead - options.startBlock + 1n
            : 0n;
      } else {
        const difference = status.safeHead - status.lastIndexedBlock;
        lag = difference > 0n ? difference : 0n;
      }
    }

    return reply.status(unavailable ? 503 : 200).send({
      status:
        status.state === 'failed' ? 'failed' : unavailable ? 'degraded' : 'ok',
      indexerState: status.state,
      chainId: options.chainId.toString(),
      contractAddress: options.contractAddress,
      latestBlock: serializeQuantity(status.latestBlock),
      safeHead: serializeQuantity(status.safeHead),
      lastIndexedBlock: serializeQuantity(status.lastIndexedBlock),
      lag: serializeQuantity(lag),
      consecutiveFailures: status.consecutiveFailures,
      lastError: status.lastError,
    });
  });

  server.get('/v1/events', async (request, reply) => {
    const parsed = parseEventQuery(request.query as Record<string, unknown>);
    if (!parsed.query) {
      return reply.status(400).send({
        code: 'INVALID_REQUEST',
        message: 'Request validation failed',
        details: parsed.details,
      });
    }

    const page = options.repository.listEvents(parsed.query);
    return {
      data: page.events.map(serializeEvent),
      pagination: {
        nextCursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
      },
    };
  });

  server.get<{
    Params: { transactionHash: string; logIndex: string };
  }>('/v1/events/:transactionHash/:logIndex', async (request, reply) => {
    const details: ValidationDetail[] = [];
    if (!transactionHashPattern.test(request.params.transactionHash)) {
      details.push({
        field: 'transactionHash',
        message: 'must be a 32-byte hexadecimal hash',
      });
    }

    const logIndex = Number(request.params.logIndex);
    if (
      !/^\d+$/.test(request.params.logIndex) ||
      !Number.isSafeInteger(logIndex)
    ) {
      details.push({
        field: 'logIndex',
        message: 'must be a non-negative integer',
      });
    }

    if (details.length > 0) {
      return reply.status(400).send({
        code: 'INVALID_REQUEST',
        message: 'Request validation failed',
        details,
      });
    }

    const event = options.repository.findEvent(
      request.params.transactionHash.toLowerCase() as Hex,
      logIndex,
    );
    if (!event) {
      return reply.status(404).send({
        code: 'EVENT_NOT_FOUND',
        message: 'Event not found',
      });
    }

    return serializeEvent(event);
  });

  return server;
};

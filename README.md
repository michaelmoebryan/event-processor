# Blockchain Event Indexer

A small, production-shaped Ethereum event indexer built to demonstrate Solidity,
RPC integration, durable backfills, idempotent processing, and API design.

The project deploys an `ItemRegistry` contract, indexes its `ItemCreated` events
into SQLite, and exposes the indexed data through a read-only HTTP API.

## Architecture

```mermaid
flowchart LR
  C["ItemRegistry contract"] -->|ItemCreated logs| R["Ethereum JSON-RPC"]
  R --> V["viem chain client"]
  V --> I["confirmation-aware indexer"]
  I -->|atomic batch + checkpoint| D[("SQLite")]
  A["Fastify API"] --> D
  A --> H["health and event queries"]
```

The TypeScript service is a modular monolith. The polling worker, SQLite
repository, and Fastify API run in one process but communicate through small,
testable interfaces. SQLite remains the single durable source of indexed state.

## Five-Minute Demo

Requirements:

- Node.js 24 LTS
- npm

Foundry binaries are installed as project-local npm development dependencies,
so a separate Foundry installation is optional.

```bash
npm install
npm run demo
```

The demo starts Anvil, deploys the contract with a Foundry Solidity script,
creates three items with viem, starts the indexer, waits for the events, and
prints API examples. Press `Ctrl+C` to stop it and remove its temporary data.

## Contract

`ItemRegistry.createItem(string name)` assigns sequential IDs starting at `1`
and emits:

```solidity
event ItemCreated(
    uint256 indexed itemId,
    address indexed creator,
    string name,
    uint256 createdAt
);
```

Names must contain between 1 and 128 UTF-8 bytes. The contract deliberately
does not store item records; the event log is the source consumed by the
indexer.

## Indexing Model

For every cycle, the worker:

1. Reads the latest block from the configured RPC.
2. Computes `safeHead = latestBlock - CONFIRMATIONS`.
3. Loads the next block from SQLite.
4. Requests strict `ItemCreated` logs in configurable block chunks.
5. Inserts events and advances the checkpoint in one SQLite transaction.
6. Polls again after the configured interval.

The event table has a primary key over:

```text
(chain_id, contract_address, transaction_hash, log_index)
```

Repeated backfills and overlapping triggers therefore cannot create duplicate
rows. The worker also shares one in-flight synchronization promise, preventing
parallel range scans inside a process.

RPC failures use capped exponential backoff. Five consecutive failures mark
health as degraded while retries continue.

### Reorganizations

Version 1 reduces reorganization risk by waiting for confirmations and records
each event's block hash for diagnostics. It does not roll back events after a
deep reorganization. Full rollback would require storing every processed block,
finding the common ancestor, deleting orphaned data, and replaying the canonical
chain.

## API

### Health

```http
GET /health
```

Returns chain configuration, latest observed block, safe head, last indexed
block, indexing lag, failure count, and the latest error. Quantities are decimal
strings. A degraded worker or startup validation failure returns `503`.

### Query Events

```http
GET /v1/events
```

Supported query parameters:

| Parameter   | Description                                      |
| ----------- | ------------------------------------------------ |
| `creator`   | Ethereum creator address                         |
| `itemId`    | Exact unsigned item ID                           |
| `fromBlock` | Inclusive lower block bound                      |
| `toBlock`   | Inclusive upper block bound                      |
| `sort`      | `asc` or `desc`; defaults to `desc`              |
| `limit`     | Page size from 1 to 100; defaults to 20          |
| `cursor`    | Opaque cursor returned by the preceding response |

Example:

```bash
curl 'http://127.0.0.1:3000/v1/events?fromBlock=100&sort=asc&limit=25'
```

### Canonical Event Lookup

```http
GET /v1/events/:transactionHash/:logIndex
```

This identifies an Ethereum log by the same transaction-hash/log-index pair
used for idempotency.

Validation failures use:

```json
{
  "code": "INVALID_REQUEST",
  "message": "Request validation failed",
  "details": [{ "field": "limit", "message": "must be between 1 and 100" }]
}
```

## Configuration

Copy `.env.example` to `.env` and set:

| Variable            | Required | Default                |
| ------------------- | -------- | ---------------------- |
| `RPC_URL`           | yes      |                        |
| `EXPECTED_CHAIN_ID` | yes      |                        |
| `CONTRACT_ADDRESS`  | yes      |                        |
| `START_BLOCK`       | yes      |                        |
| `CONFIRMATIONS`     | no       | `2`                    |
| `BLOCK_CHUNK_SIZE`  | no       | `2000`                 |
| `POLL_INTERVAL_MS`  | no       | `5000`                 |
| `DATABASE_PATH`     | no       | `./data/events.sqlite` |
| `HOST`              | no       | `127.0.0.1`            |
| `PORT`              | no       | `3000`                 |

At startup, the service verifies the RPC chain ID and confirms that bytecode
exists at the configured contract address. A failure keeps the health endpoint
available with a `503` response and does not start the worker.

## Manual Local Run

Start Anvil:

```bash
npm run foundry -- anvil
```

Deploy using Anvil's first development key:

```bash
npm run foundry -- forge script \
  contracts/script/DeployItemRegistry.s.sol:DeployItemRegistry \
  --rpc-url http://127.0.0.1:8545 \
  --broadcast \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  --json
```

Put the reported contract address and deployment block into `.env`, then run:

```bash
npm run dev
```

Create an item:

```bash
npm run foundry -- cast send "$CONTRACT_ADDRESS" \
  'createItem(string)' 'portfolio item' \
  --rpc-url "$RPC_URL" \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

The public Anvil key above is only for local development.

## Sepolia

Use a dedicated funded testnet key and never commit it:

```bash
npm run foundry -- forge script \
  contracts/script/DeployItemRegistry.s.sol:DeployItemRegistry \
  --rpc-url "$SEPOLIA_RPC_URL" \
  --broadcast \
  --private-key "$DEPLOYER_PRIVATE_KEY"
```

Add `--verify --etherscan-api-key "$ETHERSCAN_API_KEY"` for optional source
verification. Configure the service with chain ID `11155111`, the deployment
address, the deployment block, and a confirmation depth such as `2`.

## Quality Checks

```bash
npm test
npm run test:integration
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run contract:test
npm run contract:fmt
```

The integration test launches Anvil, deploys through Foundry, emits events,
proves confirmation gating, reruns synchronization for idempotency, and queries
the API over HTTP. GitHub Actions runs all TypeScript, Solidity, and integration
checks without testnet credentials.

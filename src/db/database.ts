import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import Database from 'better-sqlite3';

export type AppDatabase = Database.Database;

const migration = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS indexer_state (
    chain_id TEXT NOT NULL,
    contract_address TEXT NOT NULL,
    next_block INTEGER NOT NULL CHECK (next_block >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chain_id, contract_address)
  );

  CREATE TABLE IF NOT EXISTS item_created_events (
    chain_id TEXT NOT NULL,
    contract_address TEXT NOT NULL,
    block_number INTEGER NOT NULL CHECK (block_number >= 0),
    block_hash TEXT NOT NULL,
    transaction_hash TEXT NOT NULL,
    log_index INTEGER NOT NULL CHECK (log_index >= 0),
    item_id TEXT NOT NULL,
    creator TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    indexed_at TEXT NOT NULL,
    PRIMARY KEY (
      chain_id,
      contract_address,
      transaction_hash,
      log_index
    )
  );

  CREATE INDEX IF NOT EXISTS idx_events_order
    ON item_created_events (
      chain_id,
      contract_address,
      block_number,
      log_index
    );

  CREATE INDEX IF NOT EXISTS idx_events_creator
    ON item_created_events (
      chain_id,
      contract_address,
      creator,
      block_number,
      log_index
    );

  CREATE INDEX IF NOT EXISTS idx_events_item_id
    ON item_created_events (
      chain_id,
      contract_address,
      item_id
    );
`;

export const openDatabase = (path: string): AppDatabase => {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }

  const database = new Database(path);
  database.pragma('foreign_keys = ON');
  database.pragma('journal_mode = WAL');

  const migrate = database.transaction(() => {
    database.exec(migration);
    database
      .prepare(
        `INSERT OR IGNORE INTO schema_migrations (version, applied_at)
         VALUES (1, ?)`,
      )
      .run(new Date().toISOString());
  });
  migrate();

  return database;
};

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { getUserDb } = require('./connection');

const MIGRATIONS = [
  {
    version: 1,
    description: 'Initial schema - all tables created in init, ensure schema_version',
    up: (db) => {
      // Schema version is already set in init, this is a no-op for fresh installs
      // For existing installs that don't have schema_version, set it
      const row = db.prepare("SELECT value FROM config WHERE key = 'schema_version'").get();
      if (!row) {
        db.prepare("INSERT INTO config (key, value) VALUES ('schema_version', '1')").run();
      }
    }
  },
  {
    version: 2,
    description: 'Add definition_en column to dictionary table',
    up: (db) => {
      try {
        // 先 attach dictionary db
        const config = require('../config');
        try {
          db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`);
        } catch (e) { /* already attached */ }

        const cols = db.prepare("PRAGMA dict.table_info(dictionary)").all();
        const hasDefEn = cols.some(c => c.name === 'definition_en');
        if (!hasDefEn) {
          db.exec("ALTER TABLE dict.dictionary ADD COLUMN definition_en TEXT");
          console.log('[MIGRATE] Added definition_en column to dictionary');
        } else {
          console.log('[MIGRATE] definition_en column already exists, skipping');
        }
      } catch (e) {
        // 如果 dictionary.db 不存在或表不存在，跳过（会在 initDictionaryDb 中创建）
        console.log('[MIGRATE] Skipping v2 migration:', e.message);
      }
    }
  },
  {
    version: 3,
    description: 'Add senses column to dictionary table for polysemy support',
    up: (db) => {
      try {
        const config = require('../config');
        try {
          db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`);
        } catch (e) { /* already attached */ }

        const cols = db.prepare("PRAGMA dict.table_info(dictionary)").all();
        const hasSenses = cols.some(c => c.name === 'senses');
        if (!hasSenses) {
          db.exec("ALTER TABLE dict.dictionary ADD COLUMN senses TEXT");
          console.log('[MIGRATE] Added senses column to dictionary');
        } else {
          console.log('[MIGRATE] senses column already exists, skipping');
        }
      } catch (e) {
        console.log('[MIGRATE] Skipping v3 migration:', e.message);
      }
    }
  }
];

function migrate() {
  const db = getUserDb();
  const currentRow = db.prepare("SELECT value FROM config WHERE key = 'schema_version'").get();
  const currentVersion = currentRow ? parseInt(currentRow.value, 10) : 0;
  const targetVersion = config.latestSchema;

  if (currentVersion >= targetVersion) {
    console.log(`[MIGRATE] Schema is up to date (v${currentVersion})`);
    return;
  }

  console.log(`[MIGRATE] Migrating from v${currentVersion} to v${targetVersion}`);

  const applicable = MIGRATIONS.filter(m => m.version > currentVersion && m.version <= targetVersion);
  applicable.sort((a, b) => a.version - b.version);

  const migrateTx = db.transaction(() => {
    for (const migration of applicable) {
      console.log(`[MIGRATE] Applying v${migration.version}: ${migration.description}`);
      migration.up(db);
      db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('schema_version', ?)")
        .run(String(migration.version));
    }
  });

  migrateTx();
  console.log(`[MIGRATE] Migration complete (v${targetVersion})`);
}

module.exports = { migrate };

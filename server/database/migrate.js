const fs = require('fs');
const path = require('path');
const config = require('../config');
const { getUserDb } = require('./connection');

const MIGRATIONS = [
  {
    version: 1,
    description: 'Initial schema - all tables created in init, ensure schema_version',
    up: (db) => {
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
        const config = require('../config');
        try { db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`); } catch (e) { /* attached */ }
        const cols = db.prepare("PRAGMA dict.table_info(dictionary)").all();
        const hasDefEn = cols.some(c => c.name === 'definition_en');
        if (!hasDefEn) {
          db.exec("ALTER TABLE dict.dictionary ADD COLUMN definition_en TEXT");
          console.log('[MIGRATE] Added definition_en column');
        }
      } catch (e) { console.log('[MIGRATE] Skipping v2:', e.message); }
    }
  },
  {
    version: 3,
    description: 'Add senses column to dictionary table',
    up: (db) => {
      try {
        const config = require('../config');
        try { db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`); } catch (e) { /* attached */ }
        const cols = db.prepare("PRAGMA dict.table_info(dictionary)").all();
        const hasSenses = cols.some(c => c.name === 'senses');
        if (!hasSenses) {
          db.exec("ALTER TABLE dict.dictionary ADD COLUMN senses TEXT");
          console.log('[MIGRATE] Added senses column');
        }
      } catch (e) { console.log('[MIGRATE] Skipping v3:', e.message); }
    }
  },
  {
    version: 4,
    description: 'Add exchange, extra, coca_rank, bnc_rank columns; change standard_level to 0-9',
    up: (db) => {
      try {
        const config = require('../config');
        try { db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`); } catch (e) { /* attached */ }
        const cols = db.prepare("PRAGMA dict.table_info(dictionary)").all();
        const colNames = cols.map(c => c.name);
        if (!colNames.includes('exchange')) db.exec("ALTER TABLE dict.dictionary ADD COLUMN exchange TEXT");
        if (!colNames.includes('extra')) db.exec("ALTER TABLE dict.dictionary ADD COLUMN extra TEXT");
        if (!colNames.includes('coca_rank')) db.exec("ALTER TABLE dict.dictionary ADD COLUMN coca_rank INTEGER DEFAULT 0");
        if (!colNames.includes('bnc_rank')) db.exec("ALTER TABLE dict.dictionary ADD COLUMN bnc_rank INTEGER DEFAULT 0");
        // 将 standard_level 1-10 映射到 0-9
        db.exec("UPDATE dict.dictionary SET standard_level = MAX(0, standard_level - 1) WHERE standard_level > 0");
        console.log('[MIGRATE] Added v4 columns and remapped standard_level');
      } catch (e) { console.log('[MIGRATE] v4 error:', e.message); }
    }
  },
  {
    version: 5,
    description: 'Add word_relation table for synonyms/antonyms',
    up: (db) => {
      try {
        const config = require('../config');
        try { db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`); } catch (e) { /* attached */ }
        db.exec(`
          CREATE TABLE IF NOT EXISTS dict.word_relation (
            word_id TEXT NOT NULL,
            relation_type TEXT NOT NULL,
            target_word_id TEXT NOT NULL,
            target_lemma TEXT,
            source TEXT DEFAULT 'manual',
            PRIMARY KEY (word_id, relation_type, target_word_id)
          );
          CREATE INDEX IF NOT EXISTS idx_word_rel_target ON dict.word_relation(target_word_id);
        `);
        console.log('[MIGRATE] Added word_relation table (v5)');
      } catch (e) { console.log('[MIGRATE] v5 error:', e.message); }
    }
  },
  {
    version: 6,
    description: 'Add sw, sort_order, source columns; remove coca_rank, bnc_rank',
    up: (db) => {
      try {
        const config = require('../config');
        try { db.exec(`ATTACH DATABASE '${config.dictionaryDbPath}' AS dict`); } catch (e) { /* attached */ }
        const cols = db.prepare('PRAGMA dict.table_info(dictionary)').all().map(c => c.name);
        if (!cols.includes('sw')) db.exec('ALTER TABLE dict.dictionary ADD COLUMN sw TEXT');
        if (!cols.includes('sort_order')) db.exec('ALTER TABLE dict.dictionary ADD COLUMN sort_order INTEGER DEFAULT 0');
        if (!cols.includes('source')) db.exec('ALTER TABLE dict.dictionary ADD COLUMN source TEXT');
        // 删除旧索引
        try { db.exec('DROP INDEX IF EXISTS idx_dict_coca'); } catch (e) {}
        try { db.exec('DROP INDEX IF EXISTS idx_dict_bnc'); } catch (e) {}
        // 创建新索引
        db.exec('CREATE INDEX IF NOT EXISTS idx_dict_sort ON dict.dictionary(sort_order)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_dict_sw ON dict.dictionary(sw)');
        console.log('[MIGRATE] Added v6 columns (sw, sort_order, source)');
      } catch (e) { console.log('[MIGRATE] v6 error:', e.message); }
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

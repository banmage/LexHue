const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const { initDictionaryDb, initUserDb } = require('./database/connection');
const { migrate } = require('./database/migrate');
const errorHandler = require('./middleware/errorHandler');

// Initialize databases
initDictionaryDb();
initUserDb();
migrate();

// Precompute level test data
const { parse } = require('./services/textParser');
const { batchCalcStrangenessWithLevel } = require('./services/strangeness');
const levelTextRaw = JSON.parse(fs.readFileSync(path.join(__dirname, 'database', 'seed', 'level_texts.json'), 'utf-8'));
const precomputedPath = path.join(__dirname, 'database', 'seed', 'level_texts_precomputed.json');

try {
  fs.accessSync(precomputedPath);
  console.log('[INIT] Level test precomputed data already exists');
} catch {
  console.log('[INIT] Precomputing level test data...');
  const startTime = Date.now();
  const result = levelTextRaw.map(t => {
    const tokens = parse(t.content);
    const wordTokens = tokens.filter(tk => tk.is_word);
    const items = wordTokens.map(tk => ({
      word_id: tk.word_id || null,
      standard_level: tk.standard_level ?? null,
      is_phrase: !!tk.is_phrase_member,
    }));
    const levels = {};
    for (let lv = 1; lv <= 10; lv++) {
      const results = batchCalcStrangenessWithLevel(items, lv);
      levels[lv] = results.map(r => r.strangeness);
    }
    return {
      level: t.level,
      text_id: t.text_id,
      title: t.title,
      content: t.content,
      tokens: tokens.map(tk => ({
        text: tk.text,
        is_word: tk.is_word,
        word_id: tk.word_id,
        lemma: tk.lemma,
        standard_level: tk.standard_level,
        start_char: tk.start_char,
        end_char: tk.end_char,
        is_phrase_member: tk.is_phrase_member,
        phrase_id: tk.phrase_id,
        phrase_text: tk.phrase_text,
      })),
      levels,
    };
  });
  fs.writeFileSync(precomputedPath, JSON.stringify(result, null, 2));
  console.log(`[INIT] Level test precomputed data saved (${((Date.now() - startTime) / 1000).toFixed(1)}s)`);
}

const app = express();

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Static audio files
app.use('/api/audio', express.static(config.audioDir));

// API routes
app.use('/api/config', require('./routes/config'));
app.use('/api/articles', require('./routes/articles'));
app.use('/api/vocab', require('./routes/vocab'));
app.use('/api/tags', require('./routes/tags'));
app.use('/api/dictionary', require('./routes/dictionary'));
app.use('/api/export', require('./routes/export'));
app.use('/api/level-test', require('./routes/levelTest'));
app.use('/api', require('./routes/annotations'));

// Serve client build in production
const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Error handler
app.use(errorHandler);

app.listen(config.port, () => {
  console.log(`[SERVER] LexHue running at http://localhost:${config.port}`);
});

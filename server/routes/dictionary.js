/**
 * Dictionary Routes
 * POST   /api/dictionary/auto-add         - Auto-add word from user selection
 * GET    /api/dictionary/search           - Search dictionary (paginated)
 * GET    /api/dictionary/:word_id         - Get word detail
 * POST   /api/dictionary                  - Add new dictionary entry
 * PUT    /api/dictionary/:word_id         - Update dictionary entry
 * DELETE /api/dictionary/:word_id         - Delete dictionary entry
 */

const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { getUserDbWithAttach } = require('../database/connection');
const { findLemma, addWordToDict, fetchFromFreeDictionary, lookupInDict, getLemmaMap, ruleBasedStrip } = require('../services/lemmatizer');
const { invalidateCaches } = require('../services/textParser');
const { addLemmaMapping, generateInflectedForms } = require('../services/lemmaHelper');

/**
 * Clean inflected word to get a cleaner form for API lookup.
 * 
 * Strategy: Be conservative! Only strip obvious affixes.
 * - Possessive 's: neighbor's → neighbor
 * - Common suffixes only if the base form is likely valid
 * 
 * We do NOT blindly strip -s plural endings because many words 
 * end in -s legitimately (physics, diabetes, bus, etc.)
 */
function cleanWordForApi(word) {
  let cleaned = word.toLowerCase();
  
  // Step 1: Remove possessive markers ONLY
  // neighbor's → neighbor, friend's → friend
  if (cleaned.endsWith("'s")) {
    return cleaned.slice(0, -2);
  }
  
  // friends' → friends (remove apostrophe, keep s)
  if (cleaned.endsWith("s'")) {
    return cleaned.slice(0, -2) + 's';
  }
  
  // Handle standalone apostrophe at end (malformed input like "neighbor'")
  if (cleaned.endsWith("'")) {
    return cleaned.slice(0, -1);
  }
  
  // Step 2: Remove common suffixes ONLY for verb/adjective forms
  // These are safe because they indicate word class, not just letter patterns
  const suffixPatterns = [
    { suffix: 'ness$', replacement: '' },      // happiness → happy
    { suffix: 'ment$', replacement: '' },      // development → develop  
    { suffix: 'tion$', replacement: 'e' },     // action → act
    { suffix: 'sion$', replacement: 'e' },     // decision → decide
    { suffix: 'ing$', replacement: '' },      // running → run
    { suffix: 'ed$', replacement: '' },       // walked → walk
    { suffix: 'ly$', replacement: '' },       // happily → happy
    { suffix: 'ful$', replacement: '' },        // beautiful → beautif...
    { suffix: 'less$', replacement: '' },      // homeless → home
    { suffix: 'able$', replacement: '' },      // readable → read
    { suffix: 'ible$', replacement: '' },     // terrible → terrib...
  ];
  
  for (const { suffix, replacement } of suffixPatterns) {
    const regex = new RegExp(suffix);
    if (regex.test(cleaned)) {
      const base = cleaned.replace(new RegExp(suffix), replacement);
      // Only return if base is at least 3 chars (to avoid edge cases)
      if (base.length >= 3) {
        return base;
      }
    }
  }
  
  // Step 3: Handle -es plural ONLY for common verb forms
  // watches → watch, boxes → box
  // But NOT for words that look like they might be legitimate standalone words
  if (cleaned.endsWith('es') && cleaned.length > 5) {
    const base = cleaned.slice(0, -2);
    // Only strip -es if base is at least 4 chars and doesn't look unusual
    // e.g., "games" → "gam" (bad), "watches" → "watch" (good)
    if (base.length >= 4 && !/[aeiou]{2}$/.test(base)) {
      // Avoid stripping from words that end in vowel+consonant patterns
      // This is heuristic and imperfect
      return base;
    }
  }
  
  // For -s plural: DO NOT blindly strip!
  // "physics", "diabetes", "bus" are valid words, not plurals
  // Only strip if we have strong reason to believe it's a plural
  // For now, return the original word - let API/dict decide
  
  return cleaned;
}

/**
 * Conservative lemma lookup: only checks lemma_map and direct dictionary lookup.
 * Does NOT apply ruleBasedStrip (which can incorrectly strip -s from words like "physics").
 *
 * Returns { lemma, dictEntry, method } where dictEntry may be null if the lemma
 * is known (via lemma_map) but not yet in the local dictionary.
 * Returns null only if no mapping is known and word is not in dictionary.
 */
function findLemmaConservative(word) {
  const lower = word.toLowerCase();
  const lemmaMap = getLemmaMap();

  // Step 1: Check lemma_map (irregular forms: was → be, children → child, running → run)
  if (lemmaMap.has(lower)) {
    const lemma = lemmaMap.get(lower);
    const dictEntry = lookupInDict(lemma);
    // Return even if dictEntry is null — caller will use the known lemma for API lookup
    return { lemma, dictEntry, method: 'lemma_map' };
  }

  // Step 2: Check dictionary directly (word might already be a lemma)
  const directEntry = lookupInDict(lower);
  if (directEntry) {
    return { lemma: lower, dictEntry: directEntry, method: 'direct' };
  }

  return null;
}

/**
 * Estimate standard level for an unknown word based on heuristics.
 */
function estimateStandardLevel(word) {
  const w = word.toLowerCase();
  if (w.length <= 3) return 2;
  if (w.length <= 4) return 3;

  const highLevelSuffixes = ['tion','sion','ment','ness','ity','ance','ence','ous','ive','ize','ise','ify','able','ible','al','ial','ical','phy','ogy','ics','ism','ist','dom','ship','hood'];
  for (const suffix of highLevelSuffixes) {
    if (w.endsWith(suffix) && w.length > suffix.length + 2) return 6;
  }

  const midSuffixes = ['ful','less','like','wise','ward','wards','ways','ock','ly','en'];
  for (const suffix of midSuffixes) {
    if (w.endsWith(suffix) && w.length > suffix.length + 2) return 5;
  }

  if (w.length >= 10) return 7;
  if (w.length >= 8) return 6;
  return 5;
}

// POST /api/dictionary/auto-add - Auto-add a word from user selection
// Priority: lemma_map → local dictionary → API (if online) → ruleBasedStrip → add new
router.post('/auto-add', async (req, res, next) => {
  try {
    const { word, strangeness, auto_fill } = req.body;
    if (!word) {
      const err = new Error('word is required'); err.type = 'validation'; throw err;
    }

    const lower = word.toLowerCase();

    // =========================================================================
    // STEP 1: Conservative lookup (lemma_map + direct dictionary lookup)
    // Does NOT apply ruleBasedStrip to avoid incorrect stripping like physics → physic
    // =========================================================================
    const conservativeResult = findLemmaConservative(lower);

    if (conservativeResult && conservativeResult.dictEntry) {
      // Found in local dictionary - return directly (works offline)
      const entry = conservativeResult.dictEntry;
      return res.json({
        success: true,
        data: {
          word_id: entry.word_id,
          lemma: entry.lemma,
          standard_level: entry.standard_level,
          coca_rank: entry.coca_rank || 0,
          method: conservativeResult.method,
          already_existed: true,
          translation: entry.translation,
          definition_en: entry.definition_en,
          phonetic: entry.phonetic_us || entry.phonetic_uk,
          phonetic_us: entry.phonetic_us,
          phonetic_uk: entry.phonetic_uk,
          pos: entry.pos,
        },
        error: null,
      });
    }

    // =========================================================================
    // STEP 2: Not found locally - try Free Dictionary API (if online)
    // If lemma_map gave us a known lemma (e.g., running → run), use the lemma
    // for API lookup instead of the inflected form.
    // =========================================================================
    let apiData = null;
    if (auto_fill) {
      // Use known lemma from lemma_map if available, otherwise use original word
      const wordForApi = (conservativeResult && conservativeResult.lemma)
        ? conservativeResult.lemma
        : lower;
      apiData = await fetchFromFreeDictionary(wordForApi);
    }

    if (apiData) {
      // API found the word - check if it's already in local dictionary
      const db = getUserDbWithAttach();
      const apiWordEntry = db.prepare('SELECT * FROM dict.dictionary WHERE lemma = ? COLLATE NOCASE').get(apiData.word);

      if (apiWordEntry) {
        // API word exists in local dict - update with fresh API data and return
        db.prepare(
          'UPDATE dict.dictionary SET translation = COALESCE(?, translation), definition_en = COALESCE(?, definition_en), pos = COALESCE(?, pos), phonetic_us = COALESCE(?, phonetic_us), phonetic_uk = COALESCE(?, phonetic_uk), example_sentences = COALESCE(?, example_sentences) WHERE word_id = ?'
        ).run(apiData.translation, apiData.definition_en, apiData.pos, apiData.phonetic_us, apiData.phonetic_uk, apiData.example_sentences ? JSON.stringify(apiData.example_sentences) : null, apiWordEntry.word_id);

        // Auto-register inflected forms: original word + generated forms → lemma
        autoRegisterInflections(lower, apiWordEntry.lemma);

        return res.json({
          success: true,
          data: {
            word_id: apiWordEntry.word_id,
            lemma: apiWordEntry.lemma,
            standard_level: apiWordEntry.standard_level,
            method: 'api_matched',
            already_existed: true,
            translation: apiData.translation || apiWordEntry.translation,
            definition_en: apiData.definition_en || apiWordEntry.definition_en,
            phonetic: apiData.phonetic || apiWordEntry.phonetic_us || apiWordEntry.phonetic_uk,
            phonetic_us: apiData.phonetic_us || apiWordEntry.phonetic_us,
            phonetic_uk: apiData.phonetic_uk || apiWordEntry.phonetic_uk,
            pos: apiData.pos || apiWordEntry.pos,
            all_pos: apiData.all_pos || (apiWordEntry.pos ? [apiWordEntry.pos] : []),
            example_sentences: apiData.example_sentences || apiWordEntry.example_sentences,
          },
          error: null,
        });
      }

      // API word not in local dict - add it as new entry
      const entryData = {
        lemma: apiData.word,
        pos: apiData.pos || null,
        translation: apiData.translation || null,
        definition_en: apiData.definition_en || null,
        standard_level: estimateStandardLevel(apiData.word),
      };
      const newEntry = addWordToDict(entryData);
      invalidateCaches();

      // Auto-register inflected forms: original word + generated forms → lemma
      autoRegisterInflections(lower, apiData.word);

      // Update with phonetic info if available
      if (apiData.phonetic_us || apiData.phonetic_uk || apiData.example_sentences) {
        db.prepare(`
          UPDATE dict.dictionary
          SET phonetic_us = COALESCE(?, phonetic_us),
              phonetic_uk = COALESCE(?, phonetic_uk),
              example_sentences = COALESCE(?, example_sentences)
          WHERE word_id = ?
        `).run(
          apiData.phonetic_us,
          apiData.phonetic_uk,
          apiData.example_sentences ? JSON.stringify(apiData.example_sentences) : null,
          newEntry.word_id
        );
      }

      return res.json({
        success: true,
        data: {
          word_id: newEntry.word_id,
          lemma: newEntry.lemma,
          standard_level: newEntry.standard_level,
          method: 'api_new',
          already_existed: false,
          auto_filled: true,
          translation: apiData.translation,
          definition_en: apiData.definition_en,
          phonetic: apiData.phonetic,
          phonetic_us: apiData.phonetic_us,
          phonetic_uk: apiData.phonetic_uk,
          pos: apiData.pos,
          all_pos: apiData.all_pos || [],
          example_sentences: apiData.example_sentences,
        },
        error: null,
      });
    }

    // =========================================================================
    // STEP 3: Not found locally and API unavailable/failed
    // Apply ruleBasedStrip and cleanWordForApi as last resort
    // =========================================================================

    // First try cleanWordForApi for possessive forms (neighbor's → neighbor)
    const cleanedWord = cleanWordForApi(lower);
    if (cleanedWord !== lower) {
      const db = getUserDbWithAttach();
      const cleanedEntry = db.prepare('SELECT * FROM dict.dictionary WHERE lemma = ? COLLATE NOCASE').get(cleanedWord);
      if (cleanedEntry) {
        // Auto-register possessive forms
        autoRegisterInflections(lower, cleanedEntry.lemma);

        return res.json({
          success: true,
          data: {
            word_id: cleanedEntry.word_id,
            lemma: cleanedEntry.lemma,
            standard_level: cleanedEntry.standard_level,
            method: 'possessive_cleaned',
            already_existed: true,
            translation: cleanedEntry.translation,
            phonetic: cleanedEntry.phonetic_us || cleanedEntry.phonetic_uk,
            phonetic_us: cleanedEntry.phonetic_us,
            phonetic_uk: cleanedEntry.phonetic_uk,
            pos: cleanedEntry.pos,
          },
          error: null,
        });
      }
    }

    // Try ruleBasedStrip for common suffixes (running → run, watched → watch)
    const candidates = ruleBasedStrip(lower);
    for (const candidate of candidates) {
      const db = getUserDbWithAttach();
      const dictEntry = db.prepare('SELECT * FROM dict.dictionary WHERE lemma = ? COLLATE NOCASE').get(candidate);
      if (dictEntry) {
        // Auto-register inflected forms
        autoRegisterInflections(lower, dictEntry.lemma);

        return res.json({
          success: true,
          data: {
            word_id: dictEntry.word_id,
            lemma: dictEntry.lemma,
            standard_level: dictEntry.standard_level,
            method: 'rule_stripped',
            already_existed: true,
            translation: dictEntry.translation,
            phonetic: dictEntry.phonetic_us || dictEntry.phonetic_uk,
            phonetic_us: dictEntry.phonetic_us,
            phonetic_uk: dictEntry.phonetic_uk,
            pos: dictEntry.pos,
          },
          error: null,
        });
      }
    }

    // =========================================================================
    // STEP 4: Still not found - add as new word with best guess lemma
    // =========================================================================
    const bestLemma = candidates.length > 0 ? candidates[0] : (cleanedWord !== lower ? cleanedWord : lower);
    const entryData = {
      lemma: bestLemma,
      pos: null,
      translation: null,
      standard_level: estimateStandardLevel(bestLemma),
    };
    const entry = addWordToDict(entryData);
    invalidateCaches();

    // Auto-register inflected forms for the new entry
    if (bestLemma !== lower) {
      autoRegisterInflections(lower, bestLemma);
    }

    res.json({
      success: true,
      data: {
        word_id: entry.word_id,
        lemma: entry.lemma,
        standard_level: entry.standard_level,
        method: candidates.length > 0 ? 'rule_derived_new' : (cleanedWord !== lower ? 'cleaned_new' : 'raw'),
        already_existed: false,
        auto_filled: false,
        translation: null,
        phonetic: null,
        phonetic_us: null,
        phonetic_uk: null,
        pos: null,
      },
      error: null,
    });
  } catch (e) {
    next(e);
  }
});

// GET /api/dictionary/search - Search with pagination
router.get('/search', (req, res, next) => {
  try {
    const { q = '', page = 1, limit = 30, level, sort = 'freq' } = req.query;
    const db = getUserDbWithAttach();
    const qLower = q.toLowerCase();

    let sql = 'SELECT d.word_id, d.lemma, d.pos, d.translation, d.definition_en, d.standard_level, d.sort_order FROM dict.dictionary d';
    let countSql = 'SELECT COUNT(*) as cnt FROM dict.dictionary d';
    const params = [];

    // 搜索条件：用 LOWER() 替代 COLLATE NOCASE 以走索引
    if (q) {
      sql += ' WHERE (LOWER(d.lemma) LIKE ? OR LOWER(d.word_id) LIKE ?)';
      countSql += ' WHERE (LOWER(d.lemma) LIKE ? OR LOWER(d.word_id) LIKE ?)';
      params.push(`%${qLower}%`, `%${qLower}%`);
    }

    if (level) {
      const levelClause = q ? ' AND' : ' WHERE';
      sql += `${levelClause} d.standard_level = ?`;
      countSql += `${levelClause} d.standard_level = ?`;
      params.push(parseInt(level, 10));
    }

    const countRow = db.prepare(countSql).get(...params);
    let total = countRow ? countRow.cnt : 0;

    // 排序：精确匹配优先，然后按词频或字母顺序
    if (q) {
      if (sort === 'alpha') {
        sql += ' ORDER BY (CASE WHEN LOWER(d.lemma) = ? THEN 0 ELSE 1 END), LOWER(d.lemma)';
      } else {
        sql += ' ORDER BY (CASE WHEN LOWER(d.lemma) = ? THEN 0 ELSE 1 END), d.sort_order ASC, LOWER(d.lemma)';
      }
      params.push(qLower);
    } else {
      if (sort === 'alpha') {
        sql += ' ORDER BY LOWER(d.lemma)';
      } else {
        sql += ' ORDER BY d.sort_order ASC, LOWER(d.lemma)';
      }
    }
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    sql += ` LIMIT ${parseInt(limit, 10)} OFFSET ${offset}`;

    let rows = db.prepare(sql).all(...params);

    // 如果搜索结果为空，且搜索词在 lemma_map 中有映射，则用映射后的词再搜一次
    if (rows.length === 0 && q) {
      const { getLemmaMap } = require('../services/lemmatizer');
      const lemmaMapData = getLemmaMap();
      const mappedLemma = lemmaMapData.get(qLower);
      if (mappedLemma) {
        const mappedLower = mappedLemma.toLowerCase();
        let sql2 = 'SELECT d.word_id, d.lemma, d.pos, d.translation, d.definition_en, d.standard_level, d.sort_order FROM dict.dictionary d WHERE (LOWER(d.lemma) LIKE ? OR LOWER(d.word_id) LIKE ?)';
        let countSql2 = 'SELECT COUNT(*) as cnt FROM dict.dictionary d WHERE (LOWER(d.lemma) LIKE ? OR LOWER(d.word_id) LIKE ?)';
        const params2 = [`%${mappedLower}%`, `%${mappedLower}%`];
        if (level) {
          sql2 += ' AND d.standard_level = ?';
          countSql2 += ' AND d.standard_level = ?';
          params2.push(parseInt(level, 10));
        }
        if (sort === 'alpha') {
          sql2 += ' ORDER BY LOWER(d.lemma)';
        } else {
          sql2 += ' ORDER BY d.sort_order ASC, LOWER(d.lemma)';
        }
        const countRow2 = db.prepare(countSql2).get(...params2);
        total = countRow2 ? countRow2.cnt : 0;
        const offset2 = (parseInt(page, 10) - 1) * parseInt(limit, 10);
        sql2 += ` LIMIT ${parseInt(limit, 10)} OFFSET ${offset2}`;
        rows = db.prepare(sql2).all(...params2);
      }
    }

    res.json({ success: true, data: { items: rows, total, page: parseInt(page, 10), limit: parseInt(limit, 10) }, error: null });
  } catch (e) {
    next(e);
  }
});

// GET /api/dictionary/youdao?word=xxx - 从有道获取中文释义
router.get('/youdao', async (req, res, next) => {
  try {
    const { word } = req.query;
    if (!word) {
      const err = new Error('word is required'); err.type = 'validation'; throw err;
    }
    const { fetchFromYoudao } = require('../services/youdao');
    const result = await fetchFromYoudao(word);
    res.json({ success: true, data: result, error: null });
  } catch (e) {
    next(e);
  }
});

// GET /api/dictionary/:word_id - Get word detail
router.get('/:word_id', (req, res, next) => {
  try {
    const db = getUserDbWithAttach();

    let row = db.prepare('SELECT word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, sort_order, collocations, example_sentences FROM dict.dictionary WHERE word_id = ?').get(req.params.word_id);

    if (!row) {
      row = db.prepare('SELECT word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, sort_order, collocations, example_sentences FROM dict.dictionary WHERE lemma = ? COLLATE NOCASE').get(req.params.word_id);
    }

    if (!row) {
      const err = new Error('Word not found in dictionary'); err.type = 'not_found'; throw err;
    }

    if (row.collocations) { try { row.collocations = JSON.parse(row.collocations); } catch (e) { /* keep raw */ } }
    if (row.example_sentences) { try { row.example_sentences = JSON.parse(row.example_sentences); } catch (e) { /* keep raw */ } }

    // Query synonyms and antonyms
    const relations = db.prepare(
      'SELECT wr.relation_type, wr.target_word_id, wr.target_lemma, d.pos, d.translation ' +
      'FROM dict.word_relation wr ' +
      'LEFT JOIN dict.dictionary d ON d.word_id = wr.target_word_id ' +
      'WHERE wr.word_id = ?'
    ).all(row.word_id);

    row.synonyms = relations.filter(r => r.relation_type === 'synonym').map(r => ({
      word_id: r.target_word_id,
      lemma: r.target_lemma || r.target_word_id,
      pos: r.pos,
      translation: r.translation,
    }));
    row.antonyms = relations.filter(r => r.relation_type === 'antonym').map(r => ({
      word_id: r.target_word_id,
      lemma: r.target_lemma || r.target_word_id,
      pos: r.pos,
      translation: r.translation,
    }));

    const userRecord = db.prepare('SELECT * FROM user_vocab WHERE word_id = ?').get(row.word_id);
    if (userRecord) {
      row.user_strangeness = userRecord.custom_strangeness;
      row.user_vocab = userRecord;
    }

    res.json({ success: true, data: row, error: null });
  } catch (e) {
    next(e);
  }
});

// POST /api/dictionary - Add new entry
router.post('/', (req, res, next) => {
  try {
    const { word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, collocations, example_sentences } = req.body;

    if (!lemma || standard_level === undefined) {
      const err = new Error('lemma and standard_level are required'); err.type = 'validation'; throw err;
    }
    if (standard_level < 0 || standard_level > 9) {
      const err = new Error('standard_level must be between 0 and 9'); err.type = 'validation'; throw err;
    }

    const db = getUserDbWithAttach();
    const id = word_id || lemma.toLowerCase();

    const existing = db.prepare('SELECT word_id FROM dict.dictionary WHERE word_id = ?').get(id);
    if (existing) {
      const err = new Error('word_id already exists'); err.type = 'conflict'; throw err;
    }

    const collocationsStr = Array.isArray(collocations) ? JSON.stringify(collocations) : (collocations || '[]');
    const exampleSentencesStr = Array.isArray(example_sentences) ? JSON.stringify(example_sentences) : (example_sentences || '[]');
    db.prepare('INSERT INTO dict.dictionary (word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, collocations, example_sentences) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, lemma, pos || null, translation || null, definition_en || null, phonetic_us || null, phonetic_uk || null, standard_level, collocationsStr, exampleSentencesStr);

    const row = db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(id);
    invalidateCaches();
    res.json({ success: true, data: row, error: null });
  } catch (e) {
    next(e);
  }
});

// PUT /api/dictionary/:word_id - Update entry
router.put('/:word_id', (req, res, next) => {
  try {
    const db = getUserDbWithAttach();

    const existing = db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(req.params.word_id);
    if (!existing) { const err = new Error('Word not found in dictionary'); err.type = 'not_found'; throw err; }

    const { lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, collocations, example_sentences } = req.body;

    if (standard_level !== undefined && (standard_level < 0 || standard_level > 9)) {
      const err = new Error('standard_level must be between 0 and 9'); err.type = 'validation'; throw err;
    }

    const collocationsStr = collocations !== undefined ? (Array.isArray(collocations) ? JSON.stringify(collocations) : collocations) : existing.collocations;
    const exampleSentencesStr = example_sentences !== undefined ? (Array.isArray(example_sentences) ? JSON.stringify(example_sentences) : example_sentences) : existing.example_sentences;

    db.prepare('UPDATE dict.dictionary SET lemma = COALESCE(?, lemma), pos = COALESCE(?, pos), translation = COALESCE(?, translation), definition_en = COALESCE(?, definition_en), phonetic_us = COALESCE(?, phonetic_us), phonetic_uk = COALESCE(?, phonetic_uk), standard_level = COALESCE(?, standard_level), collocations = ?, example_sentences = ? WHERE word_id = ?')
      .run(lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, standard_level, collocationsStr, exampleSentencesStr, req.params.word_id);

    const row = db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(req.params.word_id);
    invalidateCaches();
    res.json({ success: true, data: row, error: null });
  } catch (e) {
    next(e);
  }
});

// DELETE /api/dictionary/:word_id - Delete entry
router.delete('/:word_id', (req, res, next) => {
  try {
    const db = getUserDbWithAttach();
    const existing = db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(req.params.word_id);
    if (!existing) { const err = new Error('Word not found in dictionary'); err.type = 'not_found'; throw err; }

    db.prepare('DELETE FROM dict.dictionary WHERE word_id = ?').run(req.params.word_id);
    invalidateCaches();
    res.json({ success: true, data: { deleted: true }, error: null });
  } catch (e) {
    next(e);
  }
});

module.exports = router;

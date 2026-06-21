/**
 * Lemmatizer Service
 * English word lemmatization with rule-based suffix stripping + irregular form lookup.
 *
 * Strategy:
 * 1. Check lemma_map (irregular forms)
 * 2. Apply rule-based suffix stripping
 * 3. Check dictionary for resulting lemma
 */

const { getUserDbWithAttach } = require('../database/connection');

// Cache for lemma map
let _lemmaMap = null;

function getLemmaMap() {
  if (!_lemmaMap) {
    const fs = require('fs');
    const path = require('path');
    const seedDir = path.join(__dirname, '..', 'database', 'seed');
    const data = JSON.parse(fs.readFileSync(path.join(seedDir, 'lemma_map.json'), 'utf-8'));
    _lemmaMap = new Map();
    for (const entry of data) {
      _lemmaMap.set(entry.inflected_form.toLowerCase(), entry.lemma);
    }
  }
  return _lemmaMap;
}

/**
 * Look up a word in the dictionary by lemma
 */
function lookupInDict(lemma) {
  const db = getUserDbWithAttach();
  return db.prepare(
    'SELECT word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, static_frequency, standard_level, coca_rank, bnc_rank, collocations, example_sentences, senses FROM dict.dictionary WHERE lemma = ? COLLATE NOCASE'
  ).get(lemma) || null;
}

/**
 * Rule-based suffix stripping for English words.
 * Returns array of candidate lemmas (most likely first).
 */
function ruleBasedStrip(word) {
  const w = word.toLowerCase();
  const candidates = [];

  // -ies → -y (e.g., carries → carry, cities → city)
  if (w.endsWith('ies') && w.length > 4) {
    candidates.push(w.slice(0, -3) + 'y');
  }

  // -ied → -y (e.g., carried → carry)
  if (w.endsWith('ied') && w.length > 4) {
    candidates.push(w.slice(0, -3) + 'y');
  }

  // -ying → -y (e.g., carrying → carry) — but also -ying → -ie (dying → die)
  if (w.endsWith('ying') && w.length > 5) {
    candidates.push(w.slice(0, -3) + 'y');
    candidates.push(w.slice(0, -3) + 'ie');
  }

  // -ing (e.g., running → run, making → make)
  if (w.endsWith('ing') && w.length > 4) {
    const base = w.slice(0, -3);
    candidates.push(base);           // making → mak (not great)
    candidates.push(base + 'e');     // making → make
    if (base.length > 2) {
      // doubled consonant: running → run
      const lastChar = base[base.length - 1];
      const secondLast = base[base.length - 2];
      if (lastChar === secondLast && !'aeiou'.includes(lastChar)) {
        candidates.push(base.slice(0, -1)); // running → run
      }
    }
  }

  // -ed (e.g., walked → walk, wanted → want)
  if (w.endsWith('ed') && w.length > 3) {
    const base = w.slice(0, -2);
    candidates.push(base);           // walked → walk
    candidates.push(base + 'e');     // hoped → hope
    if (base.length > 2) {
      const lastChar = base[base.length - 1];
      const secondLast = base[base.length - 2];
      if (lastChar === secondLast && !'aeiou'.includes(lastChar)) {
        candidates.push(base.slice(0, -1)); // stopped → stop
      }
    }
  }

  // -er (comparative: bigger → big, player → play)
  if (w.endsWith('er') && w.length > 3) {
    const base = w.slice(0, -2);
    candidates.push(base);
    candidates.push(base + 'e');
    if (base.length > 2) {
      const lastChar = base[base.length - 1];
      const secondLast = base[base.length - 2];
      if (lastChar === secondLast && !'aeiou'.includes(lastChar)) {
        candidates.push(base.slice(0, -1));
      }
    }
  }

  // -est (superlative: biggest → big)
  if (w.endsWith('est') && w.length > 4) {
    const base = w.slice(0, -3);
    candidates.push(base);
    candidates.push(base + 'e');
    if (base.length > 2) {
      const lastChar = base[base.length - 1];
      const secondLast = base[base.length - 2];
      if (lastChar === secondLast && !'aeiou'.includes(lastChar)) {
        candidates.push(base.slice(0, -1));
      }
    }
  }

  // -ly (adverb: quickly → quick, happily → happy)
  if (w.endsWith('ly') && w.length > 3) {
    const base = w.slice(0, -2);
    candidates.push(base);
    if (base.endsWith('i')) {
      candidates.push(base.slice(0, -1) + 'y'); // happily → happy
    }
  }

  // -ness (noun: happiness → happy)
  if (w.endsWith('ness') && w.length > 5) {
    const base = w.slice(0, -4);
    candidates.push(base);
    if (base.endsWith('i')) {
      candidates.push(base.slice(0, -1) + 'y');
    }
  }

  // -ment (noun: development → develop)
  if (w.endsWith('ment') && w.length > 5) {
    candidates.push(w.slice(0, -4));
  }

  // -tion/-sion (noun: action → act, decision → decide)
  if (w.endsWith('tion') && w.length > 5) {
    const base = w.slice(0, -4);
    candidates.push(base);
    candidates.push(base + 'e'); // creation → create
  }
  if (w.endsWith('sion') && w.length > 5) {
    const base = w.slice(0, -4);
    candidates.push(base);
    candidates.push(base + 'de'); // decision → decide
    candidates.push(base + 'te'); // conversion → convert
  }

  // -ity (noun: ability → able)
  if (w.endsWith('ity') && w.length > 4) {
    const base = w.slice(0, -3);
    candidates.push(base);
    candidates.push(base + 'e'); // ability → able
  }

  // -ful (adjective: beautiful → beauty — reverse is hard, skip)
  // -less (adjective: homeless → home)
  if (w.endsWith('less') && w.length > 5) {
    candidates.push(w.slice(0, -4));
  }

  // -es (boxes → box, watches → watch, buses → bus)
  if (w.endsWith('es') && w.length > 3) {
    const base = w.slice(0, -2);
    candidates.push(base);
    if (w.endsWith('shes') || w.endsWith('ches') || w.endsWith('xes') || w.endsWith('zes') || w.endsWith('ses')) {
      candidates.push(w.slice(0, -1)); // buses → bus
    }
  }

  // -s (cats → cat)
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 2) {
    candidates.push(w.slice(0, -1));
  }

  return candidates;
}

/**
 * Try to find the lemma for a word.
 * Returns { lemma, dictEntry, method } or null.
 *
 * @param {string} word - The inflected word
 * @returns {{ lemma: string, dictEntry: object|null, method: string }|null}
 */
function findLemma(word) {
  const lower = word.toLowerCase();

  // Step 0: Clean possessive forms before any processing
  // neighbor's → neighbor, friend's → friend, friends' → friends
  let cleaned = lower;
  if (cleaned.endsWith("'s")) {
    cleaned = cleaned.slice(0, -2);
  } else if (cleaned.endsWith("s'")) {
    cleaned = cleaned.slice(0, -2) + 's';
  } else if (cleaned.endsWith("'")) {
    cleaned = cleaned.slice(0, -1);
  }

  const lemmaMap = getLemmaMap();

  // Step 1: Check lemma_map (irregular forms) - use cleaned word
  const mapKey = lemmaMap.has(cleaned) ? cleaned : (lemmaMap.has(lower) ? lower : null);
  if (mapKey) {
    const lemma = lemmaMap.get(mapKey);
    const dictEntry = lookupInDict(lemma);
    if (dictEntry) {
      return { lemma, dictEntry, method: 'lemma_map' };
    }
  }

  // Step 2: Check dictionary directly (cleaned word might already be a lemma)
  const directEntry = lookupInDict(cleaned);
  if (directEntry) {
    return { lemma: cleaned, dictEntry: directEntry, method: 'direct' };
  }

  // Step 2b: Also try original lower (in case it was cleaned incorrectly)
  if (cleaned !== lower) {
    const lowerDirectEntry = lookupInDict(lower);
    if (lowerDirectEntry) {
      return { lemma: lower, dictEntry: lowerDirectEntry, method: 'direct' };
    }
  }

  // Step 3: Rule-based suffix stripping
  const candidates = ruleBasedStrip(cleaned);
  for (const candidate of candidates) {
    const dictEntry = lookupInDict(candidate);
    if (dictEntry) {
      // Auto-register: save the inflected form → lemma mapping for future lookups
      try {
        const { addLemmaMapping } = require('./lemmaHelper');
        addLemmaMapping(cleaned, candidate);
        if (lower !== cleaned) addLemmaMapping(lower, candidate);
      } catch (e) { /* non-critical */ }
      return { lemma: candidate, dictEntry, method: 'rule' };
    }
  }

  // Step 3b: If no candidate found in dict, return the first candidate
  // with dictEntry=null (useful for auto-add to use the derived lemma)
  if (candidates.length > 0) {
    return { lemma: candidates[0], dictEntry: null, method: 'rule_nodict' };
  }

  // Step 4: Try the word itself as lemma (might be in dict with different casing)
  const selfEntry = lookupInDict(lower);
  if (selfEntry) {
    return { lemma: lower, dictEntry: selfEntry, method: 'self' };
  }

  return null;
}

/**
 * Add a new word to the dictionary.
 * Returns the created entry.
 */
function addWordToDict({ lemma, pos = null, translation = null, definition_en = null, standard_level = 5, senses = null }) {
  const db = getUserDbWithAttach();
  const id = lemma.toLowerCase();

  const existing = db.prepare('SELECT word_id FROM dict.dictionary WHERE word_id = ?').get(id);
  if (existing) {
    return db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(id);
  }

  const sensesStr = senses ? JSON.stringify(senses) : null;

  db.prepare(
    'INSERT INTO dict.dictionary (word_id, lemma, pos, translation, definition_en, phonetic_us, phonetic_uk, static_frequency, standard_level, collocations, example_sentences, senses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, lemma, pos, translation, definition_en, null, null, 0, standard_level, '[]', '[]', sensesStr);

  return db.prepare('SELECT * FROM dict.dictionary WHERE word_id = ?').get(id);
}

/**
 * Fetch word details from Free Dictionary API (https://dictionaryapi.dev/)
 * Returns structured data or null if not found.
 */
async function fetchFromFreeDictionary(word) {
  try {
    const response = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
    if (!response.ok) return null;
    
    const data = await response.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    
    const entry = data[0];
    
    // Extract phonetic
    let phonetic = entry.phonetic || '';
    if (!phonetic && entry.phonetics && entry.phonetics.length > 0) {
      phonetic = entry.phonetics.find(p => p.text)?.text || '';
    }
    
    // Extract US/UK phonetics
    let phonetic_us = null, phonetic_uk = null;
    if (entry.phonetics) {
      for (const p of entry.phonetics) {
        if (p.text) {
          if (p.audio && p.audio.includes('-us')) phonetic_us = p.text;
          else if (p.audio && p.audio.includes('-uk')) phonetic_uk = p.text;
          else if (!phonetic_us && p.audio) phonetic_us = p.text;
        }
      }
    }
    
    // Extract ALL meanings grouped by POS
    // Each sense: { pos, definitions: [{definition, example, synonyms, antonyms}] }
    const allSenses = [];
    if (entry.meanings && entry.meanings.length > 0) {
      for (const meaning of entry.meanings) {
        const sense = {
          pos: meaning.partOfSpeech,
          definitions: [],
        };
        if (meaning.definitions) {
          for (const def of meaning.definitions) {
            sense.definitions.push({
              definition: def.definition || '',
              example: def.example || null,
              synonyms: def.synonyms || [],
              antonyms: def.antonyms || [],
            });
          }
        }
        allSenses.push(sense);
      }
    }

    // Determine the primary POS using a priority heuristic
    // Priority: verb > noun > adjective > adverb > pronoun > preposition > conjunction > other
    const posPriority = ['verb', 'noun', 'adjective', 'adverb', 'pronoun', 'preposition', 'conjunction', 'determiner', 'interjection', 'exclamation'];
    let primaryPos = null;
    let primaryDefinition = null;

    for (const priority of posPriority) {
      const sense = allSenses.find(s => s.pos === priority);
      if (sense && sense.definitions.length > 0) {
        primaryPos = sense.pos;
        primaryDefinition = sense.definitions[0].definition;
        break;
      }
    }

    // Fallback: use first available
    if (!primaryPos && allSenses.length > 0) {
      primaryPos = allSenses[0].pos;
      primaryDefinition = allSenses[0].definitions[0]?.definition || null;
    }

    // Build combined definition_en: primary first, then others
    const definitionParts = [];
    if (primaryDefinition) {
      definitionParts.push(primaryDefinition);
    }
    for (const sense of allSenses) {
      if (sense.pos !== primaryPos && sense.definitions.length > 0) {
        const def = sense.definitions[0].definition;
        if (def && !definitionParts.includes(def)) {
          definitionParts.push(`[${sense.pos}] ${def}`);
        }
      }
    }
    const combinedDefinition = definitionParts.join('; ') || null;

    // Extract example sentences (up to 3, from all senses)
    const exampleSentences = [];
    for (const sense of allSenses) {
      for (const def of sense.definitions) {
        if (def.example && exampleSentences.length < 3) {
          exampleSentences.push(def.example);
        }
      }
    }

    // Collect all unique POS tags
    const allPos = [...new Set(allSenses.map(s => s.pos).filter(Boolean))];

    return {
      word: entry.word,
      phonetic: phonetic || null,
      phonetic_us: phonetic_us || null,
      phonetic_uk: phonetic_uk || null,
      pos: primaryPos || null,
      all_pos: allPos,
      definition_en: combinedDefinition,
      primary_definition: primaryDefinition,
      senses: allSenses,
      example_sentences: exampleSentences.length > 0 ? exampleSentences : null,
    };
  } catch (e) {
    console.error('Free Dictionary API error:', e.message);
    return null;
  }
}

module.exports = {
  findLemma,
  addWordToDict,
  ruleBasedStrip,
  lookupInDict,
  getLemmaMap,
  fetchFromFreeDictionary,
};

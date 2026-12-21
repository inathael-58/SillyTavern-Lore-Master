import test from 'node:test';
import assert from 'node:assert/strict';
import {
    detectFormat, readLorebook, mergeBooks, toWorld, cleanKeys, titleParts, splitCategory, categorize, CATEGORY_KEY, ORIG_TITLE_KEY, ORG_FALLBACK, organizePlanRequest, parseOrganizePlan, organizeSystem, parseOrganizeReply, organizeRequest, keyMatches, firingKey,
    simulate, diagnose, diagnoseLensStats, condenseBurnScore, applyChanges, overCap, capVsConstants, estTokens, LOGIC, POSITION, GENERIC_WORDS, AMBIGUOUS_NAME_WORDS, findDeadLogicIssues,
    entryStatus, entriesOf, freeUid, newEntry, keyWarnings, entryWarnings, entryMatches, positionShort, bookStats, SORTS,
    parseJsonLoose, normalizeThaiText, properNames, collectNames, deriveNames, nameRequest, parseNameReply, entrySuggestions, preferThaiKey, vetThaiKey, toNegativeLookaheadKey, glossaryLines, glossaryContent, parseGlossary, upsertGlossaryList,
    isGlossary, pickGlossary, CONDENSE_PROMPTS, detectCondenseKind, condenseRequest, condenseBudget, validateCondensed, cleanCondensed, LONG_TOKENS,
    textLanguage, entryLanguage, wantsTranslation, orderForTranslation, translateRequest, translateBudget, parseTranslation, applyTranslation, namesFor,
    keyScanner, trimToLimits, wouldFire, cardFromPng, keyPlan, expectedLoad, turnSlots, delayed,
    LAUNCH_DEFAULT, normLaunchLook, normTopLook, normMenuLook, cleanImage, cleanEmoji,
    ENTRY_DEFAULTS, GLOSSARY_FLAG, GLOSSARY_TITLE, matchEntries, updatedEntry, entryChanges, planUpdate, applyUpdate, previewUpdateTriggers, textDiff,
    REMOVED_KEYS_KEY, noteRemovedKeys, clearRemovedKeys, sameValue,
} from '../lib.js';

/** A JanitorAI export entry, with the fields their files carry. */
const jan = (id, comment, key, content, extra = {}) => ({
    activationMode: 'standard', activationScript: '', case_sensitive: false, category: 'other', comment, constant: false,
    content, depth: 4, enabled: true, extensions: {}, groupWeight: 100, id, inclusionGroupRaw: '', insertion_order: (id + 1) * 100,
    key, keyMatchPriority: false, keysecondary: [], keysecondaryRaw: '', keysRaw: key.join(', '), matchWholeWords: true,
    minMessages: 0, name: '', prioritizeInclusion: false, priority: id + 1, probability: 100, selectiveLogic: 0, tags: [],
    keywordsRaw: key.join(', '), ...extra,
});

test('detectFormat tells the formats apart', () => {
    assert.equal(detectFormat([jan(0, 'A', ['a'], 'x')]), 'janitor');
    assert.equal(detectFormat({ entries: { 0: { key: [] } } }), 'st');
    assert.equal(detectFormat({ name: 'b', entries: [{ keys: ['a'], content: 'x' }] }), 'charbook');
    assert.equal(detectFormat({ spec: 'chara_card_v2', data: { name: 'C', character_book: { entries: [] } } }), 'card');
    assert.equal(detectFormat({ type: 'risu' }), 'risu');
    assert.equal(detectFormat([1, 2]), null);
    assert.equal(detectFormat('x'), null);
});

test('JanitorAI entries become SillyTavern entries', () => {
    const { format, entries } = readLorebook([
        jan(0, 'Weld / Garrick Voss', ['Weld', 'Garrick Voss'], 'armor', { minMessages: 3, probability: 60, prioritizeInclusion: true, inclusionGroupRaw: 'villains' }),
        jan(1, 'Off', ['x'], 'y', { enabled: false, keysecondary: ['night'], selectiveLogic: 2 }),
    ], { defaultPosition: POSITION.atDepth });
    assert.equal(format, 'janitor');
    const [a, b] = entries;
    assert.deepEqual(a.key, ['Weld', 'Garrick Voss']);
    assert.equal(a.comment, 'Weld / Garrick Voss');
    assert.equal(a.position, POSITION.atDepth);
    assert.equal(a.depth, 4);
    assert.equal(a.order, 100);
    assert.equal(a.delay, 3);
    assert.equal(a.probability, 60);
    assert.equal(a.useProbability, true);
    assert.equal(a.group, 'villains');
    assert.equal(a.groupOverride, true);
    assert.equal(a.matchWholeWords, true);
    assert.equal(a.caseSensitive, null);
    assert.equal(a.selective, false);
    assert.equal(b.disable, true);
    assert.equal(b.selective, true);
    assert.equal(b.selectiveLogic, LOGIC.NOT_ANY);
});

test('character_book entries keep their extensions; card files are read too', () => {
    const book = { name: 'Book', entries: [{ keys: ['Noel'], content: 'c', insertion_order: 5, position: 'after_char', extensions: { prevent_recursion: true, depth: 2 } }] };
    const r = readLorebook(book);
    assert.equal(r.name, 'Book');
    assert.equal(r.entries[0].position, POSITION.after);
    assert.equal(r.entries[0].preventRecursion, true);
    assert.equal(r.entries[0].depth, 2);
    const card = readLorebook({ data: { name: 'Card', character_book: { entries: [{ keys: 'a, b', content: 'c' }] } } });
    assert.equal(card.format, 'card');
    assert.equal(card.name, 'Card');
    assert.deepEqual(card.entries[0].key, ['a', 'b']);
    assert.throws(() => readLorebook({ hello: 1 }));
});

test('SillyTavern books keep every field and their order', () => {
    const r = readLorebook({ entries: { 5: { uid: 5, displayIndex: 1, key: ['b'], content: 'B', sticky: 2 }, 2: { uid: 2, displayIndex: 0, key: ['a'], content: 'A' } } });
    assert.deepEqual(r.entries.map(e => e.content), ['A', 'B']);
    assert.equal(r.entries[1].sticky, 2);
});

test('cleanKeys splits pasted lists, strips quotes and repeats, leaves regex alone', () => {
    assert.deepEqual(cleanKeys(['Noel, noel-sama', ' "Rook" ', 'noel', '', '/a,b/i']), ['Noel', 'noel-sama', 'Rook', '/a,b/i']);
});

test('titleParts splits the usual separators', () => {
    assert.deepEqual(titleParts('Weld / Garrick Voss'), ['Weld', 'Garrick Voss']);
    assert.deepEqual(titleParts('Marc Ellis — Point Guard'), ['Marc Ellis', 'Point Guard']);
});

test('keyMatches follows SillyTavern: whole words for Latin, Thai matches inside words', () => {
    assert.ok(keyMatches('Meet at the park.', 'Park', { wholeWords: true }));
    assert.ok(!keyMatches('He parked the car.', 'Park', { wholeWords: true }));
    assert.ok(keyMatches('He parked the car.', 'Park', { wholeWords: false }));
    assert.ok(keyMatches('ของโนเอลดังขึ้น', 'โนเอล', { wholeWords: true }));
    assert.ok(keyMatches('Eli Mercer shoots', 'eli mercer', { wholeWords: true }));
    assert.ok(!keyMatches('Park', 'park', { caseSensitive: true }));
    assert.ok(keyMatches('room 404', '/\\d{3}/', {}));
});

test('secondary key logic', () => {
    const e = { key: ['Noel'], keysecondary: ['night'], selective: true, selectiveLogic: LOGIC.AND_ANY };
    assert.equal(firingKey(e, 'Noel at night'), 'Noel');
    assert.equal(firingKey(e, 'Noel at noon'), null);
    assert.equal(firingKey({ ...e, selectiveLogic: LOGIC.NOT_ANY }, 'Noel at noon'), 'Noel');
});

test('simulate follows recursion and stops at prevent/exclude', () => {
    const es = readLorebook([
        jan(0, 'A', ['Alpha'], 'Alpha knows Beta.'),
        jan(1, 'B', ['Beta'], 'Beta fears Gamma.'),
        jan(2, 'C', ['Gamma'], 'Gamma.'),
        jan(3, 'K', ['zzz'], 'always', { constant: true }),
    ]).entries;
    const r = simulate(es, 'Alpha arrives', { recursive: true, wholeWords: true });
    assert.deepEqual(r.hits.map(h => `${h.entry.comment}${h.step}`), ['A1', 'K1', 'B2', 'C3']);
    assert.equal(simulate(es, 'Alpha arrives', { recursive: false }).hits.length, 2);
    es[0].preventRecursion = true;
    assert.equal(simulate(es, 'Alpha arrives', { recursive: true }).hits.length, 2);
    es[0].preventRecursion = false;
    es[1].excludeRecursion = true;
    assert.equal(simulate(es, 'Alpha arrives', { recursive: true }).hits.length, 2);
});

function sampleBooks() {
    const villains = { name: 'Villains', entries: readLorebook([
        jan(0, 'Dead Air / Renee Mercer', ['Dead Air', 'Renee Mercer', 'Renee', 'Mercer', 'Park'], 'Cody hates her. Eli Mercer once met her.'),
        jan(1, 'The Rail Crew', ['The Rail Crew', 'Switch', 'Ticket'], 'Smugglers. Cody tracks them. Dead Air helps them.'),
    ]).entries };
    const npcs = { name: 'NPC', entries: readLorebook([
        jan(0, 'Eli Mercer', ['Eli', 'Eli Mercer', '#2'], 'Cody\'s teammate.'),
        jan(1, 'Cody Dawson', ['Cody Dawson', 'Cody', 'campus'], 'The hero.'),
        jan(2, 'Marc Ellis', ['Marc Ellis', 'Marc'], 'Captain. Cody trusts him. Long text '.repeat(3)),
        jan(3, 'Empty', [], 'never fires'),
    ]).entries };
    const team = { name: 'Team', entries: readLorebook([jan(0, 'Marc Ellis — Point Guard', ['Marc Ellis', '#4'], 'Point guard.')]).entries };
    return mergeBooks([villains, npcs, team]);
}

test('mergeBooks gives fresh uids and remembers the source', () => {
    const all = sampleBooks();
    assert.deepEqual(all.map(e => e.uid), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(all[2]._src, 'NPC');
});

test('diagnose finds the problems an imported book has', () => {
    const all = sampleBooks();
    const issues = diagnose(all, { names: { char: 'Cody Dawson', user: 'Kim' }, recursive: true, wholeWords: true });
    const by = Object.fromEntries(issues.map(i => [i.id, i]));
    assert.ok(by.everywhere.changes.some(c => c.key === 'Cody' && c.checked));
    assert.ok(by.generic.changes.some(c => c.key === '#2'));
    assert.ok(by.generic.changes.some(c => c.key === 'campus'));
    assert.ok(by.generic.changes.some(c => c.key === 'Switch'));
    assert.ok(by.generic.changes.some(c => c.key === 'Park'));
    const clash = by.clash.changes.find(c => c.key === 'Mercer');
    assert.ok(clash?.checked, 'surname clash is ticked');
    assert.ok(by.clash.changes.every(c => c.key !== 'Eli'), 'a key is not a clash with its own name');
    const dupe = by.dupes.changes[0];
    assert.equal(dupe.op, 'merge');
    assert.equal(all.find(e => e.uid === dupe.uid).comment, 'Marc Ellis — Point Guard');
    assert.ok(by.recursion);
    assert.ok(by.nokeys.changes[0].label.includes('Empty'));
    assert.ok(by.thai);
    assert.equal(issues[0].severity, 'high');
});

test('applyChanges carries out fixes and merges duplicates', () => {
    const all = sampleBooks();
    const issues = diagnose(all, { names: { char: 'Cody Dawson' }, recursive: true, wholeWords: true });
    const fixed = applyChanges(all, issues.flatMap(i => i.changes.filter(c => c.checked)));
    assert.equal(fixed.length, all.length - 1);
    const marc = fixed.find(e => e.comment === 'Marc Ellis');
    assert.ok(marc.content.includes('Point guard.'));
    assert.ok(!marc.key.includes('#4'));
    assert.ok(!diagnose(fixed, { recursive: true, wholeWords: true }).some(i => i.id === 'recursion'), 'no recursion chain left');
    assert.ok(!fixed.find(e => e.comment === 'Cody Dawson').key.includes('Cody'));
    assert.deepEqual(all.find(e => e.comment === 'Cody Dawson').key, ['Cody Dawson', 'Cody', 'campus'], 'input is not changed');
    // after fixing, the same text triggers fewer entries
    const text = 'Cody walks across campus to the arena with Eli Mercer.';
    const o = { recursive: true, wholeWords: true, names: { char: 'Cody Dawson' } };
    assert.ok(simulate(fixed, text, o).hits.length < simulate(all, text, o).hits.length);
});

test('chained merges follow the entry that was merged away', () => {
    const es = [{ uid: 0, comment: 'A', key: ['a'], content: 'A' }, { uid: 1, comment: 'B', key: ['b'], content: 'B' }, { uid: 2, comment: 'C', key: ['c'], content: 'C' }];
    const out = applyChanges(es, [{ op: 'merge', uid: 1, into: 2 }, { op: 'merge', uid: 0, into: 1 }]);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].key, ['c', 'b', 'a']);
});

test('constant overload is reported without blindly auto-ticking constants off', () => {
    const es = readLorebook([0, 1, 2, 3].map(i => jan(i, `C${i}`, [`k${i}`], 'x'.repeat(100 * (i + 1)), { constant: true }))).entries;
    const issue = diagnose(es, {}).find(i => i.id === 'constant');
    assert.equal(issue.severity, 'high');
    assert.deepEqual(issue.changes.map(c => c.checked), [false, false, false, false]);
});

test('Risu decorators are found and stripped', () => {
    const es = readLorebook({ entries: [{ keys: ['x'], content: '@@depth 0\n@@role system\nReal text' }] }).entries;
    const issue = diagnose(es, {}).find(i => i.id === 'foreign');
    assert.equal(applyChanges(es, issue.changes)[0].content, 'Real text');
});

test('toWorld writes a SillyTavern world, drops internal fields, can prefix the source', () => {
    const w = toWorld(sampleBooks().slice(0, 2), { prefixSource: true });
    assert.deepEqual(Object.keys(w.entries), ['0', '1']);
    assert.equal(w.entries[0].comment, '[Villains] Dead Air / Renee Mercer');
    assert.ok(!('_src' in w.entries[0]));
    assert.equal(w.entries[1].uid, 1);
});

test('overCap drops the last activated, never constants, only in capped books', () => {
    const act = [
        { world: 'B', uid: 1, constant: true }, { world: 'B', uid: 2 }, { world: 'X', uid: 3 },
        { world: 'B', uid: 4 }, { world: 'B', uid: 5 },
    ];
    assert.deepEqual(overCap(act, { B: 2 }).map(e => e.uid), [5, 4]);
    assert.deepEqual(overCap(act, {}).length, 0);
});

test('estTokens counts Thai denser than English', () => {
    assert.equal(estTokens('abcd'), 1);
    assert.equal(estTokens('สวัสดี'), 3);
});

test('fixing settles: a second pass suggests nothing new that is ticked', () => {
    const team = { name: 'Team', entries: readLorebook([
        jan(0, 'Marc Ellis — Point Guard', ['Marc Ellis'], 'Guard.'),
        jan(1, 'Marc Ellis — Typical Production', ['Marc stats'], 'Stats.'),
    ]).entries };
    const npc = { name: 'NPC', entries: readLorebook([jan(0, 'Marc Ellis', ['Marc Ellis', 'Marc'], 'Captain, long bio text.')]).entries };
    let all = mergeBooks([team, npc]);
    const first = diagnose(all, {});
    assert.equal(first.find(i => i.id === 'dupes').changes.length, 1, 'only one entry per title and book is merged');
    all = applyChanges(all, first.flatMap(i => i.changes.filter(c => c.checked)));
    const second = diagnose(all, {});
    assert.equal(second.find(i => i.id === 'dupes'), undefined, 'no second dupe merge is suggested');
    // Applying any newly surfaced selfrec from the merge header settles completely
    all = applyChanges(all, second.flatMap(i => i.changes.filter(c => c.checked)));
    assert.equal(diagnose(all, {}).flatMap(i => i.changes.filter(c => c.checked)).length, 0);
    assert.ok(all.some(e => e.comment === 'Marc Ellis — Typical Production'), 'the stats entry stays its own entry');
});

test('the character\'s full name as a key is reported even when it is two words', () => {
    const es = readLorebook([jan(0, 'Cody Dawson — Small Forward', ['Cody Dawson', 'Bears small forward'], 'x')]).entries;
    const c = diagnose(es, { names: { char: 'Cody Dawson' } }).find(i => i.id === 'everywhere').changes[0];
    assert.equal(c.key, 'Cody Dawson');
    assert.ok(c.checked);
});

test('entryStatus', () => {
    assert.equal(entryStatus({ disable: true, constant: true }), 'off');
    assert.equal(entryStatus({ constant: true }), 'constant');
    assert.equal(entryStatus({ vectorized: true }), 'vector');
    assert.equal(entryStatus({}), 'key');
});

test('entriesOf keeps book order; freeUid and newEntry fill gaps and append', () => {
    const w = { entries: { 0: { uid: 0, displayIndex: 2 }, 2: { uid: 2, displayIndex: 0 }, 3: { uid: 3 } } };
    assert.deepEqual(entriesOf(w).map(e => e.uid), [2, 0, 3]);
    assert.equal(freeUid(w), 1);
    const e = newEntry(w, undefined, { comment: 'x' });
    assert.equal(e.uid, 1);
    assert.equal(e.displayIndex, 3);
    assert.equal(e.comment, 'x');
    assert.deepEqual(e.key, []);
    assert.equal(freeUid({ entries: {} }), 0);
});

test('keyWarnings: names, numbers, short, common, Thai dictionary words, bad regex', () => {
    const ctx = { names: { char: 'Cody Dawson', user: 'Kim' }, isThaiDictWord: s => ['ยา', 'แมว'].includes(s) };
    const lv = k => keyWarnings(k, ctx).map(w => w.level);
    assert.deepEqual(lv('Cody'), ['bad']);
    assert.deepEqual(lv('{{user}}'), ['bad']);
    assert.deepEqual(lv('#11'), ['warn']);
    assert.deepEqual(lv('Al'), ['warn']);
    assert.deepEqual(lv('Coach'), ['warn']);
    assert.deepEqual(lv('Park'), ['info']);
    assert.deepEqual(lv('ยา'), ['warn']);
    assert.deepEqual(lv('โนเอล'), []);
    assert.deepEqual(lv('library'), ['warn']);
    assert.deepEqual(lv('zebrafish'), ['info']);
    assert.deepEqual(lv('Garrick Voss'), []);
    assert.deepEqual(lv('/(unclosed/'), ['bad']);
    assert.deepEqual(lv('/ok|fine/i'), []);
});

test('entryWarnings counts what matters for the list badge', () => {
    assert.deepEqual(entryWarnings({ key: [], content: 'x' }), ['ไม่มีคีย์ ไม่มีวันติด']);
    assert.equal(entryWarnings({ key: [], constant: true, content: 'x' }).length, 0);
    assert.equal(entryWarnings({ key: ['zebrafish'], content: 'x' }).length, 0, 'info-level key notes are not counted');
    assert.equal(entryWarnings({ key: ['Coach'], content: '' }).length, 2);
});

test('entryMatches searches title, keys and content with every word', () => {
    const e = { uid: 7, comment: 'Weld', key: ['Garrick'], keysecondary: [], content: 'hydraulic armor' };
    assert.ok(entryMatches(e, 'weld armor'));
    assert.ok(entryMatches(e, 'garrick'));
    assert.ok(entryMatches(e, '#7'));
    assert.ok(!entryMatches(e, 'weld laser'));
    assert.ok(entryMatches(e, '  '));
});

test('positionShort and sorts', () => {
    assert.equal(positionShort({ position: 0 }), '↑ตัวละคร');
    assert.equal(positionShort({ position: 4, depth: 2, role: 1 }), '@D2👤');
    assert.equal(positionShort({ position: 7, outletName: 'v' }), 'Outlet:v');
    const list = [{ comment: 'ข', order: 1, content: 'a' }, { comment: 'ก', order: 5, content: 'aaaaaaaa' }];
    assert.equal([...list].sort(SORTS.name.fn)[0].comment, 'ก');
    assert.equal([...list].sort(SORTS.order.fn)[0].order, 5);
    assert.equal([...list].sort(SORTS.tokens.fn)[0].comment, 'ก');
});

test('bookStats', () => {
    const s = bookStats({ entries: { 0: { content: 'abcdefgh', constant: true }, 1: { content: 'abcd', disable: true } } });
    assert.deepEqual(s, { count: 2, on: 1, constant: 1, tokens: 2 });
});

test('parseJsonLoose copes with fences, think blocks and trailing commas', () => {
    assert.deepEqual(parseJsonLoose('<think>hmm {x}</think>```json\n{"a":[1,2,],}\n```'), { a: [1, 2] });
    assert.throws(() => parseJsonLoose('no json here'));
});

test('properNames keeps the subject and Title-Case keys, skips descriptions, numbers, acronyms, common words', () => {
    const e = { comment: '[Villains] Weld / Garrick Voss', key: ['Weld', 'Garrick Voss', 'Garrick', 'industrial armor', '#4', 'EMC', 'Park', 'Spider-Man from Temu', 'Karren von Rosewald', 'เวลด์'] };
    assert.deepEqual(properNames(e), ['Weld', 'Garrick Voss', 'Garrick', 'Karren von Rosewald']);
});

test('collectNames asks each name once, and given names come from the full name', () => {
    const es = [
        { uid: 0, comment: 'Marc Ellis — Point Guard', key: ['Marc Ellis', 'Marc'] },
        { uid: 1, comment: 'Marc Ellis', key: ['Marc Ellis', 'team captain'] },
        { uid: 2, comment: 'Weld', key: ['Weld'] },
    ];
    const { names, byEntry, derived } = collectNames(es);
    assert.deepEqual(names.map(n => n.name), ['Marc Ellis', 'Weld']);
    assert.deepEqual(byEntry.get(0), ['marc ellis', 'marc']);
    assert.deepEqual(derived.get('marc'), { from: 'marc ellis', index: 0 });
    assert.match(nameRequest(names), /^0\. Marc Ellis\n1\. Weld$/);
    assert.match(nameRequest(names.slice(0, 1), { context: 'a\n b' }), /context: a b$/);
    const results = new Map([['marc ellis', { lang: 'en', translit: ['มาร์ก เอลลิส', 'มาร์ค เอลลิส'], english: [], translated: [], nick: [] }]]);
    deriveNames(results, derived);
    assert.deepEqual(results.get('marc').translit, ['มาร์ก', 'มาร์ค']);
});

test('a one-word name used on its own somewhere is still asked', () => {
    const { names } = collectNames([
        { uid: 0, comment: 'Marc Ellis', key: ['Marc Ellis', 'Marc'] },
        { uid: 1, comment: 'Marc', key: ['Marc'] },
    ]);
    assert.deepEqual(names.map(n => n.name), ['Marc Ellis', 'Marc']);
});

test('parseNameReply keeps Thai only, drops English readings equal to the origin one', () => {
    const list = [{ id: 0, name: 'Michelangelo', lower: 'michelangelo' }, { id: 1, name: 'Halpern Library', lower: 'halpern library' }];
    const reply = '```json\n{"names":[{"id":0,"lang":"it","translit":["มีเกลันเจโล"],"english":["ไมเคิล แองเจโล","มีเกลันเจโล","Michael"]},{"id":1,"lang":"en","translit":["ฮาลเพิร์น ไลบรารี"],"translated":["ห้องสมุดฮาลเพิร์น"]},{"id":7,"translit":["x"]}]}\n```';
    const m = parseNameReply(reply, list);
    assert.deepEqual(m.get('michelangelo'), { lang: 'it', translit: ['มีเกลันเจโล'], english: ['ไมเคิล แองเจโล'], translated: [], nick: [] });
    assert.deepEqual(m.get('halpern library').translated, ['ห้องสมุดฮาลเพิร์น']);
    assert.equal(m.size, 2);
});

test('entrySuggestions groups the answers for an entry and skips keys it has', () => {
    const results = new Map([
        ['garrick voss', { lang: 'de', translit: ['การ์ริค ฟอสส์'], english: ['แกร์ริค วอสส์'], translated: [], nick: [] }],
        ['weld', { lang: 'en', translit: ['เวลด์'], english: [], translated: [], nick: ['ไอ้หุ่นเหล็ก'] }],
    ]);
    const s = entrySuggestions({ key: ['Weld', 'เวลด์'] }, ['weld', 'garrick voss', 'missing'], results);
    assert.deepEqual(s, { langs: ['en', 'de'], origin: ['การ์ริค ฟอสส์'], english: ['แกร์ริค วอสส์'], nick: ['ไอ้หุ่นเหล็ก'], translated: [] });
});

test('preferThaiKey makes a key the first Thai key, after the English ones', () => {
    assert.deepEqual(preferThaiKey(['Weld', 'เวลด์', 'เว็ลด์'], 'เว็ลด์'), ['Weld', 'เว็ลด์', 'เวลด์']);
    assert.deepEqual(preferThaiKey(['Weld'], 'เวลด์'), ['Weld', 'เวลด์']);
    assert.deepEqual(glossaryLines([{ comment: 'Weld', key: preferThaiKey(['Weld', 'เวลด์', 'เว็ลด์'], 'เว็ลด์') }]), [{ en: 'Weld', th: 'เว็ลด์' }]);
});

test('vetThaiKey warns when a Thai key sits inside another entry\'s key', () => {
    const es = [{ uid: 1, comment: 'Marc', key: ['มาร์ค'] }, { uid: 2, comment: 'Marcus Lee', key: ['มาร์คัส'] }];
    const w = vetThaiKey('มาร์ค', es[0], es, {});
    assert.ok(w.some(x => x.text.includes('Marcus Lee')));
    assert.equal(vetThaiKey('มาร์คัส', es[1], es, {}).length, 0);
    assert.ok(vetThaiKey('ยา', es[0], es, { isThaiDictWord: s => s === 'ยา' }).length);
});

test('glossary: lines from Thai keys, content round-trip, upsert and removal', () => {
    const es = [
        { uid: 0, comment: '[Villains] Weld / Garrick Voss', key: ['Weld', 'เวลด์'], content: 'x' },
        { uid: 1, comment: 'Cody Dawson — Small Forward', key: ['Cody Dawson', 'โคดี้ ดอว์สัน'], content: 'x' },
        { uid: 2, comment: 'No Thai', key: ['Nope'], content: 'x' },
    ];
    const lines = glossaryLines(es);
    assert.deepEqual(lines, [{ en: 'Weld', th: 'เวลด์' }, { en: 'Cody Dawson', th: 'โคดี้ ดอว์สัน' }]);
    assert.deepEqual(parseGlossary(glossaryContent(lines)), lines);
    const withG = upsertGlossaryList(es);
    assert.equal(withG.length, 4);
    const g = withG.find(isGlossary);
    assert.equal(g.uid, 3);
    assert.equal(g.constant, true);
    assert.equal(g.preventRecursion, true);
    // refresh in place, not a second one
    withG[0].key.push('เวลด์ดี้');
    assert.equal(upsertGlossaryList(withG).filter(isGlossary).length, 1);
    // no Thai keys left → the glossary goes away
    const none = upsertGlossaryList(withG.map(e => (isGlossary(e) ? e : { ...e, key: ['x'] })));
    assert.equal(none.filter(isGlossary).length, 0);
    // the glossary is not checked as a normal entry
    assert.ok(!diagnose(withG, {}).some(i => i.id === 'nokeys'));
});

test('pickGlossary keeps names in the chat or of fired entries', () => {
    const lines = [{ en: 'Cody Dawson', th: 'โคดี้ ดอว์สัน' }, { en: 'Weld', th: 'เวลด์' }, { en: 'Dana', th: 'ดาน่า' }];
    const picked = pickGlossary(lines, { text: 'Kim: Cody, look out!', activated: [{ comment: 'Weld / Garrick', key: ['Weld'] }] });
    assert.deepEqual(picked.map(l => l.en), ['Cody Dawson', 'Weld']);
    assert.deepEqual(pickGlossary(lines, { text: 'ดาน่ายิ้ม' }).map(l => l.en), ['Dana']);
    assert.deepEqual(pickGlossary([{ en: 'The Rail Crew', th: 'เรลครูว์' }], { text: 'the park' }), [], '"The" alone is not a name');
});

test('condense: request names the target, cleaning rejects bad rewrites', () => {
    const orig = `# WELD\n${'Garrick talks a lot about {{user}} and labor. '.repeat(30)}`;
    assert.match(condenseRequest({ comment: 'Weld', content: orig }, 0.5), /Target length: roughly \d+ tokens \(~50%/);
    const good = `# WELD\n${'- Garrick Voss: armored thief, labor speeches, hates {{user}}\n'.repeat(6)}`.trim();
    assert.equal(cleanCondensed(`\`\`\`\n${good}\n\`\`\``, orig), good);
    assert.equal(cleanCondensed('# WELD\n- Garrick, armored thief', orig), null, 'lost the {{user}} macro');
    assert.equal(cleanCondensed(orig, orig), null, 'not shorter');
    assert.equal(cleanCondensed('ok', orig), null, 'a stub');
});

test('Thai-key issue lists every entry without a Thai key; long entries use LONG_TOKENS', () => {
    const es = [{ uid: 0, comment: 'A', key: ['Alpha'], content: 'x'.repeat(LONG_TOKENS * 4 + 8) }, { uid: 1, comment: 'B', key: ['บี'], content: 'y' }];
    const issues = diagnose(es, {});
    assert.deepEqual(issues.find(i => i.id === 'thai').uids, [0]);
    assert.deepEqual(issues.find(i => i.id === 'big').uids, [0]);
});

test('keyScanner finds every entry with a key in the text, including keys inside longer keys', () => {
    const es = [
        { uid: 0, key: ['Ken Kaneki'] }, { uid: 1, key: ['Ken'] }, { uid: 2, key: ['Touka'] }, { uid: 3, key: ['/ann?ie/i'] }, { uid: 4, key: ['{{char}}'] },
    ];
    const scan = keyScanner(es, { char: 'Hide' });
    const ids = t => [...scan(t)].map(e => e.uid).sort();
    assert.deepEqual(ids('Then KEN KANEKI smiled'), [0, 1, 3]);
    assert.deepEqual(ids('touka and hide'), [2, 3, 4]);
    assert.deepEqual(ids('nothing'), [3]);
});

test('simulate gives the same result with the scanner on overlapping keys and recursion', () => {
    const es = [
        { uid: 0, comment: 'A', key: ['Ken Kaneki'], content: 'Ken knows Touka.' },
        { uid: 1, comment: 'B', key: ['Touka'], content: 'Touka works at Anteiku.' },
        { uid: 2, comment: 'C', key: ['Anteiku'], content: 'A café.' },
        { uid: 3, comment: 'D', key: ['Ken'], content: 'x' },
    ];
    const r = simulate(es, 'Ken Kaneki walks in', { recursive: true });
    assert.deepEqual(r.hits.map(h => `${h.entry.comment}${h.step}`), ['A1', 'D1', 'B2', 'C3']);
});

test('trimToLimits keeps constants, then entries in order, within both limits', () => {
    const e = (uid, len, constant = false) => ({ uid, content: 'x'.repeat(len * 4), constant });
    const { keep, drop, tokens } = trimToLimits([e(0, 10), e(1, 50, true), e(2, 30), e(3, 30), e(4, 5)], { maxEntries: 3, maxTokens: 100 });
    assert.deepEqual(keep.map(x => x.uid), [1, 0, 2]);
    assert.deepEqual(drop.map(x => x.uid), [3, 4]);
    assert.equal(tokens, 90);
});

test('wouldFire skips constants, disabled, already active, and non-recursable entries in recursion', () => {
    const es = [
        { uid: 0, key: ['Ken'] }, { uid: 1, key: ['Ken'], constant: true }, { uid: 2, key: ['Ken'], disable: true },
        { uid: 3, key: ['Ken'], excludeRecursion: true }, { uid: 4, key: ['Touka'] },
    ];
    assert.deepEqual(wouldFire(es, 'Ken', {}).map(e => e.uid), [0, 3]);
    assert.deepEqual(wouldFire(es, 'Ken', { recursion: true, skip: new Set([es[0]]) }).map(e => e.uid), []);
});

test('cardFromPng reads the ccv3 / chara text chunk', () => {
    const card = { spec: 'chara_card_v3', data: { name: 'โนเอล', character_book: { entries: [{ keys: ['a'], content: 'b' }] } } };
    const b64 = Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
    const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', Buffer.alloc(13)),
        chunk('tEXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from(b64, 'latin1')])),
        chunk('IEND', Buffer.alloc(0)),
    ]);
    assert.deepEqual(cardFromPng(png), card);
    assert.equal(detectFormat(cardFromPng(png)), 'card');
    assert.equal(cardFromPng(Buffer.from('nope')), null);
});

test('hub keys only count contents that still recurse, and are never pre-ticked', () => {
    const mk = (uid, key, content, extra = {}) => ({ uid, comment: key, key: [key], content, ...extra });
    const es = [mk(0, 'Kaneki', 'x'), ...[1, 2, 3, 4, 5].map(i => mk(i, `E${i}`, 'Kaneki was here'))];
    const before = diagnose(es, {}).find(i => i.id === 'hubkeys');
    assert.ok(before.changes.length && before.changes.every(c => !c.checked));
    const fixed = es.map(e => ({ ...e, preventRecursion: true }));
    assert.ok(!diagnose(fixed, {}).some(i => i.id === 'hubkeys'), 'gone once recursion is fixed');
});

test('several fixes never leave an entry without keys; keyPlan shows what is left', () => {
    const es = [{ uid: 0, comment: 'Dana', key: ['Mom', 'mother'], content: 'x' }];
    const changes = [
        { op: 'removeKey', uid: 0, key: 'Mom', checked: true },
        { op: 'removeKey', uid: 0, key: 'mother', checked: true },
    ];
    const plan = keyPlan(es, changes).get(0);
    assert.deepEqual(plan.after, ['mother']);
    assert.equal(plan.kept, 'mother');
    const out = applyChanges(es, changes);
    assert.deepEqual(out[0].key, ['mother']);
    assert.deepEqual(out.keptKeys.map(k => k.key), ['mother']);
});

test('issues come in the recommended order and say what fixing costs', () => {
    const issues = diagnose(sampleBooks(), { names: { char: 'Cody Dawson' }, recursive: true, wholeWords: true });
    const ids = issues.map(i => i.id);
    assert.ok(ids.indexOf('recursion') < ids.indexOf('generic'));
    for (const i of issues.filter(x => x.changes.length)) {
        assert.ok(i.kind === 'safe' || i.kind === 'keys', i.id);
        assert.ok(i.fix && i.tradeoff, i.id);
    }
});

test('splitCategory reads a short leading category', () => {
    assert.deepEqual(splitCategory('[NPC] Cody'), { cat: 'NPC', rest: 'Cody' });
    assert.deepEqual(splitCategory('【สถานที่】ตลาดน้ำ'), { cat: 'สถานที่', rest: 'ตลาดน้ำ' });
    assert.deepEqual(splitCategory('สถานที่: ตลาดน้ำ'), { cat: 'สถานที่', rest: 'ตลาดน้ำ' });
    assert.deepEqual(splitCategory('Cody - วัยเด็ก'), { cat: 'Cody', rest: 'วัยเด็ก' });
    assert.equal(splitCategory('Cody'), null);
    assert.equal(splitCategory('12:30 meeting'), null);
    assert.equal(splitCategory('A very long sentence that is clearly not a category at all: x'), null);
});

test('categorize keeps only prefixes shared by several entries', () => {
    const m = categorize([
        { uid: 1, comment: '[NPC] Cody' }, { uid: 2, comment: '[npc] Mira' },
        { uid: 3, comment: 'Cody - childhood' }, { uid: 4, comment: 'Plain' },
    ]);
    assert.deepEqual([...m.keys()], [1, 2]);
    assert.equal(m.get(2).cat, 'NPC');
    assert.equal(m.get(2).rest, 'Mira');
});

test('categorize takes long bracketed book names and one level below them', () => {
    const book = 'Cody Basketball and Northpoint Bears_SillyTavern_Lorebook';
    const m = categorize([
        { uid: 1, comment: `[${book}] Northpoint Bears` }, { uid: 2, comment: `[${book}] EMC` },
        { uid: 3, comment: `[${book}] NPC: Coach` }, { uid: 4, comment: `[${book}] NPC: Rival` },
        { uid: 5, comment: 'A long unbracketed sentence that is no category: at all' },
    ]);
    assert.equal(m.get(1).cat, book);
    assert.equal(m.get(1).rest, 'Northpoint Bears');
    assert.equal(m.get(3).cat, `${book} › NPC`);
    assert.equal(m.get(3).rest, 'Coach');
    assert.equal(m.has(5), false);
});

test('categorize uses a stored category even for a single entry', () => {
    const m = categorize([
        { uid: 1, comment: 'Cody – Childhood', extensions: { [CATEGORY_KEY]: 'ตัวละคร' } },
        { uid: 2, comment: 'Cody – Looks', extensions: { [CATEGORY_KEY]: 'ตัวละคร' } },
        { uid: 3, comment: 'Arena', extensions: { [CATEGORY_KEY]: 'สถานที่' } },
    ]);
    assert.equal(m.get(3).cat, 'สถานที่');
    assert.equal(m.get(1).cat, 'ตัวละคร › Cody');
    assert.equal(m.get(1).rest, 'Childhood');
});

test('organiser replies are parsed and checked', () => {
    assert.deepEqual(parseOrganizePlan('ok {"categories":[{"name":"ตัวละคร","about":"x"},"สถานที่",{"name":"ตัวละคร"}]}').map(c => c.name), ['ตัวละคร', 'สถานที่', 'อื่น ๆ']);
    assert.throws(() => parseOrganizePlan('{"categories":[]}'));
    const r = parseOrganizeReply('```json\n{"entries":[[1,"ทีม","Northpoint Bears"],["2","ทีม","EMC"],[9,"x","y"]]}\n```', [1, 2]);
    assert.deepEqual([...r.entries.keys()], ['1', '2']);
    assert.equal(r.entries.get('2').name, 'EMC');
    assert.deepEqual(r.missing, []);
    assert.throws(() => parseOrganizeReply('{"entries":[[1,"a","b"]]}', [1, 2, 3]));
    assert.match(organizeRequest([{ uid: 7, comment: '[Book] X', key: ['a', 'b'], content: 'Long\ntext' }]), /^Entries .*\n7 \| key \| \[Book\] X \| a, b \| Long text$/);
});

test('translate: which entries are in another language', () => {
    assert.equal(textLanguage('Kim Minjun is a barista.'), null);
    assert.equal(textLanguage('김민준은 카페 달빛의 바리스타다.').lang, 'ko');
    assert.equal(textLanguage('彼は東京に住んでいる。').lang, 'ja', 'kanji with kana is Japanese');
    assert.equal(textLanguage('他住在北京。').lang, 'zh');
    assert.ok(textLanguage('Kim Minjun (김민준) works at the Moonlight Café near the station every day.').share < 0.3, 'a name in brackets stays English');
    const ko = { uid: 1, comment: '김민준', key: ['김민준', '민준'], content: '카페 달빛의 바리스타. {{user}}의 소꿉친구.' };
    assert.equal(entryLanguage(ko).lang, 'ko');
    assert.ok(wantsTranslation(ko));
    assert.ok(!wantsTranslation({ comment: 'มาร์ก', key: ['มาร์ก'], content: 'มาร์กเป็นนักบาส' }), 'Thai is not ticked for the user');
    assert.ok(!wantsTranslation({ comment: 'Cody', key: ['Cody'], content: 'Cody plays ball.' }));
});

test('translate: request carries keys and the names already spelled', () => {
    const e = { comment: '김민준', key: ['김민준', '/민준|준이/'], keysecondary: ['카페'], content: '김민준은 이서연을 좋아한다.' };
    const req = translateRequest(e, new Map([['이서연', 'Lee Seoyeon'], ['박지호', 'Park Jiho']]));
    assert.match(req, /Known names \(use these spellings\):\n이서연 = Lee Seoyeon\n/);
    assert.doesNotMatch(req, /Park Jiho/, 'only names in this entry');
    assert.doesNotMatch(req, /준이/, 'regex keys are not sent');
    assert.match(req, /Secondary keywords:\n카페/);
    assert.match(req, /<entry>\n김민준은 이서연을 좋아한다.\n<\/entry>/);
    assert.deepEqual(namesFor(e, [['서연', 'Seoyeon'], ['지호', 'Jiho']]), [['서연', 'Seoyeon']]);
});

test('translate: reading the reply, and refusing unusable ones', () => {
    const e = { comment: '김민준', key: ['김민준', '민준'], keysecondary: [], content: '카페 달빛의 바리스타. {{user}}의 소꿉친구이며 커피를 사랑한다.' };
    const good = `<think>ok</think>
<title>Kim Minjun</title>
<keys>
- Kim Minjun
- Minjun
</keys>
<secondary>
</secondary>
<names>
김민준 = Kim Minjun
달빛 = Moonlight Café
Kim = Kim
</names>
<content>
Barista at the Moonlight Café. {{user}}'s childhood friend, and he loves coffee.
</content>`;
    const tr = parseTranslation(good, e);
    assert.equal(tr.comment, 'Kim Minjun');
    assert.deepEqual(tr.key, ['Kim Minjun', 'Minjun']);
    assert.deepEqual(tr.keysecondary, []);
    assert.deepEqual(tr.names, [['김민준', 'Kim Minjun'], ['달빛', 'Moonlight Café']]);
    assert.match(tr.content, /^Barista at the Moonlight Café/);
    assert.throws(() => parseTranslation(good.replace(/\n<\/content>/, ''), e), /ตัดกลางทาง/, 'cut off');
    assert.throws(() => parseTranslation(good.replace("{{user}}'s", 'your'), e), /\{\{user\}\}/, 'lost a macro');
    assert.throws(() => parseTranslation(good.replace(/Barista[^\n]*/, '카페 달빛의 바리스타. {{user}}의 소꿉친구이며 커피를 사랑한다.'), e), /แปลไม่หมด/);
    assert.throws(() => parseTranslation(good.replace(/Barista[^\n]*/, '{{user}}'), e), /สั้นกว่า/);
    assert.throws(() => parseTranslation(good.replace(/<keys>[\s\S]*?<\/keys>/, '<keys>\n</keys>'), e), /คีย์/);
    assert.equal(parseTranslation(good.replace('<title>Kim Minjun</title>', '<title>(none)</title>'), e).comment, '김민준');
});

test('translate: applying swaps keys but keeps Thai, English and regex keys', () => {
    const e = { uid: 3, comment: '김민준', key: ['김민준', 'มินจุน', 'Minjun', '/민준|준이/'], keysecondary: ['카페', 'cafe'], selectiveLogic: 3, content: 'x', order: 7 };
    const tr = { comment: 'Kim Minjun', key: ['Kim Minjun', 'Minjun'], keysecondary: ['Café'], content: 'Barista.' };
    const out = applyTranslation(e, tr);
    assert.equal(out.comment, 'Kim Minjun');
    assert.equal(out.content, 'Barista.');
    assert.deepEqual(out.key, ['Kim Minjun', 'Minjun', 'มินจุน', '/민준|준이/']);
    assert.deepEqual(out.keysecondary, ['Café', 'cafe'], 'old-language secondary keys always go');
    assert.equal(out.order, 7);
    assert.deepEqual(applyTranslation(e, tr, { keepKeys: true }).key, ['Kim Minjun', 'Minjun', '김민준', 'มินจุน', '/민준|준이/']);
    assert.deepEqual(applyTranslation({ ...e, keysecondary: [] }, tr).keysecondary, [], 'no secondary keys added where there were none');
    assert.deepEqual(e.key, ['김민준', 'มินจุน', 'Minjun', '/민준|준이/'], 'the original is not changed');
});

test('normLaunchLook: nothing stored draws the original button', () => {
    assert.deepEqual(normLaunchLook(undefined), { ...LAUNCH_DEFAULT });
    assert.deepEqual(normLaunchLook({}), { ...LAUNCH_DEFAULT });
    assert.deepEqual(normLaunchLook('junk'), { ...LAUNCH_DEFAULT });
});

test('normLaunchLook keeps good values and replaces broken ones', () => {
    const L = normLaunchLook({ shape: 'hexagon', icon: 'fa-gem', size: 500, iconSize: 3, opacity: '50', bg: 'custom2', bgColor: '#ABCDEF', bgColor2: 'red', anim: 'shimmer', border: 0, badge: false, label: 'x'.repeat(40) });
    assert.equal(L.shape, 'hexagon');
    assert.equal(L.icon, 'fa-gem');
    assert.equal(L.size, 140);
    assert.equal(L.iconSize, 20);
    assert.equal(L.opacity, 50);
    assert.equal(L.bgColor, '#abcdef');
    assert.equal(L.bgColor2, LAUNCH_DEFAULT.bgColor2);
    assert.equal(L.anim, 'shimmer');
    assert.equal(L.border, false);
    assert.equal(L.badge, false);
    assert.equal(L.label.length, 16);
    const bad = normLaunchLook({ shape: 'triangle', icon: 'fa-x" onerror="1', bg: 'url(x)', fg: 'nope', anim: 'explode', fit: 'stretch', size: 'big' });
    assert.equal(bad.shape, LAUNCH_DEFAULT.shape);
    assert.equal(bad.icon, LAUNCH_DEFAULT.icon);
    assert.equal(bad.bg, LAUNCH_DEFAULT.bg);
    assert.equal(bad.fg, LAUNCH_DEFAULT.fg);
    assert.equal(bad.anim, LAUNCH_DEFAULT.anim);
    assert.equal(bad.fit, LAUNCH_DEFAULT.fit);
    assert.equal(bad.size, LAUNCH_DEFAULT.size);
});

test('cleanImage takes data: pictures and plain https links only', () => {
    assert.equal(cleanImage('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(cleanImage(' https://example.com/a.gif '), 'https://example.com/a.gif');
    assert.equal(cleanImage('javascript:alert(1)'), '');
    assert.equal(cleanImage('https://x.com/a.png") ; background:url("y'), '');
    assert.equal(cleanImage('data:text/html;base64,PHA+'), '');
    assert.equal(cleanImage(null), '');
});

test('cleanEmoji keeps whole characters, at most 8', () => {
    assert.equal(cleanEmoji('  📖 '), '📖');
    assert.equal(Array.from(cleanEmoji('🐱🐱🐱🐱🐱🐱🐱🐱🐱🐱')).length, 8);
    assert.equal(cleanEmoji(undefined), '');
});

test('normTopLook and normMenuLook fill and clamp', () => {
    assert.equal(normTopLook({}).size, 0);
    assert.equal(normTopLook({ size: 200 }).size, 64);
    assert.equal(normTopLook({ size: 5 }).size, 12);
    assert.equal(normTopLook({ color: 'custom', colorHex: '#123456' }).colorHex, '#123456');
    const M = normMenuLook({ label: '   ', wiIcon: 'fa-key', icon: '<b>' });
    assert.equal(M.label, 'Lore Master');
    assert.equal(M.wiIcon, 'fa-key');
    assert.equal(M.icon, 'fa-book-atlas');
});

// ---------------------------------------------------------------- emergency brake: random tables

/** A "random quote" book: many constants in one inclusion group, SillyTavern picks one per turn. */
const quoteBook = n => Array.from({ length: n }, (_, i) => ({ uid: i, key: [], constant: true, group: 'quotes', probability: 100, useProbability: true, content: 'x'.repeat(200), world: 'quotes' }));

test('expectedLoad counts constants in one inclusion group as one entry', () => {
    const load = expectedLoad(quoteBook(300));
    assert.ok(Math.abs(load.n - 1) < 1e-9);
    assert.ok(Math.abs(load.tokens - 50) < 1e-9);
});

test('expectedLoad: constants roll their probability, taken groups add nothing', () => {
    assert.ok(Math.abs(expectedLoad([{ constant: true, probability: 25, useProbability: true, content: '' }]).n - 0.25) < 1e-9);
    const es = [{ key: ['a'], group: 'ev', content: '' }, { key: ['a'], group: 'ev', content: '' }, { key: ['a'], content: '' }];
    assert.ok(Math.abs(expectedLoad(es, { taken: new Set(['ev']) }).n - 1) < 1e-9);
});

test('a random-quote book does not make the brake drop the keyword entries of another book', () => {
    const lore = Array.from({ length: 30 }, (_, i) => ({ uid: 1000 + i, key: ['ตลาด'], content: 'y'.repeat(400), world: 'bot', order: 100 }));
    const all = [...quoteBook(300), ...lore];
    const consts = all.filter(e => e.constant);
    const first = wouldFire(all, 'ไปตลาดกัน', {});
    const list = [...consts, ...first];
    const { drop } = trimToLimits(list, { maxEntries: 40, maxTokens: 25000 }, expectedLoad(list).weight);
    assert.equal(first.length, 30);
    assert.equal(drop.length, 0);
});

test('trimToLimits weighs constants too', () => {
    const e = (uid, constant = false) => ({ uid, content: 'x'.repeat(40), constant });
    const { drop } = trimToLimits([e(0, true), e(1, true), e(2, true), e(3)], { maxEntries: 2, maxTokens: 1000 }, x => (x.constant ? 0.1 : 1));
    assert.deepEqual(drop, []);
});

test('wouldFire honours delay and delay-until-recursion', () => {
    const es = [{ uid: 0, key: ['Ken'], delay: 4 }, { uid: 1, key: ['Ken'], delayUntilRecursion: true }, { uid: 2, key: ['Ken'] }];
    assert.deepEqual(wouldFire(es, 'Ken', { chatLength: 2 }).map(e => e.uid), [2]);
    assert.deepEqual(wouldFire(es, 'Ken', { chatLength: 4 }).map(e => e.uid), [0, 2]);
    assert.deepEqual(wouldFire(es, 'Ken', { recursion: true }).map(e => e.uid), [0, 1, 2]);
    assert.equal(delayed({ delay: 3 }, null), false);
});

test('turnSlots counts a group once, as its largest member', () => {
    const es = [{ content: 'xxxx' }, { group: 'g', content: 'x'.repeat(8) }, { group: 'g', content: 'x'.repeat(40) }];
    assert.deepEqual(turnSlots(es), { count: 2, tokens: 11 });
});

test('doctor does not offer to un-constant a random table', () => {
    const es = readLorebook(quoteBook(300).map((e, i) => jan(i, `Q${i}`, [], e.content, { constant: true, inclusionGroupRaw: 'quotes' }))).entries;
    assert.equal(diagnose(es, {}).find(i => i.id === 'constant'), undefined);
    const mixed = [...es, ...readLorebook([0, 1, 2, 3].map(i => jan(i, `C${i}`, [`k${i}`], 'x'.repeat(100 * (i + 1)), { constant: true }))).entries];
    const issue = diagnose(mixed, {}).find(i => i.id === 'constant');
    assert.equal(issue.changes.length, 4);
});

test('World Info button: tap and hold follow the chosen mode', async () => {
    const { wiButtonAction: a } = await import('../lib.js');
    assert.equal(a('off', 'tap'), 'st');
    assert.equal(a('off', 'hold'), 'st');
    assert.equal(a(undefined, 'hold'), 'st');
    assert.equal(a('hold', 'tap'), 'st');
    assert.equal(a('hold', 'hold'), 'lm');
    assert.equal(a('tap', 'tap'), 'lm');
    assert.equal(a('tap', 'hold'), 'st');
    // an open World Info panel still closes with a tap
    assert.equal(a('tap', 'tap', true), 'st');
    assert.equal(a('hold', 'hold', true), 'lm');
});

// ---------------------------------------------------------------- update a book from a newer file

const stEntry = (uid, comment, key, content, extra = {}) => ({ ...ENTRY_DEFAULTS, uid, displayIndex: uid, comment, key, content, keysecondary: [], ...extra });

test('matchEntries pairs by title, then bare title, text, and keys', () => {
    const old = [
        stEntry(0, 'Cody', ['Cody'], 'old cody'),
        stEntry(1, '[Team Book] Marc Ellis', ['Marc'], 'old marc'),
        stEntry(2, 'Renamed here', ['gym'], 'The gym is big.'),
        stEntry(3, 'Tidied title', ['coach', 'โค้ช'], 'old coach'),
        stEntry(4, 'Only mine', ['x'], 'mine'),
        stEntry(5, GLOSSARY_TITLE, [], 'g', { extensions: { [GLOSSARY_FLAG]: true } }),
    ];
    const next = [
        stEntry(0, 'Marc Ellis', ['Marc'], 'new marc'),
        stEntry(1, 'cody', ['Cody'], 'new cody'),
        stEntry(2, 'Gym', ['gym'], 'The gym is big.'),
        stEntry(3, 'Coach Ray', ['Coach'], 'new coach'),
        stEntry(4, 'Brand new', ['new'], 'hello'),
    ];
    const m = matchEntries(old, next);
    assert.deepEqual(m.pairs.map(p => [p.old.uid, p.next.uid, p.by]), [[1, 0, 'bare'], [0, 1, 'title'], [2, 2, 'content'], [3, 3, 'keys']]);
    assert.deepEqual(m.added.map(e => e.comment), ['Brand new']);
    assert.deepEqual(m.gone.map(e => e.uid), [4]);   // the glossary is never "gone"
});

test('matchEntries pairs entries with the same title in order, keys only when unambiguous', () => {
    const old = [stEntry(0, 'Rule', ['a'], '1'), stEntry(1, 'Rule', ['a'], '2'), stEntry(2, 'P', ['k'], 'p'), stEntry(3, 'Q', ['k'], 'q')];
    const next = [stEntry(0, 'Rule', ['a'], '1b'), stEntry(1, 'Rule', ['a'], '2b'), stEntry(2, 'R', ['k'], 'r')];
    const m = matchEntries(old, next);
    assert.deepEqual(m.pairs.map(p => [p.old.uid, p.next.uid]), [[0, 0], [1, 1]]);
    assert.deepEqual(m.added.map(e => e.comment), ['R']);
    assert.deepEqual(m.gone.map(e => e.uid), [2, 3]);
});

test('updatedEntry keeps the title, own keys and settings unless told otherwise', () => {
    const old = stEntry(7, '[NPC] Cody', ['Cody', 'โคดี้'], 'old', { order: 250, position: POSITION.atDepth, disable: true, extensions: { [CATEGORY_KEY]: 'NPC' } });
    const next = stEntry(0, 'Cody', ['cody', 'Cody Hart'], 'new', { keysecondary: ['ball'], order: 100, position: POSITION.before, extensions: { foo: 1 } });
    const u = updatedEntry(old, next);
    assert.equal(u.uid, 7);
    assert.equal(u.comment, '[NPC] Cody');
    assert.equal(u.content, 'new');
    assert.deepEqual(u.key, ['Cody', 'โคดี้', 'Cody Hart']);
    assert.deepEqual(u.keysecondary, ['ball']);
    assert.equal(u.selective, true);
    assert.equal(u.order, 250);
    assert.equal(u.disable, true);
    const ch = entryChanges(old, u);
    assert.deepEqual(ch.keysAdded, ['Cody Hart']);
    assert.deepEqual(ch.keysRemoved, []);
    assert.equal(ch.content, true);
    assert.deepEqual(ch.settings, []);

    const v = updatedEntry(old, next, { keepKeys: false, keepSettings: false });
    assert.deepEqual(v.key, ['cody', 'Cody Hart']);
    assert.equal(v.order, 100);
    assert.equal(v.disable, false);
    assert.deepEqual(v.extensions, { [CATEGORY_KEY]: 'NPC', foo: 1 });
    const ch2 = entryChanges(old, v);
    assert.deepEqual(ch2.keysRemoved, ['โคดี้']);
    assert.ok(ch2.settings.includes('order') && ch2.settings.includes('ตำแหน่ง') && ch2.settings.includes('เปิด/ปิด'));
});

test('planUpdate and applyUpdate: update, add, keep or delete', () => {
    const world = { entries: {
        0: stEntry(0, 'A', ['a'], 'same'),
        3: stEntry(3, 'B', ['b'], 'old b'),
        5: stEntry(5, 'Mine', ['m'], 'mine'),
    } };
    const file = readLorebook([jan(0, 'A', ['a'], 'same'), jan(1, 'B', ['b'], 'new b'), jan(2, 'C', ['c'], 'new c')]).entries;
    const rows = planUpdate(matchEntries(entriesOf(world), file));
    assert.deepEqual(rows.map(r => [r.kind, r.take]), [['same', false], ['changed', true], ['new', true], ['gone', false]]);
    const { world: out, counts } = applyUpdate(world, rows);
    assert.deepEqual(counts, { updated: 1, added: 1, removed: 0 });
    assert.equal(out.entries[3].content, 'new b');
    assert.equal(out.entries[5].content, 'mine');
    const added = entriesOf(out).at(-1);
    assert.equal(added.comment, 'C');
    assert.equal(added.uid, 1);
    assert.equal(added.displayIndex, 6);
    assert.equal(world.entries[3].content, 'old b');   // input untouched

    rows.find(r => r.kind === 'gone').take = true;
    rows.find(r => r.kind === 'new').take = false;
    const again = applyUpdate(world, rows);
    assert.deepEqual(again.counts, { updated: 1, added: 0, removed: 1 });
    assert.equal(again.world.entries[5], undefined);
});

test('textDiff marks the changed sentence inside a paragraph', () => {
    const d = textDiff('Cody is 17. He plays guard. He likes rain.\nLine two', 'Cody is 17. He plays center. He likes rain.\nLine two');
    assert.deepEqual(d.map(p => p.op), ['same', 'del', 'add', 'same']);
    assert.equal(d[1].text, 'He plays guard. ');
    assert.equal(d[2].text, 'He plays center. ');
    assert.deepEqual(textDiff('', 'new'), [{ op: 'add', text: 'new' }]);
    assert.deepEqual(textDiff('same', 'same'), [{ op: 'same', text: 'same' }]);
});

test('capVsConstants detects when per-turn cap starves keyword entries', () => {
    const es = [
        { uid: 0, constant: true, disable: false },
        { uid: 1, constant: true, disable: false },
        { uid: 2, constant: true, disable: true },
        { uid: 3, constant: false, disable: false },
    ];
    assert.deepEqual(capVsConstants(es, 2), { cap: 2, constants: 2, keywords: 1, starvesKeywords: true });
    assert.deepEqual(capVsConstants(es, 3), { cap: 3, constants: 2, keywords: 1, starvesKeywords: false });
    assert.equal(capVsConstants(es, 0).starvesKeywords, false);
});

test('toWorld preserves UIDs, displayIndex, top-level metadata, and prunes originalData on overwrite', () => {
    const baseWorld = {
        name: 'MyBook',
        customMeta: { v: 2 },
        originalData: { entries: [{ id: 10, name: 'Keep' }, { id: 20, name: 'Deleted' }] },
        entries: {
            10: stEntry(10, 'Keep', ['k'], 'body', { displayIndex: 7 }),
            20: stEntry(20, 'Deleted', ['d'], 'old', { displayIndex: 8 }),
        },
    };
    const entries = [
        { ...stEntry(10, 'Keep', ['k'], 'edited', { displayIndex: 7 }), _src: 'MyBook' },
        { comment: 'NewOne', key: ['n'], content: 'fresh' }, // no uid
    ];
    const out = toWorld(entries, { baseWorld, preserveUids: true });
    assert.equal(out.name, 'MyBook');
    assert.deepEqual(out.customMeta, { v: 2 });
    assert.equal(out.entries[10].uid, 10);
    assert.equal(out.entries[10].displayIndex, 7);
    assert.equal(out.entries[20], undefined);
    // New entry gets a free UID > max existing (20 -> 21)
    assert.equal(out.entries[21].comment, 'NewOne');
    assert.deepEqual(out.originalData.entries.map(x => x.id), [10]);
});

test('matchEntries handles ambiguous duplicates, numeric/category prefixes, and bidirectional Jaccard keys', () => {
    // Numeric prefixes (1) vs (2) and explicit different categories [NPC] vs [Location] do not collide
    const old1 = [
        stEntry(0, '(1) Cody', ['c1'], 'first'),
        stEntry(1, '[NPC] Cody', ['npc'], 'person'),
    ];
    const next1 = [
        stEntry(0, '(2) Cody', ['c2'], 'second'),
        stEntry(1, '[Location] Cody', ['loc'], 'place'),
    ];
    const m1 = matchEntries(old1, next1);
    assert.equal(m1.pairs.length, 0);

    // Ambiguous duplicate titles are flagged and never auto-ticked in planUpdate
    const old2 = [stEntry(0, 'Rule', ['a'], 'old 1'), stEntry(1, 'Rule', ['b'], 'old 2')];
    const next2 = [stEntry(0, 'Rule', ['b'], 'new 2'), stEntry(1, 'Rule', ['a'], 'new 1')];
    const m2 = matchEntries(old2, next2);
    assert.equal(m2.pairs.length, 2);
    assert.ok(m2.pairs.every(p => p.ambiguous));
    const rows2 = planUpdate(m2);
    assert.ok(rows2.every(r => r.take === false));

    // Bidirectional Jaccard: 1 new key added still pairs (2/3 >= 0.5), but 1/10 overlap does not; keys match is never auto-ticked
    const old3 = [
        stEntry(0, 'OldName', ['alpha', 'beta'], 'x'),
        stEntry(1, 'ManyKeys', ['k1', 'k2', 'k3', 'k4', 'k5'], 'y'),
    ];
    const next3 = [
        stEntry(0, 'Renamed', ['alpha', 'beta', 'gamma'], 'x2'),
        stEntry(1, 'Unrelated', ['k1'], 'z'),
    ];
    const m3 = matchEntries(old3, next3);
    assert.deepEqual(m3.pairs.map(p => [p.old.uid, p.next.uid, p.by]), [[0, 0, 'keys']]);
    const rows3 = planUpdate(m3);
    assert.equal(rows3.find(r => r.id === 'u0').take, false, 'key-only matches are never auto-ticked');
});

test('updatedEntry preserves secondary keys, Thai key order, removed keys, and detects selectiveLogic mismatch', () => {
    const old = stEntry(1, 'Hero', ['Hero', 'ฮีโร่', 'พระเอก'], 'old', {
        keysecondary: ['sword'],
        selectiveLogic: 1, // NOT_ANY
        extensions: { lore_master_removed_keys: ['junk'] },
    });
    const next = stEntry(0, 'Hero', ['junk', 'พระเอกใหม่', 'Hero'], 'new', {
        keysecondary: ['shield'],
        selectiveLogic: 0, // AND_ANY
    });
    const u = updatedEntry(old, next, { keepKeys: true, keepSecondaryKeys: true, keepSettings: true, keepThaiOrder: true });
    assert.ok(!u.key.includes('junk'), 'intentionally removed key is not resurrected');
    assert.equal(u.key.find(k => /[\u0E00-\u0E7F]/.test(k)), 'ฮีโร่', 'first Thai key order preserved');
    assert.deepEqual(u.keysecondary, ['sword', 'shield']);
    const ch = entryChanges(old, u, next);
    assert.deepEqual(ch.secondaryAdded, ['shield']);
    assert.deepEqual(ch.secondaryRemoved, []);
    assert.equal(ch.logicMismatch, true);
    assert.equal(ch.thaiKeyChanged, true);
});

test('entryChanges normalizes CRLF, canonicalizes objects, tracks characterFilter, and applyUpdate prunes originalData', () => {
    const old = stEntry(5, 'A', ['a'], 'line1\r\nline2', { characterFilter: { isExclude: false, names: ['X'] } });
    const same = stEntry(5, 'A', ['a'], 'line1\nline2', { characterFilter: { names: ['X'], isExclude: false } });
    assert.equal(entryChanges(old, same), null, 'CRLF and object key order do not cause false diffs');

    const diffFilter = stEntry(5, 'A', ['a'], 'line1\nline2', { characterFilter: { isExclude: true, names: ['X'] } });
    assert.ok(entryChanges(old, diffFilter).settings.includes('กรองตัวละคร'));

    const world = {
        entries: { 5: old },
        originalData: { entries: [{ id: 5, name: 'A' }, { id: 9, name: 'Keep' }] },
    };
    const rows = planUpdate(matchEntries(entriesOf(world), [stEntry(0, 'BrandNew', ['b'], 'hi')]));
    assert.ok(rows.find(r => r.kind === 'new').id.startsWith('n_'), 'stable hashed id for new rows');
    rows.find(r => r.kind === 'gone').take = true;
    const { world: out } = applyUpdate(world, rows);
    assert.deepEqual(out.originalData.entries.map(x => x.id), [9]);
});

test('cleanCondensed, parseTranslation, and applyTranslation preserve all macros and title prefixes', () => {
    const orig = `Intro with {{char}}, {{user}}, {{outlet::status}}, {{getvar::hp}}, and <BOT> / <USER>. ${'Detail '.repeat(40)}`;
    const kept = `Short with {{char}}, {{user}}, {{outlet::status}}, {{getvar::hp}}, <BOT>, <USER>. ${'Fact '.repeat(12)}`.trim();
    assert.equal(cleanCondensed(kept, orig), kept);
    assert.equal(cleanCondensed(kept.replace('{{outlet::status}}', ''), orig), null, 'dropped colon macro');
    assert.equal(cleanCondensed(kept.replace('<BOT>', ''), orig), null, 'dropped <BOT>');

    const e = { uid: 1, comment: '[NPC] 김민준', key: ['김민준'], content: '카페 바리스타 {{outlet::box}} <USER>입니다.' };
    const goodTr = '<title>Kim Minjun</title>\n<keys>\nKim Minjun\n</keys>\n<secondary>\n</secondary>\n<names>\n</names>\n<content>\nA café barista {{outlet::box}} <USER>.\n</content>';
    assert.equal(parseTranslation(goodTr, e).comment, 'Kim Minjun');
    assert.throws(() => parseTranslation(goodTr.replace('{{outlet::box}}', ''), e), /outlet::box/);
    assert.throws(() => parseTranslation(goodTr.replace('<USER>', ''), e), /<USER>/);

    const applied = applyTranslation(e, { comment: 'Kim Minjun', key: ['Kim Minjun', '123', '{{char}}'], keysecondary: [], content: 'Barista' });
    assert.equal(applied.comment, '[NPC] Kim Minjun', 'preserves leading [NPC] prefix');
    assert.deepEqual(applied.key, ['Kim Minjun'], 'filters out warning keys when good keys exist');
});

test('diagnose avoids auto-ticking suffix-only dupes, conflicting selectiveLogic, delayUntilRecursion sources, and non-owner char names', () => {
    const dupes = [
        { ...stEntry(0, 'North Gate', ['North Gate'], 'Short gate.'), _src: 'BookA' },
        { ...stEntry(1, 'Old North Gate', ['Old North Gate'], 'Longer description of the old north gate.'), _src: 'BookB' },
        { ...stEntry(2, 'Magic System', ['magic'], 'Short.', { keysecondary: ['fire'], selectiveLogic: 0 }), _src: 'BookA' },
        { ...stEntry(3, 'Magic System', ['magic'], 'Longer magic system text.', { keysecondary: ['ice'], selectiveLogic: 1 }), _src: 'BookB' },
    ];
    const dupIssue = diagnose(dupes, {}).find(i => i.id === 'dupes');
    assert.equal(dupIssue.changes.length, 2);
    assert.ok(dupIssue.changes.every(c => c.checked === false), 'neither suffix-only nor conflicting selectiveLogic is auto-ticked');

    const rec = [
        stEntry(0, 'Trigger', ['trigger'], 'Mentions HiddenSecret in text.'),
        stEntry(1, 'Hidden', ['HiddenSecret'], 'Secret lore.', { delayUntilRecursion: 1 }),
    ];
    const recIssue = diagnose(rec, { recursive: true }).find(i => i.id === 'recursion');
    assert.equal(recIssue.changes.length, 1);
    assert.equal(recIssue.changes[0].checked, false, 'delayUntilRecursion trigger source is not auto-ticked');

    const ev = [stEntry(0, 'Other Char', ['Cody Dawson', 'Bears'], 'body')];
    const evIssue = diagnose(ev, { names: { char: 'Cody Dawson' }, bookBelongsToChar: false }).find(i => i.id === 'everywhere');
    assert.equal(evIssue.changes[0].checked, false, 'global/other book does not auto-tick open chat char name');
});

test('glossary preserves custom settings on refresh, separates sub-topics, and matches Thai on word boundaries', () => {
    const es = [
        stEntry(0, 'Cody — Childhood', ['Cody', 'วัยเด็กโคดี้'], 'x'),
        stEntry(1, 'Cody — Stats', ['Cody', 'สถิติโคดี้'], 'y'),
    ];
    const lines = glossaryLines(es);
    assert.equal(lines.length, 2);
    const withG = upsertGlossaryList(es);
    const g = withG.find(isGlossary);
    g.order = 42;
    g.position = POSITION.after;
    g.disable = true;
    const refreshed = upsertGlossaryList(withG);
    const g2 = refreshed.find(isGlossary);
    assert.equal(g2.order, 42);
    assert.equal(g2.position, POSITION.after);
    assert.equal(g2.disable, true);

    assert.deepEqual(pickGlossary([{ en: 'Ka', th: 'กา' }], { text: 'การบ้าน' }), [], 'does not match กา inside การบ้าน');
    assert.deepEqual(pickGlossary([{ en: 'Dana', th: 'ดาน่า' }], { text: 'ดาน่ายิ้ม' }).map(l => l.en), ['Dana']);
});

test('mergeBooks -> toWorld preserves sparse UIDs (10, 20), displayIndex, and originalData.entries', () => {
    const baseWorld = {
        name: 'SparseBook',
        originalData: { entries: [{ id: 10, name: 'Ten' }, { id: 20, name: 'Twenty' }, { id: 30, name: 'Gone' }] },
        entries: {
            10: stEntry(10, 'Ten', ['ten'], 'body 10', { displayIndex: 4 }),
            20: stEntry(20, 'Twenty', ['twenty'], 'body 20', { displayIndex: 9 }),
            30: stEntry(30, 'Gone', ['gone'], 'body 30', { displayIndex: 12 }),
        },
    };
    const merged = mergeBooks([{ name: 'SparseBook', entries: [baseWorld.entries[10], baseWorld.entries[20]] }]);
    assert.equal(merged[0].uid, 0, 'mergeBooks reindexes uid for working copy');
    assert.equal(merged[0]._origUid, 10);
    assert.equal(merged[0]._origDisplayIndex, 4);
    assert.equal(merged[1]._origUid, 20);
    assert.equal(merged[1]._origDisplayIndex, 9);

    const out = toWorld(merged, { baseWorld, preserveUids: true });
    assert.deepEqual(Object.keys(out.entries).map(Number).sort((a, b) => a - b), [10, 20]);
    assert.equal(out.entries[10].displayIndex, 4);
    assert.equal(out.entries[20].displayIndex, 9);
    assert.deepEqual(out.originalData.entries.map(x => x.id), [10, 20]);
});

test('applyChanges(removeKey) writes lore_master_removed_keys, clearRemovedKeys clears it, and updatedEntry preserves it', () => {
    const es = [stEntry(1, 'Hero', ['Hero', 'junk'], 'old body')];
    const cleaned = applyChanges(es, [{ op: 'removeKey', uid: 1, key: 'junk' }]);
    assert.deepEqual(cleaned[0].key, ['Hero']);
    assert.deepEqual(cleaned[0].extensions?.[REMOVED_KEYS_KEY], ['junk']);

    const incoming = stEntry(0, 'Hero', ['Hero', 'junk', 'NewAlias'], 'new body');
    const updated = updatedEntry(cleaned[0], incoming, { keepKeys: true, keepSettings: false });
    assert.ok(!updated.key.includes('junk'), 'removed key is not resurrected');
    assert.ok(updated.key.includes('NewAlias'));
    assert.deepEqual(updated.extensions?.[REMOVED_KEYS_KEY], ['junk'], 'preserved even when keepSettings is false');

    // Re-adding manually clears from removed list
    clearRemovedKeys(updated, ['JUNK']);
    assert.equal(updated.extensions?.[REMOVED_KEYS_KEY], undefined);
    noteRemovedKeys(updated, ['foo', 'FOO']);
    assert.deepEqual(updated.extensions?.[REMOVED_KEYS_KEY], ['foo']);
});

test('applyTranslation keeps valid lowercase English nouns while filtering bad/warn keys', () => {
    const e = { uid: 1, comment: '카페', key: ['카페'], content: 'text' };
    const out = applyTranslation(e, {
        comment: 'Cafe',
        key: ['barista', 'espresso', 'cafe', '{{char}}', '123', 'ab'],
        keysecondary: [],
        content: 'Barista making espresso at the cafe.',
    });
    assert.deepEqual(out.key, ['barista', 'espresso']);
});

test('capVsConstants counts inclusion groups once via turnSlots and supports excludeGlossary', () => {
    const es = [
        ...Array.from({ length: 50 }, (_, i) => stEntry(i, `Quote ${i}`, [], 'q', { constant: true, group: 'quotes' })),
        stEntry(60, 'World', [], 'w', { constant: true }),
        stEntry(61, GLOSSARY_TITLE, [], 'g', { constant: true, extensions: { [GLOSSARY_FLAG]: true } }),
        stEntry(62, 'NPC', ['npc'], 'n', { constant: false }),
    ];
    // 1 group slot + 1 solo constant + 1 glossary = 3 constant slots
    assert.deepEqual(capVsConstants(es, 3), { cap: 3, constants: 3, keywords: 1, starvesKeywords: true });
    assert.deepEqual(capVsConstants(es, 3, { excludeGlossary: true }), { cap: 3, constants: 2, keywords: 1, starvesKeywords: false });
});

test('matchEntries does not pair distinct bracket categories even in ambiguous duplicate groups', () => {
    const old = [
        stEntry(0, '[NPC] Cody', ['npc1'], 'npc 1'),
        stEntry(1, '[NPC] Cody', ['npc2'], 'npc 2'),
    ];
    const next = [
        stEntry(0, '[Location] Cody', ['loc1'], 'loc 1'),
        stEntry(1, '[Location] Cody', ['loc2'], 'loc 2'),
    ];
    const m = matchEntries(old, next);
    assert.equal(m.pairs.length, 0);
});

test('diagnose dupes checks order/disable/group/probability and recursion traces multi-hop delayUntilRecursion ancestors', () => {
    const dupes = [
        { ...stEntry(0, 'Town Square', ['square'], 'Short.', { order: 100, probability: 100 }), _src: 'BookA' },
        { ...stEntry(1, 'Town Square', ['square'], 'Longer square text.', { order: 250, probability: 50 }), _src: 'BookB' },
    ];
    const dupIssue = diagnose(dupes, {}).find(i => i.id === 'dupes');
    assert.equal(dupIssue.changes.length, 1);
    assert.equal(dupIssue.changes[0].checked, false, 'different order/probability is not auto-ticked');

    // Multi-hop chain: A -> B -> C (delayUntilRecursion)
    const chain = [
        stEntry(0, 'A', ['AlphaKey'], 'Mentions BetaKey here.'),
        stEntry(1, 'B', ['BetaKey'], 'Mentions GammaKey here.'),
        stEntry(2, 'C', ['GammaKey'], 'Delayed secret.', { delayUntilRecursion: 1 }),
    ];
    const recIssue = diagnose(chain, { recursive: true }).find(i => i.id === 'recursion');
    assert.equal(recIssue.changes.length, 1);
    assert.equal(recIssue.changes[0].checked, false, 'both A and B are multi-hop ancestors of C and stay unticked');
    assert.deepEqual([...recIssue.changes[0].uids].sort((a, b) => a - b), [0, 1]);

    // Canonical sameValue is key-order-insensitive
    assert.equal(sameValue({ b: 2, a: { y: 1, x: 2 } }, { a: { x: 2, y: 1 }, b: 2 }), true);
});

test('normalizeThaiText strips zero-width chars and normalizes Thai vowel forms', () => {
    assert.equal(normalizeThaiText('เเ\u200Bม\u0E4D\u0E32  น\u0E4D\u0E49\u0E32\uFEFF'), 'แมำ น้ำ');
    assert.equal(normalizeThaiText('  มาร์ค\u200D  เอลลิส '), 'มาร์ค เอลลิส');
});

test('parseNameReply, nameRequest, and deriveNames enforce Issue #31 rules', () => {
    const req = nameRequest(
        [{ id: 0, name: 'Jean', lower: 'jean', ctx: 'Jean', snip: 'French knight in Paris' }],
        { knownThai: [['Ellis', 'เอลลิส']] },
    );
    assert.match(req, /Known spellings/);
    assert.match(req, /Ellis = เอลลิส/);
    assert.match(req, /ctx: French knight in Paris/);

    const list = [{ id: 0, name: 'Marc Ellis', lower: 'marc ellis', ctx: '' }];
    assert.throws(() => parseNameReply('{"names":[]}', list), /ไม่ได้ชื่อภาษาไทย/);
    assert.throws(() => parseNameReply('{"names":[{"id":0,"lang":"en","translit":["Marc","ก"],"english":[],"translated":[],"nick":[]}]}', list), /ไม่ได้ชื่อภาษาไทย/);

    const ok = parseNameReply(JSON.stringify({
        names: [{
            id: 0, lang: 'en',
            translit: ['มาร์ค\u200B เอลลิส', 'มาร์ก เอลลิส', 'มาร์ค เอลลิส ที่สาม'],
            english: ['มาร์ค เอลลิส', 'Marc ไท'],
            translated: ['ตระกูลเอลลิส'],
            nick: ['พี่มาร์ค', 'คุณมาร์ค', 'มาร์คกี้', 'เกินโควต้า'],
        }],
    }), list);
    const rec = ok.get('marc ellis');
    assert.deepEqual(rec.translit, ['มาร์ค เอลลิส', 'มาร์ก เอลลิส'], 'capped at 2 and normalized');
    assert.deepEqual(rec.english, [], 'deduped against translit and dropped Latin-heavy');
    assert.equal(rec.nick.length, 3, 'nick capped at 3');

    // deriveNames skips CJK/Arabic/Thai and mismatched word counts
    const results = new Map([
        ['shen qingqiu', { lang: 'zh', translit: ['เสิ่น ชิงชิว'], english: [], translated: [], nick: [] }],
        ['marc ellis', { lang: 'en', translit: ['มาร์ค เอลลิส'], english: [], translated: [], nick: [] }],
        ['jean luc', { lang: 'fr', translit: ['ฌองลุค'], english: [], translated: [], nick: [] }],
    ]);
    deriveNames(results, new Map([
        ['shen', { from: 'shen qingqiu', index: 0 }],
        ['marc', { from: 'marc ellis', index: 0 }],
        ['jean', { from: 'jean luc', index: 0 }],
    ]));
    assert.equal(results.has('shen'), false, 'zh skipped by deriveNames');
    assert.deepEqual(results.get('marc')?.translit, ['มาร์ค']);
    assert.equal(results.has('jean'), false, 'mismatched word count skipped');
});

test('detectCondenseKind, condenseBudget, and validateCondensed handle profiles, hard errors, and soft warnings', () => {
    assert.equal(detectCondenseKind({ comment: 'Writing Style Rules', content: 'Always write in third person.' }), 'rule');
    assert.equal(detectCondenseKind({ comment: 'Cody', content: 'Appearance: tall. Personality: calm. Age: 19.' }), 'character');
    assert.equal(detectCondenseKind({ comment: 'Halpern Library', content: 'An old stone building near the river.' }), 'world');
    assert.ok(condenseBudget({ content: 'short' }, 0.5) >= 2500);
    assert.ok(CONDENSE_PROMPTS.character && CONDENSE_PROMPTS.world && CONDENSE_PROMPTS.rule);

    const origRule = 'System rules for {{user}} and <BOT>:\n1. Never reveal secrets unless trust >= 80.\n2. Maximum 3 actions per turn and 200 words per reply.\n3. Always keep {{outlet::status}} updated with exact format and never break character under any circumstance whatsoever.';
    assert.throws(() => validateCondensed('<entry>cut off without close', origRule, { kind: 'rule' }), /ไม่ปิด <\/entry>/);
    assert.throws(() => validateCondensed('<entry>Short rule for {{user}} and <BOT>.</entry>', origRule, { kind: 'rule' }), /outlet::status/);
    assert.throws(() => validateCondensed('<entry>กฎสำหรับ {{user}} และ <BOT> พร้อม {{outlet::status}} ให้ทำตามเสมอทุกครั้ง</entry>', origRule, { kind: 'rule' }), /ภาษาเปลี่ยน/);

    const soft = validateCondensed('<entry>Rules for {{user}} and <BOT>: keep {{outlet::status}} updated and stay in character.</entry>', origRule, { kind: 'rule' });
    assert.ok(soft.warnings.some(w => w.includes('ตัวเลขที่อาจหาย')), 'warns on dropped numbers in rule');
    assert.ok(soft.warnings.some(w => w.includes('เงื่อนไข/ข้อห้าม')), 'warns on dropped negation in rule');
});

test('orderForTranslation, namesFor, translateBudget, and parseTranslation enforce Issue #31 rules', () => {
    const e1 = { uid: 1, comment: '普通条目', key: ['普通'], content: '没有英文的长内容'.repeat(250) };
    const e2 = { uid: 2, comment: '常驻总览', key: ['总览'], constant: true, content: '世界观' };
    const e3 = { uid: 3, comment: '沈清秋 (Shen Qingqiu)', key: ['沈清秋'], content: '清静峰峰主' };
    assert.deepEqual(orderForTranslation([e1, e2, e3]).map(e => e.uid), [3, 2, 1]);

    const found = namesFor({ comment: '青云宗主', key: [], content: '青云宗的青云宗主' }, [['青云', 'Qingyun'], ['青云宗主', 'Qingyun Sect Master']]);
    assert.deepEqual(found.map(x => x[0]), ['青云宗主', '青云'], 'namesFor sorts longest-first');
    assert.ok(translateBudget(e3) >= 5000);

    // Cross-CJK leakage & line collapse & keyWarn keeping lowercase noun
    const zhEntry = {
        uid: 10, comment: '沈清秋', key: ['沈清秋', '清静峰'],
        content: '第一行内容很长很长用来测试翻译结构\n第二行介绍人物背景与门派关系\n第三行描写性格特征与习惯动作\n第四行说明修为境界与灵根属性\n第五行记录与主角的过往经历\n第六行列出重要法宝与剑术招式',
    };
    const badCjk = `<title>Shen Qingqiu</title><keys>\nShen Qingqiu\n</keys><secondary></secondary><names></names><content>\nLine one ここでは日本語が混ざっています とても長い説明文です\nLine two 人物背景与门派关系\nLine three 性格特征与习惯动作\nLine four 修为境界与灵根属性\nLine five 过往经历\nLine six 重要法宝\n</content>`;
    assert.throws(() => parseTranslation(badCjk, zhEntry), /ยังแปลไม่หมด/);

    const collapsed = `<title>Shen Qingqiu</title><keys>\nShen Qingqiu\n</keys><secondary></secondary><names></names><content>\nShen Qingqiu is the Peak Lord of Qing Jing Peak with deep cultivation, complex history, sharp wit, and signature sword techniques.\n</content>`;
    assert.throws(() => parseTranslation(collapsed, zhEntry), /โครงสร้างบรรทัดหายไป/);

    const goodTr = `<title>Shen Qingqiu</title><keys>\nShen Qingqiu\nbarista\n123\n{{char}}\n</keys><secondary></secondary><names>\n沈清秋 = Shen Qingqiu\n</names><content>\nFirst line describing the setting and role in detail.\nSecond line introducing background and sect ties.\nThird line detailing personality traits and habits.\nFourth line noting cultivation realm and spirit root.\nFifth line recording shared history with the protagonist.\nSixth line listing signature artifacts and sword forms.\n</content>`;
    const parsed = parseTranslation(goodTr, zhEntry);
    assert.ok(parsed.key.includes('barista'), 'keeps valid lowercase noun');
    assert.ok(!parsed.key.includes('{{char}}'), 'drops bad macro key');
    assert.ok(parsed.keyWarn.some(x => x.k === '123'), 'reports warn-level key in keyWarn');
    assert.ok(!parsed.keyWarn.some(x => x.k === 'barista'), 'does not warn on info-level lowercase noun');
});

test('parseOrganizePlan and parseOrganizeReply enforce fixed categories, prefix stripping, and 40% coverage', () => {
    const plan = parseOrganizePlan(JSON.stringify({
        categories: Array.from({ length: 14 }, (_, i) => ({ name: `Cat${i}`, about: `about ${i}` })),
    }), 'en');
    assert.equal(plan.length, 12, 'capped at 12');

    const smallPlan = parseOrganizePlan('{"categories":[{"name":"Characters","about":"NPCs"},{"name":"Places","about":"Locations"}]}', 'en');
    assert.ok(smallPlan.some(c => c.name === ORG_FALLBACK.en), 'ensures fallback category');

    const origById = new Map([['1', { comment: 'Original One' }], ['2', { comment: 'Original Two' }]]);
    const res = parseOrganizeReply(JSON.stringify({
        entries: [
            [1, 'Characters', '[Characters] Cody'],
            [2, 'InventedCat', ''],
        ],
    }), [1, 2, 3], { allowedCats: smallPlan, fallbackCat: ORG_FALLBACK.en, origById });
    assert.equal(res.entries.get('1').name, 'Cody', 'strips echoed [category] prefix');
    assert.equal(res.entries.get('2').cat, 'Other', 'remaps unknown category to fallback');
    assert.equal(res.entries.get('2').name, 'Original Two', 'falls back to original comment when blank');
    assert.deepEqual(res.missing, ['3']);
    assert.deepEqual(res.unknownCats, ['InventedCat']);
});

test('two-tier GENERIC_WORDS / AMBIGUOUS_NAME_WORDS, DF lowercase check, and properNames ALL-CAPS/title rules', () => {
    assert.ok(GENERIC_WORDS.has('coach') && !AMBIGUOUS_NAME_WORDS.has('coach'));
    assert.ok(AMBIGUOUS_NAME_WORDS.has('mark') && !GENERIC_WORDS.has('mark'));
    assert.equal(keyWarnings('coach')[0]?.level, 'warn');
    assert.equal(keyWarnings('mark')[0]?.level, 'info');

    // properNames allows ALL-CAPS names with vowels (WELD, SORA, KAI) and title-matching common words, but skips KNOWN_ACRONYMS
    assert.deepEqual(properNames({ comment: 'SORA', key: ['SORA', 'KAI', 'FBI', 'NPC'] }), ['SORA', 'KAI']);
    assert.deepEqual(properNames({ comment: 'Rose', key: ['Rose', 'Coach'] }), ['Rose']);

    // diagnose generic does not auto-tick AMBIGUOUS_NAME_WORDS or rare lowercase romaji keys
    const entries = [
        stEntry(0, 'Mark', ['Mark', 'Mark Vance', 'gojo'], 'A quiet swordsman.'),
        stEntry(1, 'Alpha', ['Alpha'], 'Mentions nothing.'),
        stEntry(2, 'Beta', ['Beta'], 'Mentions nothing.'),
        stEntry(3, 'Gamma', ['Gamma'], 'Mentions nothing.'),
    ];
    const gen = diagnose(entries, {}).find(i => i.id === 'generic');
    const markChange = gen?.changes.find(c => c.key === 'Mark');
    assert.ok(markChange && markChange.checked === false, 'ambiguous name word is not auto-ticked');
    assert.equal(gen?.changes.some(c => c.key === 'gojo'), false, 'rare lowercase romaji key is not flagged');
});

test('diagnose unicode, thaiSpelling, vetThaiKey content hit, and toNegativeLookaheadKey', () => {
    const entries = [
        stEntry(0, 'A', ['เเ\u200Bมรี่', 'โคดี้'], 'เนื้อหาของแมรี่'),
        stEntry(1, 'B', ['โคดี'], 'เขาพยายามอย่างหนักทุกวัน'),
    ];
    const issues = diagnose(entries, {});
    const uni = issues.find(i => i.id === 'unicode');
    assert.ok(uni && uni.kind === 'safe' && uni.changes[0].checked === true);
    assert.deepEqual(uni.changes[0].value, ['แมรี่', 'โคดี้']);

    const sp = issues.find(i => i.id === 'thaiSpelling');
    assert.ok(sp && sp.severity === 'low' && sp.examples.some(x => x.includes('โคดี้') && x.includes('โคดี')));

    const vet = vetThaiKey('ยา', entries[0], entries);
    assert.ok(vet.some(w => w.text.includes('พยายาม')), 'vetThaiKey reports concrete Thai content hit');

    const la = toNegativeLookaheadKey('มาร์ค', ['มาร์คัส', 'มาร์คิน', 'บิสมาร์ค']);
    assert.equal(la.pattern, '/มาร์ค(?!ัส|ิน)/');
    assert.equal(la.hasMidCollision, true);
    assert.ok(keyMatches('เรียกมาร์คมา', la.pattern));
    assert.ok(!keyMatches('เรียกมาร์คัสมา', la.pattern));
});

test('diagnose selfrec, findDeadLogicIssues, Key-Jaccard dupes, and recursion hubs', () => {
    const entries = [
        stEntry(0, 'Self', ['Zelda'], 'Zelda lives in Hyrule.'),
        { ...stEntry(1, 'Coach Ray', ['Ray', 'Hale', 'Bears'], 'Short.'), _src: 'BookA' },
        { ...stEntry(2, 'Raymond Hale', ['Ray', 'Hale', 'Bears', 'Coach'], 'Longer profile of Raymond Hale.'), _src: 'BookB' },
    ];
    const issues = diagnose(entries, { recursive: true });
    const selfrec = issues.find(i => i.id === 'selfrec');
    assert.ok(selfrec && selfrec.severity === 'high' && selfrec.changes[0].field === 'preventRecursion');

    const dupes = issues.find(i => i.id === 'dupes');
    assert.ok(dupes && dupes.changes.some(c => c.uid === 1 && c.into === 2 && c.checked === false), 'Key-Jaccard cross-book dupe flagged unchecked');

    // findDeadLogicIssues covers all 6 categories
    const deadEntries = [
        stEntry(10, 'DelayExcl', ['k1'], 'c', { delayUntilRecursion: 1, excludeRecursion: true }),
        stEntry(11, 'DelayHigh', ['k2'], 'c', { delayUntilRecursion: 5 }),
        stEntry(12, 'ZeroProb', ['k3'], 'c', { probability: 0, useProbability: true }),
        stEntry(13, 'NoOutlet', ['k4'], 'c', { position: POSITION.outlet, outletName: '' }),
        stEntry(14, 'NotOverlap', ['Sword'], 'c', { selective: true, selectiveLogic: LOGIC.NOT_ANY, keysecondary: ['sword'] }),
        stEntry(15, 'AndMixed', ['k5'], 'c', { selective: true, selectiveLogic: LOGIC.AND_ALL, keysecondary: ['김민준', 'barista'] }),
        stEntry(16, 'SoloGrp', ['k6'], 'c', { group: 'solo' }),
        stEntry(17, 'Mix1', ['k7'], 'c', { group: 'mix', constant: true, groupOverride: true, order: 100 }),
        stEntry(18, 'Mix2', ['k8'], 'c', { group: 'mix', constant: false, groupOverride: true, order: 100 }),
    ];
    const codes = new Set(findDeadLogicIssues(deadEntries, { maxRecursionSteps: 3 }).map(d => d.code));
    for (const c of ['delay_exclude_recursion', 'delay_exceeds_max_steps', 'zero_probability', 'empty_outlet', 'selective_conflict', 'solo_group', 'mixed_group', 'override_tie']) {
        assert.ok(codes.has(c), `missing deadlogic code ${c}`);
    }
});

test('ORIG_TITLE_KEY survives updatedEntry, matches in matchEntries, and previewUpdateTriggers summarizes delta', () => {
    const oldEntry = stEntry(0, 'Northpoint Bears', ['Bears'], 'Old text.', { extensions: { [ORIG_TITLE_KEY]: '[OldBook] Northpoint Bears v1' } });
    const nextEntry = stEntry(0, '[OldBook] Northpoint Bears v1', ['Bears', 'Northpoint'], 'Updated longer text about Northpoint Bears.');
    const m = matchEntries([oldEntry], [nextEntry]);
    assert.equal(m.pairs.length, 1);
    assert.equal(m.pairs[0].by, 'origTitle');

    const upd = updatedEntry(oldEntry, nextEntry, { keepSettings: false });
    assert.equal(upd.extensions[ORIG_TITLE_KEY], '[OldBook] Northpoint Bears v1', 'ORIG_TITLE_KEY preserved when keepSettings=false');

    const oldWorld = { entries: { 0: oldEntry } };
    const rows = planUpdate(m);
    const pv = previewUpdateTriggers(oldWorld, rows, 'We met the Bears today.');
    assert.equal(pv.beforeCount, 1);
    assert.equal(pv.afterCount, 1);
    assert.ok(pv.tokenDelta > 0);
});

test('overCap protects stickyKeys and counts inclusion groups once per book', () => {
    const e1 = { world: 'B', uid: 1, constant: false, group: 'mood' };
    const e2 = { world: 'B', uid: 2, constant: false, group: 'mood' };
    const e3 = { world: 'B', uid: 3, constant: false, group: '' };
    const e4 = { world: 'B', uid: 4, constant: false, group: '' };
    // With countGroupsOnce=true: {mood} + e3 + e4 = 3 slots; cap=2 drops e4 only (unless e4 is sticky)
    assert.deepEqual(overCap([e1, e2, e3, e4], { B: 2 }, { countGroupsOnce: true }).map(e => e.uid), [4]);
    // Sticky e4 is protected, so e3 is dropped instead
    assert.deepEqual(overCap([e1, e2, e3, e4], { B: 2 }, { countGroupsOnce: true, stickyKeys: new Set(['B.4']) }).map(e => e.uid), [3]);
});

test('keyScanner Aho-Corasick matches overlapping keys, regex keys, macros, and Thai text', () => {
    const a = stEntry(0, 'Ken', ['ken'], 'a');
    const b = stEntry(1, 'Ken Kaneki', ['ken kaneki'], 'b');
    const c = stEntry(2, 'Thai', ['มาร์ค', 'มาร์คัส'], 'c');
    const d = stEntry(3, 'Regex', ['/dragon\\s+king/i'], 'd');
    const e = stEntry(4, 'Macro', ['{{user}}'], 'e');
    const scan = keyScanner([a, b, c, d, e], { user: 'Kitima' });
    const hits = scan('Ken Kaneki met Kitima and มาร์คัส');
    assert.ok(hits.has(a) && hits.has(b) && hits.has(c) && hits.has(d) && hits.has(e));
});

test('diagnoseLensStats detects overfire, midword, blocked, honors _origUid and minScans; condenseBurnScore ranks burn', () => {
    const entries = [
        { ...stEntry(0, 'Overfire', ['sword', 'Excalibur'], 'Long text '.repeat(30)), _origUid: 10 },
        { ...stEntry(1, 'Midword', ['ยา', 'สมุนไพร'], 'Healing herbs.'), _origUid: 20 },
        { ...stEntry(2, 'Blocked', ['Castle'], 'Big castle.'), _origUid: 30 },
        { ...stEntry(3, 'Const', [], 'Always on.', { constant: true }), _origUid: 40 },
    ];
    const lensStats = {
        scans: 10,
        entries: {
            '10': { hits: 9, lastHitAgo: 0, keyHits: { sword: 8, Excalibur: 1 }, midwordHits: 0, cuts: {}, near: {} },
            '20': { hits: 2, lastHitAgo: 1, keyHits: { ยา: 2 }, midwordHits: 2, midwordSample: { key: 'ยา', snip: 'พยายาม' }, cuts: {}, near: {} },
            '30': { hits: 1, lastHitAgo: 5, keyHits: { Castle: 1 }, midwordHits: 0, cuts: { budget: 1 }, near: { group: 2 } },
            '40': { hits: 10, lastHitAgo: 0, keyHits: {}, midwordHits: 0, cuts: {}, near: {} },
        },
    };
    assert.deepEqual(diagnoseLensStats(entries, { scans: 4, entries: lensStats.entries }, { minScans: 5 }), [], 'respects minScans threshold');

    const issues = diagnose(entries, { lensStats });
    const over = issues.find(i => i.id === 'lens_overfire');
    assert.ok(over && over.severity === 'high' && over.changes.length === 1);
    assert.equal(over.changes[0].uid, 0, 'change targets working uid');
    assert.equal(over.changes[0].key, 'sword');
    assert.equal(over.changes[0].checked, false, 'overfire removal is unchecked for review');

    const mid = issues.find(i => i.id === 'lens_midword');
    assert.ok(mid && mid.changes.length === 1 && mid.changes[0].key === 'ยา' && mid.changes[0].checked === false);
    assert.ok(mid.examples[0].includes('พยายาม'));

    const blk = issues.find(i => i.id === 'lens_blocked');
    assert.ok(blk && blk.changes.length === 0 && blk.examples.some(x => x.includes('Blocked')));

    // condenseBurnScore
    assert.equal(condenseBurnScore(entries[0], lensStats.entries['10']), estTokens(entries[0].content) * 9);
    assert.equal(condenseBurnScore(entries[0], { hits: 0 }), 0);
    assert.equal(condenseBurnScore(entries[0], null), 0);
});






/*
 * Lore Master — pure logic (no DOM, no SillyTavern imports), so it can be tested in Node.
 *
 *  • read lorebooks from other sites (JanitorAI export, character_book / V2 card,
 *    SillyTavern's own format) into SillyTavern entries
 *  • merge several books into one
 *  • diagnose what makes imported books misfire in SillyTavern, and describe each
 *    fix as plain data (a "change") that applyChanges() carries out
 *  • simulate which entries a piece of text would trigger, the way SillyTavern does
 *  • update a book from a newer file: pair entries, say what changed, and apply what was picked
 */

export const THAI = /[฀-๿]/;
/** An entry longer than this is "long" (warnings, condense suggestions). */
export const LONG_TOKENS = 500;
export const LOGIC = { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 };
export const POSITION = { before: 0, after: 1, ANTop: 2, ANBottom: 3, atDepth: 4, EMTop: 5, EMBottom: 6, outlet: 7 };

/** Mirrors SillyTavern's newWorldInfoEntryTemplate; index.js passes the real one when it can. */
export const ENTRY_DEFAULTS = Object.freeze({
    key: [], keysecondary: [], comment: '', content: '', constant: false, vectorized: false,
    selective: true, selectiveLogic: 0, addMemo: true, order: 100, position: 0, disable: false,
    ignoreBudget: false, excludeRecursion: false, preventRecursion: false,
    matchPersonaDescription: false, matchCharacterDescription: false, matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false, matchScenario: false, matchCreatorNotes: false,
    delayUntilRecursion: 0, probability: 100, useProbability: true, depth: 4, outletName: '',
    group: '', groupOverride: false, groupWeight: 100, scanDepth: null, caseSensitive: null,
    matchWholeWords: null, useGroupScoring: null, automationId: '', role: 0,
    sticky: null, cooldown: null, delay: null, triggers: [],
});

// ---------------------------------------------------------------- small helpers

export const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `/pattern/flags` keys, as SillyTavern reads them. */
export function parseRegexKey(key) {
    const m = /^\/([\w\W]+?)\/([gimsuy]*)$/.exec(String(key ?? ''));
    if (!m) return null;
    try { return new RegExp(m[1], m[2].replace('g', '')); } catch { return null; }
}

/** Rough token count: ~4 Latin characters or ~2 Thai characters per token. */
export function estTokens(text) {
    const s = String(text ?? '');
    let thai = 0;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c >= 0x0E00 && c <= 0x0E7F) thai++; }
    return Math.ceil(thai / 2 + (s.length - thai) / 4);
}

/** Split "a, b, c" (keys pasted into one box), strip quotes and spaces, drop empties and repeats. */
export function cleanKeys(keys) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(keys) ? keys : [keys]) {
        if (raw === null || raw === undefined) continue;
        const s = String(raw);
        const parts = parseRegexKey(s.trim()) ? [s.trim()] : s.split(/[,，、\n]/);
        for (let p of parts) {
            p = p.trim().replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim();
            if (!p) continue;
            const k = p.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(p);
        }
    }
    return out;
}

/** "Weld / Garrick Voss" → ["Weld", "Garrick Voss"]; "Marc Ellis — Point Guard" → ["Marc Ellis", "Point Guard"]. */
export function titleParts(comment) {
    return String(comment ?? '').split(/\s+[\/|—–-]\s+|\s*[()]\s*/).map(x => x.trim()).filter(Boolean);
}

/**
 * The category a title names before the entry's own name, for grouping a long book:
 * "[NPC] Cody", "【สถานที่】ตลาดน้ำ", "สถานที่: ตลาดน้ำ", "Cody - วัยเด็ก" → { cat, rest }.
 * A bracketed prefix may be long (Lore Master's merge writes "[source book name] title", and book
 * names are often long file names); an unbracketed one only counts when short (≤ 30 characters),
 * so ordinary sentences are left alone.
 */
export function splitCategory(comment) {
    const s = String(comment ?? '').trim();
    const pick = (cat, rest, max) => (cat = cat.trim(), rest = rest.trim(), cat && rest && cat.length <= max ? { cat, rest } : null);
    let m = s.match(/^[[【〔(（]([^\]】〕)）]+)[\]】〕)）]\s*(.+)$/u);
    if (m) return pick(m[1], m[2], 100);
    m = s.match(/^([^:：]+?)\s*[:：]\s*(.+)$/u);
    if (m && !/^\d+$/.test(m[1].trim())) return pick(m[1], m[2], 30);
    m = s.match(/^(.+?)\s+[/|—–-]\s+(.+)$/u);
    if (m) return pick(m[1], m[2], 30);
    return null;
}

/** Entries whose title prefix is shared by at least `min` of them: Map(uid → { cat, rest }). */
function shared(items, min) {
    const split = new Map();
    const count = new Map();
    const label = new Map();
    for (const { uid, title } of items) {
        const c = splitCategory(title);
        if (!c) continue;
        const k = c.cat.toLowerCase();
        split.set(uid, { ...c, k });
        count.set(k, (count.get(k) ?? 0) + 1);
        if (!label.has(k)) label.set(k, c.cat);
    }
    const out = new Map();
    for (const [uid, c] of split) if (count.get(c.k) >= min) out.set(uid, { cat: label.get(c.k), rest: c.rest });
    return out;
}

/** Where the AI organiser (or the person) stores an entry's category, so titles can stay clean. */
export const CATEGORY_KEY = 'lore_master_category';
export const ORIG_TITLE_KEY = 'lore_master_orig_title';
export function entryCategory(e) {
    const c = e?.extensions?.[CATEGORY_KEY];
    return typeof c === 'string' && c.trim() ? c.trim() : '';
}

/**
 * Category of each entry, as Map(uid → { cat, rest }):
 *  - a stored category (CATEGORY_KEY) always counts;
 *  - otherwise a title prefix shared by at least `min` entries (case-insensitive).
 *    A prefix used once is just part of a name, not a category.
 * One level deeper when the rest has its own shared prefix: "[Book] NPC: Cody" → "Book › NPC", "Cody".
 */
export function categorize(entries, min = 2) {
    const fixed = new Map();
    const free = [];
    for (const e of entries) {
        const c = entryCategory(e);
        if (!c) { free.push(e); continue; }
        const sp = splitCategory(e.comment);
        fixed.set(e.uid, { cat: c, rest: sp && sp.cat.toLowerCase() === c.toLowerCase() ? sp.rest : String(e.comment ?? '') });
    }
    const top = shared(free.map(e => ({ uid: e.uid, title: e.comment })), min);
    for (const [uid, c] of fixed) top.set(uid, c);
    const byCat = new Map();
    for (const [uid, c] of top) {
        if (!byCat.has(c.cat)) byCat.set(c.cat, []);
        byCat.get(c.cat).push({ uid, title: c.rest });
    }
    for (const [cat, items] of byCat) {
        for (const [uid, c] of shared(items, min)) top.set(uid, { cat: `${cat} › ${c.cat}`, rest: c.rest });
    }
    return top;
}

// ---------------------------------------------------------------- AI organiser: categories and tidy titles

export const ORG_LANG = { th: 'Thai', en: 'English' };
export const ORG_FALLBACK = { th: 'อื่น ๆ', en: 'Other' };
const oneLine = (t, n) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function bodySnippet(entry, maxLen) {
    const raw = String(entry?.content ?? '').trim();
    if (!raw) return '';
    const title = String(entry?.comment ?? '').trim().toLowerCase();
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const start = lines.length > 1 && lines[0].replace(/^#+\s*/, '').toLowerCase() === title ? 1 : 0;
    return oneLine(lines.slice(start).join(' '), maxLen);
}

function statusTag(e) {
    if (e.disable) return 'off';
    if (e.constant) return 'const';
    if (Number(e.position) === 4) return `@D${e.depth ?? 4}`;
    return 'key';
}

export const organizePlanSystem = lang => `You design categories for a SillyTavern roleplay lorebook so a user can browse hundreds of entries easily on a phone.
Input: one line per entry as "id | status | title | keywords | snippet" (status: key, const, off, @D#).

Rules:
- Design 4 to 10 clear, non-overlapping categories (1-3 words each) tailored to what this book actually contains (e.g., characters, factions/sects, locations, items/artifacts, events/history, rules/system, relationships).
- Split a large group (e.g., many characters) only along natural lines (team, faction, family, arc).
- Do NOT create duplicate or bilingual-redundant categories (never both "สถานที่" and "Locations").
- Write a crisp 1-line "about" definition for every category so later sorting batches stay consistent.
- Category names MUST be in ${ORG_LANG[lang] ?? 'Thai'}.
Keep any thinking brief. Answer with JSON only: {"categories":[{"name":"...","about":"short rule: what goes here"}]}`;

export function organizePlanRequest(entries) {
    const snipLen = entries.length <= 150 ? 80 : entries.length <= 350 ? 45 : 0;
    const rows = entries.map(e => {
        const base = `${e.uid} | ${statusTag(e)} | ${oneLine(e.comment, 80) || '(no title)'} | ${(e.key ?? []).slice(0, 3).map(k => oneLine(k, 28)).join(', ')}`;
        if (!snipLen) return base;
        const vague = !e.comment || /^(\d+|note|rule|system|entry|info)/i.test(String(e.comment).trim());
        const sn = bodySnippet(e, vague ? Math.max(snipLen, 90) : snipLen);
        return sn ? `${base} | ${sn}` : base;
    });
    return `Entries (id | status | title | keywords${snipLen ? ' | snippet' : ''}):\n${rows.join('\n')}`;
}

const cleanCatName = s => oneLine(String(s ?? '').replace(/^[[【〔(（]+|[\]】〕)）]+$/g, ''), 40);

export function parseOrganizePlan(text, lang = 'th') {
    const j = parseJsonLoose(text);
    const raw = Array.isArray(j?.categories) ? j.categories : [];
    const seen = new Set();
    const out = [];
    for (const c of raw) {
        const name = cleanCatName(typeof c === 'string' ? c : c?.name);
        const about = typeof c === 'string' ? '' : oneLine(c?.about, 140);
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ name, about });
    }
    if (out.length < 2) throw new Error('AI ไม่ได้ให้รายชื่อหมวดมาอย่างน้อย 2 หมวด');
    const fallback = ORG_FALLBACK[lang] ?? 'Other';
    if (!seen.has(fallback.toLowerCase())) {
        out.push({ name: fallback, about: lang === 'th' ? 'เอนทรีที่ไม่เข้าหมวดข้างบน' : 'Entries that do not fit above' });
    }
    return out.slice(0, 12);
}

export const organizeSystem = (lang, cats) => {
    const fallback = ORG_FALLBACK[lang] ?? 'Other';
    const hasFallback = cats.some(c => c.name.toLowerCase() === fallback.toLowerCase());
    const catList = [
        ...cats.map(c => `- ${c.name}${c.about ? `: ${c.about}` : ''}`),
        ...(hasFallback ? [] : [`- ${fallback}: entries that do not fit any category above`]),
    ].join('\n');

    return `You sort SillyTavern lorebook entries into fixed categories and give each a short, clean title.

Allowed categories (copy the name EXACTLY — do NOT invent new categories or translate them):
${catList}

Title rules:
- 1-6 words, max 40 characters: the clear subject name, not a sentence.
- Keep proper nouns in their original language and spelling — NEVER translate proper nouns.
- Remove file/book boilerplate in brackets (e.g. "[Long Book Name]", "_SillyTavern", "Lorebook", ".json", "v2"), leading emoji, underscores (replace with spaces), and redundant category prefixes.
- Keep meaningful disambiguating numbers/parts (e.g. "Arc 1", "Phase II", "Part 2"); drop meaningless import numbering like "01." or "#04".
- When multiple entries cover one subject: "Subject – aspect" with an en dash (e.g. "Cody – Childhood").
- If the title is already short and clear, keep it unchanged. If blank or meaningless, derive it from the text.
- English titles in Title Case.

Every input id must appear once.
Keep any thinking brief. Answer with JSON only: {"entries":[[id,"category","title"], ...]}`;
};

export function organizeRequest(entries) {
    return `Entries (id | status | title | keywords | start of text):\n${entries.map(e =>
        `${e.uid} | ${statusTag(e)} | ${oneLine(e.comment, 100) || '(no title)'} | ${(e.key ?? []).slice(0, 4).map(k => oneLine(k, 28)).join(', ')} | ${bodySnippet(e, 240)}`
    ).join('\n')}`;
}

/**
 * Parse the organiser's sorting reply.
 * Returns { entries: Map<string, { cat, name }>, missing: string[], unknownCats: string[] }.
 * Throws only when coverage falls below 40% so callers can retry missing IDs without discarding valid work.
 */
export function parseOrganizeReply(text, ids, { allowedCats = [], fallbackCat = 'อื่น ๆ', origById = null } = {}) {
    const j = parseJsonLoose(text);
    if (!Array.isArray(j?.entries)) throw new Error('คำตอบไม่มีรายการ entries');

    const want = new Set([...ids].map(String));
    const catMap = new Map(allowedCats.map(c => {
        const n = typeof c === 'string' ? c : c.name;
        return [n.toLowerCase(), n];
    }));
    const entries = new Map();
    const unknownCats = new Set();

    for (const it of j.entries) {
        const [id, rawCat, rawName] = Array.isArray(it)
            ? it
            : [it?.id, it?.category ?? it?.cat, it?.title ?? it?.name];
        const k = String(id ?? '');
        if (!want.has(k) || entries.has(k)) continue;

        const cleanedCat = cleanCatName(rawCat);
        let cat = catMap.size ? catMap.get(cleanedCat.toLowerCase()) : cleanedCat;
        if (!cat) {
            if (cleanedCat) unknownCats.add(cleanedCat);
            cat = catMap.get(fallbackCat.toLowerCase()) ?? fallbackCat;
        }

        let name = oneLine(rawName, 60);
        const catEsc = cat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        name = name.replace(new RegExp(`^[[【〔(（]${catEsc}[\\]】〕)）]\\s*`, 'i'), '').trim();
        if (!name && origById?.has(k)) name = oneLine(origById.get(k)?.comment, 60);

        entries.set(k, { cat, name });
    }

    const missing = [...want].filter(id => !entries.has(id));
    if (entries.size < Math.max(1, Math.ceil(want.size * 0.4))) {
        throw new Error(`AI ตอบมาแค่ ${entries.size} จาก ${want.size} เอนทรี`);
    }
    return { entries, missing, unknownCats: [...unknownCats] };
}

/** Main name of an entry, normalised for comparing. */
export const normTitle = comment => (titleParts(comment)[0] ?? '').toLowerCase().replace(/^(the|dr\.?|mr\.?|mrs\.?|ms\.?)\s+/, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- reading other formats

/**
 * What kind of lorebook file is this?
 * janitor  – JanitorAI export: a bare array of entries
 * st       – SillyTavern: { entries: { uid: entry } }
 * charbook – character_book / Chub lorebook: { entries: [ ... ] }
 * card     – a character card JSON with data.character_book
 * novel / agnai / risu – formats SillyTavern itself converts (index.js hands them to ST)
 */
export function detectFormat(json) {
    if (Array.isArray(json)) {
        return json.length && json.every(e => e && typeof e === 'object' && 'content' in e) ? 'janitor' : null;
    }
    if (!json || typeof json !== 'object') return null;
    if (json.lorebookVersion !== undefined) return 'novel';
    if (json.kind === 'memory') return 'agnai';
    if (json.type === 'risu') return 'risu';
    if (json.entries && typeof json.entries === 'object' && !Array.isArray(json.entries)) return 'st';
    if (Array.isArray(json.entries)) return 'charbook';
    if (Array.isArray(json.data?.character_book?.entries)) return 'card';
    if (Array.isArray(json.character_book?.entries)) return 'card';
    return null;
}

export const FORMAT_LABEL = {
    janitor: 'JanitorAI', st: 'SillyTavern', charbook: 'Character book', card: 'การ์ดตัวละคร',
    novel: 'NovelAI', agnai: 'Agnai', risu: 'RisuAI',
};

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);

/**
 * One entry from JanitorAI or the character_book spec → a SillyTavern entry.
 * Field names of both are accepted, so a Janitor array wrapped in { entries: [...] } also works.
 */
export function fromLooseEntry(e, index, { defaultPosition = POSITION.before, template = ENTRY_DEFAULTS } = {}) {
    const x = e.extensions && typeof e.extensions === 'object' ? e.extensions : {};
    const splitRaw = s => (typeof s === 'string' ? s.split(',') : []);
    const keys = cleanKeys(e.keys ?? e.key ?? splitRaw(e.keysRaw ?? e.keywordsRaw));
    const secondary = cleanKeys(e.secondary_keys ?? e.keysecondary ?? splitRaw(e.keysecondaryRaw));
    let position = x.position;
    if (position === undefined) position = e.position === 'before_char' ? POSITION.before : e.position === 'after_char' ? POSITION.after : defaultPosition;
    const mode = String(e.activationMode ?? '').toLowerCase();
    const probability = num(x.probability ?? e.probability, 100);
    const minMessages = num(e.minMessages, 0);
    const entry = {
        ...structuredClone(template),
        uid: index,
        displayIndex: index,
        key: keys,
        keysecondary: secondary,
        comment: String(e.comment || e.name || ''),
        content: String(e.content ?? ''),
        constant: !!e.constant || mode === 'constant' || mode === 'always',
        selective: secondary.length > 0,
        selectiveLogic: num(x.selectiveLogic ?? e.selectiveLogic, LOGIC.AND_ANY),
        order: num(e.insertion_order ?? e.order, 100),
        position: num(position, defaultPosition),
        depth: num(x.depth ?? e.depth, 4),
        disable: e.enabled === false || e.disable === true,
        addMemo: true,
        probability,
        useProbability: x.useProbability ?? probability < 100,
        excludeRecursion: x.exclude_recursion ?? e.excludeRecursion ?? false,
        preventRecursion: x.prevent_recursion ?? e.preventRecursion ?? false,
        delayUntilRecursion: x.delay_until_recursion ?? 0,
        group: String(x.group ?? e.group ?? e.inclusionGroupRaw ?? ''),
        groupOverride: x.group_override ?? !!e.prioritizeInclusion,
        groupWeight: num(x.group_weight ?? e.groupWeight, 100),
        scanDepth: x.scan_depth ?? null,
        caseSensitive: x.case_sensitive ?? (e.case_sensitive === true || e.caseSensitive === true ? true : null),
        matchWholeWords: x.match_whole_words ?? (typeof e.matchWholeWords === 'boolean' ? e.matchWholeWords : null),
        role: x.role ?? 0,
        sticky: x.sticky ?? null,
        cooldown: x.cooldown ?? null,
        delay: x.delay ?? (minMessages > 0 ? minMessages : null),
        extensions: { ...x },
    };
    const script = String(e.activationScript ?? '').trim();
    if (script) entry._script = script;
    if (e.category && e.category !== 'other') entry._category = String(e.category);
    return entry;
}

/**
 * Any supported file → { format, name, entries[] } with SillyTavern entries.
 * `convert` handles novel/agnai/risu (SillyTavern's own converters, passed in by index.js).
 */
export function readLorebook(json, { name = '', defaultPosition = POSITION.before, template = ENTRY_DEFAULTS, convert = null } = {}) {
    let format = detectFormat(json);
    if (!format) throw new Error('ไม่รู้จักรูปแบบไฟล์นี้ (ไม่ใช่ lorebook)');
    if (format === 'novel' || format === 'agnai' || format === 'risu') {
        if (!convert) throw new Error(`ยังอ่านไฟล์ ${FORMAT_LABEL[format]} ไม่ได้`);
        const st = convert(format, json);
        return { format, name: name || json.name || '', entries: stEntries(st, template) };
    }
    if (format === 'st') return { format, name: name || json.name || '', entries: stEntries(json, template) };
    const book = format === 'card' ? (json.data?.character_book ?? json.character_book) : format === 'charbook' ? json : { entries: json };
    const entries = book.entries.filter(e => e && typeof e === 'object').map((e, i) => fromLooseEntry(e, i, { defaultPosition, template }));
    const cardName = json.data?.name ?? json.name;
    return { format, name: name || book.name || (format === 'card' ? cardName : '') || '', entries };
}

function stEntries(world, template) {
    return Object.values(world.entries ?? {})
        .filter(e => e && typeof e === 'object')
        .sort((a, b) => num(a.displayIndex, num(a.uid, 0)) - num(b.displayIndex, num(b.uid, 0)) || num(a.uid, 0) - num(b.uid, 0))
        .map(e => ({ ...structuredClone(template), ...structuredClone(e), key: Array.isArray(e.key) ? [...e.key] : cleanKeys(e.key), keysecondary: Array.isArray(e.keysecondary) ? [...e.keysecondary] : cleanKeys(e.keysecondary) }));
}

/**
 * Several books → one list with fresh uids. Each entry remembers where it came from in `_src`.
 * @param {{name: string, entries: any[]}[]} books
 */
export function mergeBooks(books) {
    const out = [];
    for (const b of books) {
        for (const e of b.entries) {
            const copy = structuredClone(e);
            copy._src = b.name;
            copy._origUid = e.uid;
            copy._origDisplayIndex = e.displayIndex;
            copy.uid = out.length;
            copy.displayIndex = out.length;
            out.push(copy);
        }
    }
    return out;
}

/** Entries → a SillyTavern world file. Internal `_` fields are dropped. */
export function toWorld(entries, { prefixSource = false, template = ENTRY_DEFAULTS, baseWorld = null, preserveUids = !!baseWorld } = {}) {
    const world = baseWorld ? structuredClone(baseWorld) : { entries: {} };
    const prevEntries = world.entries && typeof world.entries === 'object' ? world.entries : {};
    world.entries = {};

    const isNonNegInt = v => typeof v === 'number' && Number.isInteger(v) && v >= 0;
    const used = new Set();
    let nextUid = 0;
    if (preserveUids) {
        for (const k of Object.keys(prevEntries)) {
            const n = Number(k);
            if (Number.isInteger(n) && n >= nextUid) nextUid = n + 1;
        }
        for (const e of entries) {
            if (isNonNegInt(e._origUid) && e._origUid >= nextUid) nextUid = e._origUid + 1;
            if (isNonNegInt(e.uid) && e.uid >= nextUid) nextUid = e.uid + 1;
        }
    }

    entries.forEach((e, i) => {
        const clean = { ...structuredClone(template) };
        for (const [k, v] of Object.entries(e)) if (!k.startsWith('_')) clean[k] = structuredClone(v);
        if (preserveUids) {
            let uid;
            if (isNonNegInt(e._origUid) && !used.has(e._origUid)) uid = e._origUid;
            else if (isNonNegInt(e.uid) && !used.has(e.uid)) uid = e.uid;
            else uid = nextUid++;
            while (used.has(uid)) uid = nextUid++;
            used.add(uid);
            clean.uid = uid;
            clean.displayIndex = isNonNegInt(e._origDisplayIndex)
                ? e._origDisplayIndex
                : isNonNegInt(e.displayIndex) ? e.displayIndex : i;
        } else {
            clean.uid = i;
            clean.displayIndex = i;
            used.add(i);
        }
        if (prefixSource && e._src && !clean.comment.startsWith(`[${e._src}]`)) clean.comment = `[${e._src}] ${clean.comment}`.trim();
        clean.selective = (clean.keysecondary?.length ?? 0) > 0 || clean.selective;
        world.entries[clean.uid] = clean;
    });

    if (preserveUids && Array.isArray(world.originalData?.entries)) {
        world.originalData.entries = world.originalData.entries.filter(x => used.has(Number(x.id)));
    }
    return world;
}

// ---------------------------------------------------------------- matching like SillyTavern

/** Does `key` occur in `text`? Same rules as SillyTavern's matchKeys (non-unicode \W, so Thai keys match inside words). */
// Big books (500+ entries, megabytes of text) are checked key by key against every entry,
// so lower-casing and regex building are cached instead of being redone millions of times.
const lowerCache = new Map();
function lowered(s) {
    let l = lowerCache.get(s);
    if (l === undefined) {
        if (lowerCache.size > 4000) lowerCache.clear();
        l = s.toLowerCase();
        lowerCache.set(s, l);
    }
    return l;
}
const regexCache = new Map();
function cachedRegex(key, make) {
    let r = regexCache.get(key);
    if (r === undefined) {
        if (regexCache.size > 4000) regexCache.clear();
        r = make();
        regexCache.set(key, r);
    }
    return r;
}

export function keyMatches(text, key, { caseSensitive = false, wholeWords = false } = {}) {
    const k = String(key ?? '');
    const re = cachedRegex(`R${k}`, () => parseRegexKey(k));
    if (re) return re.test(text);
    let hay = String(text ?? '');
    let needle = k.trim();
    if (!needle) return false;
    if (!caseSensitive) { hay = lowered(hay); needle = needle.toLowerCase(); }
    if (!hay.includes(needle)) return false;
    if (wholeWords && !/\s/.test(needle)) {
        return cachedRegex(`W${needle}`, () => new RegExp(`(?:^|\\W)(${escapeRegex(needle)})(?:$|\\W)`)).test(hay);
    }
    return true;
}

/**
 * Finds, in one pass over a text, which entries have a primary key in it. Used instead of
 * testing every key of every entry one by one, which takes seconds on big books.
 * The result is a superset (case-insensitive substring); confirm with firingKey().
 */
export function keyScanner(entries, names = {}) {
    // Aho-Corasick trie: O(text.length + matches) scan replacing O(K^2) lookahead regex
    const nodes = [{ next: new Map(), fail: 0, out: null }];
    const regexEntries = []; // entries with /regex/ keys are always candidates
    let hasPlain = false;

    for (const e of entries) {
        for (const raw of e.key ?? []) {
            const k = subMacros(raw, names).trim();
            if (!k) continue;
            if (parseRegexKey(k)) { regexEntries.push(e); continue; }
            const lk = k.toLowerCase();
            hasPlain = true;
            let cur = 0;
            for (let i = 0; i < lk.length; i++) {
                const ch = lk[i];
                let nxt = nodes[cur].next.get(ch);
                if (nxt === undefined) {
                    nxt = nodes.length;
                    nodes[cur].next.set(ch, nxt);
                    nodes.push({ next: new Map(), fail: 0, out: null });
                }
                cur = nxt;
            }
            if (!nodes[cur].out) nodes[cur].out = [e];
            else if (!nodes[cur].out.includes(e)) nodes[cur].out.push(e);
        }
    }

    if (hasPlain) {
        // BFS to build failure links and propagate output (dict) lists
        const queue = [];
        for (const child of nodes[0].next.values()) {
            nodes[child].fail = 0;
            queue.push(child);
        }
        for (let qi = 0; qi < queue.length; qi++) {
            const u = queue[qi];
            for (const [ch, v] of nodes[u].next) {
                queue.push(v);
                let f = nodes[u].fail;
                while (f !== 0 && !nodes[f].next.has(ch)) f = nodes[f].fail;
                const fv = nodes[f].next.get(ch) ?? 0;
                nodes[v].fail = fv;
                if (nodes[fv].out) {
                    if (!nodes[v].out) nodes[v].out = [...nodes[fv].out];
                    else for (const e of nodes[fv].out) if (!nodes[v].out.includes(e)) nodes[v].out.push(e);
                }
            }
        }
    }

    return text => {
        const out = new Set(regexEntries);
        if (!hasPlain) return out;
        const s = lowered(String(text ?? ''));
        let cur = 0;
        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            while (cur !== 0 && !nodes[cur].next.has(ch)) cur = nodes[cur].fail;
            cur = nodes[cur].next.get(ch) ?? 0;
            const hits = nodes[cur].out;
            if (hits) for (let j = 0; j < hits.length; j++) out.add(hits[j]);
        }
        return out;
    };
}

export function subMacros(s, names = {}) {
    const t = String(s ?? '');
    if (!t.includes('{{') && !t.includes('<')) return t;
    return t
        .replace(/\{\{char\}\}|<BOT>/gi, names.char || '{{char}}')
        .replace(/\{\{user\}\}|<USER>/gi, names.user || '{{user}}');
}

function matchOpts(entry, opts) {
    return {
        caseSensitive: entry.caseSensitive ?? opts.caseSensitive ?? false,
        wholeWords: entry.matchWholeWords ?? opts.wholeWords ?? false,
    };
}

/** The primary key that fires `entry` on `text`, or null. Secondary keys are checked too. */
export function firingKey(entry, text, opts = {}) {
    const mo = matchOpts(entry, opts);
    const names = opts.names ?? {};
    const hit = (entry.key ?? []).find(k => keyMatches(text, subMacros(k, names), mo));
    if (hit === undefined) return null;
    const sec = (entry.keysecondary ?? []).filter(Boolean);
    if (!entry.selective || !sec.length) return hit;
    const found = sec.map(k => keyMatches(text, subMacros(k, names), mo));
    const any = found.some(Boolean), all = found.every(Boolean);
    const logic = Number(entry.selectiveLogic ?? 0);
    const ok = logic === LOGIC.AND_ANY ? any : logic === LOGIC.NOT_ALL ? !all : logic === LOGIC.NOT_ANY ? !any : logic === LOGIC.AND_ALL ? all : true;
    return ok ? hit : null;
}

/**
 * Which entries would `text` trigger? Probability, groups, delays and the token budget are
 * ignored (the result is the worst case); recursion works as in SillyTavern.
 * @returns {{ hits: {entry:any, key:string|null, step:number, via:'constant'|'key'|'recursion'}[], tokens:number, steps:number }}
 */
export function simulate(entries, text, { recursive = true, maxSteps = 0, caseSensitive = false, wholeWords = false, names = {} } = {}) {
    const opts = { caseSensitive, wholeWords, names };
    const hits = [];
    const done = new Set();
    let recurse = '';
    let step = 0;
    const live = entries.filter(e => !e.disable);
    const scanner = keyScanner(live.filter(e => !e.constant), names);
    let chunk = text;
    while (step < 30) {
        step++;
        const now = [];
        // only entries with a key in the newly added text can newly fire
        const cand = scanner(chunk);
        for (const e of live) {
            if (done.has(e)) continue;
            if (e.constant) {
                if (step === 1) now.push({ entry: e, key: null, step, via: 'constant' });
                continue;
            }
            if (!cand.has(e)) continue;
            if (step > 1 && (e.excludeRecursion || !recurse)) continue;
            const scan = step === 1 ? text : recurse;
            const k = firingKey(e, scan, opts);
            if (k !== null) now.push({ entry: e, key: k, step, via: step === 1 ? 'key' : 'recursion' });
        }
        if (!now.length) break;
        for (const h of now) { done.add(h.entry); hits.push(h); }
        if (!recursive || (maxSteps && step >= maxSteps)) break;
        const more = now.filter(h => !h.entry.preventRecursion).map(h => subMacros(h.entry.content, names)).join('\n');
        if (!more) break;
        recurse = `${recurse}\n${more}`;
        chunk = more;
    }
    return { hits, tokens: hits.reduce((n, h) => n + estTokens(h.entry.content), 0), steps: step };
}

// ---------------------------------------------------------------- diagnosis

/** Clear everyday prose, function words, and generic nouns that misfire as standalone keys. */
export const GENERIC_WORDS = new Set(`
a an the i me my you your he him his she her it its we us our they them their this that these those
is are was were be been am do does did have has had will would can could should may might must
and or but if so not no yes up down in on at to of for from with by as into out over under off
mom mum dad mother father sister brother son daughter aunt uncle grandma grandpa baby kid kids boy girl man woman
men women guy lady sir madam mister miss mr mrs ms dr doc friend friends partner rival enemy boss
ticket arena center centre coach wing station library campus
hotel travel court market deli clinic mechanic doctor nurse teacher professor captain officer detective
police cop guard king queen prince princess lord master home house room school class office bar club
cafe shop store garden church temple tower bridge river lake sea ocean forest city town village street
road gate hall castle palace dungeon cave mountain hill field farm camp base lab hospital prison jail
ship car bus train plane bike phone computer game team crew gang guild family hero villain monster
demon angel god spirit ghost witch wizard mage knight soldier army war battle fight magic power energy
fire water ice earth wind light dark shadow night day morning evening sun moon star sky rain snow storm
blood heart soul mind body eye hand head love hate fear hope dream memory secret story book letter map
key door window bed table chair sword shield bow gun knife blade ring crown gold silver iron stone
glass wood paper food drink wine beer coffee tea bread meat apple
cat dog bird rabbit snake dragon tiger lion hawk deer horse mouse rat spider bee bug moth
shooter forward point season practice training film fouls statistics
`.trim().split(/\s+/));

/** Words that double as common nouns and character given names, surnames, or aliases. */
export const AMBIGUOUS_NAME_WORDS = new Set(`
mark rob bill pat ray art max hunter cook young long white black brown green
gray grey red blue cross chase price ward moss rivers grant park
rose lily ruby pearl crystal diamond jade amber violet iris hazel ivy holly
autumn summer winter spring dawn faith grace joy honey candy
fox wolf bear raven crow owl eagle rook bell switch brake conductor
`.trim().split(/\s+/));

/** Backwards-compatible union of GENERIC_WORDS and AMBIGUOUS_NAME_WORDS. */
export const COMMON_WORDS = new Set([...GENERIC_WORDS, ...AMBIGUOUS_NAME_WORDS]);

/** Detect logically dead or contradictory entry/group configurations. */
export function findDeadLogicIssues(liveEntries, { maxRecursionSteps = 0 } = {}) {
    const out = [];
    const scriptOfKey = k => {
        const s = String(k ?? '');
        if (/[ᄀ-ᇿ㄰-㆏가-힯]/.test(s)) return 'ko';
        if (/[぀-ヿㇰ-ㇿ]/.test(s)) return 'ja';
        if (/[㐀-䶿一-鿿]/.test(s)) return 'zh';
        if (THAI.test(s)) return 'th';
        if (/[Ѐ-ӿ]/.test(s)) return 'ru';
        if (/[؀-ۿ]/.test(s)) return 'ar';
        if (/[Ͱ-Ͽ]/.test(s)) return 'el';
        if (/[A-Za-z]/.test(s)) return 'latin';
        return '';
    };

    const byGroup = new Map();
    for (const e of liveEntries) {
        const label = nameOf(e);
        const delayRec = Number(e.delayUntilRecursion) || 0;
        if (delayRec > 0 && e.excludeRecursion) {
            out.push({ code: 'delay_exclude_recursion', severity: 'high', uid: e.uid, label: `${label}: ตั้ง delayUntilRecursion=${delayRec} ร่วมกับ excludeRecursion (ไม่มีวันติด)` });
        }
        if (maxRecursionSteps > 0 && delayRec > maxRecursionSteps) {
            out.push({ code: 'delay_exceeds_max_steps', severity: 'high', uid: e.uid, label: `${label}: ตั้ง delayUntilRecursion=${delayRec} สูงกว่า maxRecursionSteps=${maxRecursionSteps} (ไม่มีวันติด)` });
        }
        if (e.useProbability !== false && Number(e.probability ?? ENTRY_DEFAULTS.probability) === 0) {
            out.push({ code: 'zero_probability', severity: 'high', uid: e.uid, label: `${label}: probability = 0% (เปิดอยู่แต่จะไม่เคยติด)` });
        }
        if (Number(e.position) === POSITION.outlet && !String(e.outletName ?? '').trim()) {
            out.push({ code: 'empty_outlet', severity: 'high', uid: e.uid, label: `${label}: ตำแหน่งเป็น Outlet แต่ไม่ได้ใส่ชื่อ outletName` });
        }
        const sec = (e.keysecondary ?? []).map(k => String(k ?? '').trim()).filter(Boolean);
        if (e.selective && sec.length) {
            const logic = Number(e.selectiveLogic ?? 0);
            const primLower = new Set((e.key ?? []).map(k => String(k ?? '').trim().toLowerCase()).filter(Boolean));
            if (logic === LOGIC.NOT_ANY || logic === LOGIC.NOT_ALL) {
                const overlap = sec.filter(k => primLower.has(k.toLowerCase()));
                if (overlap.length) {
                    out.push({ code: 'selective_conflict', severity: 'high', uid: e.uid, label: `${label}: คีย์รองแบบห้ามมีซ้ำกับคีย์หลัก (${overlap.slice(0, 3).join(', ')})` });
                }
            } else if (logic === LOGIC.AND_ALL) {
                const scripts = new Set(sec.filter(k => !parseRegexKey(k)).map(scriptOfKey).filter(Boolean));
                if (scripts.size >= 2) {
                    out.push({ code: 'selective_conflict', severity: 'mid', uid: e.uid, label: `${label}: คีย์รองแบบต้องมีครบทุกคำปนกันหลายภาษา (${[...scripts].join('/')})` });
                }
            }
        }
        for (const g of groupsOf(e)) {
            if (!byGroup.has(g)) byGroup.set(g, []);
            byGroup.get(g).push(e);
        }
    }

    for (const [g, members] of byGroup) {
        if (members.length === 1) {
            out.push({ code: 'solo_group', severity: 'low', uid: members[0].uid, uids: [members[0].uid], label: `กลุ่ม “${g}” มีสมาชิกแค่ 1 เอนทรี (${nameOf(members[0])})` });
            continue;
        }
        const hasConst = members.some(e => e.constant);
        const hasKey = members.some(e => !e.constant);
        if (hasConst && hasKey) {
            out.push({ code: 'mixed_group', severity: 'mid', uids: members.map(e => e.uid), label: `กลุ่ม “${g}” ปนกันระหว่างติดตลอดกับคีย์เวิร์ด (${members.length} เอนทรี)` });
        }
        const overrides = members.filter(e => e.groupOverride);
        if (overrides.length >= 2) {
            const byOrder = new Map();
            for (const e of overrides) {
                const ord = num(e.order, 100);
                if (!byOrder.has(ord)) byOrder.set(ord, []);
                byOrder.get(ord).push(e);
            }
            for (const [ord, tied] of byOrder) {
                if (tied.length >= 2) {
                    out.push({ code: 'override_tie', severity: 'mid', uids: tied.map(e => e.uid), label: `กลุ่ม “${g}” มี groupOverride ชนกันที่ order=${ord} (${tied.map(nameOf).slice(0, 3).join(', ')})` });
                }
            }
        }
    }
    return out;
}

const SEVERITY_RANK = { high: 0, mid: 1, low: 2 };
let changeSeq = 0;
const change = (c) => ({ id: `c${++changeSeq}`, checked: true, ...c });

const keyText = e => [...(e.key ?? [])].join(' ');
const nameOf = e => titleParts(e.comment)[0] || (e.key ?? [])[0] || `#${e.uid}`;
/** "Kingsbridge point guard": the word is followed by an ordinary lower-case word, so it names a part of the same thing. */
function isPartOf(phrase, word, entry) {
    const raw = [...(entry.key ?? []), ...titleParts(entry.comment)].find(s => s.toLowerCase().includes(phrase.split(' ')[0])) ?? '';
    const m = new RegExp(`(?:^|\\s)${escapeRegex(word)}\\s+(\\S+)`, 'i').exec(raw);
    return !!m && /^[a-z]/.test(m[1]);
}
const isWordKey = k => !parseRegexKey(k) && !/\s/.test(String(k).trim());

/**
 * Look for everything that makes an imported book misfire.
 * @param {any[]} entries
 * @param {{ names?: {char?:string,user?:string}, recursive?: boolean, wholeWords?: boolean, caseSensitive?: boolean, isThaiDictWord?: (s:string)=>boolean }} ctx
 * @returns {{ id:string, severity:'high'|'mid'|'low', title:string, why:string, changes:any[], note?:string, examples?:string[] }[]}
 */
export function diagnose(entries, ctx = {}) {
    const names = ctx.names ?? {};
    const opts = { caseSensitive: ctx.caseSensitive ?? false, wholeWords: ctx.wholeWords ?? true, names };
    const live = entries.filter(e => !e.disable && !isGlossary(e));
    const issues = [];
    const byUid = new Map(entries.map(e => [e.uid, e]));

    // 0) Thai Unicode hygiene: zero-width characters & Thai vowel normalization variants in keys
    {
        const hasUnicodeNoise = s => /[\u200B-\u200D\u2060\uFEFF]|เเ|\u0E4D[\u0E48-\u0E4B]?\u0E32/.test(String(s ?? ''));
        const changes = [];
        for (const e of entries) {
            for (const field of ['key', 'keysecondary']) {
                const before = e[field] ?? [];
                if (!before.some(k => !parseRegexKey(String(k ?? '').trim()) && hasUnicodeNoise(k))) continue;
                const after = [];
                const seen = new Set();
                for (const raw of before) {
                    const s = String(raw ?? '');
                    const norm = parseRegexKey(s.trim()) ? s : normalizeThaiText(s);
                    if (!norm) continue;
                    const lk = norm.toLowerCase();
                    if (seen.has(lk)) continue;
                    seen.add(lk);
                    after.push(norm);
                }
                if (JSON.stringify(before) !== JSON.stringify(after)) {
                    changes.push(change({ op: 'set', uid: e.uid, field, value: after, label: `${nameOf(e)}: ล้างอักขระล่องหน/สระไทยผิดรูปใน${field === 'key' ? 'คีย์หลัก' : 'คีย์รอง'}` }));
                }
            }
        }
        if (changes.length) issues.push({
            id: 'unicode', kind: 'safe', short: 'ล้างอักขระล่องหนและสระไทยผิดรูป', severity: 'mid',
            fix: 'ลบอักขระล่องหน (zero-width) และปรับสระไทยที่พิมพ์ผิดรูป (เเ→แ, ํา→ำ, ํ้า→้ำ) โดยไม่ลบคีย์ทิ้ง',
            tradeoff: 'ไม่มีข้อเสีย คำเดิมอยู่ครบและจับคู่ในแชทได้ตรงขึ้น',
            title: `คีย์มีอักขระล่องหนหรือสระไทยผิดรูป ${changes.length} จุด`,
            why: 'SillyTavern เทียบคีย์ตรงตัวทีละอักขระ ถ้ามี zero-width หรือพิมพ์ เเ แทน แ / ํา แทน ำ คีย์จะไม่เคยติดแม้หน้าตาเหมือนกัน',
            changes,
        });
    }

    // 1) messy keys: "a, b" in one key, quotes, blanks, repeats
    {
        const changes = [];
        for (const e of entries) {
            for (const field of ['key', 'keysecondary']) {
                const before = e[field] ?? [];
                const after = cleanKeys(before);
                if (JSON.stringify(before) !== JSON.stringify(after)) {
                    changes.push(change({ op: 'set', uid: e.uid, field, value: after, label: `${nameOf(e)}: ${before.map(k => `“${k}”`).join(' ')} → ${after.map(k => `“${k}”`).join(' ')}` }));
                }
            }
        }
        if (changes.length) issues.push({
            id: 'messy', kind: 'safe', short: 'จัดรูปแบบคีย์', severity: 'low',
            fix: 'แยกคีย์ที่รวมอยู่ในช่องเดียว ตัดเครื่องหมายคำพูด และลบตัวซ้ำ',
            tradeoff: 'ไม่มีข้อเสีย คำที่ตั้งใจไว้ยังอยู่ครบ', title: `คีย์รูปแบบเพี้ยน ${changes.length} จุด`,
            why: 'มีคีย์ที่หลายคำรวมอยู่ในช่องเดียว (เช่น "Noel, Noely") มีเครื่องหมายคำพูดติดมา หรือซ้ำกัน ST จะมองทั้งก้อนเป็นคำเดียว เลยไม่เคยติด',
            changes,
        });
    }

    // 1b) Thai spelling consistency across entries (length >= 4, edit distance <= 1)
    {
        const thaiKeyOwners = new Map();
        for (const e of live) {
            for (const raw of e.key ?? []) {
                const k = normalizeThaiText(raw);
                if (!k || parseRegexKey(k) || !THAI.test(k) || [...k].length < 4) continue;
                if (!thaiKeyOwners.has(k)) thaiKeyOwners.set(k, new Set());
                thaiKeyOwners.get(k).add(nameOf(e));
            }
        }
        const skeleton = s => s.replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '');
        const editDistAtMost1 = (a, b) => {
            const ca = [...a], cb = [...b];
            if (Math.abs(ca.length - cb.length) > 1) return false;
            let i = 0, j = 0, diff = 0;
            while (i < ca.length && j < cb.length) {
                if (ca[i] === cb[j]) { i++; j++; continue; }
                if (++diff > 1) return false;
                if (ca.length > cb.length) i++;
                else if (cb.length > ca.length) j++;
                else { i++; j++; }
            }
            if (i < ca.length || j < cb.length) diff++;
            return diff === 1;
        };
        const keys = [...thaiKeyOwners.keys()];
        const pairs = [];
        for (let i = 0; i < keys.length && pairs.length < 15; i++) {
            const a = keys[i], sa = skeleton(a);
            for (let j = i + 1; j < keys.length && pairs.length < 15; j++) {
                const b = keys[j];
                if (sa === skeleton(b) || editDistAtMost1(a, b)) {
                    const oa = [...thaiKeyOwners.get(a)][0], ob = [...thaiKeyOwners.get(b)][0];
                    pairs.push(`“${a}” (${oa}) ↔ “${b}” (${ob})`);
                }
            }
        }
        if (pairs.length) issues.push({
            id: 'thaiSpelling', kind: 'info', short: 'สะกดชื่อไทยไม่ตรงกัน', severity: 'low',
            title: `พบคีย์ภาษาไทยที่สะกดต่างกันเล็กน้อย ${pairs.length} คู่`,
            why: 'ชื่อเดียวกันที่สะกดต่างกันในเล่ม (เช่น โคดี้/โคดี หรือ มาร์ค/มาร์ก) ทำให้อภิธานชื่อไม่สม่ำเสมอและบางเอนทรีอาจไม่ติด',
            examples: pairs.slice(0, 8),
            changes: [],
        });
    }

    // 2) the same thing written twice (common when a bot ships several books)
    const dupPairs = [];
    {
        const changes = [];
        const titles = live.map(e => ({ e, t: normTitle(e.comment) })).filter(x => x.t.split(' ').length >= 2);
        const used = new Set();
        const pairedTitle = new Set(); // "title|book": a book's sub-topics ("Marc Ellis — Stats") don't all pile into one entry
        for (let i = 0; i < titles.length; i++) {
            for (let j = i + 1; j < titles.length; j++) {
                const a = titles[i], b = titles[j];
                if (used.has(a.e) || used.has(b.e)) continue;
                if (pairedTitle.has(`${a.t}|${a.e._src}`) || pairedTitle.has(`${b.t}|${b.e._src}`)) continue;
                // already merged one entry of this title from that book: the rest are sub-topics
                if ((a.e._merged ?? []).includes(`${b.t}|${b.e._src}`) || (b.e._merged ?? []).includes(`${a.t}|${a.e._src}`)) continue;
                // inside one book the author split topics on purpose ("Marc Ellis — Stats"); only compare across books
                const sameBook = (a.e._src ?? '') === (b.e._src ?? '');
                if (sameBook && a.e.comment.trim().toLowerCase() !== b.e.comment.trim().toLowerCase()) continue;
                // "Head Coach Raymond Hale" ends with "Coach Raymond Hale"
                const exactTitle = a.t === b.t;
                const suffixMatch = !exactTitle && (a.t.endsWith(` ${b.t}`) || b.t.endsWith(` ${a.t}`));
                if (!exactTitle && !suffixMatch) continue;
                const [keep, drop] = a.e.content.length >= b.e.content.length ? [a.e, b.e] : [b.e, a.e];
                used.add(drop);
                pairedTitle.add(`${a.t}|${a.e._src}`).add(`${b.t}|${b.e._src}`);
                dupPairs.push([keep, drop]);
                const hasSec = (keep.keysecondary?.length ?? 0) > 0 || (drop.keysecondary?.length ?? 0) > 0;
                const conflictLogic = hasSec && (keep.selectiveLogic ?? 0) !== (drop.selectiveLogic ?? 0);
                const conflictSetting = (keep.position ?? 0) !== (drop.position ?? 0)
                    || !!keep.constant !== !!drop.constant
                    || !!keep.disable !== !!drop.disable
                    || String(keep.group ?? '').trim() !== String(drop.group ?? '').trim()
                    || (keep.sticky ?? 0) !== (drop.sticky ?? 0)
                    || (keep.cooldown ?? 0) !== (drop.cooldown ?? 0)
                    || (keep.delay ?? 0) !== (drop.delay ?? 0)
                    || (keep.probability ?? ENTRY_DEFAULTS.probability) !== (drop.probability ?? ENTRY_DEFAULTS.probability)
                    || !!(keep.useProbability ?? ENTRY_DEFAULTS.useProbability) !== !!(drop.useProbability ?? ENTRY_DEFAULTS.useProbability);
                const warns = [];
                if (suffixMatch) warns.push('ชื่อคล้ายกันเท่านั้น');
                if (conflictLogic) warns.push('เงื่อนไขคีย์รองต่างกัน');
                if (conflictSetting) warns.push('ตั้งค่าต่างกัน');
                const where = keep._src && drop._src && keep._src !== drop._src ? ` (${drop._src} → ${keep._src})` : '';
                const warnText = warns.length ? ` — ${warns.join(', ')} (ตรวจก่อนรวม)` : '';
                changes.push(change({
                    op: 'merge', uid: drop.uid, into: keep.uid,
                    checked: warns.length === 0,
                    label: `รวม “${drop.comment}” เข้ากับ “${keep.comment}”${where}${warnText}`,
                }));
            }
        }
        // Cross-book pairs with high key overlap (Jaccard >= 0.6 and >= 2 shared keys) even when titles differ
        const keySets = live.map(e => ({ e, set: new Set((e.key ?? []).map(k => String(k).trim().toLowerCase()).filter(Boolean)) })).filter(x => x.set.size >= 2);
        for (let i = 0; i < keySets.length; i++) {
            for (let j = i + 1; j < keySets.length; j++) {
                const a = keySets[i], b = keySets[j];
                if (used.has(a.e) || used.has(b.e)) continue;
                if ((a.e._src ?? '') === (b.e._src ?? '')) continue;
                let shared = 0;
                for (const k of a.set) if (b.set.has(k)) shared++;
                if (shared < 2) continue;
                const jaccard = shared / (a.set.size + b.set.size - shared);
                if (jaccard < 0.6) continue;
                const [keep, drop] = a.e.content.length >= b.e.content.length ? [a.e, b.e] : [b.e, a.e];
                used.add(drop);
                dupPairs.push([keep, drop]);
                const where = keep._src && drop._src ? ` (${drop._src} → ${keep._src})` : '';
                changes.push(change({
                    op: 'merge', uid: drop.uid, into: keep.uid,
                    checked: false,
                    label: `รวม “${drop.comment}” เข้ากับ “${keep.comment}”${where} — คีย์ซ้ำกัน ${Math.round(jaccard * 100)}% (ตรวจก่อนรวม)`,
                }));
            }
        }
        if (changes.length) issues.push({
            id: 'dupes', kind: 'safe', short: 'รวมเอนทรีที่ซ้ำกัน', severity: 'mid',
            fix: 'รวมเนื้อหาของทั้งสองไว้ในเอนทรีที่ยาวกว่า และรวมคีย์ของทั้งสอง ตัวที่สั้นกว่าถูกลบ',
            tradeoff: 'เอนทรีที่รวมแล้วยาวขึ้น แต่ไม่ติดซ้ำ 2 ที่ คู่ที่ชื่อแค่คล้ายกัน คีย์ซ้ำแต่ชื่อต่าง หรือตั้งค่าต่างกัน จะไม่ติ๊กให้อัตโนมัติ', title: `เรื่องเดียวกันเขียนไว้ 2 ที่ ${changes.length} คู่`,
            why: 'คีย์ของทั้งสองตัวทับกัน พอพูดถึงเรื่องนี้จะติดทั้งคู่ กินโทเคน 2 เท่า และถ้าเนื้อหาไม่ตรงกัน โมเดลจะสับสน รวมเป็นเอนทรีเดียว: เอาเนื้อหามาต่อกันและรวมคีย์',
            changes,
        });
    }
    const dupOf = new Map();
    for (const [a, b] of dupPairs) { dupOf.set(a, b); dupOf.set(b, a); }

    // 3) keys that are in practically every message: the character's own name, {{user}}, or words in most entries
    const keyFreq = new Map(); // lower key -> number of OTHER entries whose content has it
    // which entries each content could trigger, found in one pass per content
    const scanAll = keyScanner(live, names);
    const reachOf = new Map(live.map(o => [o, scanAll(subMacros(o.content, names))]));
    {
        const changes = [];
        const ownsBook = ctx.bookBelongsToChar !== false;
        const always = [names.char, names.user, ...String(names.char ?? '').split(/\s+/)].filter(s => s && s.length > 1).map(s => s.toLowerCase());
        const minShare = Math.max(4, Math.ceil(live.length * 0.4));
        const hub = [];
        for (const e of live) {
            if (e.constant) continue;
            for (const k of e.key ?? []) {
                if (parseRegexKey(k)) continue;
                const lk = k.toLowerCase().trim();
                let reason = null;
                if (/^\{\{(char|user)\}\}$/i.test(k) || /^<(bot|user)>$/i.test(k)) reason = 'macro';
                else if (always.includes(lk)) reason = 'name';
                else if (!isWordKey(k)) continue;
                else {
                    // only contents that still recurse can pull this entry in
                    if (!keyFreq.has(lk)) keyFreq.set(lk, live.filter(o => o !== e && !o.preventRecursion && reachOf.get(o).has(e) && keyMatches(subMacros(o.content, names), k, opts)).length);
                    if (keyFreq.get(lk) >= minShare) reason = 'everywhere';
                }
                if (!reason) continue;
                const left = (e.key ?? []).filter(x => x !== k).length;
                if (reason === 'everywhere') {
                    hub.push(change({ op: 'removeKey', uid: e.uid, key: k, checked: false, label: `${nameOf(e)}: ลบคีย์ “${k}” (อยู่ในเนื้อหาของ ${keyFreq.get(lk)} เอนทรี)` }));
                    continue;
                }
                const autoTick = left > 0 && (reason === 'macro' || ownsBook);
                const why = reason === 'macro'
                    ? 'ชื่อผู้เล่น/ตัวละครหลัก'
                    : ownsBook ? 'ชื่อตัวละครหลัก' : 'ตรงกับชื่อแชทที่เปิดอยู่ แต่เล่มนี้ไม่ใช่เล่มหลักของตัวละครนี้ (ไม่ติ๊กให้)';
                changes.push(change({ op: 'removeKey', uid: e.uid, key: k, checked: autoTick, label: `${nameOf(e)}: ลบคีย์ “${k}” (${why})` }));
            }
        }
        if (hub.length) issues.push({
            id: 'hubkeys', kind: 'keys', short: 'ลบคีย์ที่อยู่ในเนื้อหาของเอนทรีอื่นจำนวนมาก', severity: 'low', title: `คีย์ที่อยู่ในเนื้อหาของเอนทรีอื่นจำนวนมาก ${hub.length} คีย์`,
            why: 'ชื่อพวกนี้ถูกพูดถึงในเนื้อหาของเอนทรีอื่นเป็นจำนวนมาก พอเปิด recursion อยู่ แค่เอนทรีไหนติด ก็ลากเอนทรีเจ้าของชื่อตามมาเกือบทุกครั้ง',
            fix: 'ลบคำนั้นออกจากคีย์',
            tradeoff: 'ไม่ติ๊กไว้ให้ เพราะทางแก้ที่ดีกว่าคือข้อ “ลูกโซ่ recursion” พอซ่อมข้อนั้นแล้ว ข้อนี้จะหายไปเอง ถ้าลบคีย์ที่เป็นชื่อหลักของเอนทรี แชทพูดถึงชื่อนั้นแล้วเอนทรีจะไม่ติด',
            changes: hub,
        });
        if (changes.length) issues.push({
            id: 'everywhere', kind: 'keys', short: 'ลบคีย์ที่เป็นชื่อตัวละครหลัก', severity: 'high', title: `คีย์เป็นชื่อตัวละครหลัก ${changes.length} คีย์`,
            why: 'ST ใส่ชื่อคนพูดไว้หน้าทุกข้อความ ชื่อตัวละครหลักและ {{user}} จึงอยู่ในแชททุกเทิร์น เอนทรีที่ใช้ชื่อพวกนี้เป็นคีย์จะติดตลอดเหมือนเป็น constant',
            fix: 'ลบชื่อนั้นออกจากคีย์ เอนทรีจะติดด้วยคีย์อื่นที่เหลือแทน',
            tradeoff: ownsBook
                ? 'ข้อมูลของตัวละครหลักมักอยู่ในการ์ดอยู่แล้ว ถ้าอยากให้เอนทรีนี้อยู่ทุกเทิร์นจริง ๆ ให้เอาติ๊กออก แล้วตั้งเป็น “ติดตลอด” แทน'
                : 'เล่มนี้เป็นเล่ม Global หรือของตัวละครอื่น จึงไม่ติ๊กชื่อตัวละครของแชทที่เปิดอยู่ให้อัตโนมัติ เลือกติ๊กเองหากตั้งใจลบ',
            changes,
        });
    }

    // 4) generic words / numbers / very short keys (two-tier GENERIC_WORDS vs AMBIGUOUS_NAME_WORDS + DF check)
    {
        const changes = [];
        const minDf = Math.max(2, Math.ceil(live.length * 0.25));
        for (const e of live) {
            if (e.constant) continue;
            for (const k of e.key ?? []) {
                if (!isWordKey(k)) continue;
                const t = String(k).trim();
                const lk = t.toLowerCase();
                let why = null;
                let autoTick = true;
                if (/^#?\d+$/.test(t)) why = 'ตัวเลขอย่างเดียว';
                else if (!THAI.test(t) && t.length <= 2) why = 'สั้นเกินไป';
                else if (THAI.test(t) && ctx.isThaiDictWord?.(t) && [...t].length <= 4) why = 'คำไทยสั้นที่ไปติดกลางคำอื่นได้';
                else if (!THAI.test(t) && GENERIC_WORDS.has(lk)) why = 'คำทั่วไป';
                else if (!THAI.test(t) && AMBIGUOUS_NAME_WORDS.has(lk)) {
                    why = 'คำทั่วไปที่อาจเป็นชื่อตัวละคร (ตรวจก่อนลบ)';
                    autoTick = false;
                } else if (!THAI.test(t) && t === lk && /^[a-z][a-z'-]+$/.test(t)) {
                    // Use Document Frequency across live entries so rare lowercase romaji/pinyin keys are not auto-ticked
                    if (live.length >= 4) {
                        const df = live.filter(o => o !== e && reachOf.get(o).has(e) && keyMatches(subMacros(o.content, names), t, opts)).length;
                        if (df >= minDf) why = `คำตัวเล็กที่โผล่ใน ${df} เอนทรี`;
                    }
                }
                if (!why) continue;
                if (changes.some(c => c.uid === e.uid && c.key === k)) continue;
                const left = (e.key ?? []).filter(x => x !== k).length;
                changes.push(change({ op: 'removeKey', uid: e.uid, key: k, checked: autoTick && left > 0, label: `${nameOf(e)}: ลบคีย์ “${k}” (${why})${left ? '' : ' — เป็นคีย์เดียวที่มี'}` }));
            }
        }
        // don't list again what "everywhere" already covers
        const taken = new Set((issues.find(i => i.id === 'everywhere')?.changes ?? []).map(c => `${c.uid}|${c.key}`));
        const left = changes.filter(c => !taken.has(`${c.uid}|${c.key}`));
        if (left.length) issues.push({
            id: 'generic', kind: 'keys', short: 'ลบคีย์ที่เป็นคำทั่วไป', severity: 'mid',
            fix: 'ลบคำทั่วไปออกจากคีย์ เหลือชื่อเฉพาะไว้ให้ติด',
            tradeoff: 'ต้องพูดชื่อเฉพาะถึงจะติด เช่นลบ “Mom” ของ Dana แล้ว ต้องพูดว่า Dana ถึงจะติด คีย์ที่เป็นคีย์เดียวหรืออาจเป็นชื่อตัวละครจะไม่ติ๊กไว้ให้', title: `คีย์เป็นคำทั่วไป ${left.length} คีย์`,
            why: 'คำอย่าง coach, library, #11 หรือคำตัวเล็กที่โผล่บ่อยในหลายเอนทรี ใช้กันในประโยคปกติ เอนทรีเลยติดทั้งที่เรื่องไม่ได้พูดถึงสิ่งนั้น ลบคีย์พวกนี้ทิ้ง ยังเหลือชื่อเต็มให้ติดอยู่',
            changes: left,
        });
    }

    // 5) one-word key of entry A that is part of another entry's name ("Mercer" vs "Eli Mercer")
    {
        const changes = [];
        const covered = new Set(issues.flatMap(i => i.changes).filter(c => c.op === 'removeKey').map(c => `${c.uid}|${c.key.toLowerCase()}`));
        const dropTitle = s => s.replace(/^(the|dr\.?|mr\.?|mrs\.?|ms\.?|officer|detective|coach|professor)\s+/i, '');
        const phrasesOf = e => [...(e.key ?? []).filter(k => !isWordKey(k) && !parseRegexKey(k)), ...titleParts(e.comment)]
            .map(s => dropTitle(s.trim()).toLowerCase()).filter(s => s.includes(' '));
        const phrases = live.map(e => ({ e, list: phrasesOf(e) }));
        for (const a of live) {
            if (a.constant) continue;
            const own = new Set(phrasesOf(a));
            for (const k of a.key ?? []) {
                if (!isWordKey(k) || THAI.test(k)) continue;
                const lk = k.toLowerCase();
                if (covered.has(`${a.uid}|${lk}`)) continue;
                const re = new RegExp(`(?:^|\\s)${escapeRegex(lk)}(?:\\s|$)`);
                const hitBy = [];
                for (const p of phrases) {
                    if (p.e === a || dupOf.get(a) === p.e || (p.e.key ?? []).some(x => x.toLowerCase() === lk)) continue;
                    const bad = p.list.find(s => re.test(s) && !own.has(s) && !isPartOf(s, lk, p.e));
                    if (bad && !hitBy.includes(nameOf(p.e))) hitBy.push(nameOf(p.e));
                }
                if (!hitBy.length) continue;
                const surname = [...own].some(s => { const w = s.split(/\s+/); return w.length > 1 && w[w.length - 1] === lk; });
                const left = (a.key ?? []).filter(x => x !== k).length;
                const others = hitBy.slice(0, 3).join(', ') + (hitBy.length > 3 ? ` +${hitBy.length - 3}` : '');
                changes.push(change({
                    op: 'removeKey', uid: a.uid, key: k, checked: surname && left > 0,
                    label: `${nameOf(a)}: “${k}” ไปติดตอนพูดถึง ${others}${surname ? ' (เป็นนามสกุล)' : ' — ถ้าลบ ต้องพิมพ์ชื่อเต็มถึงจะติด'}`,
                }));
            }
        }
        changes.sort((x, y) => Number(y.checked) - Number(x.checked));
        if (changes.length) issues.push({
            id: 'clash', kind: 'keys', short: 'ลบคีย์ที่ชนกับชื่ออื่น', severity: 'mid',
            fix: 'ลบคำเดียวที่ไปตรงกับชื่อของเอนทรีอื่นออกจากคีย์',
            tradeoff: 'ติ๊กไว้ให้เฉพาะนามสกุล ซึ่งในแชทไม่ค่อยเรียกเดี่ยว ๆ ชื่อต้น (เช่น “Malik”) ถ้าลบแล้ว ต้องพิมพ์ชื่อเต็มถึงจะติด ถ้าแชทเรียกชื่อต้นเป็นหลัก อย่าลบ', title: `คีย์ชนกับชื่อของเอนทรีอื่น ${changes.length} คีย์`,
            why: 'คีย์คำเดียวที่เป็นส่วนหนึ่งของชื่ออื่น เช่น “Mercer” ของตัวร้ายไปติดตอนพูดถึง “Eli Mercer” เพื่อนร่วมทีม ติ๊กไว้ให้เฉพาะนามสกุล ส่วนชื่อต้นเลือกเองว่าจะเก็บไหม',
            changes,
        });
    }

    // 5b) self-recursion: entry's own content triggers its own key when neither preventRecursion nor excludeRecursion is set
    {
        const changes = [];
        for (const e of live) {
            if (e.constant || e.preventRecursion || e.excludeRecursion) continue;
            const text = subMacros(e.content, names);
            const hit = firingKey(e, text, opts);
            if (hit !== null) {
                changes.push(change({
                    op: 'set', uid: e.uid, field: 'preventRecursion', value: true,
                    label: `${nameOf(e)}: คีย์ “${hit}” อยู่ในเนื้อหาตัวเอง (เปิด Prevent further recursion)`,
                }));
            }
        }
        if (changes.length) issues.push({
            id: 'selfrec', kind: 'safe', short: 'กันเอนทรีวนเรียกตัวเอง', severity: 'high',
            fix: 'เปิด “Prevent further recursion” ให้เอนทรีที่เนื้อหาตรงกับคีย์ของตัวเอง',
            tradeoff: 'เนื้อหาของเอนทรีนี้จะไม่ถูกนำไปสแกนหาคีย์ต่อ แต่ตัวยังติดจากแชทได้ตามปกติ',
            title: `เอนทรีมีคีย์ตัวเองอยู่ในเนื้อหา ${changes.length} เอนทรี`,
            why: 'เมื่อเปิด recursion เอนทรีที่มีคีย์ของตัวเองในเนื้อหาอาจกระตุ้นรอบสแกนซ้ำโดยไม่จำเป็น การเปิด Prevent further recursion ช่วยตัดวงจรนี้ได้ทันที',
            changes,
        });
    }

    // 5c) dead logic / contradictory configurations
    {
        const dead = findDeadLogicIssues(live, { maxRecursionSteps: ctx.maxRecursionSteps ?? 0 });
        if (dead.length) issues.push({
            id: 'deadlogic', kind: 'info', short: 'เงื่อนไขขัดแย้ง/ไม่มีวันติด',
            severity: dead.some(d => d.severity === 'high') ? 'high' : 'mid',
            title: `พบเงื่อนไขที่ขัดแย้งหรือไม่มีวันติด ${dead.length} จุด`,
            why: 'เอนทรีหรือกลุ่มที่ตั้งค่าขัดแย้งกัน (เช่น delayUntilRecursion ร่วมกับ excludeRecursion, probability 0%, Outlet ว่าง, คีย์รองขัดกัน หรือกลุ่มที่ชนกัน) จะทำให้ไม่ติดหรือสุ่มผิดพลาด',
            examples: dead.slice(0, 8).map(d => d.label),
            changes: [],
        });
    }

    // 6) recursion chains
    {
        const links = new Map(); // entry -> entries its content triggers
        for (const e of live) {
            if (e.preventRecursion) continue;
            const text = subMacros(e.content, names);
            const cand = reachOf.get(e);
            const out = live.filter(o => o !== e && cand.has(o) && !o.constant && !o.excludeRecursion && firingKey(o, text, opts) !== null);
            if (out.length) links.set(e, out);
        }
        if (links.size) {
            const reach = (start) => {
                const seen = new Set([start]);
                const queue = [start];
                while (queue.length) for (const n of links.get(queue.shift()) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
                return seen.size - 1;
            };
            // the full reach of every entry is slow on big books; the biggest chains start at the entries that link most
            const byFanOut = [...links.keys()].sort((a, b) => links.get(b).length - links.get(a).length);
            const ranked = byFanOut.slice(0, 40)
                .map(e => ({ e, n: reach(e), direct: links.get(e).length })).sort((a, b) => b.n - a.n || b.direct - a.direct);
            const top = ranked[0];
            // Trace multi-hop upstream ancestors of any delayUntilRecursion entry so none are auto-ticked
            const rev = new Map();
            for (const [src, targets] of links) {
                for (const t of targets) {
                    if (!rev.has(t)) rev.set(t, []);
                    rev.get(t).push(src);
                }
            }
            const delayAncestors = new Set();
            const q = live.filter(e => e.delayUntilRecursion);
            while (q.length) {
                const cur = q.shift();
                for (const parent of rev.get(cur) ?? []) {
                    if (!delayAncestors.has(parent)) { delayAncestors.add(parent); q.push(parent); }
                }
            }
            const delaySources = [];
            const safeSources = [];
            for (const src of byFanOut) {
                if (delayAncestors.has(src)) delaySources.push(src);
                else safeSources.push(src);
            }
            const hubs = safeSources.filter(e => links.get(e).length >= 3);
            const changes = [];
            if (safeSources.length) {
                changes.push(change({ op: 'setAll', field: 'preventRecursion', value: true, uids: safeSources.map(e => e.uid), label: `เปิด Prevent further recursion ให้ ${safeSources.length} เอนทรีที่ลากตัวอื่น${hubs.length ? ` (ตัวกระจายหลัก ${hubs.length} ตัว)` : ''}` }));
            }
            if (delaySources.length) {
                changes.push(change({ op: 'setAll', field: 'preventRecursion', value: true, checked: false, uids: delaySources.map(e => e.uid), label: `เปิด Prevent further recursion ให้ ${delaySources.length} เอนทรีที่ลากเอนทรีแบบ delayUntilRecursion (ไม่ติ๊กให้ — ถ้าเปิด เอนทรีปลายทางจะไม่มีวันติด)` }));
            }
            issues.push({
                id: 'recursion', kind: 'safe', short: 'ตัดลูกโซ่ recursion',
                fix: 'เปิด “Prevent further recursion” ให้เอนทรีที่ลากตัวอื่น เนื้อหาของมันจะไม่ถูกเอาไปหาคีย์ต่อ',
                tradeoff: 'เอนทรีจะติดเฉพาะตอนแชทพูดถึงจริง ไม่ถูกลากมาตามชื่อในเนื้อหาอื่น (แบบเดียวกับ JanitorAI) ข้อนี้ข้อเดียวแก้ระเบิดได้เกือบทั้งหมด ควรซ่อมก่อนข้ออื่น' +
                    (delaySources.length ? ` (เว้น ${delaySources.length} เอนทรีที่ตั้งใจลากตัวที่ตั้ง delayUntilRecursion ไว้ ไม่ติ๊กให้อัตโนมัติ)` : ''),
                severity: ctx.recursive === false ? 'mid' : 'high',
                title: `ลูกโซ่ recursion: ติด 1 เอนทรี ลากตามมาได้ถึง ${top.n} เอนทรี`,
                why: 'เนื้อหาของเอนทรีมีชื่อของเอนทรีอื่น พอเอนทรีหนึ่งติด ST จะเอาเนื้อหาไปสแกนต่อ แล้วดึงเอนทรีอื่นตามมาเป็นทอด ๆ JanitorAI ไม่มีระบบนี้ บอทที่ทำมาจากที่นั่นจึงไม่ได้เขียนเผื่อ' +
                    (ctx.recursive === false ? ' (ตอนนี้ ST ของเราปิด recursion อยู่ แต่คนที่เอาไปใช้ต่ออาจเปิดไว้)' : ''),
                examples: ranked.slice(0, 3).map(r => `${nameOf(r.e)} (${r.direct} ตัวตรง) → ${links.get(r.e).slice(0, 4).map(nameOf).join(', ')}${links.get(r.e).length > 4 ? ` +${links.get(r.e).length - 4}` : ''} (รวมทอดต่อ ๆ ไป ${r.n})`),
                changes,
            });
        }
    }

    // 7) too many always-on entries
    // Constants in one inclusion group are a random table (quotes, events, weather): SillyTavern
    // puts only one of them in each turn, so a group counts once, as its largest member, and is
    // never offered for "un-constant" (with no keys they would stop firing at all).
    {
        const consts = live.filter(e => e.constant);
        const solo = consts.filter(e => !groupsOf(e).length);
        const groups = new Set(consts.flatMap(e => groupsOf(e).slice(0, 1)));
        const { count, tokens } = turnSlots(consts);
        if (solo.length && (count > 3 || tokens > 1500)) {
            const inGroups = consts.length - solo.length;
            issues.push({
                id: 'constant', kind: 'safe', short: 'เลิกติดตลอด (constant)', severity: 'high',
                fix: 'เปลี่ยนเป็นติดเมื่อเจอคีย์',
                tradeoff: 'ไม่ติ๊กไว้ให้อัตโนมัติเพื่อไม่ให้เผลอปิดกฎโลกหรือสไตล์ที่ต้องอยู่ทุกเทิร์น — เลือกติ๊กเฉพาะตัวที่ควรติดเมื่อเจอคีย์ (เช่น ตัวละครรอง/สถานที่)',
                title: `ติดตลอด (constant) ${solo.length} เอนทรี${groups.size ? ` + กลุ่มสุ่ม ${groups.size} กลุ่ม` : ''} ≈ ${tokens.toLocaleString()} โทเคนทุกเทิร์น`,
                why: 'เอนทรี constant เข้า prompt ทุกเทิร์นโดยไม่ต้องเจอคีย์ ควรเหลือเฉพาะเรื่องที่ต้องรู้ตลอด เช่น ภาพรวมโลก ที่เหลือเปลี่ยนให้ติดเมื่อเจอคีย์' +
                    (inGroups ? ` (constant ${inGroups} เอนทรีที่อยู่ใน inclusion group นับกลุ่มละ 1 เพราะ ST สุ่มใส่แค่ตัวเดียวต่อเทิร์น จึงไม่อยู่ในรายการให้แก้)` : ''),
                changes: solo.map(e => change({
                    op: 'set', uid: e.uid, field: 'constant', value: false,
                    checked: false,
                    label: `${nameOf(e)} (≈${estTokens(e.content)} โทเคน)${(e.key ?? []).length ? '' : ' — ไม่มีคีย์ ถ้าเปลี่ยนจะไม่ติดเลย'}`,
                })),
            });
        }
    }

    // 8) entries that can never fire
    {
        const changes = live.filter(e => !e.constant && !(e.key ?? []).length).map(e => {
            const parts = titleParts(e.comment).filter(p => p.length > 2);
            return change({ op: 'set', uid: e.uid, field: 'key', value: parts, checked: parts.length > 0, label: parts.length ? `${nameOf(e)}: ใช้ชื่อเอนทรีเป็นคีย์ (${parts.join(', ')})` : `#${e.uid}: ไม่มีทั้งคีย์และชื่อ ต้องใส่เอง` });
        });
        if (changes.length) issues.push({
            id: 'nokeys', kind: 'safe', short: 'ใส่คีย์ให้เอนทรีที่ไม่มีคีย์', severity: 'mid',
            fix: 'ใช้ชื่อเอนทรีเป็นคีย์',
            tradeoff: 'ถ้าชื่อเอนทรีไม่ใช่คำที่แชทใช้จริง ให้ไปแก้คีย์เองในหน้าเล่มทีหลัง', title: `ไม่มีคีย์ ${changes.length} เอนทรี (ไม่มีวันติด)`,
            why: 'เอนทรีที่ไม่ได้เป็น constant และไม่มีคีย์ จะไม่ถูกใส่เข้า prompt เลย',
            changes,
        });
    }

    // 9) syntax from other sites that ST prints as-is
    {
        const changes = [];
        const notes = [];
        for (const e of live) {
            if (/^\s*@@/m.test(e.content)) changes.push(change({ op: 'stripDecorators', uid: e.uid, label: `${nameOf(e)}: ลบบรรทัด @@ ของ RisuAI` }));
            if (/\{\{#(if|each|when)\b|\{\{\/(if|each|when)\}\}/i.test(e.content)) notes.push(`${nameOf(e)}: มีเงื่อนไข {{#if}} ของเว็บอื่น ST ไม่รองรับ ต้องแก้เอง`);
            if (e._script) notes.push(`${nameOf(e)}: มีสคริปต์ทริกเกอร์ของ JanitorAI ซึ่ง ST ไม่รองรับ ใช้คีย์แทน`);
        }
        if (changes.length || notes.length) issues.push({
            id: 'foreign', kind: 'safe', short: 'ลบคำสั่งของเว็บอื่น', severity: 'mid',
            fix: 'ลบบรรทัด @@ ของ RisuAI ส่วนคำสั่งอื่นต้องแก้เอง',
            tradeoff: 'ไม่มีข้อเสีย ST ไม่เข้าใจคำสั่งพวกนี้อยู่แล้ว', title: `คำสั่งของเว็บอื่นที่ ST ไม่รู้จัก ${changes.length + notes.length} จุด`,
            why: 'ST ไม่เข้าใจคำสั่งพวกนี้ จะส่งเข้า prompt ไปเป็นข้อความดิบ ๆ',
            changes, examples: notes.slice(0, 8),
        });
    }

    // 10) long entries (information only)
    {
        const big = live.filter(e => estTokens(e.content) > LONG_TOKENS).sort((a, b) => estTokens(b.content) - estTokens(a.content));
        if (big.length) issues.push({
            id: 'big', severity: 'low', title: `เอนทรียาวเกิน ${LONG_TOKENS} โทเคน ${big.length} ตัว`,
            why: 'ติดทีละไม่กี่ตัวก็กินงบหมดแล้ว ตัวอื่นที่สำคัญกว่าอาจถูกตัด ให้ AI ย่อได้: ตัดคำบรรยายฟุ่มเฟือย เก็บข้อเท็จจริงไว้ครบ ดูก่อนใช้ได้',
            uids: big.map(e => e.uid),
            examples: big.slice(0, 6).map(e => `${nameOf(e)} ≈ ${estTokens(e.content)}`), changes: [],
        });
    }

    // 11) entries without a Thai key
    {
        const without = live.filter(e => !e.constant && !(e.key ?? []).some(k => THAI.test(k)));
        if (without.length) issues.push({
            id: 'thai', severity: 'low', title: `ไม่มีคีย์ภาษาไทย ${without.length} เอนทรี`,
            why: 'ถ้าเล่นเป็นภาษาไทยและโมเดลเขียนชื่อเป็นภาษาไทย (เช่น “โคดี้” แทน “Cody”) คีย์ภาษาอังกฤษจะไม่ติด ให้ AI ช่วยคิดคีย์ไทยได้ แล้วเลือกเองว่าจะเพิ่มคีย์ไหน',
            uids: without.map(e => e.uid),
            changes: [],
        });
    }

    if (ctx.lensStats) {
        issues.push(...diagnoseLensStats(entries, ctx.lensStats, { minScans: ctx.lensMinScans ?? 5 }));
    }

    for (const i of issues) for (const c of i.changes) c.issue = i.id;
    // recommended order: what fixes the explosion without touching keys first, key edits after
    const ORDER = ['recursion', 'selfrec', 'deadlogic', 'constant', 'dupes', 'unicode', 'messy', 'foreign', 'nokeys', 'everywhere', 'lens_overfire', 'lens_midword', 'lens_blocked', 'generic', 'clash', 'hubkeys', 'thaiSpelling', 'big', 'thai'];
    const rankOf = id => { const i = ORDER.indexOf(id); return i < 0 ? ORDER.length : i; };
    issues.sort((a, b) => rankOf(a.id) - rankOf(b.id) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
    void byUid;
    return issues;
}

/**
 * Pure diagnostics from real Lore Lens per-chat trigger statistics.
 * Uses `String(e._origUid ?? e.uid)` so re-indexed working entries in doctor.js map to true book UIDs.
 */
export function diagnoseLensStats(entries, lensBookStats, { minScans = 5 } = {}) {
    if (!lensBookStats || Number(lensBookStats.scans) < minScans) return [];
    const scans = Number(lensBookStats.scans);
    const byUid = lensBookStats.entries ?? {};
    const live = entries.filter(e => !e.disable && !isGlossary(e));
    const statOf = e => byUid[String(e._origUid ?? e.uid)] ?? null;
    const issues = [];

    // 1) Over-firing non-constant entries (>= 80% of scans)
    const overChanges = [];
    const overExamples = [];
    for (const e of live) {
        if (e.constant) continue;
        const st = statOf(e);
        if (!st || (st.hits ?? 0) / scans < 0.8) continue;
        const pct = Math.round((st.hits / scans) * 100);
        const topEntry = Object.entries(st.keyHits ?? {}).sort((a, b) => b[1] - a[1])[0];
        const topKey = topEntry?.[0] ?? '';
        const ownedKey = topKey && (e.key ?? []).find(k => String(k).toLowerCase() === topKey.toLowerCase());
        const detail = `${nameOf(e)} (${st.hits}/${scans} = ${pct}%${topKey ? ` · คีย์ “${topKey}” ×${topEntry[1]}` : ''})`;
        overExamples.push(detail);
        if (ownedKey) {
            overChanges.push(change({
                op: 'removeKey', uid: e.uid, key: ownedKey, checked: false,
                label: `${detail} — ลบคีย์ “${ownedKey}” หรือตั้งเป็นติดตลอดถ้าตั้งใจ`,
            }));
        }
    }
    if (overExamples.length) {
        issues.push({
            id: 'lens_overfire', kind: 'keys', short: 'เอนทรีติดเกือบทุกเทิร์น (จากสถิติจริง)',
            severity: 'high',
            title: `เอนทรีที่ไม่ใช่ติดตลอดแต่ติดเกือบทุกเทิร์น ${overExamples.length} ตัว (Lore Lens)`,
            why: `จากสถิติจริง ${scans} เทิร์นในแชทนี้ เอนทรีเหล่านี้ติดตั้งแต่ 80% ขึ้นไป มักเกิดจากคีย์ที่กว้างเกินไป`,
            fix: 'ลบคีย์ที่ทำให้ติดบ่อยเกินไปออก หรือถ้าตั้งใจให้ติดทุกเทิร์นให้เปลี่ยนเป็น “ติดตลอด” แทน',
            tradeoff: 'ไม่ติ๊กไว้ให้อัตโนมัติ ควรดูคีย์ที่ติดบ่อยก่อนตัดสินใจลบ',
            examples: overExamples.slice(0, 8),
            changes: overChanges,
        });
    }

    // 2) Mid-word false triggers observed in real chat
    const midChanges = [];
    const midExamples = [];
    for (const e of live) {
        const st = statOf(e);
        if (!st || !(st.midwordHits > 0)) continue;
        const sampleKey = st.midwordSample?.key || '';
        const snip = st.midwordSample?.snip || '';
        const ownedKey = sampleKey && (e.key ?? []).find(k => String(k).toLowerCase() === sampleKey.toLowerCase());
        const detail = `${nameOf(e)}: ติดกลางคำ ${st.midwordHits} ครั้ง${sampleKey ? ` จากคีย์ “${sampleKey}”` : ''}${snip ? ` (${snip})` : ''}`;
        midExamples.push(detail);
        if (ownedKey) {
            midChanges.push(change({
                op: 'removeKey', uid: e.uid, key: ownedKey, checked: false,
                label: `${detail} — ลบคีย์ “${ownedKey}” หรือเปลี่ยนเป็น regex`,
            }));
        }
    }
    if (midExamples.length) {
        issues.push({
            id: 'lens_midword', kind: 'keys', short: 'คีย์ติดกลางคำอื่นในแชทจริง',
            severity: 'mid',
            title: `พบคีย์ที่ติดกลางคำอื่นในแชทจริง ${midExamples.length} เอนทรี (Lore Lens)`,
            why: 'Lore Lens พบว่าคีย์เหล่านี้ไปจับติดกลางคำอื่นที่ไม่เกี่ยวข้องในแชทจริง',
            fix: 'ลบคีย์ที่ชนออก หรือปรับเป็นคำที่จำเพาะขึ้น / regex แบบ negative lookahead',
            tradeoff: 'ไม่ติ๊กไว้ให้อัตโนมัติ ควรตรวจตัวอย่างคำที่ชนก่อนลบ',
            examples: midExamples.slice(0, 8),
            changes: midChanges,
        });
    }

    // 3) Blocked by budget or lost in inclusion group (>= 2 times)
    const blockedExamples = [];
    for (const e of live) {
        const st = statOf(e);
        if (!st) continue;
        const bCut = Number(st.cuts?.budget ?? 0);
        const gNear = Number(st.near?.group ?? 0);
        if (bCut + gNear < 2) continue;
        const parts = [];
        if (bCut) parts.push(`ถูกตัดงบ ${bCut} ครั้ง`);
        if (gNear) parts.push(`แพ้กลุ่ม ${gNear} ครั้ง`);
        blockedExamples.push(`${nameOf(e)}: ${parts.join(', ')}`);
    }
    if (blockedExamples.length) {
        issues.push({
            id: 'lens_blocked', kind: 'info', short: 'ถูกตัดงบหรือแพ้กลุ่มบ่อย',
            severity: 'mid',
            title: `เอนทรีที่ถูกตัดงบหรือแพ้ในกลุ่มบ่อย ${blockedExamples.length} ตัว (Lore Lens)`,
            why: 'เอนทรีเหล่านี้เจอคีย์แล้วแต่ถูกตัดออกเพราะงบโทเคนเต็มหรือแพ้ใน Inclusion Group บ่อย ลองเพิ่ม Order ย่อเนื้อหา หรือตรวจน้ำหนักกลุ่ม',
            examples: blockedExamples.slice(0, 8),
            changes: [],
        });
    }

    return issues;
}

/**
 * Actual token burn score for ranking condense candidates: `estTokens * hits` (0 when never hit).
 */
export function condenseBurnScore(entry, entryStat) {
    const hits = Number(entryStat?.hits ?? 0);
    if (hits <= 0) return 0;
    return estTokens(entry?.content ?? '') * hits;
}

// ---------------------------------------------------------------- applying fixes

export const REMOVED_KEYS_KEY = 'lore_master_removed_keys';

/** Record intentionally removed primary keys on an entry so file updates do not resurrect them. */
export function noteRemovedKeys(entry, keys) {
    if (!entry) return;
    const add = (keys ?? []).map(k => String(k ?? '').trim()).filter(Boolean);
    if (!add.length) return;
    entry.extensions = { ...(entry.extensions ?? {}) };
    const prev = Array.isArray(entry.extensions[REMOVED_KEYS_KEY]) ? [...entry.extensions[REMOVED_KEYS_KEY]] : [];
    const seen = new Set(prev.map(k => String(k).trim().toLowerCase()));
    for (const k of add) {
        const lk = k.toLowerCase();
        if (!seen.has(lk)) { seen.add(lk); prev.push(k); }
    }
    entry.extensions[REMOVED_KEYS_KEY] = prev;
}

/** Clear keys from an entry's removed-keys list when the user re-adds them manually. */
export function clearRemovedKeys(entry, keys) {
    const list = entry?.extensions?.[REMOVED_KEYS_KEY];
    if (!Array.isArray(list) || !list.length) return;
    const drop = new Set((keys ?? []).map(k => String(k ?? '').trim().toLowerCase()).filter(Boolean));
    if (!drop.size) return;
    const left = list.filter(k => !drop.has(String(k).trim().toLowerCase()));
    if (left.length) entry.extensions[REMOVED_KEYS_KEY] = left;
    else delete entry.extensions[REMOVED_KEYS_KEY];
}

/** Carry out `changes` on a copy of `entries`. Changes that point at removed entries are skipped. */
export function applyChanges(entries, changes) {
    const out = structuredClone(entries);
    const by = new Map(out.map(e => [e.uid, e]));
    const removed = new Set();
    const movedTo = new Map(); // merged uid -> uid it went into
    const follow = uid => { while (movedTo.has(uid)) uid = movedTo.get(uid); return uid; };
    // keys first, merges last, so a merge carries the cleaned keys
    const order = { set: 0, removeKey: 1, stripDecorators: 2, setAll: 3, merge: 4 };
    const list = [...changes].sort((a, b) => (order[a.op] ?? 9) - (order[b.op] ?? 9));
    for (const c of list) {
        if (c.op === 'setAll') {
            for (const uid of c.uids) { const e = by.get(uid); if (e) e[c.field] = structuredClone(c.value); }
            continue;
        }
        const e = by.get(c.uid);
        if (!e || removed.has(c.uid)) continue;
        if (c.op === 'set') e[c.field] = structuredClone(c.value);
        else if (c.op === 'removeKey') {
            const left = (e.key ?? []).filter(k => k !== c.key);
            // several fixes together may remove every key of an entry: keep the last one so it can still fire
            if (!left.length && (e.key ?? []).length && !e.constant) { (out.keptKeys ??= []).push({ uid: e.uid, key: c.key, name: titleParts(e.comment)[0] || `#${e.uid}` }); continue; }
            if (left.length < (e.key ?? []).length) noteRemovedKeys(e, [c.key]);
            e.key = left;
        }
        else if (c.op === 'stripDecorators') e.content = e.content.split('\n').filter(l => !/^\s*@@/.test(l)).join('\n').trim();
        else if (c.op === 'merge') {
            const target = follow(c.into);
            const into = by.get(target);
            if (!into || target === c.uid) continue;
            const head = `# ${titleParts(e.comment)[0] || e.comment}`;
            into.content = `${into.content.trim()}\n\n${e.content.trim().startsWith('#') ? '' : `${head}\n`}${e.content.trim()}`;
            into.key = cleanKeys([...(into.key ?? []), ...(e.key ?? [])]);
            into.keysecondary = cleanKeys([...(into.keysecondary ?? []), ...(e.keysecondary ?? [])]);
            into.preventRecursion = into.preventRecursion || e.preventRecursion;
            into._merged = [...(into._merged ?? []), ...(e._merged ?? []), `${normTitle(e.comment)}|${e._src}`];
            removed.add(e.uid);
            movedTo.set(e.uid, target);
        }
    }
    const result = out.filter(e => !removed.has(e.uid));
    result.keptKeys = out.keptKeys ?? [];
    return result;
}

/**
 * What the ticked changes do to each entry's keys, all fixes together.
 * @returns {Map<number, {before:string[], after:string[], kept:string|null}>}
 */
export function keyPlan(entries, changes) {
    const by = new Map(entries.map(e => [e.uid, e]));
    const plan = new Map();
    const get = uid => {
        if (!plan.has(uid)) { const e = by.get(uid); plan.set(uid, { before: [...(e?.key ?? [])], after: [...(e?.key ?? [])], kept: null, constant: !!e?.constant }); }
        return plan.get(uid);
    };
    for (const c of changes) if (c.checked && c.op === 'set' && c.field === 'key') get(c.uid).after = [...c.value];
    for (const c of changes) {
        if (!c.checked || c.op !== 'removeKey' || !by.has(c.uid)) continue;
        const p = get(c.uid);
        const left = p.after.filter(k => k !== c.key);
        if (!left.length && p.after.length && !p.constant) { p.kept = c.key; continue; }
        p.after = left;
    }
    return plan;
}

/** Totals for the header line. */
export function summarize(entries) {
    const live = entries.filter(e => !e.disable);
    return {
        count: entries.length,
        live: live.length,
        constant: live.filter(e => e.constant).length,
        tokens: live.reduce((n, e) => n + estTokens(e.content), 0),
        thaiKeys: live.filter(e => (e.key ?? []).some(k => THAI.test(k))).length,
    };
}

// ---------------------------------------------------------------- per-turn cap (runtime)

/**
 * Which activated entries to drop so each capped book keeps at most `cap` entries.
 * SillyTavern activates entries in priority order (higher `order` first, recursion
 * after), so the ones activated last are the least important: those go first.
 * Constant entries are always kept.
 * @param {any[]} activated entries in activation order (each with .world)
 * @param {Record<string, number>} caps book name -> max entries
 */
export function overCap(activated, caps, { countGroupsOnce = true, stickyKeys = null } = {}) {
    const drop = [];
    const sticky = stickyKeys instanceof Set ? stickyKeys : stickyKeys ? new Set(stickyKeys) : null;
    if (!countGroupsOnce) {
        const count = new Map();
        for (const e of activated) if (caps[e.world] > 0) count.set(e.world, (count.get(e.world) ?? 0) + 1);
        for (let i = activated.length - 1; i >= 0; i--) {
            const e = activated[i];
            const n = count.get(e.world);
            if (!n || n <= caps[e.world] || e.constant || sticky?.has(`${e.world}.${e.uid}`)) continue;
            drop.push(e);
            count.set(e.world, n - 1);
        }
        return drop;
    }

    // Track per-book slot counts: each ungrouped entry = 1 slot, each unique group = 1 slot
    const state = new Map(); // world -> { ungrouped: number, groups: Map<string, Set<any>> }
    const bookState = w => {
        if (!state.has(w)) state.set(w, { ungrouped: 0, groups: new Map() });
        return state.get(w);
    };
    const slots = w => {
        const st = state.get(w);
        return st ? st.ungrouped + st.groups.size : 0;
    };
    for (const e of activated) {
        if (!(caps[e.world] > 0)) continue;
        const st = bookState(e.world);
        const gs = groupsOf(e);
        if (!gs.length) { st.ungrouped++; continue; }
        for (const g of gs) {
            if (!st.groups.has(g)) st.groups.set(g, new Set());
            st.groups.get(g).add(e);
        }
    }
    for (let i = activated.length - 1; i >= 0; i--) {
        const e = activated[i];
        const cap = caps[e.world];
        if (!(cap > 0) || slots(e.world) <= cap || e.constant || sticky?.has(`${e.world}.${e.uid}`)) continue;
        const st = state.get(e.world);
        const gs = groupsOf(e);
        drop.push(e);
        if (!gs.length) {
            st.ungrouped = Math.max(0, st.ungrouped - 1);
        } else {
            for (const g of gs) {
                const mem = st.groups.get(g);
                if (!mem) continue;
                mem.delete(e);
                if (!mem.size) st.groups.delete(g);
            }
        }
    }
    return drop;
}

/**
 * Check whether a per-turn cap is at or below the number of active constant slots.
 * Inclusion groups count once (via turnSlots), matching what SillyTavern activates per turn.
 * When constants >= cap, every keyword-triggered entry from the book will be dropped by overCap().
 * @param {any[] | Record<string, any>} entries
 * @param {number} cap
 * @param {{ excludeGlossary?: boolean }} [opts]
 * @returns {{ cap: number, constants: number, keywords: number, starvesKeywords: boolean }}
 */
export function capVsConstants(entries, cap, { excludeGlossary = false } = {}) {
    const list = Array.isArray(entries) ? entries : Object.values(entries ?? {});
    const limit = Number(cap) || 0;
    const constList = [];
    let keywords = 0;
    for (const e of list) {
        if (!e || e.disable) continue;
        if (excludeGlossary && isGlossary(e)) continue;
        if (e.constant) constList.push(e);
        else keywords++;
    }
    const constants = turnSlots(constList).count;
    return { cap: limit, constants, keywords, starvesKeywords: limit > 0 && constants >= limit };
}

// ---------------------------------------------------------------- editor helpers

/** Where an entry goes in the prompt, in words. */
export const POSITION_INFO = [
    { value: 0, short: '↑ตัวละคร', label: 'ก่อนข้อมูลตัวละคร', help: 'อยู่ในส่วนข้อมูลตั้งต้นของ prompt เหมาะกับข้อมูลโลก ตัวละครรอง สถานที่ (ค่าที่ใช้กันมากที่สุด)' },
    { value: 1, short: '↓ตัวละคร', label: 'หลังข้อมูลตัวละคร', help: 'เหมือนด้านบน แต่อยู่ถัดจากการ์ด โมเดลให้น้ำหนักมากกว่านิดหน่อย' },
    { value: 5, short: '↑ตัวอย่าง', label: 'ก่อนตัวอย่างบทสนทนา', help: 'แทรกก่อน Example Messages ของการ์ด' },
    { value: 6, short: '↓ตัวอย่าง', label: 'หลังตัวอย่างบทสนทนา', help: 'แทรกหลัง Example Messages ของการ์ด' },
    { value: 2, short: '↑AN', label: "บน Author's Note", help: "ต่อท้ายด้านบนของ Author's Note (ต้องเปิดใช้ Author's Note)" },
    { value: 3, short: '↓AN', label: "ล่าง Author's Note", help: "ต่อท้ายด้านล่างของ Author's Note" },
    { value: 4, short: '@D', label: 'ในแชท ตามความลึก', help: 'แทรกเป็นข้อความในแชท ห่างจากข้อความล่าสุดตามจำนวนที่ตั้ง (0 = ล่างสุด) โมเดลเห็นชัดที่สุด แต่ถ้าติดหลายตัวจะรกบทสนทนา' },
    { value: 7, short: 'Outlet', label: 'Outlet (ใช้กับมาโคร)', help: 'ไม่ใส่เอง จะไปโผล่ตรงที่เขียน {{outlet::ชื่อ}} ไว้ใน prompt หรือการ์ด' },
];
export const positionInfo = v => POSITION_INFO.find(p => p.value === Number(v)) ?? POSITION_INFO[0];
export function positionShort(e) {
    const p = positionInfo(e.position);
    if (p.value === 4) return `@D${e.depth ?? 4}${['', '👤', '🤖'][Number(e.role) || 0]}`;
    if (p.value === 7) return `Outlet:${e.outletName || '?'}`;
    return p.short;
}

export const ROLE_INFO = [
    { value: 0, label: 'System (ระบบ)' },
    { value: 1, label: 'User (ผู้เล่น)' },
    { value: 2, label: 'Assistant (บอท)' },
];

export const LOGIC_INFO = [
    { value: LOGIC.AND_ANY, label: 'ต้องเจอคำใดคำหนึ่งในนี้ด้วย' },
    { value: LOGIC.AND_ALL, label: 'ต้องเจอครบทุกคำในนี้ด้วย' },
    { value: LOGIC.NOT_ANY, label: 'ต้องไม่เจอคำไหนในนี้เลย' },
    { value: LOGIC.NOT_ALL, label: 'ต้องไม่เจอครบทุกคำในนี้' },
];

export const TRIGGER_INFO = [
    { value: 'normal', label: 'ส่งข้อความปกติ' },
    { value: 'continue', label: 'Continue' },
    { value: 'impersonate', label: 'Impersonate' },
    { value: 'swipe', label: 'Swipe' },
    { value: 'regenerate', label: 'Regenerate' },
    { value: 'quiet', label: 'Quiet (extension สั่งเจนเบื้องหลัง)' },
];

/** off | constant | vector | key */
export function entryStatus(e) {
    if (e.disable) return 'off';
    if (e.constant) return 'constant';
    if (e.vectorized) return 'vector';
    return 'key';
}

/** A SillyTavern world's entries as a list, in the book's own order. */
export function entriesOf(world) {
    return Object.values(world?.entries ?? {})
        .filter(e => e && typeof e === 'object')
        .sort((a, b) => num(a.displayIndex, num(a.uid, 0)) - num(b.displayIndex, num(b.uid, 0)) || num(a.uid, 0) - num(b.uid, 0));
}

/** The lowest unused uid. */
export function freeUid(world) {
    const used = new Set(Object.keys(world?.entries ?? {}).map(Number));
    let i = 0;
    while (used.has(i)) i++;
    return i;
}

/** A new entry for `world`, put at the end of the book. */
export function newEntry(world, template = ENTRY_DEFAULTS, patch = {}) {
    const uid = freeUid(world);
    const last = entriesOf(world).reduce((m, e) => Math.max(m, num(e.displayIndex, -1)), -1);
    return { ...structuredClone(template), uid, displayIndex: last + 1, addMemo: true, ...structuredClone(patch) };
}

/** Problems with one key, for the editor. level: bad (fires far too often / never) | warn | info */
export function keyWarnings(key, { names = {}, isThaiDictWord = null } = {}) {
    const k = String(key ?? '').trim();
    const out = [];
    if (!k) return out;
    if (/^\/.*\/[a-z]*$/i.test(k) && !parseRegexKey(k)) out.push({ level: 'bad', text: 'regex ไม่ถูกต้อง จะไม่ติด' });
    if (parseRegexKey(k)) return out;
    const lk = k.toLowerCase();
    const always = [names.char, names.user, ...String(names.char ?? '').split(/\s+/)].filter(s => s && s.length > 1).map(s => s.toLowerCase());
    if (/^\{\{(char|user)\}\}$/i.test(k) || always.includes(lk)) out.push({ level: 'bad', text: 'ชื่อตัวละครหลัก/ผู้เล่น อยู่ในแชททุกเทิร์น เอนทรีจะติดตลอด' });
    else if (/^#?\d+$/.test(k)) out.push({ level: 'warn', text: 'เป็นตัวเลขอย่างเดียว ติดกับตัวเลขในประโยคปกติ' });
    else if (!THAI.test(k) && k.length <= 2) out.push({ level: 'warn', text: 'สั้นเกินไป ไปติดกับคำอื่นง่าย' });
    else if (THAI.test(k) && isThaiDictWord?.(k) && [...k].length <= 4) out.push({ level: 'warn', text: 'คำไทยสั้น ไปติดกลางคำอื่นได้ (เช่น “ยา” ใน “พยายาม”)' });
    else if (!THAI.test(k) && !/\s/.test(k) && GENERIC_WORDS.has(lk)) out.push({ level: 'warn', text: 'คำทั่วไป ติดทั้งที่เรื่องไม่ได้พูดถึง' });
    else if (!THAI.test(k) && !/\s/.test(k) && AMBIGUOUS_NAME_WORDS.has(lk)) out.push({ level: 'info', text: 'คำทั่วไปที่อาจเป็นชื่อตัวละครด้วย ตรวจดูก่อนลบ' });
    else if (!THAI.test(k) && !/\s/.test(k) && k === lk && /^[a-z][a-z'-]+$/.test(k)) out.push({ level: 'info', text: 'คำตัวเล็กทั่วไป อาจติดบ่อยกว่าที่ตั้งใจ' });
    return out;
}

/** Warnings for one entry as a whole (for the list badge). */
export function entryWarnings(e, ctx = {}) {
    const out = [];
    if (!e.disable && !e.constant && !e.vectorized && !(e.key ?? []).length) out.push('ไม่มีคีย์ ไม่มีวันติด');
    if (estTokens(e.content) > LONG_TOKENS) out.push(`ยาว ≈${estTokens(e.content)} โทเคน`);
    if (!String(e.content ?? '').trim()) out.push('ไม่มีเนื้อหา');
    for (const k of e.key ?? []) for (const w of keyWarnings(k, ctx)) if (w.level !== 'info') out.push(`“${k}”: ${w.text}`);
    return out;
}

/** Does the entry match a search? Searches title, keys and content; every word must match. */
export function entryMatches(e, query) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = [e.comment, ...(e.key ?? []), ...(e.keysecondary ?? []), e.content, `#${e.uid}`].join('\n').toLowerCase();
    return words.every(w => hay.includes(w));
}

export const SORTS = {
    book: { label: 'ลำดับในเล่ม', fn: () => 0 },
    name: { label: 'ชื่อ ก–ฮ', fn: (a, b) => String(a.comment || '').localeCompare(String(b.comment || ''), ['th', 'en'], { numeric: true }) },
    order: { label: 'order มากสุด', fn: (a, b) => num(b.order, 0) - num(a.order, 0) },
    tokens: { label: 'ยาวสุด', fn: (a, b) => estTokens(b.content) - estTokens(a.content) },
};

/** Book-level totals for the list. */
export function bookStats(world) {
    const list = entriesOf(world);
    const live = list.filter(e => !e.disable);
    return {
        count: list.length,
        on: live.length,
        constant: live.filter(e => e.constant).length,
        tokens: live.reduce((n, e) => n + estTokens(e.content), 0),
    };
}

// ---------------------------------------------------------------- AI: Thai keys

/** Strip ```json fences / <think> blocks and parse the first JSON object in a model reply. */
export function parseJsonLoose(text) {
    let t = String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '');
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('คำตอบไม่มี JSON');
    t = t.slice(a, b + 1);
    try { return JSON.parse(t); } catch {
        // common slips: trailing commas, smart quotes
        return JSON.parse(t.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"'));
    }
}

/** Strip zero-width chars and normalize common Thai typing variants (เเ→แ, ํา→ำ, ํ้า→้ำ). */
export function normalizeThaiText(s) {
    return String(s ?? '')
        .normalize('NFC')
        .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
        .replace(/เเ/g, 'แ')
        .replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, '$1\u0E33')
        .replace(/\s+/g, ' ')
        .trim();
}

const isSingleThaiClusterSpam = s =>
    !THAI.test(s) || [...s.replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '')].length < 2;

export const NAME_SYSTEM = `You localize proper names from a roleplay lorebook into Thai keywords for SillyTavern.
Chat messages are written in Thai, so English keywords will not trigger unless Thai spellings exist.

Input format:
- Optional "Known spellings" lines: "English = Thai" already used in this book (match family names, clans, and titles consistently).
- Numbered names: "<id>. <name>" with optional "(in: <entry title>)" and short "ctx:" excerpt.

Return ONLY valid JSON:
{"names":[{"id":0,"lang":"en","translit":["..."],"english":["..."],"translated":["..."],"nick":[]}]}

Rules:
- lang: ISO 639-1 code of the name's origin language (en, ja, zh, ko, fr, de, it, es, ru, ...). Judge from the name AND ctx if given.
- translit: 1-2 Thai spellings most commonly used in Thai fiction/chat first (e.g. "มาร์ค", "โคลอี้"). If formal Royal Institute spelling differs meaningfully and is also used, include it second (e.g. "มาร์ก"). Keep ONE space between words matching the input word count ("Marc Ellis" -> "มาร์ค เอลลิส") so first/last names split cleanly.
- english: Thai spelling of the English pronunciation ONLY when origin is non-English AND English reading differs (Michelangelo -> translit ["มีเกลันเจโล"], english ["ไมเคิล แองเจโล"]). Otherwise [].
- translated: 1-2 natural Thai translations ONLY for descriptive places, organizations, teams, sects, techniques, or items ("Halpern Library" -> "ห้องสมุดฮาลเพิร์น"). [] for people.
- nick: up to 3 Thai nicknames/aliases that appear in or clearly follow from "ctx:". Leave [] if no ctx or none apply.
- Never output standalone ordinary Thai words of 1-2 syllables (ยา, ทีม, หมี, กา, พี่): Thai has no spaces, so they trigger inside unrelated words.
- Never repeat Latin-only strings, emojis, or zero-width characters. Every input id must appear once.
Keep any thinking brief. Output JSON only — no markdown, no commentary.`;

export const LANG_LABEL = { en: 'อังกฤษ', ja: 'ญี่ปุ่น', de: 'เยอรมัน', fr: 'ฝรั่งเศส', it: 'อิตาลี', es: 'สเปน', pt: 'โปรตุเกส', ru: 'รัสเซีย', zh: 'จีน', ko: 'เกาหลี', nl: 'ดัตช์', ar: 'อาหรับ', la: 'ละติน', el: 'กรีก', sv: 'สวีเดน', pl: 'โปแลนด์', th: 'ไทย' };

const KNOWN_ACRONYMS = new Set([
    'USA', 'UK', 'EU', 'UN', 'FBI', 'CIA', 'NSA', 'NPC', 'RPG', 'JRPG', 'MMO',
    'HP', 'MP', 'XP', 'EXP', 'SP', 'AP', 'AI', 'UI', 'UX', 'ID', 'IP', 'OS', 'PC', 'TV', 'VIP',
    'CEO', 'CTO', 'COO', 'CFO', 'FAQ', 'DIY', 'ETA', 'FYI', 'ASAP', 'TBA', 'TBD',
    'POV', 'AU', 'OC', 'OOC', 'IC', 'DM', 'GM', 'NSFW', 'SFW', 'ST', 'WI', 'LLM', 'API',
    'JSON', 'HTML', 'CSS', 'URL', 'HTTP', 'HTTPS', 'PDF', 'PNG', 'JPG', 'GIF',
    'MB', 'GB', 'KB', 'CM', 'MM', 'KM', 'KG', 'LB', 'AM', 'PM', 'BC', 'AD', 'CE', 'BCE',
    'DNA', 'RNA', 'MRI', 'ICU', 'ER', 'EMS', 'SWAT', 'NYPD', 'LAPD', 'NASA', 'NATO', 'WHO', 'IMF',
    'NBA', 'NFL', 'MLB', 'NHL', 'FIFA', 'NCAA', 'UFC', 'WWE', 'MVP', 'EMC',
]);

/**
 * The proper names of an entry worth turning into Thai: the subject in its title, and
 * Title-Case keys ("Garrick Voss", "Weld"). Descriptive lower-case keys, numbers, known acronyms
 * and common words (unless matching the entry's title) are skipped.
 */
export function properNames(entry, { max = 6 } = {}) {
    const out = [];
    const seen = new Set();
    // the title only counts when it is also a key ("Weld"), or the entry has no Latin key at all:
    // titles are often topics ("Season Structure") or carry a role ("Head Coach Raymond Hale")
    const title = titleParts(String(entry.comment ?? '').replace(/^\[[^\]]*\]\s*/, ''))[0] ?? '';
    const titleLower = title.toLowerCase();
    const add = n => {
        const t = String(n ?? '').trim();
        const k = t.toLowerCase();
        if (!t || seen.has(k) || THAI.test(t) || !/[A-Za-z]/.test(t) || parseRegexKey(t)) return;
        if (/^#?\d+$/.test(t)) return; // numbers
        if (/^[A-Z0-9]{2,5}$/.test(t)) {
            if (KNOWN_ACRONYMS.has(t)) return;
            // Allow ALL-CAPS proper names (e.g. WELD, SORA, KAI, MAX) when they contain vowels or match the title
            if (!/[AEIOUY]/.test(t) && k !== titleLower) return;
        }
        const words = t.split(/\s+/);
        if (!words.every(w => /^[A-Z0-9(]/.test(w) || /^(of|the|de|von|van|da|di|del|la|le|du|and|&|-)$/i.test(w))) return; // not a name
        if (words.length === 1 && COMMON_WORDS.has(k) && k !== titleLower) return;
        seen.add(k);
        out.push(t);
    };
    const keys = (entry.key ?? []).map(k => String(k).trim());
    const latinKeys = keys.filter(k => /[A-Za-z]/.test(k) && !THAI.test(k));
    if (!latinKeys.length || latinKeys.some(k => k.toLowerCase() === titleLower)) add(title);
    for (const k of keys) add(k);
    return out.slice(0, max);
}

/**
 * Unique names across entries (asked once even if three entries share them). A one-word name
 * that is a word of a longer name of the same entry ("Marc" next to "Marc Ellis") is not asked:
 * its Thai is taken from the longer name's answer (see deriveNames), which saves a lot of names.
 * @returns {{ names: {id:number, name:string, lower:string, ctx:string}[], byEntry: Map<number, string[]>, derived: Map<string, {from:string, index:number}> }}
 */
export function collectNames(entries) {
    const per = entries.map(e => ({ e, own: properNames(e) }));
    const derived = new Map();
    const standalone = new Set();
    for (const { own } of per) {
        const multi = own.filter(n => /\s/.test(n)).map(n => ({ lower: n.toLowerCase(), words: n.toLowerCase().split(/\s+/) }));
        for (const n of own) {
            const lower = n.toLowerCase();
            if (/\s/.test(n)) continue;
            const parent = multi.find(m => m.words.includes(lower));
            if (parent) { if (!derived.has(lower)) derived.set(lower, { from: parent.lower, index: parent.words.indexOf(lower) }); }
            else standalone.add(lower);
        }
    }
    for (const n of standalone) derived.delete(n); // also used on its own somewhere: ask it
    const names = [];
    const index = new Map();
    const byEntry = new Map();
    for (const { e, own } of per) {
        byEntry.set(e.uid, own.map(n => n.toLowerCase()));
        for (const n of own) {
            const lower = n.toLowerCase();
            if (index.has(lower) || derived.has(lower)) continue;
            index.set(lower, names.length);
            names.push({ id: names.length, name: n, lower, ctx: titleParts(String(e.comment ?? '').replace(/^\[[^\]]*\]\s*/, ''))[0] ?? '' });
        }
    }
    return { names, byEntry, derived };
}

/** Fill in one-word names from the answer for the longer name they belong to ("มาร์ก เอลลิส" → "มาร์ก"). */
export function deriveNames(results, derived) {
    const NO_DERIVE_LANGS = new Set(['zh', 'ja', 'ko', 'ar', 'th']);
    for (const [lower, { from, index }] of derived) {
        if (results.has(lower)) continue;
        const p = results.get(from);
        if (!p || NO_DERIVE_LANGS.has(p.lang)) continue;
        const words = from.split(/\s+/).length;
        const part = list => list
            .map(t => normalizeThaiText(t).split(/\s+/))
            .filter(w => w.length === words)
            .map(w => w[index])
            .filter(t => t && !isSingleThaiClusterSpam(t));
        const translit = [...new Set(part(p.translit))];
        const english = [...new Set(part(p.english))].filter(t => !translit.includes(t));
        if (translit.length || english.length) {
            results.set(lower, { lang: p.lang, translit, english, translated: [], nick: [] });
        }
    }
    return results;
}

/** Build user message with optional book glossary and short per-name context. */
export function nameRequest(list, { context = '', knownThai = [] } = {}) {
    const head = knownThai.length
        ? `Known spellings (stay consistent with these):\n${knownThai.slice(0, 80).map(([en, th]) => `${en} = ${th}`).join('\n')}\n\n`
        : '';
    const lines = list.map((n, i) => {
        const inTitle = n.ctx && n.ctx.toLowerCase() !== n.lower ? `  (in: ${n.ctx})` : '';
        const snip = n.snip ? `  ctx: ${String(n.snip).replace(/\s+/g, ' ').trim().slice(0, 120)}` : '';
        return `${i}. ${n.name}${inTitle}${snip}`;
    });
    if (context) lines.push(`context: ${String(context).replace(/\s+/g, ' ').trim().slice(0, 700)}`);
    return `${head}${lines.join('\n')}`;
}

/**
 * The model's answer → Map lower-case name → { lang, translit, english, translated, nick }.
 * Ids are positions in `list`. Normalizes Thai, rejects Latin-heavy/spam values, and throws if 0 valid entries.
 */
export function parseNameReply(text, list) {
    const json = parseJsonLoose(text);
    const rows = Array.isArray(json) ? json : json?.names;
    if (!Array.isArray(rows)) throw new Error('คำตอบไม่มีรายการ names');

    const latinLetters = s => (String(s).match(/[A-Za-z]/g) ?? []).length;
    const thaiLetters = s => (String(s).match(/[\u0E00-\u0E7F]/g) ?? []).length;

    const cleanArr = (arr, max, seen) => cleanKeys(Array.isArray(arr) ? arr : typeof arr === 'string' ? [arr] : [])
        .map(normalizeThaiText)
        .filter(k => {
            if (!k || isSingleThaiClusterSpam(k)) return false;
            if (latinLetters(k) > 0 && latinLetters(k) >= thaiLetters(k)) return false;
            const lk = k.toLowerCase();
            if (seen.has(lk)) return false;
            seen.add(lk);
            return true;
        })
        .slice(0, max);

    const out = new Map();
    for (const r of rows) {
        const idx = Number(r?.id);
        const n = Number.isInteger(idx) ? list[idx] : null;
        if (!n) continue;
        const seen = new Set();
        const langRaw = String(r.lang ?? '').toLowerCase().trim();
        const lang = /^[a-z]{2,3}(?:-[a-z]{2,4})?$/.test(langRaw) ? langRaw : '';
        const translit = cleanArr(r.translit, 2, seen);
        const english = cleanArr(r.english, 2, seen);
        const translated = cleanArr(r.translated, 2, seen);
        const nick = cleanArr(r.nick, 3, seen);
        if (translit.length + english.length + translated.length + nick.length) {
            out.set(n.lower, { lang, translit, english, translated, nick });
        }
    }
    if (!out.size) throw new Error('ไม่ได้ชื่อภาษาไทยที่ใช้ได้กลับมาเลย');
    return out;
}

/**
 * What to offer for one entry, from the answers for its names: origin-language spellings,
 * English-style spellings, nicknames, translations — minus keys it already has.
 */
export function entrySuggestions(entry, nameLowers, results) {
    const have = new Set((entry.key ?? []).map(k => String(k).toLowerCase()));
    const seen = new Set();
    const take = list => list.filter(k => !have.has(k.toLowerCase()) && !seen.has(k) && seen.add(k));
    const recs = nameLowers.map(n => results.get(n)).filter(Boolean);
    const langs = [...new Set(recs.map(r => r.lang).filter(Boolean))];
    return {
        langs,
        origin: take(recs.flatMap(r => r.translit)),
        english: take(recs.flatMap(r => r.english)),
        nick: take(recs.flatMap(r => r.nick ?? [])),
        translated: take(recs.flatMap(r => r.translated)),
    };
}

/** Put `key` first among the Thai keys (the glossary uses the first Thai key as the spelling). */
export function preferThaiKey(keys, key) {
    const list = cleanKeys([...(keys ?? []), key]);
    const rest = list.filter(k => k !== key);
    const firstThai = rest.findIndex(k => THAI.test(k));
    if (firstThai < 0) return [...rest, key];
    rest.splice(firstThai, 0, key);
    return rest;
}

/**
 * Problems with a proposed Thai key. Thai has no spaces, so a key also matches inside any
 * longer key of another entry ("มาร์ค" fires on "มาร์คัส") or inside unrelated Thai words in content.
 */
export function vetThaiKey(key, entry, entries, ctx = {}) {
    const out = keyWarnings(key, ctx).filter(w => w.level !== 'info');
    const k = normalizeThaiText(key).toLowerCase();
    if (!k) return out;
    const clash = [];
    const contentHits = [];
    const checkContent = THAI.test(k) && [...k].length <= 5;
    for (const o of entries) {
        if (o === entry || o.uid === entry.uid || isGlossary(o)) continue;
        for (const ok of o.key ?? []) {
            const lo = normalizeThaiText(ok).toLowerCase();
            if (!THAI.test(lo)) continue;
            if (lo === k || lo.includes(k)) { clash.push(titleParts(o.comment)[0] || `#${o.uid}`); break; }
        }
        if (checkContent && contentHits.length < 3) {
            const text = String(o.content ?? '');
            const idx = text.toLowerCase().indexOf(k);
            if (idx >= 0) {
                // Extract the surrounding Thai token to see if it is embedded inside a longer word
                let a = idx, b = idx + k.length;
                while (a > 0 && THAI.test(text[a - 1])) a--;
                while (b < text.length && THAI.test(text[b])) b++;
                const token = text.slice(a, b);
                if (token.length > k.length && token.length <= 24 && !contentHits.includes(token)) {
                    contentHits.push(token);
                }
            }
        }
    }
    if (clash.length) out.push({ level: 'warn', text: `ไปติดตอนพูดถึง ${[...new Set(clash)].slice(0, 3).join(', ')} ด้วย` });
    if (contentHits.length) out.push({ level: 'warn', text: `พบซ้อนอยู่ในคำอื่นในเล่ม เช่น ${contentHits.map(t => `“${t}”`).join(', ')}` });
    return out;
}

/**
 * Build a WebKit-safe negative-lookahead regex key (no lookbehind) for prefix collisions,
 * e.g. ("มาร์ค", ["มาร์คัส", "มาร์คิน"]) -> { pattern: "/มาร์ค(?!ัส|ิน)/", suffixes: ["ัส", "ิน"], hasMidCollision: false }.
 */
export function toNegativeLookaheadKey(key, collidingKeys = []) {
    const base = normalizeThaiText(key);
    if (!base) return { pattern: null, suffixes: [], hasMidCollision: false };
    const baseLower = base.toLowerCase();
    const suffixSet = new Set();
    let hasMidCollision = false;
    for (const raw of collidingKeys ?? []) {
        const ck = normalizeThaiText(raw);
        if (!ck) continue;
        const ckl = ck.toLowerCase();
        if (ckl === baseLower) continue;
        if (ckl.startsWith(baseLower)) {
            const suf = ck.slice(base.length);
            if (suf) suffixSet.add(suf);
        } else if (ckl.includes(baseLower)) {
            hasMidCollision = true;
        }
    }
    const suffixes = [...suffixSet].sort((a, b) => b.length - a.length);
    if (!suffixes.length) return { pattern: null, suffixes: [], hasMidCollision };
    const flags = /[A-Za-z]/.test(base) ? 'i' : '';
    const pattern = `/${escapeRegex(base)}(?!${suffixes.map(escapeRegex).join('|')})/${flags}`;
    return { pattern, suffixes, hasMidCollision };
}

// ---------------------------------------------------------------- glossary of names

export const GLOSSARY_FLAG = 'loremaster_glossary';
export const GLOSSARY_TITLE = '📖 อภิธานชื่อ (Lore Master)';
export const GLOSSARY_HEAD = 'ชื่อเฉพาะในเรื่องนี้ เวลาเขียนภาษาไทยให้สะกดตามนี้เสมอ:';
export function isGlossary(e) { return !!e?.extensions?.[GLOSSARY_FLAG]; }

const thSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
/** Match a Thai word on Intl.Segmenter word boundaries so short names don't match inside unrelated Thai words. */
function thaiWordMatch(hay, needle) {
    if (!needle || !hay.includes(needle)) return false;
    if (!thSegmenter || !THAI.test(needle)) return true;
    const bounds = new Set([0, hay.length]);
    for (const seg of thSegmenter.segment(hay)) bounds.add(seg.index);
    let pos = 0;
    while ((pos = hay.indexOf(needle, pos)) !== -1) {
        if (bounds.has(pos) && bounds.has(pos + needle.length)) return true;
        pos += 1;
    }
    return false;
}

/** Extract all SillyTavern macros ({{...}}, <BOT>, <USER>) from text. */
function extractMacros(text) {
    return [...new Set(String(text ?? '').match(/\{\{[^{}\n]+\}\}|<(?:BOT|USER)>/gi) ?? [])];
}

/** "English name = Thai spelling" for every entry that has a Thai key. */
export function glossaryLines(entries) {
    const out = [];
    const seenPair = new Set();
    const seenEn = new Set();
    for (const e of entries) {
        if (isGlossary(e) || e.disable) continue;
        const th = (e.key ?? []).find(k => THAI.test(k) && !parseRegexKey(k));
        if (!th) continue;
        const stripped = String(e.comment ?? '').replace(/^\[[^\]]*\]\s*/, '').trim();
        const title = titleParts(stripped).find(p => /[A-Za-z]/.test(p) && !THAI.test(p));
        let en = (title || (e.key ?? []).find(k => /[A-Za-z]/.test(k) && !parseRegexKey(k)) || '').trim();
        if (!en) continue;
        // If two sub-topic entries share the base name (e.g. "Cody – Childhood" vs "Cody – Stats") with different Thai keys, keep both using the full title
        if (seenEn.has(en.toLowerCase()) && !seenPair.has(`${en.toLowerCase()}|${th.toLowerCase()}`) && stripped && stripped.toLowerCase() !== en.toLowerCase() && /[A-Za-z]/.test(stripped)) {
            en = stripped;
        }
        const pairKey = `${en.toLowerCase()}|${th.toLowerCase()}`;
        if (seenPair.has(pairKey)) continue;
        seenPair.add(pairKey);
        seenEn.add(en.toLowerCase());
        out.push({ en, th });
    }
    return out;
}
export const glossaryContent = lines => `${GLOSSARY_HEAD}\n${lines.map(l => `- ${l.en} = ${l.th}`).join('\n')}`;
export function parseGlossary(content) {
    const out = [];
    for (const line of String(content ?? '').split('\n')) {
        if (line.startsWith(GLOSSARY_HEAD)) continue;
        const m = /^\s*[-•*]?\s*(.+?)\s*=\s*(.+?)\s*$/.exec(line);
        if (m) out.push({ en: m[1], th: m[2] });
    }
    return out;
}
/** Fields of the glossary entry (merged into an existing one, or a new one). */
export function glossaryEntryFields(lines) {
    return {
        comment: GLOSSARY_TITLE, content: glossaryContent(lines), key: [], keysecondary: [],
        constant: true, disable: false, position: POSITION.before, order: 999,
        preventRecursion: true, excludeRecursion: true, ignoreBudget: false,
    };
}
/** Add or refresh the glossary entry in a list of entries (returns a new list). */
export function upsertGlossaryList(entries, template = ENTRY_DEFAULTS) {
    const lines = glossaryLines(entries);
    const out = structuredClone(entries);
    const i = out.findIndex(isGlossary);
    if (!lines.length) return i >= 0 ? out.filter((_, j) => j !== i) : out;
    // Refresh existing glossary content only, preserving user-customized position/order/constant/disable
    if (i >= 0) {
        out[i].content = glossaryContent(lines);
        if (!out[i].comment) out[i].comment = GLOSSARY_TITLE;
        return out;
    }
    const uid = out.reduce((m, e) => Math.max(m, Number(e.uid) || 0), -1) + 1;
    out.push({ ...structuredClone(template), uid, displayIndex: out.length, ...glossaryEntryFields(lines), extensions: { [GLOSSARY_FLAG]: true } });
    return out;
}

/** Which glossary lines matter this turn: names in the recent chat, or of entries that fired. */
export function pickGlossary(lines, { text = '', activated = [] } = {}) {
    const hay = String(text).toLowerCase();
    const fired = activated.map(e => [e.comment, ...(e.key ?? [])].join('\n').toLowerCase());
    return lines.filter(l => {
        const en = l.en.toLowerCase(), th = l.th.toLowerCase();
        // a given name on its own ("Cody" for "Cody Dawson"), but not "The" of "The Rail Crew"
        const first = en.split(/\s+/)[0];
        const useFirst = first.length > 2 && !COMMON_WORDS.has(first) && /^[A-Z]/.test(l.en);
        return hay.includes(en) || thaiWordMatch(hay, th) || (useFirst && new RegExp(`(?:^|\\W)${escapeRegex(first)}(?:$|\\W)`).test(hay))
            || fired.some(f => f.includes(en) || thaiWordMatch(f, th));
    });
}

// ---------------------------------------------------------------- AI: condense long entries

const CONDENSE_BASE = `You condense SillyTavern lorebook entries to save prompt tokens while keeping the entry accurate and usable.
Shared rules:
- Keep the exact original language of the entry — NEVER translate.
- Keep all SillyTavern macros verbatim ({{char}}, {{user}}, {{outlet::...}}, {{getvar::...}}, {{setvar::...}}, <BOT>, <USER>).
- Keep existing section headings and exact proper names, numbers, dates, and tags.
- Do NOT invent new facts, soften flaws/conflicts, or add explanations/notes.
Keep any thinking brief. Output ONLY the condensed entry inside <entry>...</entry> tags, nothing else.`;

export const CONDENSE_PROMPTS = {
    character: `${CONDENSE_BASE}
Entry type: CHARACTER / NPC profile.
Preserve: name, age, role, relationships (especially toward {{user}}/{{char}}), appearance anchors, abilities and limits, secrets, emotional triggers, moral flaws, and VOICE (speech pattern, tone, quirks, plus 1-2 short signature quotes or sample lines if present).
Cut: redundant prose, repeated adjectives, filler transitions, and biographical fluff that does not change how the character acts or speaks.
Use compact bullet points under short headings. Do NOT flatten personality into sterile dictionary labels.`,

    world: `${CONDENSE_BASE}
Entry type: WORLD / LOCATION / LORE / ITEM.
Preserve: facts, rules, hierarchy, geography, timeline/dates, factions, numbers, mechanics, limits, costs, consequences, and 1-2 concrete sensory anchors if the entry describes a place.
Cut: flowery narration, rhetorical asides, jokes, and repetition.
Use terse, scannable bullet points under short headings.`,

    rule: `${CONDENSE_BASE}
Entry type: SYSTEM / WRITING RULE / INSTRUCTION.
Preserve EVERY conditional and constraint verbatim in meaning (if, unless, only when, never, always, must, except), all numeric thresholds, formatting/tag templates, and exact enum values.
Cut ONLY duplicate phrasing and extra examples (keep at most 1 concise example per rule). Do NOT merge distinct rules if nuance could be lost.`,
};

export const CONDENSE_SYSTEM = CONDENSE_PROMPTS.world;

export function detectCondenseKind(entry) {
    const title = String(entry?.comment ?? '').toLowerCase();
    const text = String(entry?.content ?? '');
    const cat = String(entry?.extensions?.lore_master_category ?? '').toLowerCase();
    const hay = `${title}\n${cat}`;
    if (/(rule|system|format|instruction|writing|style|prompt|guideline|template|constraint|กฎ|ระบบ|สไตล์|รูปแบบ|คำสั่ง)/i.test(hay)
        || (entry?.constant && /\b(never|always|must|do not|output only|format:)\b/i.test(text))) {
        return 'rule';
    }
    if (/(npc|character|persona|profile|ตัวละคร|ประวัติ)/i.test(hay)
        || /\b(appearance|personality|speech|quirks?|likes|dislikes|voice|backstory|age:|height:)\b/i.test(text.slice(0, 1200))) {
        return 'character';
    }
    return 'world';
}

export function condenseRequest(entry, ratio = 0.5, { kind = null } = {}) {
    const origTok = estTokens(entry?.content ?? '');
    const target = Math.max(40, Math.round(origTok * ratio));
    const resolvedKind = kind && CONDENSE_PROMPTS[kind] ? kind : detectCondenseKind(entry);
    return [
        `Type: ${resolvedKind}`,
        `Target length: roughly ${target} tokens (~${Math.round(ratio * 100)}% of original ≈${origTok} tokens).`,
        `Entry title: ${entry?.comment || '(none)'}`,
        '',
        `<entry>\n${entry?.content ?? ''}\n</entry>`,
    ].join('\n');
}

export const condenseBudget = (entry, ratio = 0.5) =>
    Math.max(2500, Math.round(estTokens(entry?.content ?? '') * (ratio + 0.6)) + 2000);

const distinctNumbers = s => [...new Set(String(s ?? '').match(/\d+(?:[.,:/-]\d+)*/g) ?? [])];

export function validateCondensed(text, original, { kind = 'world' } = {}) {
    const stripped = String(text ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^```\w*[ \t]*$/gm, '')
        .trim();
    if (!stripped) throw new Error('ได้คำตอบว่าง');
    const tagMatch = /<entry>([\s\S]*?)<\/entry>/i.exec(stripped);
    if (/<entry>/i.test(stripped) && !tagMatch) throw new Error('คำตอบถูกตัดกลางทาง (ไม่ปิด </entry>)');
    const t = (tagMatch ? tagMatch[1] : stripped).replace(/<\/?entry>/gi, '').trim();
    if (!t) throw new Error('ได้เนื้อหาว่างหลังย่อ');

    const origTok = estTokens(original);
    const newTok = estTokens(t);
    if (newTok >= origTok * 0.95) throw new Error('เนื้อหาไม่สั้นลงจากต้นฉบับ');
    if (newTok < Math.min(20, origTok * 0.1)) throw new Error('สั้นผิดปกติ อาจตัดเนื้อหาหาย');

    const tl = t.toLowerCase();
    for (const m of extractMacros(original)) {
        if (!tl.includes(m.toLowerCase())) throw new Error(`มาโคร ${m} หายไป`);
    }

    const origLang = textLanguage(original);
    const newLang = textLanguage(t);
    if (origLang && origLang.share >= 0.45 && origLang.lang !== newLang?.lang) {
        throw new Error(`ภาษาเปลี่ยนหลังย่อ (${origLang.lang} → ${newLang?.lang ?? 'en'})`);
    }
    if (!origLang && newLang && newLang.share >= 0.45) {
        throw new Error(`ภาษาเปลี่ยนหลังย่อ (en → ${newLang.lang})`);
    }

    const warnings = [];
    const origNums = distinctNumbers(original);
    if (origNums.length) {
        const missingNums = origNums.filter(n => !t.includes(n));
        const missRatio = missingNums.length / origNums.length;
        if ((kind === 'rule' && missingNums.length) || (origNums.length >= 3 && missRatio > 0.5)) {
            warnings.push(`ตัวเลขที่อาจหาย: ${missingNums.slice(0, 6).join(', ')}`);
        }
    }
    if (kind === 'rule' && /\b(never|unless|except|only when|must not)\b/i.test(original)
        && !/\b(never|unless|except|only when|must not|don't|do not|ห้าม|ยกเว้น)\b/i.test(t)) {
        warnings.push('ไม่พบคำเงื่อนไข/ข้อห้ามจากต้นฉบับ ควรเทียบก่อนใช้');
    }
    return { text: t, warnings };
}

/** Clean the model's rewrite; null if it is unusable. */
export function cleanCondensed(text, original, opts = {}) {
    try { return validateCondensed(text, original, opts).text; } catch { return null; }
}

// ---------------------------------------------------------------- AI: translate entries into English

/**
 * Scripts other than Latin that a lorebook may be written in. The weight makes one CJK / Hangul
 * character count like a few Latin letters, so "Kim (김민준)" in an English entry stays English.
 */
const SCRIPTS = [
    ['ko', /[ᄀ-ᇿ㄰-㆏가-힯]/g, 2.5],
    ['ja', /[぀-ヿㇰ-ㇿ]/g, 2.5],
    ['zh', /[㐀-䶿一-鿿]/g, 2.5],
    ['ru', /[Ѐ-ӿ]/g, 1],
    ['el', /[Ͱ-Ͽ]/g, 1],
    ['ar', /[؀-ۿ]/g, 1],
    ['th', /[฀-๿]/g, 1],
];
const LATIN = /[A-Za-zÀ-ɏ]/g;
/** An entry is "written in" another language when that script is at least this share of its letters. */
export const FOREIGN_SHARE = 0.3;

/** The main non-Latin script of a text: { lang, share } (share of the weighted letters), or null. */
export function textLanguage(text) {
    const s = String(text ?? '');
    const n = {};
    for (const [lang, re] of SCRIPTS) n[lang] = (s.match(re) ?? []).length;
    // Japanese mixes kanji with kana: kanji count as Japanese when there is any kana
    if (n.ja) { n.ja += n.zh; n.zh = 0; }
    let best = null, total = (s.match(LATIN) ?? []).length;
    for (const [lang, , w] of SCRIPTS) {
        total += n[lang] * w;
        if (n[lang] >= 2 && (!best || n[lang] * w > best.w)) best = { lang, w: n[lang] * w };
    }
    return best ? { lang: best.lang, share: best.w / total } : null;
}
/** The language an entry is written in (title, keys and content together), or null for English/Latin. */
export function entryLanguage(e) {
    return textLanguage([e.comment, ...(e.key ?? []), ...(e.keysecondary ?? []), e.content].join('\n'));
}
/** Should the "translate" picker tick this entry for the user? (Thai books are left to the user.) */
export const wantsTranslation = e => { const l = entryLanguage(e); return !!l && l.lang !== 'th' && l.share >= FOREIGN_SHARE; };
/** Written in a script other than Latin or Thai (Thai keys are for the chat, so they always stay). */
const hasForeignScript = s => SCRIPTS.some(([lang, re]) => lang !== 'th' && new RegExp(re.source).test(s));

export const TRANSLATE_SYSTEM = `You translate SillyTavern lorebook (World Info) entries into natural, fluent English for roleplay.
Translate all non-English text: title, keywords, secondary keywords, and content. Keep every detail and nuance — do not shorten, summarize, omit, or add commentary.

Formatting & macros:
- Preserve structure: headings, bullet points, line breaks, brackets, "Key: value" / W++ lists, and any leading [Category] tag in the title.
- Keep words already in English as written.
- Preserve all SillyTavern macros verbatim: {{char}}, {{user}}, {{outlet::...}}, {{getvar::...}}, {{setvar::...}}, <BOT>, <USER>.

Romanization & naming consistency (always follow "Known names" first):
- Korean (ko): Revised Romanization, family name first, given name as one word (김민준 -> Kim Minjun).
- Japanese (ja): Hepburn romanization. Keep load-bearing honorifics/titles consistent (-san, -sama, -senpai, -dono).
- Chinese (zh) — modern & xianxia/wuxia:
  * People: Hanyu Pinyin without tone marks, family name first, given name as one word (沈清秋 -> Shen Qingqiu).
  * Xianxia/wuxia terminology (realms/stages, sects, clans, techniques, artifacts, spirit roots, formations, titles): pick ONE consistent English rendering or Pinyin per term and reuse it across the entry; keep rank/title hierarchy clear (e.g. Shizun, Sect Master, Grand Elder, Senior Brother, Junior Sister, Daoist Fellow). Prefer clear idiomatic English for cultivation concepts/titles ("Nascent Soul", "Foundation Establishment", "Sword Intent", "Dantian") and Pinyin for proper names ("Qingyun Sect", "Luo Binghe"), unless Known names specifies otherwise.
  * Translate descriptive idioms/chengyu for meaning; do not keep raw hanzi except optionally once after an ambiguous proper name if the source itself paired them.
- Record every recurring proper noun, sect/org, realm, technique, place, or artifact in <names> as "original = English".

Keyword hygiene (<keys> / <secondary>):
- Keywords are scanned against chat text. One keyword per line.
- Include distinctive proper names, aliases, full names, sect/place names, and technique names a player would write in English.
- Do NOT output standalone generic English nouns (brother, sword, master, elder, sect, cultivation, cafe), bare numbers, punctuation, or macros ({{char}}, {{user}}).
- For <secondary>, only translate secondary keywords that already existed; leave empty if input says (none).

Keep any thinking brief. Answer in EXACTLY this XML format and nothing else:
<title>translated title</title>
<keys>
one keyword per line
</keys>
<secondary>
one keyword per line (leave empty when none)
</secondary>
<names>
original = English (one per line)
</names>
<content>
the translated content
</content>`;

/** Sort translation queue so Latin-glossed and constant/overview entries translate first, anchoring names. */
export function orderForTranslation(entries) {
    const score = e => {
        const all = [e.comment, ...(e.key ?? []), e.content].join('\n');
        const hasLatin = /[A-Za-z]{2,}/.test(all);
        const len = String(e.content ?? '').length;
        return (hasLatin ? 0 : 100) + (e.constant ? 0 : 50) + (len < 1500 ? 0 : 10);
    };
    return [...entries].sort((a, b) => score(a) - score(b));
}

/** Known spellings (original -> English) that matter for this entry, sorted longest-first. */
export function namesFor(entry, known, max = 80) {
    const text = [entry.comment, ...(entry.key ?? []), ...(entry.keysecondary ?? []), entry.content].join('\n');
    const sorted = [...(known ?? [])].sort((a, b) => String(b[0] ?? '').length - String(a[0] ?? '').length);
    const out = [];
    for (const [orig, en] of sorted) {
        if (out.length >= max) break;
        if (orig && text.includes(orig)) out.push([orig, en]);
    }
    return out;
}
export function translateRequest(entry, known = []) {
    const plain = list => (list ?? []).filter(k => !parseRegexKey(String(k).trim()));
    const keys = plain(entry.key), sec = plain(entry.keysecondary);
    const names = namesFor(entry, known);
    return [
        names.length ? `Known names (use these spellings):\n${names.map(([o, e]) => `${o} = ${e}`).join('\n')}\n` : '',
        `Title: ${entry.comment || '(none)'}`,
        `Keywords:\n${keys.length ? keys.join('\n') : '(none)'}`,
        `Secondary keywords:\n${sec.length ? sec.join('\n') : '(none)'}`,
        '',
        `<entry>\n${entry.content ?? ''}\n</entry>`,
    ].filter(x => x !== '').join('\n');
}
/** Room for the answer: English runs about one token per CJK/Hangul character, plus room to think. */
export const translateBudget = entry =>
    Math.max(5000, Math.round(String([entry.comment, ...(entry.key ?? []), entry.content].join(' ')).length * 1.5) + 3000);

const CJK_LANGS = new Set(['ko', 'ja', 'zh']);
const nonEmptyLines = s => String(s ?? '').split('\n').map(l => l.trim()).filter(Boolean).length;
const compactLen = s => String(s ?? '').replace(/\s+/g, '').length;

/**
 * Read the model's translation. Throws (in Thai, for the progress card) when it is unusable,
 * so ask() moves on to the next API.
 * @returns {{comment:string, key:string[], keysecondary:string[], content:string, names:[string,string][], keyWarn:{k:string, warnings:any[]}[]}}
 */
export function parseTranslation(text, entry) {
    const t = String(text ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/^```\w*[ \t]*$/gm, '')
        .trim();
    const tag = name => {
        const m = new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, 'i').exec(t);
        return m ? m[1].trim() : null;
    };
    const lines = s => String(s ?? '')
        .split('\n')
        .map(x => x.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
        .filter(x => x && !/^\(?none\)?$/i.test(x));

    const orig = String(entry.content ?? '');
    let content = tag('content');
    if (content === null) {
        if (orig.trim()) throw new Error(/<content>/i.test(t) ? 'คำตอบถูกตัดกลางทาง (ไม่ปิด </content>)' : 'คำตอบไม่ตรงรูปแบบ');
        content = '';
    }
    content = content.replace(/^<entry>\s*|\s*<\/entry>$/gi, '').trim();
    if (orig.trim() && !content) throw new Error('ได้เนื้อหาว่าง');

    const cl = content.toLowerCase();
    for (const m of extractMacros(orig)) {
        if (!cl.includes(m.toLowerCase())) throw new Error(`มาโคร ${m} หายไป`);
    }

    const from = entryLanguage(entry);
    if (from && from.lang !== 'th' && orig.trim()) {
        const left = textLanguage(content);
        const sameScript = left?.lang === from.lang || (CJK_LANGS.has(from.lang) && CJK_LANGS.has(left?.lang));
        if (sameScript && left.share > 0.15) throw new Error('ยังแปลไม่หมด');

        const origCompact = compactLen(orig);
        const outCompact = compactLen(content);
        const minRatio = CJK_LANGS.has(from.lang) && origCompact >= 120 ? 0.5 : 0.4;
        if (outCompact < origCompact * minRatio) throw new Error('สั้นกว่าต้นฉบับมาก อาจแปลไม่ครบ');

        const oLines = nonEmptyLines(orig);
        const cLines = nonEmptyLines(content);
        if (oLines >= 6 && cLines < Math.ceil(oLines * 0.5)) {
            throw new Error(`โครงสร้างบรรทัดหายไป (${cLines}/${oLines} บรรทัด)`);
        }
    }

    const rawKeys = cleanKeys(lines(tag('keys')));
    const plainOrigKeys = (entry.key ?? []).filter(k => !parseRegexKey(String(k).trim()));
    if (plainOrigKeys.length && !rawKeys.length) throw new Error('ไม่ได้คีย์กลับมา');

    const safeKeys = rawKeys.filter(k => !keyWarnings(k).some(w => w.level === 'bad'));
    const key = safeKeys.length ? safeKeys : rawKeys;
    const keyWarn = key
        .map(k => ({ k, warnings: keyWarnings(k).filter(w => w.level !== 'info') }))
        .filter(x => x.warnings.length);

    const names = [];
    const seenName = new Set();
    for (const l of lines(tag('names'))) {
        const m = /^(.+?)\s*(?:=|→|->)\s*(.+)$/.exec(l);
        if (!m) continue;
        const origN = m[1].trim(), enN = m[2].trim();
        if (!origN || !enN || origN === enN || seenName.has(origN)) continue;
        if (hasForeignScript(origN) && !hasForeignScript(enN)) {
            seenName.add(origN);
            names.push([origN, enN]);
        }
    }

    const title = tag('title');
    return {
        comment: title && !/^\(?none\)?$/i.test(title) ? title.replace(/\s+/g, ' ').trim() : entry.comment || '',
        key,
        keysecondary: (entry.keysecondary ?? []).length ? cleanKeys(lines(tag('secondary'))) : [],
        content,
        names,
        keyWarn,
    };
}

/**
 * The entry with a translation applied. English keys come first; regex keys and keys already in
 * Latin script stay. Original-language primary keys stay only with `keepKeys`. Secondary keys in
 * the old language always go: with "must have all of them" logic, mixing two languages would
 * stop the entry from ever firing.
 */
export function applyTranslation(entry, tr, { keepKeys = false, ctx = {} } = {}) {
    const stay = k => parseRegexKey(String(k).trim()) || !hasForeignScript(String(k));
    const oldKeys = (entry.key ?? []).filter(k => keepKeys || stay(k));
    const oldSec = (entry.keysecondary ?? []).filter(stay);
    // Preserve leading [category] / [book] prefix from original comment if translation dropped it
    const origPrefix = /^(\s*(?:\[[^\]]+\]|【[^】]+】|〔[^〕]+〕)\s*)/.exec(String(entry.comment ?? ''))?.[1];
    const hasPrefix = /^\s*(?:\[[^\]]+\]|【[^】]+】|〔[^〕]+〕)/.test(String(tr.comment ?? ''));
    const comment = origPrefix && !hasPrefix ? `${origPrefix.trim()} ${String(tr.comment ?? '').trim()}`.trim() : tr.comment;
    // Filter out AI-generated problematic keys (bad/warn like macros, pure numbers, <=2 chars) while keeping valid lowercase nouns (info)
    const vetted = (tr.key ?? []).filter(k => !keyWarnings(k, ctx).some(w => w.level !== 'info'));
    const trKeys = vetted.length || oldKeys.length ? vetted : (tr.key ?? []);
    return {
        ...entry,
        comment,
        content: tr.content,
        key: cleanKeys([...trKeys, ...oldKeys]),
        keysecondary: (entry.keysecondary ?? []).length ? cleanKeys([...tr.keysecondary, ...oldSec]) : (entry.keysecondary ?? []),
    };
}

// ---------------------------------------------------------------- character card PNG

// ---------------------------------------------------------------- update a book from a newer file

/** Fields that only say how an entry fires and where it goes (not its title, keys or text). */
export const SETTING_FIELDS = [
    ...Object.keys(ENTRY_DEFAULTS).filter(k => !['key', 'keysecondary', 'comment', 'content', 'selective', 'addMemo'].includes(k)),
    'characterFilter',
];
const SETTING_LABEL = {
    constant: 'ติดตลอด', disable: 'เปิด/ปิด', position: 'ตำแหน่ง', order: 'order', depth: 'ความลึก', role: 'บทบาท',
    probability: 'ความน่าจะเป็น', useProbability: 'ความน่าจะเป็น', selectiveLogic: 'เงื่อนไขคีย์รอง', group: 'Inclusion group',
    groupOverride: 'Inclusion group', groupWeight: 'Inclusion group', sticky: 'Sticky', cooldown: 'Cooldown', delay: 'Delay',
    excludeRecursion: 'ลูกโซ่', preventRecursion: 'ลูกโซ่', delayUntilRecursion: 'ลูกโซ่', scanDepth: 'การสแกน',
    caseSensitive: 'การสแกน', matchWholeWords: 'การสแกน', vectorized: 'Vector', outletName: 'Outlet', ignoreBudget: 'งบโทเคน',
    characterFilter: 'กรองตัวละคร',
};
export const settingLabel = k => SETTING_LABEL[k] ?? k;

const lowerSet = list => new Set((list ?? []).map(k => String(k).trim().toLowerCase()));
const normEol = s => String(s ?? '').replace(/\r\n?/g, '\n');
function canonicalize(v) {
    if (v === null || v === undefined || typeof v !== 'object') return v ?? null;
    if (Array.isArray(v)) return v.map(canonicalize);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonicalize(v[k]);
    return out;
}
export const sameValue = (a, b) => JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
const fullTitle = e => String(e.comment ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
/** Explicit bracketed category prefix (lowercased), or '' if none / pure numeric index. */
function explicitBracketCat(e) {
    const t = String(e.comment ?? '').trim();
    const sp = /^[[【〔(（]/.test(t) ? splitCategory(t) : null;
    if (!sp || /^\d+$/.test(sp.cat.trim())) return '';
    return sp.cat.trim().toLowerCase();
}
const compatibleBare = (old, next) => {
    const c1 = explicitBracketCat(old);
    const c2 = explicitBracketCat(next);
    return !c1 || !c2 || c1 === c2;
};
/** The title without a bracketed prefix: "[Old Book] Cody" → "cody" (merged books carry one). */
function bareTitleKey(e) {
    const t = String(e.comment ?? '').trim();
    const sp = /^[[【〔(（]/.test(t) ? splitCategory(t) : null;
    // Do not strip numeric index prefixes like "(1) Cody" or "[2] Cody"
    if (!sp || /^\d+$/.test(sp.cat.trim())) return t.toLowerCase().replace(/\s+/g, ' ');
    return sp.rest.toLowerCase().replace(/\s+/g, ' ');
}
const contentKey = e => normEol(e.content).trim().replace(/\s+/g, ' ');
function stableHash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
}

/**
 * Pair the entries of a book with the entries of a newer file of it.
 * Tries, in turn: the same title · the same title without a "[book]" prefix · the same text · bidirectional key overlap.
 * Ambiguous duplicate titles and key-only matches are flagged so the UI does not auto-tick them blindly.
 * Lore Master's glossary entry is left out.
 * @returns {{ pairs: {old:any, next:any, by:'title'|'bare'|'content'|'keys', ambiguous?:boolean}[], added: any[], gone: any[] }}
 */
export function matchEntries(oldList, newList) {
    const olds = oldList.filter(e => !isGlossary(e));
    const news = newList.filter(e => !isGlossary(e));
    const takenOld = new Set();
    const takenNew = new Set();
    const pairs = [];
    const keySets = new Map([...olds, ...news].map(e => { const k = lowerSet(e.key); k.delete(''); return [e, k]; }));
    const jaccard = (a, b) => {
        if (!a.size || !b.size) return 0;
        let inter = 0;
        for (const k of a) if (b.has(k)) inter++;
        return inter / (a.size + b.size - inter);
    };

    const origTitleKey = e => String(e?.extensions?.[ORIG_TITLE_KEY] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const pass = (by, oldKeyOf, newKeyOf = oldKeyOf) => {
        const oldPool = new Map();
        const newPool = new Map();
        for (const e of olds) {
            if (takenOld.has(e)) continue;
            const k = oldKeyOf(e);
            if (!k) continue;
            if (!oldPool.has(k)) oldPool.set(k, []);
            oldPool.get(k).push(e);
        }
        for (const e of news) {
            if (takenNew.has(e)) continue;
            const k = newKeyOf(e);
            if (!k || !oldPool.has(k)) continue;
            if (!newPool.has(k)) newPool.set(k, []);
            newPool.get(k).push(e);
        }
        for (const [k, nList] of newPool) {
            const oList = oldPool.get(k);
            if (!oList?.length) continue;
            const okPair = (o, n) => (by !== 'bare' && by !== 'origTitle') || compatibleBare(o, n);
            if (oList.length === 1 && nList.length === 1) {
                const old = oList[0], next = nList[0];
                if (!okPair(old, next)) continue;
                takenOld.add(old); takenNew.add(next);
                pairs.push({ old, next, by });
                continue;
            }
            // Ambiguous duplicate titles: first pair exact content matches, then pair remaining by best key similarity
            const remOld = [...oList];
            const remNew = [];
            for (const next of nList) {
                const ck = contentKey(next);
                const idx = ck ? remOld.findIndex(o => okPair(o, next) && contentKey(o) === ck) : -1;
                if (idx >= 0) {
                    const old = remOld.splice(idx, 1)[0];
                    takenOld.add(old); takenNew.add(next);
                    pairs.push({ old, next, by });
                } else remNew.push(next);
            }
            for (const next of remNew) {
                let bestIdx = -1, bestScore = -1;
                for (let i = 0; i < remOld.length; i++) {
                    if (!okPair(remOld[i], next)) continue;
                    const sc = jaccard(keySets.get(remOld[i]), keySets.get(next));
                    if (sc > bestScore) { bestScore = sc; bestIdx = i; }
                }
                if (bestIdx < 0) continue;
                const old = remOld.splice(bestIdx, 1)[0];
                takenOld.add(old); takenNew.add(next);
                pairs.push({ old, next, by, ambiguous: true });
            }
        }
    };
    pass('title', fullTitle);
    pass('origTitle', origTitleKey, fullTitle);
    pass('bare', bareTitleKey);
    pass('content', contentKey);

    // keys: bidirectional Jaccard overlap (>= 0.5), only when each side has a unique match
    const similarKeys = (o, n) => jaccard(keySets.get(o), keySets.get(n)) >= 0.5;
    for (const e of news) {
        if (takenNew.has(e) || !keySets.get(e).size) continue;
        const cands = olds.filter(o => !takenOld.has(o) && similarKeys(o, e));
        if (cands.length !== 1) continue;
        const rivals = news.filter(n => !takenNew.has(n) && keySets.get(n).size && similarKeys(cands[0], n));
        if (rivals.length !== 1) continue;
        takenOld.add(cands[0]); takenNew.add(e);
        pairs.push({ old: cands[0], next: e, by: 'keys' });
    }
    const order = new Map(news.map((e, i) => [e, i]));
    pairs.sort((a, b) => order.get(a.next) - order.get(b.next));
    return { pairs, added: news.filter(e => !takenNew.has(e)), gone: olds.filter(e => !takenOld.has(e)) };
}

/**
 * The book's entry with the file's version laid over it. The title stays the book's (it may have been
 * tidied or prefixed here); text and keys come from the file.
 *  - keepKeys: keep keys the book has and preserve existing Thai key order (don't resurrect removed keys)
 *  - keepSecondaryKeys: keep existing secondary keys (defaults to keepKeys)
 *  - keepSettings: keep how the entry fires and where it goes (position, order, on/off …) as in the book
 *  - keepThaiOrder: keep the book's existing key order first so the first Thai key (glossary) does not shift
 */
export function updatedEntry(old, next, { keepKeys = true, keepSecondaryKeys = keepKeys, keepSettings = true, keepThaiOrder = true } = {}) {
    const out = structuredClone(old);
    out.content = String(next.content ?? '');
    const removedSet = lowerSet(old.extensions?.[REMOVED_KEYS_KEY]);
    const fileKeys = [...(next.key ?? [])];
    if (keepKeys) {
        const filteredFile = removedSet.size ? fileKeys.filter(k => !removedSet.has(String(k).trim().toLowerCase())) : fileKeys;
        if (keepThaiOrder) {
            const haveOld = lowerSet(old.key);
            out.key = [...(old.key ?? []), ...filteredFile.filter(k => !haveOld.has(String(k).trim().toLowerCase()))];
        } else {
            const haveFile = lowerSet(filteredFile);
            out.key = [...filteredFile, ...(old.key ?? []).filter(k => !haveFile.has(String(k).trim().toLowerCase()))];
        }
    } else out.key = fileKeys;

    const fileSec = [...(next.keysecondary ?? [])];
    if (keepSecondaryKeys) {
        const haveOldSec = lowerSet(old.keysecondary);
        out.keysecondary = [...(old.keysecondary ?? []), ...fileSec.filter(k => !haveOldSec.has(String(k).trim().toLowerCase()))];
    } else out.keysecondary = fileSec;

    if (!keepSettings) {
        for (const k of SETTING_FIELDS) if (k in next) out[k] = structuredClone(next[k]);
        const keep = Object.fromEntries(
            [CATEGORY_KEY, REMOVED_KEYS_KEY, ORIG_TITLE_KEY]
                .filter(k => old.extensions?.[k] !== undefined)
                .map(k => [k, structuredClone(old.extensions[k])]),
        );
        out.extensions = { ...(old.extensions ?? {}), ...structuredClone(next.extensions ?? {}), ...keep };
    }
    out.selective = out.keysecondary.length > 0 || (keepSettings ? !!old.selective : !!next.selective);
    return out;
}

/** What `updatedEntry` would change, or null if nothing changed. */
export function entryChanges(old, updated, next = null) {
    const content = normEol(old.content) !== normEol(updated.content);
    const before = lowerSet(old.key);
    const after = lowerSet(updated.key);
    const keysAdded = (updated.key ?? []).filter(k => !before.has(String(k).trim().toLowerCase()));
    const keysRemoved = (old.key ?? []).filter(k => !after.has(String(k).trim().toLowerCase()));
    const secBefore = lowerSet(old.keysecondary);
    const secAfter = lowerSet(updated.keysecondary);
    const secondaryAdded = (updated.keysecondary ?? []).filter(k => !secBefore.has(String(k).trim().toLowerCase()));
    const secondaryRemoved = (old.keysecondary ?? []).filter(k => !secAfter.has(String(k).trim().toLowerCase()));
    const secondary = secondaryAdded.length > 0 || secondaryRemoved.length > 0;
    const settings = [...new Set(SETTING_FIELDS.filter(k => !sameValue(old[k] ?? ENTRY_DEFAULTS[k], updated[k] ?? ENTRY_DEFAULTS[k])).map(settingLabel))];
    // Warn if keeping old selectiveLogic while pulling in new secondary keys whose source used a different selectiveLogic
    const logicMismatch = !!(next && secondary && (updated.keysecondary?.length ?? 0) > 0
        && (old.selectiveLogic ?? 0) !== (next.selectiveLogic ?? 0)
        && (updated.selectiveLogic ?? 0) === (old.selectiveLogic ?? 0));
    const recursionReset = !!(old.preventRecursion && !updated.preventRecursion);
    const firstThai = list => (list ?? []).find(k => THAI.test(k) && !parseRegexKey(k)) ?? '';
    const thaiKeyChanged = firstThai(old.key) !== firstThai(updated.key)
        || keysAdded.some(k => THAI.test(k)) || keysRemoved.some(k => THAI.test(k));
    return content || keysAdded.length || keysRemoved.length || secondary || settings.length
        ? { content, keysAdded, keysRemoved, secondary, secondaryAdded, secondaryRemoved, settings, logicMismatch, recursionReset, thaiKeyChanged }
        : null;
}

/**
 * Everything the update could do, one row each.
 * kind: new (only in the file) · changed · same · gone (only in the book). `take` is the suggested pick:
 * add new ones, update unambiguous changed ones (never auto-tick key-only or ambiguous duplicate matches),
 * and keep (do not delete) the ones the file no longer has.
 */
export function planUpdate(match, opts = {}) {
    const rows = [];
    for (const { old, next, by, ambiguous } of match.pairs) {
        const updated = updatedEntry(old, next, opts);
        const ch = entryChanges(old, updated, next);
        const autoTake = !!ch && by !== 'keys' && !ambiguous && !ch.logicMismatch;
        rows.push({ id: `u${old.uid}`, kind: ch ? 'changed' : 'same', old, next, updated, by, ambiguous: !!ambiguous, changes: ch, take: autoTake });
    }
    const seenNewIds = new Map();
    for (const next of match.added) {
        const sig = `${String(next.comment ?? '')}\0${normEol(next.content)}\0${(next.key ?? []).join(',')}`;
        const base = `n_${stableHash(sig)}`;
        const count = seenNewIds.get(base) ?? 0;
        seenNewIds.set(base, count + 1);
        const id = count ? `${base}_${count}` : base;
        rows.push({ id, kind: 'new', next, take: true });
    }
    for (const old of match.gone) rows.push({ id: `g${old.uid}`, kind: 'gone', old, take: false });
    return rows;
}

/**
 * The book after the picked rows: changed entries updated in place, gone ones deleted (and pruned from originalData),
 * new ones appended at the end in the file's order. Returns a new world; `world` is not touched.
 */
export function applyUpdate(world, rows, template = ENTRY_DEFAULTS) {
    const out = structuredClone(world);
    out.entries ??= {};
    const counts = { updated: 0, added: 0, removed: 0 };
    const removedUids = new Set();
    for (const r of rows) {
        if (!r.take) continue;
        if (r.kind === 'changed') { out.entries[r.old.uid] = structuredClone(r.updated); counts.updated++; }
        if (r.kind === 'gone' && out.entries[r.old.uid]) {
            delete out.entries[r.old.uid];
            removedUids.add(Number(r.old.uid));
            counts.removed++;
        }
    }
    if (removedUids.size && Array.isArray(out.originalData?.entries)) {
        out.originalData.entries = out.originalData.entries.filter(x => !removedUids.has(Number(x.id)));
    }
    for (const r of rows) {
        if (!r.take || r.kind !== 'new') continue;
        const patch = {};
        for (const [k, v] of Object.entries(r.next)) if (!k.startsWith('_') && k !== 'uid' && k !== 'displayIndex') patch[k] = v;
        patch.selective = (patch.keysecondary?.length ?? 0) > 0 || !!patch.selective;
        const e = newEntry(out, template, patch);
        out.entries[e.uid] = e;
        counts.added++;
    }
    return { world: out, counts };
}

/** Dry-run trigger & token preview comparing the current book against the proposed update rows on sample chat text. */
export function previewUpdateTriggers(oldWorld, rows, sampleText, simOpts = {}, template = ENTRY_DEFAULTS) {
    const { world: nextWorld } = applyUpdate(oldWorld, rows, template);
    const before = simulate(entriesOf(oldWorld), sampleText, simOpts);
    const after = simulate(entriesOf(nextWorld), sampleText, simOpts);
    const beforeNames = new Set(before.hits.map(h => nameOf(h.entry)));
    const afterNames = new Set(after.hits.map(h => nameOf(h.entry)));
    return {
        beforeCount: before.hits.length,
        afterCount: after.hits.length,
        beforeTokens: before.tokens,
        afterTokens: after.tokens,
        tokenDelta: after.tokens - before.tokens,
        addedHits: [...afterNames].filter(n => !beforeNames.has(n)),
        droppedHits: [...beforeNames].filter(n => !afterNames.has(n)),
    };
}

/**
 * Old text → new text as pieces: [{ op: 'same' | 'del' | 'add', text }]. Compared line by line, and
 * sentence by sentence inside a line, so a changed sentence in a long paragraph stands out.
 */
export function textDiff(a, b) {
    const split = s => String(s ?? '').match(/[^\n.!?。！？]*(?:[.!?。！？]+["'”’)\]]*|\n|$)[ \t]*/g)?.filter(Boolean) ?? [];
    const x = split(a), y = split(b);
    const merge = list => list.reduce((acc, p) => {
        const last = acc[acc.length - 1];
        if (last && last.op === p.op) last.text += p.text; else acc.push({ ...p });
        return acc;
    }, []);
    if (x.length * y.length > 250000) return merge([...(a ? [{ op: 'del', text: String(a) }] : []), ...(b ? [{ op: 'add', text: String(b) }] : [])]);
    const n = x.length, m = y.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
        if (x[i] === y[j]) { out.push({ op: 'same', text: x[i] }); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: 'del', text: x[i++] });
        else out.push({ op: 'add', text: y[j++] });
    }
    while (i < n) out.push({ op: 'del', text: x[i++] });
    while (j < m) out.push({ op: 'add', text: y[j++] });
    return merge(out);
}

/** The character card JSON inside a PNG (tEXt chunk "ccv3", else "chara"), or null. */
export function cardFromPng(buffer) {
    const b = new Uint8Array(buffer);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (b.length < 8 || sig.some((v, i) => b[i] !== v)) return null;
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const found = {};
    for (let i = 8; i + 8 <= b.length;) {
        const len = view.getUint32(i);
        const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
        if (type === 'tEXt') {
            const body = b.subarray(i + 8, i + 8 + len);
            const z = body.indexOf(0);
            const key = new TextDecoder('latin1').decode(body.subarray(0, z)).toLowerCase();
            if (key === 'ccv3' || key === 'chara') found[key] = new TextDecoder('latin1').decode(body.subarray(z + 1));
        }
        if (type === 'IEND') break;
        i += 12 + len;
    }
    const b64 = found.ccv3 ?? found.chara;
    if (!b64) return null;
    const bin = atob(b64.trim());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
}

// ---------------------------------------------------------------- emergency brake (runtime)

/**
 * How likely an entry is to really fire once it is picked. SillyTavern rolls the entry's
 * `probability` (when "useProbability" is on) after the keys matched (constants roll too),
 * so a 30% entry is in the prompt about a third of the time. 1 = always.
 */
export function fireChance(e) {
    if (!e || e.useProbability === false) return 1;
    const p = Number(e.probability);
    if (!Number.isFinite(p)) return 1;
    return Math.min(1, Math.max(0, p / 100));
}

/** The inclusion groups of an entry ("a, b" = two groups). */
export const groupsOf = e => String(e?.group ?? '').split(',').map(g => g.trim()).filter(Boolean);

/**
 * Is the entry still held back by its `delay` (it only fires once the chat has that many
 * messages)? `chatLength` unknown (not a number) = not delayed.
 */
export function delayed(e, chatLength) {
    const d = Number(e?.delay);
    return typeof chatLength === 'number' && Number.isFinite(d) && d > 0 && chatLength < d;
}

/**
 * What a set of entries that all match is worth in the prompt on average: probability entries
 * count by their chance, and entries in the same inclusion group count as one entry between
 * them, constants included (SillyTavern keeps only one per group: a book of 300 constant
 * quotes in one group puts 1 quote in the prompt, not 300). Groups in `taken` already have an
 * entry in the prompt from an earlier loop, so SillyTavern adds no more of them: weight 0.
 * Returns { n, tokens, weight } — n and tokens are sums of weight × (1 | tokens), weight(e) is
 * the weight of one entry (0..1).
 * @param {any[]} list
 * @param {{ taken?: Set<string> | null }} [opts]
 */
export function expectedLoad(list, { taken = null } = {}) {
    const chance = new Map();
    const groups = new Map();
    for (const e of list) {
        chance.set(e, fireChance(e));
        for (const g of groupsOf(e)) groups.set(g, (groups.get(g) ?? 0) + chance.get(e));
    }
    const w = new Map();
    for (const e of list) {
        let scale = 1;
        for (const g of groupsOf(e)) scale = taken?.has(g) ? 0 : Math.min(scale, 1 / Math.max(1, groups.get(g)));
        w.set(e, chance.get(e) * scale);
    }
    let n = 0, tokens = 0;
    for (const e of list) { const x = w.get(e); n += x; tokens += x * estTokens(e.content); }
    return { n, tokens, weight: e => w.get(e) ?? 1 };
}

/**
 * How much of the prompt a set of entries can take in one turn if all of them are picked:
 * entries of one inclusion group count once, as their largest member.
 * @returns {{ count: number, tokens: number }}
 */
export function turnSlots(list) {
    let count = 0, tokens = 0;
    const groups = new Map();
    for (const e of list) {
        const g = groupsOf(e)[0];
        const t = estTokens(e.content);
        if (!g) { count++; tokens += t; continue; }
        groups.set(g, Math.max(groups.get(g) ?? 0, t));
    }
    for (const t of groups.values()) { count++; tokens += t; }
    return { count, tokens };
}

/**
 * Keep entries in priority order until either limit is reached. Constant entries are always
 * kept (they are part of the book's design and usually small); the rest are dropped.
 * `weight` (optional, entry → 0..1) counts an entry as that fraction of itself, for entries that
 * only fire some of the time (see expectedLoad), constants too; without it every entry counts in full.
 * @param {any[]} list entries in priority order (most important first)
 * @param {{maxEntries:number, maxTokens:number}} limits
 * @param {(e:any)=>number} [weight]
 */
export function trimToLimits(list, { maxEntries, maxTokens }, weight = null) {
    const keep = [], drop = [];
    let n = 0, tokens = 0;
    const w = e => (weight ? weight(e) : 1);
    for (const e of list) if (e.constant) { keep.push(e); n += w(e); tokens += estTokens(e.content) * w(e); }
    for (const e of list) {
        if (e.constant) continue;
        const x = w(e);
        const t = estTokens(e.content) * x;
        if (n + x > maxEntries + 1e-9 || tokens + t > maxTokens + 1e-9) { drop.push(e); continue; }
        keep.push(e); n += x; tokens += t;
    }
    return { keep, drop, tokens };
}

/** SillyTavern's own priority: higher `order` first. */
export const byPriority = (a, b) => (Number(b.order) || 0) - (Number(a.order) || 0);

/**
 * Entries that would fire on `text` (first scan: chat), using the one-pass scanner.
 * Probability, groups, sticky and cooldown are ignored (worst case); `delay` is honoured when
 * `chatLength` is given, and "delay until recursion" entries only fire in recursion.
 */
export function wouldFire(entries, text, { names = {}, caseSensitive = false, wholeWords = false, scanner = null, skip = null, recursion = false, chatLength = null } = {}) {
    const scan = scanner ?? keyScanner(entries.filter(e => !e.constant && !e.disable), names);
    const cand = scan(text);
    const opts = { names, caseSensitive, wholeWords };
    const out = [];
    for (const e of entries) {
        if (e.disable || e.constant || !cand.has(e) || skip?.has(e)) continue;
        if (recursion && e.excludeRecursion) continue;
        if (!recursion && e.delayUntilRecursion) continue;
        if (delayed(e, chatLength)) continue;
        if (firingKey(e, text, opts) !== null) out.push(e);
    }
    return out;
}

// ================================================================ entry point looks
//
// How the floating button, the top-bar icon and the menu items look. Stored in the extension's
// settings; these only describe and clean a look, look.js draws it.

export const LAUNCH_SHAPES = ['rounded', 'circle', 'bubble', 'pill', 'hexagon', 'shield', 'heart', 'flower', 'star', 'cloud', 'sticker'];
export const LAUNCH_BGS = ['gradient', 'glass', 'accent', 'custom', 'custom2', 'none'];
export const LAUNCH_FGS = ['auto', 'theme', 'custom'];
export const LAUNCH_ANIMS = ['none', 'float', 'sway', 'pulse', 'spin', 'glow', 'shimmer', 'alert'];

/** The floating button. The defaults draw it exactly as before it could be styled. */
export const LAUNCH_DEFAULT = Object.freeze({
    shape: 'rounded',
    icon: 'fa-book-atlas',
    emoji: '',          // overrides the icon
    image: '',          // data: URL or https link; overrides icon and emoji
    fit: 'cover',       // cover | contain
    size: 48,           // px
    iconSize: 44,       // % of the button
    bg: 'gradient',     // see LAUNCH_BGS
    bgColor: '#7a4bd6',
    bgColor2: '#e18a24',
    fg: 'auto',         // auto: white on colour, theme colour on glass / none
    fgColor: '#ffffff',
    border: false,
    shadow: true,
    anim: 'none',
    opacity: 88,        // % while not touched
    label: 'Lore',      // pill only
    badge: true,        // red dot when the emergency brake stepped in
});

/** The icon in ST's top bar. */
export const TOP_DEFAULT = Object.freeze({
    icon: 'fa-book-bookmark',
    emoji: '',
    image: '',
    size: 0,            // px; 0 = the theme's own size
    color: 'theme',     // theme | custom
    colorHex: '#e18a24',
    opacity: 100,
    badge: true,
});

/** The wand menu item and the small button inside ST's World Info panel. */
export const MENU_DEFAULT = Object.freeze({
    icon: 'fa-book-atlas',
    emoji: '',
    label: 'Lore Master',  // wand menu only
    color: 'theme',        // theme | custom
    colorHex: '#e18a24',
    wiIcon: 'fa-book-bookmark',
    wiEmoji: '',
});

const LOOK_HEX = /^#[0-9a-f]{6}$/i;
const lookNum = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const lookOneOf = (v, list, d) => (list.includes(v) ? v : d);
const lookFa = (v, d) => (typeof v === 'string' && /^fa-[a-z0-9-]+$/.test(v) ? v : d);
const lookHex = (v, d) => (typeof v === 'string' && LOOK_HEX.test(v) ? v.toLowerCase() : d);
/** The emoji field, at most 8 characters (one ZWJ emoji, or a few simple ones). */
export const cleanEmoji = v => Array.from(String(v ?? '').trim()).slice(0, 8).join('');
/** A picture for a button: a data:image URL or an http(s) link, nothing else (no javascript:, no CSS breakouts). */
export function cleanImage(v) {
    const s = String(v ?? '').trim();
    if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml|avif);base64,[a-z0-9+/=\s]+$/i.test(s)) return s;
    if (/^https?:\/\/[^\s"'<>()\\]+$/i.test(s)) return s;
    return '';
}

/** A complete, safe floating-button look from whatever is stored (missing / broken fields fall back). */
export function normLaunchLook(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = LAUNCH_DEFAULT;
    return {
        shape: lookOneOf(r.shape, LAUNCH_SHAPES, d.shape),
        icon: lookFa(r.icon, d.icon),
        emoji: cleanEmoji(r.emoji),
        image: cleanImage(r.image),
        fit: lookOneOf(r.fit, ['cover', 'contain'], d.fit),
        size: lookNum(r.size, 28, 140, d.size),
        iconSize: lookNum(r.iconSize, 20, 100, d.iconSize),
        bg: lookOneOf(r.bg, LAUNCH_BGS, d.bg),
        bgColor: lookHex(r.bgColor, d.bgColor),
        bgColor2: lookHex(r.bgColor2, d.bgColor2),
        fg: lookOneOf(r.fg, LAUNCH_FGS, d.fg),
        fgColor: lookHex(r.fgColor, d.fgColor),
        border: r.border === undefined ? d.border : !!r.border,
        shadow: r.shadow === undefined ? d.shadow : !!r.shadow,
        anim: lookOneOf(r.anim, LAUNCH_ANIMS, d.anim),
        opacity: lookNum(r.opacity, 20, 100, d.opacity),
        label: String(r.label ?? d.label).slice(0, 16),
        badge: r.badge === undefined ? d.badge : !!r.badge,
    };
}

export function normTopLook(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = TOP_DEFAULT;
    const size = Number(r.size) || 0;
    return {
        icon: lookFa(r.icon, d.icon),
        emoji: cleanEmoji(r.emoji),
        image: cleanImage(r.image),
        size: size ? lookNum(size, 12, 64, 0) : 0,
        color: lookOneOf(r.color, ['theme', 'custom'], d.color),
        colorHex: lookHex(r.colorHex, d.colorHex),
        opacity: lookNum(r.opacity, 20, 100, d.opacity),
        badge: r.badge === undefined ? d.badge : !!r.badge,
    };
}

export function normMenuLook(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const d = MENU_DEFAULT;
    return {
        icon: lookFa(r.icon, d.icon),
        emoji: cleanEmoji(r.emoji),
        label: String(r.label ?? '').trim().slice(0, 30) || d.label,
        color: lookOneOf(r.color, ['theme', 'custom'], d.color),
        colorHex: lookHex(r.colorHex, d.colorHex),
        wiIcon: lookFa(r.wiIcon, d.wiIcon),
        wiEmoji: cleanEmoji(r.wiEmoji),
    };
}

/**
 * What a press on SillyTavern's World Info button (top bar) does under the "World Info button" setting.
 * mode: 'off' | 'hold' (hold opens Lore Master) | 'tap' (tap opens Lore Master); gesture: 'tap' | 'hold';
 * open: ST's World Info panel is open already, so a tap still closes it. Returns 'st' or 'lm'.
 */
export function wiButtonAction(mode, gesture, open = false) {
    if (mode !== 'hold' && mode !== 'tap') return 'st';
    if (open && gesture === 'tap') return 'st';
    return (mode === 'tap') === (gesture === 'tap') ? 'lm' : 'st';
}

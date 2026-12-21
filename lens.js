/*
 * Lore Master — read-only bridge adapter for globalThis.LoreLens.
 * Works with Lore Lens v1.7.0+ (apiVersion >= 1, statsForBook) and falls back to legacy history(),
 * or returns null cleanly when Lore Lens is not installed.
 */

import * as St from './store.js';

const cache = new Map(); // `${chatId}|${latestTs}|${bookName}` -> stats

/** Clear cached Lore Lens summaries (called on lorelens:updated or chat change). */
export function invalidateLensCache() {
    cache.clear();
}

/**
 * Fallback aggregator for older Lore Lens builds that expose history() but not statsForBook().
 * Mirrors Lore Lens's summarizeBookStats() shape closely enough for UI and diagnostics.
 */
function summarizeFromHistory(history, bookName, chatId) {
    const scans = (history ?? []).filter(r => !chatId || !r?.chatId || r.chatId === chatId);
    const out = { scans: scans.length, entries: {} };
    if (!scans.length) return out;
    const ensure = uid => {
        const k = String(uid);
        if (!out.entries[k]) {
            out.entries[k] = {
                hits: 0, lastHitAgo: null,
                sources: { user: 0, bot: 0, rec: 0, constant: 0, other: 0 },
                keyHits: {}, midwordHits: 0, midwordSample: null,
                cuts: {}, near: {}, repeatAnomalies: 0,
            };
        }
        return out.entries[k];
    };
    const n = scans.length;
    for (let i = 0; i < n; i++) {
        const r = scans[i];
        const ago = n - 1 - i;
        const seenHit = new Set();
        for (const it of r?.items ?? []) {
            if (!it || it.world !== bookName) continue;
            const st = ensure(it.uid);
            const k = String(it.uid);
            if (!seenHit.has(k)) {
                seenHit.add(k);
                st.hits++;
                st.lastHitAgo = ago;
            }
            const why = it.why ?? '';
            if (why === 'constant') st.sources.constant++;
            else if (why === 'recursion') st.sources.rec++;
            else if (why === 'chat' && it.where?.role === 'user') st.sources.user++;
            else if (why === 'chat' && it.where?.role === 'bot') st.sources.bot++;
            else st.sources.other++;
            if (it.key) {
                const keyStr = String(it.key);
                st.keyHits[keyStr] = (st.keyHits[keyStr] ?? 0) + 1;
            }
            if (it.where?.midword) {
                st.midwordHits++;
                if (!st.midwordSample) st.midwordSample = { key: it.key || '', snip: it.where.snip || '' };
            }
            if ((it.repeatCount ?? 1) > 1 || it.removedMidLoop) st.repeatAnomalies++;
        }
        for (const c of r?.cuts ?? []) {
            if (!c || c.world !== bookName) continue;
            const st = ensure(c.uid);
            const reason = c.reason || 'other';
            st.cuts[reason] = (st.cuts[reason] ?? 0) + 1;
        }
        for (const nm of r?.nearMiss ?? []) {
            if (!nm || nm.world !== bookName) continue;
            const st = ensure(nm.uid);
            const reason = nm.reason || 'other';
            st.near[reason] = (st.near[reason] ?? 0) + 1;
        }
    }
    return out;
}

/**
 * Per-book trigger statistics for the currently open chat from Lore Lens, or null if unavailable.
 * @param {string} bookName
 */
export function lensBookStats(bookName) {
    if (!bookName) return null;
    try {
        const LL = globalThis.LoreLens;
        if (!LL) return null;
        const chatId = St.ctx().chatId ?? '';
        const hist = typeof LL.history === 'function' ? LL.history() : null;
        const latestTs = Array.isArray(hist) && hist.length ? (hist[hist.length - 1]?.ts ?? hist.length) : 0;
        const cacheKey = `${chatId}|${latestTs}|${bookName}`;
        if (cache.has(cacheKey)) return cache.get(cacheKey);

        let res = null;
        if (LL.apiVersion >= 1 && typeof LL.statsForBook === 'function') {
            res = LL.statsForBook(bookName);
        } else if (Array.isArray(hist)) {
            res = summarizeFromHistory(hist, bookName, chatId);
        }
        if (cache.size > 60) cache.clear();
        cache.set(cacheKey, res);
        return res;
    } catch {
        return null;
    }
}

/**
 * Look up per-entry stats using `_origUid ?? uid` so re-indexed working entries in doctor.js
 * map to the true book UID in Lore Lens.
 */
export function lensEntryStat(bookName, entry) {
    if (!bookName || !entry) return null;
    const stats = lensBookStats(bookName);
    return stats?.entries?.[String(entry._origUid ?? entry.uid)] ?? null;
}

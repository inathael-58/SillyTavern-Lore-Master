/*
 * Lore Master — update a book from a newer file of it (a new export from JanitorAI, Chub, the author …).
 *
 *   1. pick     the file, from the book's ⋯ menu
 *   2. review   entries are paired by title (then text, then keys) and sorted into
 *               new · changed · no longer in the file · unchanged; the person ticks what to take
 *   3. apply    back up the whole book, then update in place: changed entries keep their uid, title and
 *               (by default) their settings and own keys; new ones go at the end; deletions only if ticked
 */

import {
    readLorebook, matchEntries, planUpdate, applyUpdate, previewUpdateTriggers, textDiff, estTokens, entriesOf, FORMAT_LABEL, THAI,
} from './lib.js';
import { parseFile } from './doctor.js';
import { backupPut, backupList } from './backup.js';
import { settings } from './prefs.js';
import * as St from './store.js';
import { esc, icon, act, shell, back, confirmBox, toast, switchHtml, fmt } from './ui.js';

/** One run, for one book. */
const U = {
    book: '',
    file: '',               // file name, for the header
    format: '',
    entries: null,          // the file's entries (SillyTavern shape)
    data: null,             // the book's data the rows were made from
    match: null,
    rows: [],
    keepKeys: true,
    keepSecondaryKeys: true,
    keepThaiOrder: true,
    keepSettings: true,
    open: new Set(['changed', 'new']),
    expand: new Set(),      // row ids showing their text / differences
    phase: 'review',        // review | saving | done
    done: null,             // { counts, backup, thaiChanged }
};

/**
 * Start an update of `book` from `file` (called from the book menu, after the picker).
 * @returns {Promise<boolean>} whether there is something to review
 */
export async function startUpdate(book, file) {
    let raw;
    try { raw = await parseFile(file); } catch (e) { toast.error(`${file.name}: ${e?.message ?? e}`, 'อ่านไฟล์ไม่ได้'); return false; }
    let read;
    try { read = readLorebook(raw, { name: file.name, defaultPosition: Number(settings().position), template: St.template() }); } catch (e) {
        toast.error(`${file.name}: ${e?.message ?? e}`, 'อ่านไฟล์ไม่ได้');
        return false;
    }
    if (!read.entries.length) { toast.warning('ไฟล์นี้ไม่มีเอนทรี'); return false; }
    Object.assign(U, {
        book, file: file.name.replace(/\.(json|png)$/i, ''), format: read.format, entries: read.entries,
        data: null, match: null, rows: [], open: new Set(['changed', 'new']), expand: new Set(), phase: 'review', done: null,
    });
    return true;
}

const opts = () => ({ keepKeys: U.keepKeys, keepSecondaryKeys: U.keepSecondaryKeys, keepThaiOrder: U.keepThaiOrder, keepSettings: U.keepSettings });
/** Pair the entries again (the book was reloaded or edited) or just re-plan (an option changed). */
function plan({ rematch = false } = {}) {
    if (rematch || !U.match) { U.data = St.cur.data; U.match = matchEntries(entriesOf(St.cur.data), U.entries); }
    const before = new Map(U.rows.map(r => [r.id, r]));
    U.rows = planUpdate(U.match, opts());
    // what the person already ticked or unticked survives an option change (unless the row changed kind)
    for (const r of U.rows) { const was = before.get(r.id); if (was && was.kind === r.kind) r.take = was.take; }
}

// ================================================================ view

const GROUPS = [
    ['changed', 'fa-pen-to-square', 'มีการเปลี่ยน', 'ติ๊ก = ใช้ฉบับในไฟล์'],
    ['new', 'fa-plus', 'เพิ่มใหม่', 'ติ๊ก = เพิ่มเข้าเล่ม'],
    ['gone', 'fa-circle-question', 'ไม่มีในไฟล์ใหม่', 'ติ๊ก = ลบออกจากเล่ม · ไม่ติ๊ก = เก็บไว้'],
    ['same', 'fa-equals', 'เหมือนเดิม', ''],
];
const nameOf = e => String(e?.comment ?? '').trim() || (e?.key ?? [])[0] || '(ไม่มีชื่อ)';
const BY = { origTitle: 'จับคู่จากชื่อเดิมก่อนจัดหมวด', bare: 'จับคู่จากชื่อ (ไม่นับชื่อเล่มในวงเล็บ)', content: 'จับคู่จากเนื้อหาที่เหมือนกัน (ชื่อต่างกัน)', keys: 'จับคู่จากคีย์ (ชื่อต่างกัน)' };

function recentSampleText() {
    const chat = St.ctx().chat;
    if (!Array.isArray(chat) || !chat.length) return '';
    return chat.slice(-6).map(m => String(m?.mes ?? '')).filter(Boolean).join('\n');
}

export function viewUpdate(v) {
    const loading = { title: 'อัปเดตจากไฟล์', sub: 'กำลังโหลด…', body: '<div class="lm_empty"><span class="lm_spin"></span></div>' };
    if (!St.cur || St.cur.name !== v.name) return loading;
    if (U.book !== v.name || !U.entries) {
        return { title: 'อัปเดตจากไฟล์', sub: esc(v.name), body: '<div class="lm_empty">เลือกไฟล์จากเมนู ⋯ ของเล่ม → อัปเดตจากไฟล์ใหม่</div>' };
    }
    if (U.phase === 'done') return { title: 'อัปเดตจากไฟล์', sub: `<span>${esc(v.name)}</span>`, body: doneView() };
    if (U.data !== St.cur.data || !U.match) plan({ rematch: true });
    return {
        title: 'อัปเดตจากไฟล์',
        sub: `<span>${esc(v.name)} ← ${esc(U.file)}</span>`,
        body: reviewView(),
    };
}

function reviewView() {
    const by = k => U.rows.filter(r => r.kind === k);
    const n = Object.fromEntries(GROUPS.map(([k]) => [k, by(k).length]));
    const take = U.rows.filter(r => r.take && r.kind !== 'same');
    const nothing = !n.changed && !n.new && !n.gone;
    const sample = !nothing && U.data ? recentSampleText() : '';
    let previewHtml = '';
    if (sample) {
        try {
            const ctx = St.ctx();
            const pv = previewUpdateTriggers(U.data, U.rows, sample, {
                recursive: St.WIref?.world_info_recursive !== false,
                names: { char: ctx.name2 ?? '', user: ctx.name1 ?? '' },
            });
            const sign = pv.tokenDelta > 0 ? '+' : '';
            previewHtml = `<div class="lm_hint">${icon('fa-bolt')} จำลองกับแชทล่าสุด: ติด ${pv.beforeCount} → <b>${pv.afterCount}</b> เอนทรี · โทเคน ≈${fmt(pv.beforeTokens)} → <b>≈${fmt(pv.afterTokens)}</b> (${sign}${fmt(pv.tokenDelta)})${pv.addedHits.length ? ` · เพิ่ม: ${pv.addedHits.slice(0, 3).map(esc).join(', ')}` : ''}${pv.droppedHits.length ? ` · หาย: ${pv.droppedHits.slice(0, 3).map(esc).join(', ')}` : ''}</div>`;
        } catch { /* ignore preview errors */ }
    }
    return `
      <div class="lm_card">
        <div class="lm_stats">
          <div><b>${n.changed}</b><span>เปลี่ยน</span></div>
          <div><b>${n.new}</b><span>ใหม่</span></div>
          <div><b>${n.gone}</b><span>ไม่มีในไฟล์</span></div>
          <div><b>${n.same}</b><span>เหมือนเดิม</span></div>
        </div>
        <div class="lm_hint">ไฟล์ ${esc(FORMAT_LABEL[U.format] ?? U.format)} · ${fmt(U.entries.length)} เอนทรี · จับคู่กับเล่มเดิมจากชื่อเอนทรี ชื่อเอนทรีในเล่มไม่เปลี่ยน</div>
        ${previewHtml}
        ${nothing ? `<div class="lm_ok">${icon('fa-circle-check')} ${n.same ? 'ไฟล์นี้ไม่มีอะไรต่างจากเล่มเดิม' : 'ไม่มีอะไรให้อัปเดต'}</div>` : ''}
      </div>
      <div class="lm_card lm_settings">
        <div class="lm_setrow"><div class="lm_grow"><b>เก็บคีย์ที่มีแต่ในเล่มเดิม</b><small>เช่น คีย์ไทยที่เพิ่มเอง · ปิด = ใช้คีย์ตามไฟล์อย่างเดียว</small></div>${switchHtml('data-act="u-opt" data-k="keepKeys"', U.keepKeys)}</div>
        ${U.keepKeys ? `<div class="lm_setrow"><div class="lm_grow"><b>คงลำดับคีย์ไทยเดิม</b><small>เอาคีย์เดิมขึ้นก่อน เพื่อไม่ให้คีย์ไทยตัวแรกที่ใช้อ้างอิงในอภิธานชื่อเปลี่ยน</small></div>${switchHtml('data-act="u-opt" data-k="keepThaiOrder"', U.keepThaiOrder)}</div>` : ''}
        <div class="lm_setrow"><div class="lm_grow"><b>เก็บคีย์รองของเล่มเดิม</b><small>รวมคีย์รองจากไฟล์เข้ากับของเดิมแทนการเขียนทับ · ปิด = ใช้คีย์รองตามไฟล์</small></div>${switchHtml('data-act="u-opt" data-k="keepSecondaryKeys"', U.keepSecondaryKeys)}</div>
        <div class="lm_setrow"><div class="lm_grow"><b>เก็บการตั้งค่าของเล่มเดิม</b><small>ตำแหน่ง order เปิด/ปิด ติดตลอด ลูกโซ่ ฯลฯ ที่ปรับหรือซ่อมไว้ · ปิด = ใช้ค่าตามไฟล์</small></div>${switchHtml('data-act="u-opt" data-k="keepSettings"', U.keepSettings)}</div>
      </div>
      ${GROUPS.map(([k, ic, label, hint]) => group(k, ic, label, hint, by(k))).join('')}
      <div class="lm_bottom_pad"></div>
      <div class="lm_selbar">
        <button class="lm_btn" data-act="u-cancel">${icon('fa-xmark')} ยกเลิก</button>
        <span class="lm_grow"></span>
        <button class="lm_btn lm_primary" data-act="u-apply" ${take.length && U.phase === 'review' ? '' : 'disabled'}>${icon('fa-check')} ${U.phase === 'saving' ? 'กำลังบันทึก…' : `บันทึก ${take.length} รายการ`}</button>
      </div>`;
}

function group(kind, ic, label, hint, rows) {
    if (!rows.length) return '';
    const open = U.open.has(kind);
    const on = rows.filter(r => r.take).length;
    const pickable = kind !== 'same';
    return `
    <details class="lm_group" data-ugroup="${kind}" ${open ? 'open' : ''}>
      <summary><span class="lm_gname">${icon(ic)} ${label}</span><span class="lm_gcount">${rows.length}</span>
        <span class="lm_gnote">${pickable ? `เลือก ${on}` : ''}</span></summary>
      ${open ? `
        ${pickable ? `<div class="lm_row lm_mini lm_upick"><span class="lm_dim lm_grow">${hint}</span><button class="lm_link" data-act="u-all" data-kind="${kind}" data-v="1">เลือกทั้งหมด</button><button class="lm_link" data-act="u-all" data-kind="${kind}" data-v="0">ไม่เลือกเลย</button></div>` : ''}
        <div class="lm_entries lm_rows">${rows.map(r => row(r)).join('')}</div>` : ''}
    </details>`;
}

function row(r) {
    const e = r.old ?? r.next;
    const pickable = r.kind !== 'same';
    const open = U.expand.has(r.id);
    let note = '';
    if (r.kind === 'changed') {
        const c = r.changes;
        const bits = [];
        if (c.content) bits.push(`เนื้อหา ≈${fmt(estTokens(r.old.content))} → ≈${fmt(estTokens(r.updated.content))} โทเคน`);
        if (c.keysAdded.length) bits.push(`คีย์ใหม่ ${c.keysAdded.length}`);
        if (c.keysRemoved.length) bits.push(`ตัดคีย์ ${c.keysRemoved.length}`);
        if (c.secondary) {
            const sb = [];
            if (c.secondaryAdded?.length) sb.push(`+${c.secondaryAdded.length}`);
            if (c.secondaryRemoved?.length) sb.push(`-${c.secondaryRemoved.length}`);
            bits.push(`คีย์รอง${sb.length ? ` ${sb.join(' / ')}` : ''}`);
        }
        if (c.settings.length) bits.push(`ตั้งค่า: ${c.settings.join(', ')}`);
        if (c.logicMismatch) bits.push('เงื่อนไขคีย์รองไม่ตรงกับไฟล์ (ตรวจก่อนติ๊ก)');
        if (c.recursionReset) bits.push('จะปิด Prevent further recursion');
        note = bits.join(' · ');
    } else if (r.kind === 'new') note = `≈${fmt(estTokens(r.next.content))} โทเคน · คีย์: ${(r.next.key ?? []).slice(0, 4).join(', ') || 'ไม่มี'}${(r.next.key ?? []).length > 4 ? ' …' : ''}`;
    else if (r.kind === 'gone') note = `≈${fmt(estTokens(r.old.content))} โทเคน${r.old.disable ? ' · ปิดอยู่' : ''}`;
    if (r.by && r.by !== 'title' && r.kind !== 'new') note += `${note ? ' · ' : ''}${BY[r.by]}`;
    if (r.ambiguous) note += `${note ? ' · ' : ''}ชื่อซ้ำ (ไม่ติ๊กให้อัตโนมัติ)`;
    else if (r.by === 'keys') note += `${note ? ' · ' : ''}ไม่ติ๊กให้อัตโนมัติ`;
    const fileName = r.next && r.old && nameOf(r.next) !== nameOf(r.old) ? `<span class="lm_oold lm_osame">ในไฟล์: ${esc(nameOf(r.next))}</span>` : '';
    return `
    <div class="lm_urow ${pickable && !r.take ? 'lm_oskip' : ''}">
      <div class="lm_orow">
        ${pickable ? `<input type="checkbox" class="lm_ocheck" data-act="u-take" data-id="${r.id}" ${r.take ? 'checked' : ''} aria-label="${r.kind === 'gone' ? 'ลบเอนทรีนี้' : 'ใช้รายการนี้'}">` : ''}
        <button class="lm_otitle" data-act="u-exp" data-id="${r.id}" aria-expanded="${open}">
          <span class="lm_onew">${esc(nameOf(e))}</span>
          ${fileName}
          ${note ? `<span class="lm_oold lm_osame">${esc(note)}</span>` : ''}
        </button>
        <span class="lm_uchev" aria-hidden="true">${icon(open ? 'fa-chevron-up' : 'fa-chevron-down')}</span>
      </div>
      ${open ? detail(r) : ''}
    </div>`;
}

function keyChips(list, cls = '') {
    return list.length ? list.map(k => `<span class="lm_kchip ${cls}">${esc(k)}</span>`).join('') : '<span class="lm_dim">ไม่มี</span>';
}

function detail(r) {
    if (r.kind === 'new' || r.kind === 'gone' || r.kind === 'same') {
        const e = r.kind === 'new' ? r.next : r.old;
        return `
        <div class="lm_udetail">
          <div class="lm_keys">${keyChips(e.key ?? [])}</div>
          <div class="lm_utext">${esc(e.content ?? '') || '<span class="lm_dim">(ไม่มีเนื้อหา)</span>'}</div>
        </div>`;
    }
    const c = r.changes;
    const kept = U.keepKeys ? (r.old.key ?? []).filter(k => !(r.next.key ?? []).some(n => String(n).trim().toLowerCase() === String(k).trim().toLowerCase())) : [];
    return `
    <div class="lm_udetail">
      ${c.logicMismatch ? `<div class="lm_warn">${icon('fa-triangle-exclamation')} เงื่อนไขคีย์รอง (selectiveLogic) ของเล่มเดิมต่างจากไฟล์ใหม่ แต่กำลังดึงคีย์รองจากไฟล์เข้ามา อาจทำให้เงื่อนไขกลับด้าน (เช่น NOT_ANY กับคีย์ที่ตั้งใจใช้ AND_ANY)</div>` : ''}
      ${c.recursionReset ? `<div class="lm_warn">${icon('fa-triangle-exclamation')} ไฟล์ใหม่ปิด “Prevent further recursion” ไว้ ซึ่งอาจทำให้ลูกโซ่ recursion กลับมาติดซ้ำ</div>` : ''}
      ${r.ambiguous ? `<div class="lm_warn">${icon('fa-triangle-exclamation')} มีหลายเอนทรีชื่อซ้ำกัน ตรวจสอบให้แน่ใจว่าจับคู่ถูกตัวก่อนติ๊ก</div>` : ''}
      ${c.keysAdded.length || c.keysRemoved.length || kept.length ? `
        <div class="lm_ukeys">
          ${c.keysAdded.length ? `<div><small>คีย์ใหม่จากไฟล์</small><div class="lm_keys">${keyChips(c.keysAdded, 'lm_kadd')}</div></div>` : ''}
          ${c.keysRemoved.length ? `<div><small>คีย์ที่จะหายไป</small><div class="lm_keys">${keyChips(c.keysRemoved, 'lm_kdel')}</div></div>` : ''}
          ${kept.length ? `<div><small>คีย์ของเล่มเดิมที่เก็บไว้</small><div class="lm_keys">${keyChips(kept)}</div></div>` : ''}
        </div>` : ''}
      ${c.secondary ? `<div><small>คีย์รอง</small><div class="lm_keys">${keyChips(r.old.keysecondary ?? [], 'lm_kdel')} → ${keyChips(r.updated.keysecondary ?? [], 'lm_kadd')}</div></div>` : ''}
      ${c.content ? `<small>เนื้อหา: <span class="lm_udel">ตัดออก</span> · <span class="lm_uadd">เพิ่มเข้ามา</span></small>
        <div class="lm_utext">${textDiff(r.old.content, r.updated.content).map(p =>
            p.op === 'same' ? esc(p.text) : `<span class="${p.op === 'add' ? 'lm_uadd' : 'lm_udel'}">${esc(p.text)}</span>`).join('')}</div>` : ''}
      ${c.settings.length ? `<div class="lm_hint">${icon('fa-sliders')} การตั้งค่าที่เปลี่ยนตามไฟล์: ${esc(c.settings.join(', '))}</div>` : ''}
    </div>`;
}

function doneView() {
    const { counts, backup, thaiChanged } = U.done;
    const parts = [counts.updated && `อัปเดต ${counts.updated}`, counts.added && `เพิ่ม ${counts.added}`, counts.removed && `ลบ ${counts.removed}`].filter(Boolean);
    return `
      <div class="lm_card lm_done lm_center">
        <div class="lm_bigicon">${icon('fa-circle-check')}</div>
        <h3>อัปเดต “${esc(U.book)}” แล้ว</h3>
        <p>${parts.join(' · ')} เอนทรี</p>
        <p class="lm_dim">เล่มยังผูกกับ Global การ์ด และแชทเหมือนเดิม${backup ? ' · สำรองเล่มก่อนอัปเดตไว้ในเบราว์เซอร์นี้แล้ว' : ''}</p>
        ${thaiChanged ? `<div class="lm_warn">${icon('fa-spell-check')} มีการเปลี่ยนแปลงคีย์ภาษาไทย ควรอัปเดตอภิธานชื่อให้ตรงกัน</div>` : ''}
        <div class="lm_row lm_wrap lm_centerrow">
          <button class="lm_btn lm_primary" data-act="u-close">${icon('fa-book-open')} กลับไปที่เล่ม</button>
          ${thaiChanged ? `<button class="lm_btn" data-act="u-glossary">${icon('fa-spell-check')} อัปเดตอภิธานชื่อ</button>` : ''}
          ${backup ? `<button class="lm_btn" data-act="u-restore">${icon('fa-clock-rotate-left')} กู้เล่มเดิมคืน</button>` : ''}
        </div>
      </div>`;
}

// ================================================================ apply

async function apply() {
    const book = St.cur;
    if (!book || book.name !== U.book || U.phase !== 'review') return;
    const take = U.rows.filter(r => r.take && r.kind !== 'same');
    if (!take.length) return;
    const n = k => take.filter(r => r.kind === k).length;
    const del = n('gone');
    const ok = await confirmBox({
        title: `อัปเดต “${U.book}”?`, ok: 'บันทึก', danger: del > 0,
        text: [n('changed') && `ใช้ฉบับในไฟล์ ${n('changed')} เอนทรี`, n('new') && `เพิ่มใหม่ ${n('new')} เอนทรี`, del && `<b>ลบ ${del} เอนทรี</b>ที่ไม่มีในไฟล์`].filter(Boolean).join('<br>')
            + '<br><br>สำรองเล่มเดิมทั้งเล่มไว้ในเบราว์เซอร์ก่อน กู้คืนได้จากเมนู ⋯ ของเล่ม → กู้คืนจากสำรอง',
    });
    if (!ok || St.cur !== book) return;
    U.phase = 'saving'; shell.render();
    try {
        await St.flush();
        // edited since the rows were made (here or in ST's own panel): pair again rather than write over it
        if (U.data !== book.data) { plan({ rematch: true }); U.phase = 'review'; shell.render(); toast.warning('เล่มนี้ถูกแก้ระหว่างนั้น จับคู่ใหม่แล้ว ดูอีกครั้งก่อนบันทึก'); return; }
        let backup = true;
        try { await backupPut(book.name, book.data); } catch (e) {
            backup = false;
            if (!await confirmBox({ title: 'สำรองไม่สำเร็จ', text: `${esc(e?.message ?? e)}<br>บันทึกต่อโดยไม่มีสำรองไหม`, ok: 'บันทึกต่อ', danger: true })) { U.phase = 'review'; shell.render(); return; }
        }
        const hasThaiKey = e => (e?.key ?? []).some(k => THAI.test(k));
        const thaiChanged = take.some(r =>
            (r.kind === 'changed' && r.changes?.thaiKeyChanged)
            || (r.kind === 'new' && hasThaiKey(r.next))
            || (r.kind === 'gone' && hasThaiKey(r.old)));
        const { world, counts } = applyUpdate(book.data, U.rows, St.template());
        book.data = world;
        await St.touch(true);
        if (book.error) throw new Error(book.error);
        U.done = { counts, backup, thaiChanged };
        U.phase = 'done';
        toast.success(`อัปเดต “${book.name}” แล้ว`, 'Lore Master');
    } catch (e) {
        console.error('[LoreMaster] update', e);
        toast.error(String(e?.message ?? e), 'บันทึกไม่สำเร็จ');
        U.phase = 'review';
    }
    shell.render();
}

async function restore() {
    const list = await backupList(U.book).catch(() => []);
    if (!list.length) { toast.warning('ไม่มีสำรองของเล่มนี้'); return; }
    if (!await confirmBox({ title: 'กู้เล่มเดิมคืน?', text: 'เล่มจะกลับเป็นฉบับก่อนอัปเดต', ok: 'กู้คืน', danger: true })) return;
    if (St.cur?.name === U.book) await St.flush();
    await St.WIref.saveWorldInfo(U.book, structuredClone(list[0].data), true);
    St.statCache.delete(U.book);
    await St.reloadIfOpen(U.book);
    try { St.WIref.reloadEditor?.(U.book); } catch { /* not shown */ }
    toast.success(`กู้ “${U.book}” คืนแล้ว`);
    reset();
    back();
}

function reset() { Object.assign(U, { book: '', entries: null, data: null, match: null, rows: [], expand: new Set(), phase: 'review', done: null }); }

// ================================================================ actions

act('click', {
    'u-apply': () => apply(),
    'u-cancel': () => { reset(); back(); },
    'u-close': () => { reset(); back(); },
    'u-restore': () => restore(),
    'u-glossary': async () => {
        try {
            const n = await St.updateGlossary(U.book);
            toast.success(n ? `อัปเดตอภิธานชื่อแล้ว (${n} ชื่อ)` : 'ไม่มีคีย์ไทยเหลือให้สร้างอภิธานชื่อ');
            if (U.done) { U.done.thaiChanged = false; shell.render(); }
        } catch (e) { toast.error(String(e?.message ?? e), 'อัปเดตอภิธานชื่อไม่สำเร็จ'); }
    },
    'u-exp': el => { const id = el.dataset.id; if (!U.expand.delete(id)) U.expand.add(id); shell.render(); },
    'u-all': el => { for (const r of U.rows) if (r.kind === el.dataset.kind) r.take = el.dataset.v === '1'; shell.render(); },
});

act('change', {
    'u-opt': el => { U[el.dataset.k] = el.checked; plan(); shell.render(); },
    'u-take': el => { const r = U.rows.find(x => x.id === el.dataset.id); if (r) { r.take = el.checked; shell.render(); } },
});

/** Remember which groups are unfolded; fill one the first time it opens. */
export function onUpdateToggle(ev) {
    const d = ev.target;
    const k = d?.dataset?.ugroup;
    if (!k) return;
    if (d.open) { if (!U.open.has(k)) { U.open.add(k); shell.render(); } } else U.open.delete(k);
}

export const updateBusy = () => U.phase === 'saving';

/*
 * Lore Master — small UI toolkit shared by the views: action registry, dialogs, sheets.
 */

import { escapeHtml } from './lib.js';

export const esc = escapeHtml;
export const toast = globalThis.toastr ?? { success: console.log, info: console.log, warning: console.warn, error: console.error };

/** data-act handlers, by event kind. Views register theirs at load. */
export const on = { click: {}, change: {}, input: {}, keydown: {} };
export function act(kind, map) { Object.assign(on[kind], map); }

/** Re-render hook set by index.js. */
export const shell = { render: () => {}, root: null };

export const icon = (name, extra = '') => `<i class="fa-solid ${name} ${extra}" aria-hidden="true"></i>`;

/** Slider fill: 0..1 of the way along, read by the CSS gradient track. */
export function rangeT(v, min, max) {
    const t = (Number(v) - Number(min)) / ((Number(max) - Number(min)) || 1);
    return Math.max(0, Math.min(1, t)).toFixed(4);
}
/** Repaint a slider's fill after its value changed. */
export function paintRange(el) {
    if (el?.type === 'range') el.style.setProperty('--t', rangeT(el.value, el.min || 0, el.max || 100));
}
/** Inline for the same reason as BARE below: a heavy theme field rule must not paint a box around the slider. */
const BARE_RANGE = ['-webkit-appearance:none', 'appearance:none', 'display:block', 'width:100%', 'height:24px', 'min-height:0',
    'margin:0', 'padding:0', 'border:0', 'border-radius:0', 'outline:none', 'box-shadow:none', 'background:transparent', 'filter:none']
    .map(d => `${d}!important`).join(';');
export function rangeHtml(attrs, v, min, max) {
    return `<input type="range" class="lm_range" min="${min}" max="${max}" value="${v}" style="--t:${rangeT(v, min, max)};${BARE_RANGE}" ${attrs}>`;
}

/**
 * A bare number field that sits inside a styled pill (.lm_valbox). Its look is written inline with !important:
 * themes style every input with !important behind selectors like input:not(#send_textarea), and each :not(#id)
 * outweighs our #lm_root rules. Inline !important beats any stylesheet.
 */
const BARE = ['-webkit-appearance:none', 'appearance:none', 'display:block', 'flex:none', 'box-sizing:content-box',
    'margin:0', 'padding:0', 'border:0', 'border-radius:0', 'outline:none', 'box-shadow:none', 'background:transparent',
    'filter:none', 'text-shadow:none', 'min-width:0', 'max-width:none', 'min-height:0', 'height:30px', 'line-height:30px',
    'color:inherit', 'font:inherit', 'font-size:16px', 'text-align:right'].map(d => `${d}!important`).join(';');
export function valboxInput(attrs, v, min, max) {
    return `<input type="number" min="${min}" max="${max}" value="${v}" inputmode="numeric" ${attrs} style="${BARE};width:calc(${String(max).length}ch + 2px)!important">`;
}

export function switchHtml(attrs, checked, label = '') {
    return `<label class="lm_switch" ${label ? `title="${esc(label)}"` : ''}><input type="checkbox" ${attrs} ${checked ? 'checked' : ''}><span class="lm_knob"></span>${label ? `<span class="lm_sr">${esc(label)}</span>` : ''}</label>`;
}

// ---------------------------------------------------------------- dialogs (own, so they sit above the overlay and match it)

function layer() {
    const host = shell.root ?? document.body;
    const el = document.createElement('div');
    el.className = 'lm_layer';
    host.appendChild(el);
    return el;
}

/**
 * Bottom sheet with a list of choices. Resolves with the chosen value or null.
 * @param {{title?:string, sub?:string, items:{value:any,label:string,icon?:string,danger?:boolean,disabled?:boolean,hint?:string,on?:boolean}[]}} o
 */
export function sheet({ title = '', sub = '', items }) {
    return new Promise(resolve => {
        const el = layer();
        el.innerHTML = `
        <div class="lm_scrim" data-x></div>
        <div class="lm_sheet" role="menu">
          <div class="lm_grab"></div>
          ${title ? `<div class="lm_sheet_title">${esc(title)}</div>` : ''}
          ${sub ? `<div class="lm_sheet_sub">${esc(sub)}</div>` : ''}
          <div class="lm_sheet_items">${items.map((it, i) => it === '-' ? '<div class="lm_sep"></div>' : `
            <button class="lm_sheet_item ${it.danger ? 'lm_danger' : ''} ${it.on ? 'lm_on' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''} role="menuitem">
              ${it.icon ? icon(it.icon) : ''}<span class="lm_grow">${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span>${it.on ? icon('fa-check') : ''}
            </button>`).join('')}</div>
          <button class="lm_sheet_cancel" data-x>ยกเลิก</button>
        </div>`;
        const close = v => { el.classList.add('lm_closing'); setTimeout(() => el.remove(), 160); resolve(v); };
        el.addEventListener('click', e => {
            if (e.target.closest('[data-x]')) return close(null);
            const b = e.target.closest('[data-i]');
            if (!b || b.disabled) return;
            const it = items[Number(b.dataset.i)];
            it.now?.();   // still inside the tap: a file picker opened later is blocked on iPhone
            close(it.value);
        });
        el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } });
        el.querySelector('.lm_sheet_item:not([disabled])')?.focus({ preventScroll: true });
    });
}

/**
 * Open the phone's / browser's file picker. Call it straight from a tap (not after an await).
 * The input lives on <body>, outside the panel, so a re-draw while the picker is open cannot remove it,
 * and `picking` holds it so it is not garbage-collected — either way its "change" never fired
 * (iPhone, Android Chrome) and the import went silent. Resolves with the chosen files ([] = cancelled).
 */
let picking = null;
export function pickFiles({ accept = '', multiple = false } = {}) {
    return new Promise(resolve => {
        picking?.remove();
        const input = Object.assign(document.createElement('input'), { type: 'file', accept, multiple });
        input.className = 'lm_filepick';
        input.setAttribute('aria-hidden', 'true');
        input.tabIndex = -1;
        input.style.cssText = ['position:fixed', 'left:-9999px', 'top:0', 'width:1px', 'height:1px', 'opacity:0', 'pointer-events:none']
            .map(d => `${d}!important`).join(';');
        document.body.appendChild(input);
        picking = input;
        const done = files => {
            if (picking === input) picking = null;
            input.remove();
            resolve(files);
        };
        input.addEventListener('change', () => done([...(input.files ?? [])]), { once: true });
        input.addEventListener('cancel', () => done([]), { once: true });
        input.click();
    });
}

/** Confirm dialog. Resolves true/false. */
export function confirmBox({ title, text = '', ok = 'ตกลง', danger = false }) {
    return new Promise(resolve => {
        const el = layer();
        el.innerHTML = `
        <div class="lm_scrim" data-x></div>
        <div class="lm_dialog" role="alertdialog">
          <div class="lm_dialog_title">${esc(title)}</div>
          ${text ? `<div class="lm_dialog_text">${text}</div>` : ''}
          <div class="lm_dialog_btns"><button class="lm_btn" data-x>ยกเลิก</button><button class="lm_btn ${danger ? 'lm_btn_danger' : 'lm_primary'}" data-ok>${esc(ok)}</button></div>
        </div>`;
        const close = v => { el.remove(); resolve(v); };
        el.addEventListener('click', e => { if (e.target.closest('[data-x]')) close(false); else if (e.target.closest('[data-ok]')) close(true); });
        el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } });
        el.querySelector('[data-ok]').focus();
    });
}

/** Text prompt. Resolves with the text or null. */
export function promptBox({ title, text = '', value = '', ok = 'ตกลง', placeholder = '' }) {
    return new Promise(resolve => {
        const el = layer();
        el.innerHTML = `
        <div class="lm_scrim" data-x></div>
        <form class="lm_dialog" role="dialog">
          <div class="lm_dialog_title">${esc(title)}</div>
          ${text ? `<div class="lm_dialog_text">${text}</div>` : ''}
          <input class="lm_input" value="${esc(value)}" placeholder="${esc(placeholder)}" enterkeyhint="done">
          <div class="lm_dialog_btns"><button type="button" class="lm_btn" data-x>ยกเลิก</button><button type="submit" class="lm_btn lm_primary">${esc(ok)}</button></div>
        </form>`;
        const input = el.querySelector('input');
        const close = v => { el.remove(); resolve(v); };
        el.addEventListener('click', e => { if (e.target.closest('[data-x]')) close(null); });
        el.querySelector('form').addEventListener('submit', e => { e.preventDefault(); close(input.value.trim() || null); });
        el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } });
        setTimeout(() => { input.focus(); input.select(); }, 50);
    });
}

/** Show a long text the user may edit before accepting it. Resolves with the text or null. */
export function previewBox({ title, text = '', value = '', ok = 'ใช้' }) {
    return new Promise(resolve => {
        const el = layer();
        el.innerHTML = `
        <div class="lm_scrim" data-x></div>
        <div class="lm_dialog lm_dialog_wide" role="dialog">
          <div class="lm_dialog_title">${esc(title)}</div>
          ${text ? `<div class="lm_dialog_text">${text}</div>` : ''}
          <textarea class="lm_input lm_preview" rows="12">${esc(value)}</textarea>
          <div class="lm_dialog_btns"><button class="lm_btn" data-x>ยกเลิก</button><button class="lm_btn lm_primary" data-ok>${esc(ok)}</button></div>
        </div>`;
        const ta = el.querySelector('textarea');
        const close = v => { el.remove(); resolve(v); };
        el.addEventListener('click', e => { if (e.target.closest('[data-x]')) close(null); else if (e.target.closest('[data-ok]')) close(ta.value.trim() || null); });
        el.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } });
    });
}

/** Pick one book. */
export async function pickBook(names, { title = 'เลือกเล่ม', exclude = [] } = {}) {
    const list = names.filter(n => !exclude.includes(n));
    if (!list.length) { toast.info('ไม่มีเล่มอื่นให้เลือก'); return null; }
    return sheet({ title, items: list.map(n => ({ value: n, label: n, icon: 'fa-book' })) });
}

export function download(name, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${String(name).replace(/[\\/:*?"<>|]/g, '_')}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export const fmt = n => Number(n || 0).toLocaleString();

// ---------------------------------------------------------------- navigation state

/** Which screen is showing. `stack` is the drill-down of the Books tab: library → book → entry. */
export const UI = {
    open: false,
    tab: 'books',          // books | doctor | settings
    stack: [{ v: 'library' }],
    scroll: new Map(),     // view key -> scrollTop
};
export const top = () => UI.stack[UI.stack.length - 1];
export const viewKey = v => `${UI.tab}:${v?.v ?? ''}:${v?.name ?? ''}:${v?.uid ?? ''}`;
export function push(v) { UI.tab = 'books'; UI.stack.push(v); shell.render(); }
export function back() {
    if (UI.tab === 'books' && UI.stack.length > 1) { UI.stack.pop(); shell.render(); return true; }
    return false;
}
export function goTab(tab) { UI.tab = tab; shell.render(); }
/** Replace the whole Books stack (e.g. "open this book" from elsewhere). */
export function goTo(stack) { UI.tab = 'books'; UI.stack = [{ v: 'library' }, ...stack]; shell.render(); }

// ---------------------------------------------------------------- keep the tapped control under the finger

/*
 * A tap that changes something re-draws the view (or one zone of it). Content above the control can change
 * height — a chip added to the key list, a section that grows or shrinks — so the control moves on screen and
 * the next one in a list of choices is no longer where the finger expects it. Safari has no scroll anchoring
 * to make up for it. So remember which control was tapped and where it was, and after a re-draw scroll the
 * panel by however far it moved. Only for the tap being handled now: an answer that arrives later finds it gone.
 */
let anchor = null;
const ANCHOR_ATTRS = ['act', 'uid', 'k', 'i', 'v', 'id', 'issue', 'field', 'book', 'step', 'tab'];

/** Note the control being tapped (call before its handler runs). */
export function markAnchor(el) {
    const body = shell.root?.querySelector('.lm_body');
    if (!el || !body?.contains(el) || !el.dataset?.act) { anchor = null; return; }
    const sel = ANCHOR_ATTRS.filter(a => el.dataset[a] !== undefined)
        .map(a => `[data-${a}="${CSS.escape(el.dataset[a])}"]`).join('');
    const index = [...body.querySelectorAll(sel)].indexOf(el);
    anchor = { sel, index, top: el.getBoundingClientRect().top };
    const mine = anchor;
    setTimeout(() => { if (anchor === mine) anchor = null; }, 0);
}

/** After a re-draw: scroll so the tapped control is back where it was on screen. */
export function settleAnchor() {
    if (!anchor) return;
    const body = shell.root?.querySelector('.lm_body');
    const el = body?.querySelectorAll(anchor.sel)[Math.max(0, anchor.index)];
    if (!el) return;
    const moved = el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(moved) >= 1) body.scrollTop += moved;
}

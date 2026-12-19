// ==UserScript==
// @name         اعمل بذكاء - توزيع الدرجات
// @namespace    https://moe.gov.om/
// @version      2.0
// @description  يوزّع الدرجات على الطلاب بالاسم في صفحة إدخال الدرجات، مع اختيار يدوي عند التشابه وتقارير مفصلة
// @author       محمد سالم البوسعيدي — أخصائي أنظمة مدرسية
// @copyright    2026 محمد سالم البوسعيدي. جميع الحقوق محفوظة
// @license      All rights reserved
// @match        *://moe.gov.om/SMS/ExamsUI/MarksDataEntry.aspx*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * اعمل بذكاء — توزيع الدرجات بشكل آلي
 * Smart Grades — automatic marks distribution for the Omani Educational Portal
 *
 * Copyright (c) 2026 Mohammed Salim Al-Busaidi (محمد سالم البوسعيدي). All rights reserved.
 * جميع الحقوق محفوظة © 2026 محمد سالم البوسعيدي — أخصائي أنظمة مدرسية.
 *
 * يُسمح باستخدام الأداة مجانًا في العمل التعليمي. ويُمنع نسخ هذا الكود أو أي جزء منه،
 * أو تعديله أو إعادة نشره أو بيعه أو تضمينه في أداة أخرى دون إذن كتابي من المؤلف.
 * Free to use for educational work. Copying, modifying, redistributing, selling or
 * embedding this code or any part of it in another tool requires written permission.
 *
 * https://smart-grades-tool.netlify.app
 */

(function () {
    'use strict';

    const PANEL_ID = 'mk-panel';
    const K_TEXT = 'mk_text';
    const K_PENDING = 'mk_pending';
    const THRESHOLD = 0.70;
    const PAGE_SIZE_TARGET = 50;
    const AR = /[\u0621-\u064A]/;

    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const toAscii = s => String(s)
        .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 1632)
        .replace(/[۰-۹]/g, d => d.charCodeAt(0) - 1776)
        .replace(/٫/g, '.')
        .replace(/٬/g, ',');

    /* ---------- تطبيع الأسماء والتشابه ---------- */
    const SKIP_WORDS = new Set(['بن', 'ابن', 'بنت']);

    function norm(s) {
        const full = String(s)
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
            .replace(/[أإآٱ]/g, 'ا')
            .replace(/ى/g, 'ي')
            .replace(/ة/g, 'ه')
            .replace(/ؤ/g, 'و')
            .replace(/ئ/g, 'ي')
            .replace(/[^\u0621-\u064Aa-zA-Z\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const kept = full.split(' ').filter(w => w && !SKIP_WORDS.has(w)).join(' ');
        return kept || full;
    }

    function lev(a, b) {
        if (a === b) return 0;
        if (!a.length) return b.length;
        if (!b.length) return a.length;
        let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            for (let j = 1; j <= b.length; j++) {
                cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            prev = cur;
        }
        return prev[b.length];
    }

    function similarity(a, b) {
        const ca = a.replace(/ /g, ''), cb = b.replace(/ /g, '');
        const charSim = 1 - lev(ca, cb) / Math.max(ca.length, cb.length, 1);
        const ta = a.split(' ').filter(Boolean), tb = b.split(' ').filter(Boolean);
        const used = new Set();
        let matched = 0;
        for (const x of ta) {
            let best = -1, bs = 0;
            tb.forEach((y, i) => {
                if (used.has(i)) return;
                const s = 1 - lev(x, y) / Math.max(x.length, y.length, 1);
                if (s > bs) { bs = s; best = i; }
            });
            if (bs >= 0.8) { used.add(best); matched++; }
        }
        const tokenSim = matched / Math.max(ta.length, tb.length, 1);
        return Math.max(charSim, tokenSim);
    }

    /* ---------- قراءة الأسطر ---------- */
    function parseLines(text) {
        const entries = [], bad = [];
        text.split(/\r?\n/).forEach(line => {
            const raw = line.trim();
            if (!raw) return;
            const s = toAscii(raw)
                .replace(/،/g, ',').replace(/؛/g, ';')
                .replace(/[\u200e\u200f\u202a-\u202e]/g, '');
            let name = '', scoreStr = null;

            if (s.includes('\t')) {
                const cells = s.split('\t').map(c => c.trim()).filter(Boolean);
                const nums = cells.filter(c => /^\d+(?:[.,]\d+)?$/.test(c));
                const texts = cells.filter(c => /[\u0621-\u064Aa-zA-Z]/.test(c));
                if (nums.length && texts.length) {
                    scoreStr = nums[nums.length - 1];
                    name = texts.join(' ');
                }
            }
            if (scoreStr === null) {
                let m = s.match(/^(.*?)[\s,;|\-–—:]*(\d+(?:[.,]\d+)?)\s*$/);
                if (m && /[\u0621-\u064Aa-zA-Z]/.test(m[1])) {
                    name = m[1]; scoreStr = m[2];
                } else {
                    m = s.match(/^\s*(\d+(?:[.,]\d+)?)[\s,;|\-–—:]+(.*)$/);
                    if (m && /[\u0621-\u064Aa-zA-Z]/.test(m[2])) { scoreStr = m[1]; name = m[2]; }
                }
            }
            if (scoreStr === null) { bad.push(raw); return; }
            const score = parseFloat(scoreStr.replace(',', '.'));
            const n = norm(name);
            if (!n || isNaN(score)) { bad.push(raw); return; }
            entries.push({ raw, name: name.trim(), norm: n, compact: n.replace(/ /g, ''), score });
        });
        return { entries, bad };
    }

    /* ---------- قراءة بطاقات الطلاب من الصفحة ---------- */
    function collectStudents() {
        const panel = document.getElementById(PANEL_ID);
        const heads = [];
        const seen = new Set();
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
        let n;
        while ((n = w.nextNode())) {
            const p = n.parentElement;
            if (!p || /^(SCRIPT|STYLE|TEXTAREA|NOSCRIPT)$/.test(p.tagName)) continue;
            if (panel && panel.contains(p)) continue;
            if (!/\d{8,}/.test(n.nodeValue)) continue;
            let el = p;
            for (let i = 0; i < 2; i++) {
                if (/[\u0621-\u064A]{2,}/.test(el.textContent)) break;
                el = el.parentElement || el;
            }
            if (seen.has(el)) continue;
            const t = el.textContent.replace(/\s+/g, ' ').trim();
            if (t.length > 250) continue;
            const ids = t.match(/\d{8,}/g) || [];
            if (ids.length !== 1) continue;
            const name = t.replace(ids[0], ' ').replace(/اسم\s*الطالب/g, ' ').replace(/[-–—]/g, ' ').replace(/\s+/g, ' ').trim();
            if (!/[\u0621-\u064A]{2,}/.test(name)) continue;
            seen.add(el);
            heads.push({ el, id: ids[0], name });
        }

        const inputs = Array.from(document.querySelectorAll('input')).filter(i => {
            if (panel && panel.contains(i)) return false;
            const ty = (i.getAttribute('type') || 'text').toLowerCase();
            if (!['text', 'number', 'tel'].includes(ty)) return false;
            if (i.disabled || i.readOnly) return false;
            return i.offsetParent !== null;
        });

        inputs.forEach(inp => {
            let last = null;
            for (const h of heads) {
                if (h.el.contains(inp)) continue;
                if (h.el.compareDocumentPosition(inp) & Node.DOCUMENT_POSITION_FOLLOWING) last = h;
                else break;
            }
            if (!last) return;
            if (!last.input) last.input = inp;
            else last.extra = (last.extra || 0) + 1;
        });

        const list = heads.filter(h => h.input).map(h => ({
            id: h.id, name: h.name, norm: norm(h.name), compact: norm(h.name).replace(/ /g, ''),
            input: h.input, extra: h.extra || 0, max: null
        }));
        list.forEach(s => { s.max = getMax(s); });
        const known = list.map(s => s.max).filter(v => v !== null);
        if (known.length) {
            const freq = {};
            known.forEach(v => { freq[v] = (freq[v] || 0) + 1; });
            const common = parseFloat(Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0]);
            list.forEach(s => { if (s.max === null) s.max = common; });
        }
        return list;
    }

    function getMax(s) {
        let el = s.input;
        for (let i = 0; i < 8 && el; i++) {
            el = el.parentElement;
            if (!el) break;
            const t = toAscii(el.textContent);
            if ((t.match(/\d{8,}/g) || []).length > 1) break;
            const m = t.match(/الدرجة\s*العظمى\s*[:：]?\s*(\d+(?:[.,]\d+)?)/) || t.match(/(\d+(?:[.,]\d+)?)\s*الدرجة\s*العظمى/);
            if (m) return parseFloat(m[1].replace(',', '.'));
        }
        return null;
    }

    function parseTotal() {
        const m = toAscii(document.body.innerText || '').match(/عدد\s*الطلب[ةه]\s*[:：]?\s*(\d+)/);
        return m ? parseInt(m[1], 10) : null;
    }

    /* ---------- ضبط عرض الصفوف إلى 50 ---------- */
    const isSizeList = texts => texts.includes(String(PAGE_SIZE_TARGET)) && texts.some(t => /^(10|20|25|30|40)$/.test(t));

    function findPageSizeControl() {
        const sel = Array.from(document.querySelectorAll('select')).find(s =>
            isSizeList(Array.from(s.options).map(o => o.text.trim())));
        if (sel) return { type: 'select', sel };

        if (typeof window.$find === 'function') {
            const combos = Array.from(document.querySelectorAll('.RadComboBox[id]'));
            for (const el of combos) {
                try {
                    const combo = window.$find(el.id);
                    if (!combo || typeof combo.get_items !== 'function') continue;
                    const items = combo.get_items();
                    const texts = [];
                    for (let i = 0; i < items.get_count(); i++) texts.push(String(items.getItem(i).get_text()).trim());
                    if (isSizeList(texts)) {
                        return { type: 'telerik', combo, idx: texts.indexOf(String(PAGE_SIZE_TARGET)), cur: String(combo.get_text()).trim() };
                    }
                } catch (e) { /* تجاهل */ }
            }
        }
        return null;
    }

    async function ensurePageSize() {
        const ctl = findPageSizeControl();
        if (!ctl) return 'unavailable';
        const cur = ctl.type === 'select' ? parseInt(ctl.sel.value, 10) : parseInt(ctl.cur, 10);
        if (cur >= PAGE_SIZE_TARGET) return 'already';

        const probe = (collectStudents()[0] || {}).input || null;
        sessionStorage.setItem(K_PENDING, JSON.stringify({ t: Date.now() }));
        try {
            if (ctl.type === 'select') {
                const opt = Array.from(ctl.sel.options).find(o => o.text.trim() === String(PAGE_SIZE_TARGET));
                ctl.sel.value = opt.value;
                ctl.sel.dispatchEvent(new Event('change', { bubbles: true }));
            } else {
                ctl.combo.get_items().getItem(ctl.idx).select();
            }
        } catch (e) {
            sessionStorage.removeItem(K_PENDING);
            return 'unavailable';
        }
        for (let i = 0; i < 25; i++) {
            await sleep(400);
            if (probe && !document.contains(probe)) {
                sessionStorage.removeItem(K_PENDING);
                for (let j = 0; j < 20 && !collectStudents().length; j++) await sleep(400);
                await sleep(800);
                return 'changed';
            }
        }
        sessionStorage.removeItem(K_PENDING);
        return 'nochange';
    }

    /* ---------- تعبئة الخانة ---------- */
    function setValue(input, val) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        input.focus();
        setter.call(input, val);
        ['input', 'keyup', 'change'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true })));
        try {
            if (window.$find && input.id) {
                const c = window.$find(input.id.replace(/_text$/, ''));
                if (c && typeof c.set_value === 'function') c.set_value(parseFloat(val));
            }
        } catch (e) { /* تجاهل */ }
        input.blur();
        input.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    const fmt = v => (Math.round(v * 100) / 100).toString();
    const readVal = input => {
        const t = toAscii(input.value || '').trim().replace(',', '.');
        if (t === '') return null;
        const n = parseFloat(t);
        return isNaN(n) ? null : n;
    };

    /* ---------- نافذة الاختيار اليدوي ---------- */
    function chooseManual(entry, cands, pos, total) {
        return new Promise(resolve => {
            const ov = document.createElement('div');
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483600;display:flex;align-items:center;justify-content:center;direction:rtl;font-family:Tahoma,Arial,sans-serif;';
            const card = document.createElement('div');
            card.style.cssText = 'background:#fff;color:#222;border:1px solid #e3e8e8;border-radius:16px;padding:16px 18px;width:460px;max-width:92vw;max-height:85vh;overflow:auto;font-size:14px;';
            card.innerHTML = `
                <div style="font-weight:bold;font-size:15px;margin-bottom:4px">اختيار يدوي (${pos} من ${total})</div>
                <div style="color:#555;margin-bottom:10px">السطر: «${esc(entry.name)}» ← الدرجة ${esc(fmt(entry.score))}</div>
                <div id="mk-cands"></div>
                <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
                    <button id="mk-ok" style="padding:6px 14px;border:1px solid #0f766e;background:#0f766e;color:#fff;border-radius:10px;cursor:pointer">اختيار</button>
                    <button id="mk-skip" style="padding:6px 14px;border:1px solid #d5dede;background:#fff;border-radius:10px;cursor:pointer">تجاهل السطر</button>
                    <button id="mk-skipall" style="padding:6px 14px;border:1px solid #d5dede;background:#fff;border-radius:10px;cursor:pointer">تجاهل الباقي</button>
                </div>`;
            ov.appendChild(card);
            document.body.appendChild(ov);
            const box = card.querySelector('#mk-cands');
            cands.forEach((c, i) => {
                const lab = document.createElement('label');
                lab.style.cssText = 'display:flex;align-items:center;gap:8px;border:1px solid #e3ecec;border-radius:10px;padding:8px 10px;margin-bottom:6px;cursor:pointer;';
                lab.innerHTML = `<input type="radio" name="mk-c" value="${i}" ${i === 0 ? 'checked' : ''}>
                    <span style="flex:1">${esc(c.stu.name)}<br><small style="color:#777">${esc(c.stu.id)}</small></span>
                    <b style="color:#0f766e">${Math.round(c.sim * 100)}%</b>`;
                box.appendChild(lab);
            });
            const done = v => { ov.remove(); resolve(v); };
            card.querySelector('#mk-ok').onclick = () => {
                const r = card.querySelector('input[name="mk-c"]:checked');
                done(r ? parseInt(r.value, 10) : null);
            };
            card.querySelector('#mk-skip').onclick = () => done(null);
            card.querySelector('#mk-skipall').onclick = () => done('skipall');
        });
    }

    /* ---------- التوزيع ---------- */
    let running = false;

    async function run(text, resumed) {
        if (running) return;
        running = true;
        api.step(2);
        try {
            setStatus('جارٍ قراءة القائمة…');
            const { entries, bad } = parseLines(text);
            if (!entries.length) { setStatus('لم أجد أسطراً صالحة. اكتب في كل سطر اسم الطالب ثم الدرجة.', true); return; }

            let students = collectStudents();
            if (!students.length) { setStatus('لم أجد بطاقات الطلاب. اختر الصف والمادة والشعبة والاختبار واضغط «عرض» أولاً.', true); return; }

            const notes = [];
            if (resumed) notes.push('تم تغيير عرض الصفوف إلى 50 تلقائياً.');
            const total = parseTotal() || students.length;
            if (!resumed && total > 40 && total > students.length) {
                try { sessionStorage.setItem(K_TEXT, text); } catch (e) { /* تجاهل */ }
                setStatus('سيتم عرض 50 صفاً تلقائياً…');
                await sleep(1500);
                const r = await ensurePageSize();
                if (r !== 'changed') { try { sessionStorage.removeItem(K_TEXT); } catch (e) { /* تجاهل */ } }
                students = collectStudents();
                if (!students.length) { setStatus('اختفت البطاقات بعد تغيير العرض. اضغط «عرض» ثم «توزيع» مرة أخرى.', true); return; }
                if (r === 'changed') notes.push('تم تغيير عرض الصفوف إلى 50 تلقائياً.');
                if (r === 'unavailable') notes.push('لم أجد قائمة عرض الصفوف لضبطها على 50، غيّرها يدوياً إن لزم.');
                if (r === 'nochange') notes.push('اخترتُ 50 لكن الجدول لم يُحدَّث، قد تحتاج إلى الضغط على «عرض».');
            }
            if (total > students.length) {
                notes.push(`عدد الطلاب ${total} والمعروض ${students.length}. انتقل إلى الصفحة التالية واضغط «توزيع» مرة أخرى، وقد تظهر في هذه الصفحة أسماء من الصفحات الأخرى ضمن «لم تُطابَق».`);
            }
            if (students.some(s => s.extra)) notes.push('في بعض البطاقات أكثر من خانة إدخال، وقد عبّأتُ الأولى فقط.');
            if (students.every(s => s.max === null)) notes.push('لم أستطع قراءة الدرجة العظمى من الصفحة، فلم يُجرَ التحقق منها.');

            setStatus('جارٍ مطابقة الأسماء…');
            const assigned = new Map();
            const unmatched = [], manualQueue = [];

            entries.forEach(e => {
                const free = students.filter(s => !assigned.has(s));
                const exact = free.filter(s => s.norm === e.norm || s.compact === e.compact);
                if (exact.length === 1) { assigned.set(exact[0], e); return; }
                if (exact.length > 1) {
                    manualQueue.push({ e, cands: exact.map(s => ({ stu: s, sim: 1 })) });
                    return;
                }
                const taken = students.filter(s => assigned.has(s) && (s.norm === e.norm || s.compact === e.compact));
                if (taken.length) { unmatched.push({ e, reason: 'اسم مكرر في القائمة، والطالب أُسندت له درجة سابقة' }); return; }
                const cands = free.map(s => ({ stu: s, sim: similarity(e.norm, s.norm) }))
                    .filter(c => c.sim >= THRESHOLD)
                    .sort((a, b) => b.sim - a.sim)
                    .slice(0, 5);
                if (cands.length) manualQueue.push({ e, cands });
                else unmatched.push({ e, reason: 'لا يوجد طالب بنسبة تشابه 70% فأكثر' });
            });

            const manualPicked = [];
            let skipAll = false;
            for (let i = 0; i < manualQueue.length; i++) {
                const q = manualQueue[i];
                if (skipAll) { unmatched.push({ e: q.e, reason: 'تم تجاهله في الاختيار اليدوي' }); continue; }
                const cands = q.cands.filter(c => !assigned.has(c.stu));
                if (!cands.length) { unmatched.push({ e: q.e, reason: 'الطلاب المقترحون أُسندت لهم درجات أخرى' }); continue; }
                const r = await chooseManual(q.e, cands, i + 1, manualQueue.length);
                if (r === 'skipall') { skipAll = true; unmatched.push({ e: q.e, reason: 'تم تجاهله في الاختيار اليدوي' }); continue; }
                if (r === null) { unmatched.push({ e: q.e, reason: 'تم تجاهله في الاختيار اليدوي' }); continue; }
                assigned.set(cands[r].stu, q.e);
                manualPicked.push({ e: q.e, stu: cands[r].stu });
            }

            setStatus('جارٍ تعبئة الدرجات…');
            const filled = [], updated = [], unchanged = [], overMax = [];
            for (const [stu, e] of assigned) {
                if (stu.max !== null && e.score > stu.max) {
                    overMax.push({ stu, e });
                    stu.input.style.outline = '2px solid #d33';
                    continue;
                }
                const old = readVal(stu.input);
                const val = fmt(e.score);
                if (old !== null && Math.abs(old - e.score) < 1e-9) {
                    unchanged.push({ stu, e });
                    continue;
                }
                setValue(stu.input, val);
                if (old === null) {
                    stu.input.style.backgroundColor = '#dff5e1';
                    filled.push({ stu, e });
                } else {
                    stu.input.style.backgroundColor = '#fff1c9';
                    updated.push({ stu, e, old });
                }
            }

            const noScore = students.filter(s => readVal(s.input) === null);
            showReport({ entries, bad, notes, filled, updated, unchanged, overMax, unmatched, noScore, manualPicked, shown: students.length, stats: computeStats(students) });
            setStatus(`انتهى التوزيع: ${filled.length} جديدة، ${updated.length} محدّثة، ${unchanged.length} دون تغيير. راجع الخانات ثم اضغط حفظ بنفسك.`);

            if (overMax.length) {
                alert('تنبيه: توجد درجات أعلى من الدرجة العظمى ولم تُعبَّأ:\n\n' +
                    overMax.slice(0, 10).map(o => `• ${o.stu.name}: ${fmt(o.e.score)} (العظمى ${fmt(o.stu.max)})`).join('\n') +
                    (overMax.length > 10 ? `\n… و${overMax.length - 10} آخرون` : ''));
            }
        } catch (err) {
            console.error(err);
            setStatus('حدث خطأ أثناء التوزيع: ' + err.message, true);
        } finally {
            running = false;
            if (curStep === 2) api.step(1);
        }
    }

    /* ---------- التقارير ---------- */
    function computeStats(students) {
        const rows = students.map(s => ({ s, v: readVal(s.input) })).filter(x => x.v !== null);
        if (!rows.length) return null;
        const freq = {};
        students.map(s => s.max).filter(m => m !== null).forEach(m => { freq[m] = (freq[m] || 0) + 1; });
        const keys = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
        const max = keys.length ? parseFloat(keys[0]) : null;
        const hv = Math.max(...rows.map(r => r.v)), lv = Math.min(...rows.map(r => r.v));
        const pick = v => rows.filter(r => Math.abs(r.v - v) < 1e-9).map(r => r.s.name);
        return { max, count: rows.length, hi: { v: hv, names: pick(hv) }, lo: { v: lv, names: pick(lv) } };
    }

    function section(title, bg, fg, items, open) {
        if (!items.length) return '';
        return `<details ${open ? 'open' : ''} style="border:1px solid #e3ecec;border-radius:10px;margin-bottom:6px;overflow:hidden">
            <summary style="cursor:pointer;display:flex;align-items:center;justify-content:space-between;padding:8px 12px;list-style:none;font-size:13px;color:#1f2d2d"><span>&#8249; ${title}</span><span style="background:${bg};color:${fg};border-radius:999px;padding:1px 9px;font-size:12px">${items.length}</span></summary>
            <ol style="margin:0;padding:4px 30px 8px 12px;font-size:12px;line-height:1.7;max-height:160px;overflow:auto;color:#33474a">${items.map(x => `<li>${x}</li>`).join('')}</ol></details>`;
    }

    function showReport(r) {
        const box = document.getElementById('mk-report');
        const st = r.stats;
        let statsHtml = '';
        if (st) {
            const pct = v => (st.max ? Math.max(0, Math.min(100, v / st.max * 100)) : 0);
            const nameLine = (label, color, o) => `<div><span style="color:${color};font-weight:bold">${label}</span> ${esc(o.names[0])}${o.names.length > 1 ? ` <span style="color:#8a9a9a">و${o.names.length - 1} آخرون</span>` : ''}</div>`;
            const stat = (label, val, color, border) => `<div style="background:#fff;border:1px solid ${border};border-radius:10px;padding:8px 4px"><div style="font-size:11px;color:#4a5d5d">${label}</div><div style="font-size:22px;font-weight:bold;color:${color};line-height:1.4">${val}</div></div>`;
            const bar = st.max ? `<div style="margin-top:12px"><div style="position:relative;height:8px;background:#e3ecec;border-radius:999px">
                    <div style="position:absolute;top:0;height:8px;right:${pct(st.lo.v)}%;width:${Math.max(0, pct(st.hi.v) - pct(st.lo.v))}%;background:#9fc9c4;border-radius:999px"></div>
                    <div style="position:absolute;top:-3px;right:calc(${pct(st.lo.v)}% - 7px);width:14px;height:14px;box-sizing:border-box;border-radius:50%;background:#c2410c;border:2px solid #fff"></div>
                    <div style="position:absolute;top:-3px;right:calc(${pct(st.hi.v)}% - 7px);width:14px;height:14px;box-sizing:border-box;border-radius:50%;background:#15803d;border:2px solid #fff"></div>
                </div><div style="display:flex;justify-content:space-between;font-size:10px;color:#8a9a9a;margin-top:4px"><span>0</span><span>${esc(fmt(st.max))}</span></div></div>` : '';
            statsHtml = `<div style="border:1.5px solid #0f766e;background:#f3faf9;border-radius:12px;padding:10px 12px;margin-bottom:10px">
                <div style="font-size:12px;color:#0b4f49;margin-bottom:8px;font-weight:bold">ملخص الدرجات <span style="font-weight:normal;color:#6b7c7c">(${st.count} درجة في الجدول)</span></div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;text-align:center">
                    ${stat('الدرجة العظمى', st.max !== null ? esc(fmt(st.max)) : '—', '#0f766e', '#d5ebe8')}
                    ${stat('أعلى نتيجة', esc(fmt(st.hi.v)), '#14532d', '#cfe8d8')}
                    ${stat('أقل نتيجة', esc(fmt(st.lo.v)), '#7c2d12', '#f3d5c6')}
                </div>
                ${bar}
                <div style="margin-top:6px;font-size:12px;line-height:1.8;color:#33474a">
                    ${nameLine('الأعلى:', '#14532d', st.hi.names.length ? st.hi : { names: [''] })}
                    ${nameLine('الأقل:', '#7c2d12', st.lo.names.length ? st.lo : { names: [''] })}
                </div>
            </div>`;
        }
        const tile = (label, n, bg, fg, mark, wide) => `<div style="background:${bg};color:${fg};border-radius:12px;padding:10px 12px;${wide ? 'grid-column:1/-1;' : ''}"><div style="font-size:12px;display:flex;align-items:center;gap:6px"><b style="font-size:14px">${mark}</b>${label}</div><div style="font-size:24px;font-weight:bold;line-height:1.3">${n}</div></div>`;
        box.innerHTML = `
            ${statsHtml}
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
                ${tile('جديدة', r.filled.length, '#e8f5ee', '#14532d', '&#10003;')}
                ${tile('محدّثة', r.updated.length, '#fdf3d7', '#713f12', '&#8635;')}
                ${tile('لم تُطابَق', r.unmatched.length, '#fde8dd', '#7c2d12', '?')}
                ${tile('بلا درجة', r.noScore.length, '#fde8dd', '#7c2d12', '&#9675;')}
                ${r.overMax.length ? tile('فوق الدرجة العظمى (لم تُعبَّأ)', r.overMax.length, '#fde2e2', '#7f1d1d', '!', true) : ''}
            </div>
            ${r.notes.map(n => `<div style="background:#fff8e1;border:1px solid #f0d98c;border-radius:10px;padding:7px 10px;margin-bottom:6px;font-size:12px;color:#5b4508;line-height:1.6">${esc(n)}</div>`).join('')}
            ${section('درجات أعلى من الدرجة العظمى', '#fde2e2', '#7f1d1d', r.overMax.map(o => `${esc(o.stu.name)}: ${esc(fmt(o.e.score))} (العظمى ${esc(fmt(o.stu.max))})`), true)}
            ${section('أسماء لم تُطابَق مع الكشف', '#fde8dd', '#7c2d12', r.unmatched.map(u => `${esc(u.e.name)} — ${esc(fmt(u.e.score))}<br><small style="color:#7a8b8b">${esc(u.reason)}</small>`), true)}
            ${section('طلاب بلا درجة', '#fde8dd', '#7c2d12', r.noScore.map(s => esc(s.name)), true)}
            ${section('درجات تم تحديثها', '#fdf3d7', '#713f12', r.updated.map(u => `${esc(u.stu.name)}: ${esc(fmt(u.old))} ← ${esc(fmt(u.e.score))}`), false)}
            ${section('اختيارات يدوية', '#d5ebe8', '#0b4f49', r.manualPicked.map(m => `«${esc(m.e.name)}» ← ${esc(m.stu.name)}`), false)}
            ${section('درجات مطابقة لما في الخانة', '#eef3f3', '#4a5d5d', r.unchanged.map(u => esc(u.stu.name)), false)}
            ${section('أسطر لم أستطع قراءتها', '#eef3f3', '#4a5d5d', r.bad.map(esc), false)}
        `;
        api.badge(r.unmatched.length + r.noScore.length + r.overMax.length);
        api.report(true);
        api.step(3);
        api.view('result');
    }

    /* ---------- IMPORT START: إرفاق ملف إكسل أو csv ---------- */
    const colLetter = i => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
    const colIndex = ref => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const cellStr = v => (v === null || v === undefined) ? '' : String(v).replace(/[‎‏‪-‮ ]/g, ' ').replace(/\s+/g, ' ').trim();
    const MAX_ROWS = 5000, MAX_COLS = 200;

    function parseCsv(text) {
        text = text.replace(/^﻿/, '');
        const lines = text.split(/\r?\n/).slice(0, 30);
        const cnt = d => lines.reduce((a, l) => a + (l.split(d).length - 1), 0);
        const cands = [',', ';', '\t'];
        const delim = cands.reduce((b, d) => cnt(d) > cnt(b) ? d : b, ',');
        const rows = [];
        let row = [], cur = '', q = false;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (q) {
                if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
                else cur += c;
            } else if (c === '"') q = true;
            else if (c === delim) { row.push(cur); cur = ''; }
            else if (c === '\n' || c === '\r') {
                if (c === '\r' && text[i + 1] === '\n') i++;
                row.push(cur); cur = '';
                rows.push(row); row = [];
                if (rows.length > MAX_ROWS) break;
            } else cur += c;
        }
        if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
        return rows.map(r => r.slice(0, MAX_COLS).map(cellStr));
    }

    async function inflateRaw(bytes) {
        if (typeof DecompressionStream === 'undefined') throw new Error('هذا المتصفح لا يدعم فك ضغط ملفات إكسل. احفظ الملف بصيغة csv.');
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    }

    async function unzip(buf) {
        const u = new Uint8Array(buf), dv = new DataView(buf), dec = new TextDecoder('utf-8');
        let e = u.length - 22;
        while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
        if (e < 0) throw new Error('الملف ليس بصيغة xlsx صالحة.');
        const n = dv.getUint16(e + 10, true);
        let p = dv.getUint32(e + 16, true);
        const files = {};
        for (let i = 0; i < n; i++) {
            if (p + 46 > u.length || dv.getUint32(p, true) !== 0x02014b50) break;
            const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
            files[dec.decode(u.subarray(p + 46, p + 46 + nl))] = {
                method: dv.getUint16(p + 10, true), csize: dv.getUint32(p + 20, true),
                usize: dv.getUint32(p + 24, true), off: dv.getUint32(p + 42, true)
            };
            p += 46 + nl + el + cl;
        }
        return {
            has: name => !!files[name],
            async get(name) {
                const f = files[name];
                if (!f) return null;
                if (f.usize > 60e6) throw new Error('الملف كبير جداً.');
                const lnl = dv.getUint16(f.off + 26, true), lel = dv.getUint16(f.off + 28, true);
                const start = f.off + 30 + lnl + lel;
                const data = u.subarray(start, start + f.csize);
                if (f.method === 0) return dec.decode(data);
                if (f.method === 8) return dec.decode(await inflateRaw(data));
                throw new Error('طريقة ضغط غير مدعومة في الملف.');
            }
        };
    }

    const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const xmlDoc = s => new DOMParser().parseFromString(s, 'application/xml');
    const tags = (el, n) => Array.from(el.getElementsByTagNameNS('*', n));
    const textOf = el => tags(el, 't').filter(t => !t.parentElement || t.parentElement.localName !== 'rPh').map(t => t.textContent).join('');

    async function readXlsx(buf) {
        const z = await unzip(buf);
        const wbXml = await z.get('xl/workbook.xml');
        if (!wbXml) throw new Error('الملف ليس مصنف إكسل صالحاً.');
        const wb = xmlDoc(wbXml);
        const relsXml = await z.get('xl/_rels/workbook.xml.rels');
        const rels = {};
        if (relsXml) tags(xmlDoc(relsXml), 'Relationship').forEach(r => { rels[r.getAttribute('Id')] = r.getAttribute('Target'); });
        const ssXml = await z.get('xl/sharedStrings.xml');
        const sst = ssXml ? tags(xmlDoc(ssXml), 'si').map(textOf) : [];
        const sheets = [];
        for (const sh of tags(wb, 'sheet')) {
            if ((sh.getAttribute('state') || 'visible') !== 'visible') continue;
            const rid = sh.getAttributeNS(NS_R, 'id') || sh.getAttribute('r:id');
            let target = rels[rid];
            if (!target) continue;
            target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
            const xml = await z.get(target);
            if (!xml) continue;
            const doc = xmlDoc(xml);
            const rows = [];
            let rIdx = -1;
            for (const row of tags(doc, 'row')) {
                const rn = parseInt(row.getAttribute('r'), 10);
                rIdx = Number.isFinite(rn) ? rn - 1 : rIdx + 1;
                if (rIdx >= MAX_ROWS) break;
                const out = [];
                let cIdx = -1;
                for (const c of Array.from(row.children).filter(x => x.localName === 'c')) {
                    const ci = colIndex(c.getAttribute('r'));
                    cIdx = ci >= 0 ? ci : cIdx + 1;
                    if (cIdx >= MAX_COLS) continue;
                    const t = c.getAttribute('t');
                    const vEl = Array.from(c.children).find(x => x.localName === 'v');
                    const v = vEl ? vEl.textContent : '';
                    let val = '';
                    if (t === 's') val = sst[parseInt(v, 10)] || '';
                    else if (t === 'inlineStr') { const is = Array.from(c.children).find(x => x.localName === 'is'); val = is ? textOf(is) : ''; }
                    else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
                    else val = v;
                    out[cIdx] = cellStr(val);
                }
                for (let k = 0; k < out.length; k++) if (out[k] === undefined) out[k] = '';
                rows[rIdx] = out;
            }
            for (let k = 0; k < rows.length; k++) if (!rows[k]) rows[k] = [];
            sheets.push({ name: sh.getAttribute('name') || ('ورقة ' + (sheets.length + 1)), rows });
        }
        if (!sheets.length) throw new Error('لم أجد أوراقاً مرئية في الملف.');
        return sheets;
    }

    async function readBook(file) {
        if (file.size > 30e6) throw new Error('حجم الملف كبير. استخدم ملفاً أصغر من 30 ميجابايت.');
        const buf = await file.arrayBuffer();
        const b = new Uint8Array(buf.slice(0, 4));
        if (b[0] === 0x50 && b[1] === 0x4b) return readXlsx(buf);
        if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) throw new Error('هذا ملف إكسل قديم (xls). احفظه بصيغة xlsx أو csv ثم أرفقه.');
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
        catch (e) { text = new TextDecoder('windows-1256').decode(buf); }
        return [{ name: 'ورقة 1', rows: parseCsv(text) }];
    }

    const isNameHdr = h => /^(ال)?اسم(\s+ال(طالب|طالبة|طالبه|متعلم|متعلمة))?$/.test(h) || /^(student\s*)?name$/i.test(h);
    const isNameLike = s => { const t = toAscii(s); return t.split(' ').filter(Boolean).length >= 2 && AR.test(t) && !/\d/.test(t); };

    function analyzeSheet(rows) {
        const limit = Math.min(rows.length, 50);
        let hi = -1;
        for (let i = 0; i < limit; i++) {
            const r = rows[i] || [];
            if (r.some(isNameHdr) && r.filter(Boolean).length >= 2) { hi = i; break; }
        }
        if (hi < 0) {
            let best = 1;
            for (let i = 0; i < limit; i++) {
                const c = (rows[i] || []).filter(Boolean).length;
                if (c > best) { best = c; hi = i; }
            }
        }
        if (hi < 0) return null;
        const header = rows[hi];
        const data = rows.slice(hi + 1).filter(r => r && r.some(Boolean));
        const ncol = Math.max(header.length, ...data.map(r => r.length), 0);
        const cols = [];
        for (let j = 0; j < Math.min(ncol, MAX_COLS); j++) {
            const vals = data.map(r => r[j] || '').filter(Boolean);
            const label = header[j] || '';
            if (!label && !vals.length) continue;
            const nums = vals.filter(v => /^-?\d+(?:[.,]\d+)?$/.test(toAscii(v)));
            cols.push({
                j, letter: colLetter(j), label, count: vals.length, numCount: nums.length,
                nameCount: vals.filter(isNameLike).length, sample: vals.slice(0, 3).map(v => v.length > 16 ? v.slice(0, 16) + '…' : v),
                max: (/max\s*:\s*(\d+(?:\.\d+)?)/i.exec(label) || [])[1] || null,
                idLike: nums.length > 0 && nums.filter(v => /^\d{8,}$/.test(toAscii(v))).length >= nums.length * 0.8
            });
        }
        let nameCol = cols.find(c => isNameHdr(c.label));
        if (!nameCol) nameCol = cols.slice().sort((a, b) => b.nameCount - a.nameCount)[0];
        if (nameCol && nameCol.nameCount < 1) nameCol = null;
        return { hi, header, data, cols, nameCol };
    }

    function buildLines(an, nameJ, scoreJ) {
        const lines = [], skipped = [];
        let over = 0;
        const col = an.cols.find(c => c.j === scoreJ);
        const max = col && col.max ? parseFloat(col.max) : null;
        an.data.forEach(r => {
            const name = cellStr(r[nameJ]);
            if (!name || !AR.test(name)) return;
            const raw = toAscii(cellStr(r[scoreJ])).replace(',', '.');
            if (!/^-?\d+(?:\.\d+)?$/.test(raw)) { skipped.push(name); return; }
            const sc = parseFloat(raw);
            if (max !== null && sc > max) over++;
            lines.push(name + '\t' + raw);
        });
        return { lines, skipped, over, max };
    }

    function chooseColumns(fileName, sheets) {
        return new Promise(resolve => {
            const ov = document.createElement('div');
            ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:2147483600;display:flex;align-items:center;justify-content:center;direction:rtl;font-family:Tahoma,Arial,sans-serif;';
            const card = document.createElement('div');
            card.style.cssText = 'background:#fff;color:#222;border:1px solid #e3e8e8;border-radius:16px;padding:16px 18px;width:500px;max-width:94vw;max-height:88vh;overflow:auto;font-size:13px;';
            const sel = 'width:100%;box-sizing:border-box;padding:7px 8px;border:1px solid #cfd9d9;border-radius:10px;font-family:inherit;font-size:12px;background:#fff;color:#1f2d2d;';
            card.innerHTML = `
                <div style="font-weight:bold;font-size:15px;margin-bottom:2px">إرفاق ملف</div>
                <div style="color:#6b7c7c;font-size:11px;margin-bottom:10px;direction:ltr;text-align:right;word-break:break-all">${esc(fileName)}</div>
                <div id="mk-f-sheetrow" style="display:none;margin-bottom:10px"><div style="margin-bottom:4px">الورقة</div><select id="mk-f-sheet" style="${sel}"></select></div>
                <div id="mk-f-info" style="font-size:11px;color:#6b7c7c;margin-bottom:10px;line-height:1.7"></div>
                <div style="margin-bottom:10px"><div style="margin-bottom:4px">عمود أسماء الطلاب</div><select id="mk-f-name" style="${sel}"></select></div>
                <div style="margin-bottom:10px"><div style="margin-bottom:4px">أي عمود تريد تصدير درجاته؟</div><select id="mk-f-score" style="${sel}"></select></div>
                <div id="mk-f-prev" style="font-size:11px;line-height:1.8;background:#f6fbfa;border:1px solid #dcebe8;border-radius:10px;padding:8px 10px;margin-bottom:10px;display:none"></div>
                <div id="mk-f-err" style="font-size:12px;color:#b91c1c;margin-bottom:8px;display:none"></div>
                <div style="display:flex;gap:8px">
                    <button id="mk-f-ok" disabled style="padding:7px 16px;border:1px solid #0f766e;background:#0f766e;color:#fff;border-radius:10px;cursor:pointer;font-family:inherit;opacity:.5">استيراد وتوزيع</button>
                    <button id="mk-f-cancel" style="padding:7px 14px;border:1px solid #d5dede;background:#fff;border-radius:10px;cursor:pointer;font-family:inherit">إلغاء</button>
                </div>`;
            ov.appendChild(card);
            document.body.appendChild(ov);
            const $ = id => card.querySelector('#' + id);
            const sheetSel = $('mk-f-sheet'), nameSel = $('mk-f-name'), scoreSel = $('mk-f-score');
            const okBtn = $('mk-f-ok'), prev = $('mk-f-prev'), errEl = $('mk-f-err'), info = $('mk-f-info');
            let an = null, built = null;

            const optLabel = c => `${c.letter} · ${c.label || '(بلا عنوان)'}${c.sample.length ? ' ← ' + c.sample.join('، ') : ''}`;
            const setOk = on => { okBtn.disabled = !on; okBtn.style.opacity = on ? '1' : '.5'; };

            const refreshPreview = () => {
                built = null; setOk(false); prev.style.display = 'none'; errEl.style.display = 'none';
                if (!an || scoreSel.value === '' || nameSel.value === '') return;
                if (scoreSel.value === nameSel.value) { errEl.textContent = 'اختر عموداً للدرجات غير عمود الأسماء.'; errEl.style.display = 'block'; return; }
                built = buildLines(an, parseInt(nameSel.value, 10), parseInt(scoreSel.value, 10));
                if (!built.lines.length) { errEl.textContent = 'لم أجد صفوفاً فيها اسم ودرجة رقمية في هذين العمودين.'; errEl.style.display = 'block'; return; }
                const ex = built.lines.slice(0, 3).map(l => { const [n, s] = l.split('\t'); return `${esc(n)} ← <b>${esc(s)}</b>`; }).join('<br>');
                prev.innerHTML = `<div style="color:#0f766e;font-weight:bold;margin-bottom:2px">&#10003; ${built.lines.length} طالباً بدرجة</div>${ex}` +
                    (built.skipped.length ? `<div style="color:#b45309;margin-top:4px">! ${built.skipped.length} صفاً بلا درجة رقمية سيُتجاهل</div>` : '') +
                    (built.over ? `<div style="color:#b91c1c;margin-top:4px">! ${built.over} درجة أعلى من الحد المذكور في العنوان (${esc(built.max)})</div>` : '');
                prev.style.display = 'block';
                setOk(true);
            };

            const loadSheet = () => {
                const sh = sheets[parseInt(sheetSel.value, 10) || 0];
                an = analyzeSheet(sh.rows);
                nameSel.innerHTML = ''; scoreSel.innerHTML = '';
                if (!an || !an.cols.length) {
                    info.textContent = 'لم أجد جدولاً في هذه الورقة.';
                    refreshPreview(); return;
                }
                info.innerHTML = `صف العناوين: السطر ${an.hi + 1} · عدد الصفوف: ${an.data.length}`;
                an.cols.forEach(c => {
                    const o = document.createElement('option');
                    o.value = c.j; o.textContent = optLabel(c);
                    nameSel.appendChild(o.cloneNode(true));
                    if (c.numCount >= 1 && !c.idLike && c.numCount >= an.data.length * 0.3) scoreSel.appendChild(o);
                });
                const ph = document.createElement('option');
                ph.value = ''; ph.textContent = '— اختر العمود —';
                scoreSel.insertBefore(ph, scoreSel.firstChild);
                scoreSel.value = '';
                if (an.nameCol) nameSel.value = String(an.nameCol.j); else { const ph2 = document.createElement('option'); ph2.value = ''; ph2.textContent = '— اختر عمود الأسماء —'; nameSel.insertBefore(ph2, nameSel.firstChild); nameSel.value = ''; }
                refreshPreview();
            };

            sheets.forEach((s, i) => { const o = document.createElement('option'); o.value = i; o.textContent = s.name; sheetSel.appendChild(o); });
            if (sheets.length > 1) $('mk-f-sheetrow').style.display = 'block';
            sheetSel.onchange = loadSheet; nameSel.onchange = refreshPreview; scoreSel.onchange = refreshPreview;
            const done = v => { ov.remove(); resolve(v); };
            okBtn.onclick = () => { if (built && built.lines.length) done(built); };
            $('mk-f-cancel').onclick = () => done(null);
            loadSheet();
        });
    }
    /* ---------- IMPORT END ---------- */

    /* ---------- الواجهة ---------- */
    const DEFAULT_STATUS = 'الصق اسم الطالب ثم الدرجة، أو أرفق ملف إكسل';

    function setStatus(msg, isErr) {
        const el = document.getElementById('mk-status');
        if (!el) return;
        el.textContent = msg;
        el.style.color = isErr ? '#b91c1c' : '#6b7c7c';
    }

    const K_POS = 'mk_pos';
    let curStep = 1;
    const api = { open: () => { }, view: () => { }, step: () => { }, badge: () => { }, report: () => { } };

    function loadPos() { try { return JSON.parse(localStorage.getItem(K_POS) || '{}'); } catch (e) { return {}; } }
    function savePos(o) { try { localStorage.setItem(K_POS, JSON.stringify(o)); } catch (e) { /* تجاهل */ } }

    function place(el, x, y) {
        const w = el.offsetWidth, h = el.offsetHeight;
        x = Math.max(0, Math.min(window.innerWidth - w, x));
        y = Math.max(0, Math.min(window.innerHeight - h, y));
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        el.style.right = 'auto';
        el.style.bottom = 'auto';
    }

    function makeDraggable(el, handle, key, onTap) {
        let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, drag = false;
        handle.addEventListener('pointerdown', e => {
            if (e.button !== undefined && e.button !== 0) return;
            drag = true; moved = false;
            sx = e.clientX; sy = e.clientY;
            const r = el.getBoundingClientRect();
            ox = r.left; oy = r.top;
            try { handle.setPointerCapture(e.pointerId); } catch (_) { /* تجاهل */ }
            e.preventDefault();
        });
        handle.addEventListener('pointermove', e => {
            if (!drag) return;
            const dx = e.clientX - sx, dy = e.clientY - sy;
            if (!moved && Math.hypot(dx, dy) < 5) return;
            moved = true;
            place(el, ox + dx, oy + dy);
        });
        const end = e => {
            if (!drag) return;
            drag = false;
            try { handle.releasePointerCapture(e.pointerId); } catch (_) { /* تجاهل */ }
            if (moved) {
                const r = el.getBoundingClientRect();
                const pos = loadPos();
                pos[key] = { x: r.left, y: r.top };
                savePos(pos);
            } else if (onTap) {
                onTap();
            }
        };
        handle.addEventListener('pointerup', end);
        handle.addEventListener('pointercancel', end);
    }

    function buildPanel() {
        if (document.getElementById(PANEL_ID)) return;
        const FONT = 'Tahoma,Arial,sans-serif';

        const bubble = document.createElement('div');
        bubble.id = 'mk-bubble';
        bubble.title = 'اعمل بذكاء';
        bubble.style.cssText = `position:fixed;width:64px;height:64px;border-radius:50%;z-index:2147483000;background:#0f766e;color:#fff;display:flex;align-items:center;justify-content:center;text-align:center;font-family:${FONT};font-size:12px;font-weight:bold;line-height:1.3;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.35);user-select:none;touch-action:none;direction:rtl;`;
        bubble.innerHTML = 'اعمل<br>بذكاء';
        const badge = document.createElement('span');
        badge.style.cssText = 'position:absolute;top:-4px;left:-4px;min-width:20px;height:20px;box-sizing:border-box;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:bold;display:none;align-items:center;justify-content:center;padding:0 5px;pointer-events:none;';
        bubble.appendChild(badge);
        document.body.appendChild(bubble);

        const btn = 'font-family:inherit;cursor:pointer;border-radius:10px;font-size:13px;';
        const p = document.createElement('div');
        p.id = PANEL_ID;
        p.style.cssText = `position:fixed;display:none;width:460px;max-width:94vw;z-index:2147483000;background:#fff;color:#1f2d2d;border:1px solid #e3e8e8;border-radius:16px;overflow:hidden;box-shadow:0 6px 24px rgba(0,0,0,.22);direction:rtl;font-family:${FONT};font-size:13px;`;
        p.innerHTML = `
            <div id="mk-head" style="padding:14px 16px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:move;user-select:none;touch-action:none">
                <div style="display:flex;align-items:center;gap:10px;min-width:0">
                    <div style="width:34px;height:34px;flex:none;border-radius:10px;background:#0f766e;color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px">&#10022;</div>
                    <div style="min-width:0">
                        <div style="font-weight:bold;font-size:15px;line-height:1.2">توزيع الدرجات بشكل آلي</div>
                        <div id="mk-status" style="font-size:11px;color:#6b7c7c;line-height:1.5;margin-top:2px">${DEFAULT_STATUS}</div>
                    </div>
                </div>
                <span style="font-size:18px;color:#a3b1b1;letter-spacing:-3px;flex:none">&#8942;&#8942;</span>
            </div>
            <div style="padding:0 16px 12px;display:flex;align-items:center;gap:6px;font-size:11px">
                <span id="mk-s1" style="border-radius:999px;padding:3px 10px">١ لصق</span>
                <span style="height:1px;width:14px;background:#cfd9d9"></span>
                <span id="mk-s2" style="border-radius:999px;padding:3px 10px">٢ مراجعة</span>
                <span style="height:1px;width:14px;background:#cfd9d9"></span>
                <span id="mk-s3" style="border-radius:999px;padding:3px 10px">٣ النتيجة</span>
            </div>
            <div id="mk-v-in">
                <div style="padding:0 16px">
                    <textarea id="mk-text" wrap="off" spellcheck="false" placeholder="الصق هنا: اسم الطالب ثم الدرجة، سطر لكل طالب" style="display:block;width:100%;box-sizing:border-box;height:190px;margin:0;border:1.5px dashed #9fc9c4;background:#f6fbfa;border-radius:12px;padding:10px 12px;line-height:1.9;font-family:inherit;font-size:13px;color:#1f2d2d;resize:none;outline:none;white-space:pre;overflow:auto;direction:rtl"></textarea>
                    <div id="mk-count" style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;font-size:11px;color:#6b7c7c;min-height:16px"></div>
                </div>
                <div style="padding:10px 16px 0">
                    <button id="mk-file" style="${btn}width:100%;background:#f6fbfa;color:#0b4f49;border:1.5px solid #9fc9c4;padding:8px 0;font-size:13px">إرفاق ملف إكسل (xlsx أو csv)</button>
                    <input id="mk-file-in" type="file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" style="display:none">
                </div>
                <div style="padding:10px 16px 14px;display:flex;gap:8px">
                    <button id="mk-go" style="${btn}flex:1;background:#0f766e;color:#fff;border:1px solid #0f766e;padding:9px 0;font-size:14px">توزيع الدرجات</button>
                    <button id="mk-clear" style="${btn}background:#fff;color:#4a5d5d;border:1px solid #d5dede;padding:9px 14px">مسح</button>
                    <button id="mk-last" style="${btn}display:none;background:#eef3f3;color:#0b4f49;border:1px solid #d5dede;padding:9px 12px">آخر تقرير</button>
                </div>
            </div>
            <div id="mk-v-rp" style="display:none">
                <div id="mk-report" style="padding:0 16px;max-height:48vh;overflow:auto"></div>
                <div style="padding:10px 16px 14px">
                    <button id="mk-back" style="${btn}width:100%;background:#fff;color:#4a5d5d;border:1px solid #d5dede;padding:9px 0">رجوع للإدخال</button>
                </div>
            </div>
            <div style="border-top:1px solid #eef3f3;padding:8px 16px;font-size:11px;line-height:1.7;color:#8a9a9a;text-align:center">برمجة وتطوير<br><b style="color:#0b4f49;font-size:12px">محمد سالم البوسعيدي</b><br>أخصائي أنظمة مدرسية</div>`;
        document.body.appendChild(p);

        const vIn = p.querySelector('#mk-v-in'), vRp = p.querySelector('#mk-v-rp');
        const ta = p.querySelector('#mk-text');
        const lastBtn = p.querySelector('#mk-last');
        const countEl = p.querySelector('#mk-count');
        const steps = [p.querySelector('#mk-s1'), p.querySelector('#mk-s2'), p.querySelector('#mk-s3')];

        api.step = n => {
            curStep = n;
            steps.forEach((el, i) => {
                const idx = i + 1;
                if (idx === n) { el.style.background = '#0f766e'; el.style.color = '#fff'; }
                else if (idx < n) { el.style.background = '#d5ebe8'; el.style.color = '#0b4f49'; }
                else { el.style.background = '#eef3f3'; el.style.color = '#6b7c7c'; }
            });
        };
        api.view = name => {
            const result = name === 'result';
            vIn.style.display = result ? 'none' : 'block';
            vRp.style.display = result ? 'block' : 'none';
            setStatus(result ? 'انتهى التوزيع، راجع الخانات ثم احفظ بنفسك' : DEFAULT_STATUS);
            if (p.style.display !== 'none') {
                const r = p.getBoundingClientRect();
                place(p, r.left, r.top);
            }
        };
        api.badge = n => {
            badge.textContent = String(n);
            badge.style.display = n > 0 ? 'flex' : 'none';
        };
        api.report = has => { lastBtn.style.display = has ? 'block' : 'none'; };
        api.step(1);

        const refreshCount = () => {
            if (!ta.value.trim()) { countEl.innerHTML = '<span>الصق القائمة هنا</span>'; return; }
            const { entries, bad } = parseLines(ta.value);
            countEl.innerHTML = `<span style="color:#0f766e">&#10003; ${entries.length} سطراً مقروءاً</span>` +
                (bad.length ? `<span style="color:#b45309">! ${bad.length} غير مفهوم</span>` : '');
        };
        ta.addEventListener('input', refreshCount);
        ta.addEventListener('focus', () => { ta.style.borderStyle = 'solid'; ta.style.borderColor = '#0f766e'; });
        ta.addEventListener('blur', () => { ta.style.borderStyle = 'dashed'; ta.style.borderColor = '#9fc9c4'; });
        refreshCount();

        const pos = loadPos();
        if (pos.bubble) place(bubble, pos.bubble.x, pos.bubble.y);
        else place(bubble, 16, window.innerHeight - 64 - 16);

        const showPanel = () => {
            p.style.display = 'block';
            const sp = loadPos();
            if (sp.panel) {
                place(p, sp.panel.x, sp.panel.y);
            } else {
                const b = bubble.getBoundingClientRect();
                const above = b.top - p.offsetHeight - 10;
                place(p, b.left, above >= 0 ? above : b.bottom + 10);
            }
        };
        const hidePanel = () => { p.style.display = 'none'; };
        const toggle = () => { if (p.style.display === 'none') showPanel(); else hidePanel(); };
        api.open = () => { if (p.style.display === 'none') showPanel(); };

        makeDraggable(bubble, bubble, 'bubble', toggle);
        makeDraggable(p, p.querySelector('#mk-head'), 'panel', null);

        window.addEventListener('resize', () => {
            [bubble, p].forEach(el => {
                if (el.style.display === 'none') return;
                const r = el.getBoundingClientRect();
                place(el, r.left, r.top);
            });
        });

        const fileIn = p.querySelector('#mk-file-in');
        p.querySelector('#mk-file').onclick = () => { if (!running) fileIn.click(); };
        fileIn.onchange = async () => {
            const f = fileIn.files && fileIn.files[0];
            fileIn.value = '';
            if (!f) return;
            try {
                setStatus('جارٍ قراءة الملف…');
                const sheets = await readBook(f);
                const res = await chooseColumns(f.name, sheets);
                if (!res) { setStatus(DEFAULT_STATUS); return; }
                ta.value = res.lines.join('\n');
                ta.dispatchEvent(new Event('input'));
                setStatus(`تم استيراد ${res.lines.length} طالباً من الملف، وجارٍ مطابقة الأسماء…`);
                run(ta.value, false);
            } catch (err) {
                console.error(err);
                setStatus(err && err.message ? err.message : 'تعذّرت قراءة الملف.', true);
            }
        };

        p.querySelector('#mk-go').onclick = () => {
            if (!ta.value.trim()) { setStatus('الصق القائمة أولاً.', true); return; }
            run(ta.value, false);
        };
        p.querySelector('#mk-clear').onclick = () => {
            ta.value = '';
            refreshCount();
            document.getElementById('mk-report').innerHTML = '';
            api.badge(0);
            api.report(false);
            api.step(1);
            api.view('input');
            setStatus('تم مسح النص.');
        };
        lastBtn.onclick = () => { api.step(3); api.view('result'); };
        p.querySelector('#mk-back').onclick = () => { api.step(1); api.view('input'); };
    }

    async function resumeIfPending() {
        let pending = null;
        try { pending = JSON.parse(sessionStorage.getItem(K_PENDING) || 'null'); } catch (e) { /* تجاهل */ }
        if (!pending) return;
        sessionStorage.removeItem(K_PENDING);
        if (Date.now() - pending.t > 120000) return;
        const text = sessionStorage.getItem(K_TEXT) || '';
        try { sessionStorage.removeItem(K_TEXT); } catch (e) { /* تجاهل */ }
        if (!text.trim()) return;
        const box = document.getElementById('mk-text');
        if (box) { box.value = text; box.dispatchEvent(new Event('input')); }
        api.open();
        setStatus('تم تغيير العرض إلى 50، وجارٍ متابعة التوزيع…');
        for (let i = 0; i < 50; i++) {
            if (collectStudents().length) break;
            await sleep(400);
        }
        run(text, true);
    }

    buildPanel();
    resumeIfPending();
})();

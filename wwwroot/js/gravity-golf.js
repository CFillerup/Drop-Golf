/*
 * Gravity Golf: a daily physics puzzle.
 *
 * Every day the course (static shelves, pegs, the drop point and the green)
 * and your inventory of pieces are generated from the date, so everyone plays
 * the same hole. Place your pieces, drop the ball, and try to sink it in as
 * few drops (strokes) as possible.
 *
 * The physics runs at a fixed timestep, so the same placement always produces
 * the same result.
 */
(function (root) {
    'use strict';

    // ---------------------------------------------------------------- constants
    const W = 400, H = 720;
    const BALL_R = 8;
    const GRAVITY = 900;          // units / s^2
    const DT = 1 / 240;           // fixed physics step
    const MAX_SPEED = 1100;       // keeps per-step travel well below the ball radius
    const MAX_TIME = 20;          // seconds before a drop times out
    const STILL_SPEED = 14, STILL_TIME = 1.2;
    const EPOCH_UTC = Date.UTC(2026, 10, 25); // Hole #1
    const PAR = 3;

    const PIECES = {
        ramp:   { name: 'Ramp',   len: 90, thick: 4, rotatable: true,  angle: 25, e: 0.35, fric: 0.0015, color: '#e0a458' },
        bumper: { name: 'Bumper', r: 15,             rotatable: false, angle: 0,  e: 0.9,  kick: 430,    color: '#ef476f' },
        spring: { name: 'Spring', len: 44, thick: 5, rotatable: true,  angle: 0,  launch: 680,           color: '#ffd166' },
        mover:  { name: 'Mover',  len: 70, thick: 5, rotatable: true,  angle: 0,  e: 0.4,  fric: 0.0015, amp: 50, period: 2.4, color: '#4cc9f0' },
    };

    // ---------------------------------------------------------------- helpers
    function mulberry32(a) {
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function hashStr(s) {
        let h = 2166136261;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }

    function dateKey(d) {
        const pad = n => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    function puzzleNumber(key) {
        const [y, m, d] = key.split('-').map(Number);
        return Math.round((Date.UTC(y, m - 1, d) - EPOCH_UTC) / 86400000) + 1;
    }

    function distToSeg(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }

    function segEnds(p, len, offX) {
        const a = p.angle * Math.PI / 180;
        const hx = Math.cos(a) * len / 2, hy = Math.sin(a) * len / 2;
        const x = p.x + (offX || 0);
        return { ax: x - hx, ay: p.y - hy, bx: x + hx, by: p.y + hy };
    }

    function moverOffset(t) {
        const d = PIECES.mover, w = 2 * Math.PI / d.period;
        return { dx: d.amp * Math.sin(w * t), vx: d.amp * w * Math.cos(w * t) };
    }

    // ---------------------------------------------------------------- level generation
    // Reroll (deterministically) any course the ball can finish with no pieces placed.
    function generate(key) {
        let level;
        for (let attempt = 0; attempt < 12; attempt++) {
            level = generateAttempt(key, attempt);
            if (simulate(level, []).status !== 'holed') break;
        }
        return level;
    }

    function generateAttempt(key, attempt) {
        const rng = mulberry32(hashStr('gravity-golf/' + key + (attempt ? '/' + attempt : '')));
        const rand = (a, b) => a + rng() * (b - a);
        const randInt = (a, b) => Math.floor(rand(a, b + 1));

        const drop = { x: Math.round(rand(60, 340)), y: 34 };

        // Put the green well to one side of the drop so a straight fall never works.
        const gx = drop.x < 200
            ? rand(Math.max(drop.x + 120, 180), 335)
            : rand(65, Math.min(drop.x - 120, 220));
        const green = { x: gx, y: rand(600, 665), half: 56, cup: 14, depth: 22 };

        const shelves = [];
        const nShelves = randInt(3, 5);
        for (let tries = 0; shelves.length < nShelves && tries < 300; tries++) {
            const len = rand(50, 110), ang = rand(-38, 38) * Math.PI / 180;
            const x = rand(40, 360), y = rand(150, 560);
            const hx = Math.cos(ang) * len / 2, hy = Math.sin(ang) * len / 2;
            const s = { ax: x - hx, ay: y - hy, bx: x + hx, by: y + hy };
            if (Math.min(s.ax, s.bx) < 12 || Math.max(s.ax, s.bx) > W - 12) continue;
            if (distToSeg(green.x, green.y - 30, s.ax, s.ay, s.bx, s.by) < 85) continue;
            if (distToSeg(drop.x, drop.y + 40, s.ax, s.ay, s.bx, s.by) < 70) continue;
            if (shelves.some(o => Math.hypot((o.ax + o.bx) / 2 - x, (o.ay + o.by) / 2 - y) < 90)) continue;
            shelves.push(s);
        }

        const pegs = [];
        const nPegs = randInt(8, 14);
        for (let tries = 0; pegs.length < nPegs && tries < 400; tries++) {
            const x = rand(25, 375), y = rand(120, 590);
            if (Math.hypot(x - green.x, y - (green.y - 30)) < 75) continue;
            if (Math.hypot(x - drop.x, y - drop.y) < 60) continue;
            if (shelves.some(s => distToSeg(x, y, s.ax, s.ay, s.bx, s.by) < 26)) continue;
            if (pegs.some(p => Math.hypot(p.x - x, p.y - y) < 38)) continue;
            pegs.push({ x, y, r: 6 });
        }

        const inventory = {
            ramp: 2 + (rng() < 0.5 ? 1 : 0),
            bumper: 1 + (rng() < 0.4 ? 1 : 0),
            spring: 1,
            mover: rng() < 0.6 ? 1 : 0,
        };

        return { key, number: puzzleNumber(key), drop, green, shelves, pegs, inventory, par: PAR };
    }

    // ---------------------------------------------------------------- physics
    function staticColliders(level) {
        const out = [];
        for (const s of level.shelves) out.push({ kind: 'seg', ax: s.ax, ay: s.ay, bx: s.bx, by: s.by, thick: 4, e: 0.4, fric: 0.0015 });
        for (const p of level.pegs) out.push({ kind: 'circle', x: p.x, y: p.y, r: p.r, e: 0.55 });

        const g = level.green, c = g.cup, y = g.y;
        const seg = (ax, ay, bx, by) => out.push({ kind: 'seg', ax, ay, bx, by, thick: 3, e: 0.25, fric: 0.004 });
        seg(g.x - g.half, y - 5, g.x - c, y);           // left green, sloping into the cup
        seg(g.x + c, y, g.x + g.half, y - 5);           // right green
        seg(g.x - c, y, g.x - c, y + g.depth);          // cup walls + bottom
        seg(g.x - c, y + g.depth, g.x + c, y + g.depth);
        seg(g.x + c, y + g.depth, g.x + c, y);
        return out;
    }

    function pieceColliders(p, t) {
        const d = PIECES[p.type];
        switch (p.type) {
            case 'bumper':
                return [{ kind: 'circle', x: p.x, y: p.y, r: d.r, e: d.e, kick: d.kick, id: p.id }];
            case 'ramp':
                return [Object.assign({ kind: 'seg', thick: d.thick, e: d.e, fric: d.fric, id: p.id }, segEnds(p, d.len))];
            case 'spring':
                return [Object.assign({ kind: 'seg', thick: d.thick, launch: d.launch, id: p.id }, segEnds(p, d.len))];
            case 'mover': {
                const m = moverOffset(t);
                return [Object.assign({ kind: 'seg', thick: d.thick, e: d.e, fric: d.fric, svx: m.vx, id: p.id }, segEnds(p, d.len, m.dx))];
            }
        }
        return [];
    }

    function collide(b, c, sim) {
        let nx, ny, d, minD;
        if (c.kind === 'circle') {
            nx = b.x - c.x; ny = b.y - c.y; d = Math.hypot(nx, ny);
            minD = BALL_R + c.r;
            if (d >= minD || d < 1e-6) return;
            nx /= d; ny /= d;
            b.x = c.x + nx * minD; b.y = c.y + ny * minD;
        } else {
            const dx = c.bx - c.ax, dy = c.by - c.ay;
            let t = ((b.x - c.ax) * dx + (b.y - c.ay) * dy) / (dx * dx + dy * dy);
            t = Math.max(0, Math.min(1, t));
            const px = c.ax + t * dx, py = c.ay + t * dy;
            nx = b.x - px; ny = b.y - py; d = Math.hypot(nx, ny);
            minD = BALL_R + c.thick;
            if (d >= minD || d < 1e-6) return;
            nx /= d; ny /= d;
            b.x = px + nx * minD; b.y = py + ny * minD;
        }

        const svx = c.svx || 0;
        const rvx = b.vx - svx, rvy = b.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) return;

        const tx = -ny, ty = nx;
        let vt = (rvx * tx + rvy * ty) * (1 - (c.fric || 0));
        let out;
        if (c.launch) out = c.launch;
        else {
            out = -vn * c.e;
            if (out < 25) out = 0;               // kill micro-bounces so the ball can roll
            if (c.kick) out = Math.max(out, c.kick);
        }
        b.vx = svx + nx * out + tx * vt;
        b.vy = ny * out + ty * vt;
        if (sim && c.id != null && (c.kick || c.launch)) sim.hits[c.id] = sim.t;
    }

    function createSim(level, placed) {
        const colliders = staticColliders(level);
        const movers = [];
        for (const p of placed) {
            if (p.type === 'mover') movers.push(p);
            else colliders.push(...pieceColliders(p, 0));
        }
        return {
            level, colliders, movers,
            ball: { x: level.drop.x, y: level.drop.y, vx: 0, vy: 0 },
            t: 0, still: 0, steps: 0, hits: {}, status: 'running',
        };
    }

    function step(sim) {
        if (sim.status !== 'running') return;
        const b = sim.ball;
        b.vy += GRAVITY * DT;
        const sp = Math.hypot(b.vx, b.vy);
        if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vy *= MAX_SPEED / sp; }
        b.x += b.vx * DT; b.y += b.vy * DT;

        const dyn = [];
        for (const p of sim.movers) dyn.push(...pieceColliders(p, sim.t));
        for (let pass = 0; pass < 2; pass++) {
            for (const c of sim.colliders) collide(b, c, sim);
            for (const c of dyn) collide(b, c, sim);
        }

        if (b.x < BALL_R) { b.x = BALL_R; if (b.vx < 0) b.vx = -b.vx * 0.5; }
        if (b.x > W - BALL_R) { b.x = W - BALL_R; if (b.vx > 0) b.vx = -b.vx * 0.5; }
        if (b.y < BALL_R) { b.y = BALL_R; if (b.vy < 0) b.vy = -b.vy * 0.5; }

        sim.t += DT; sim.steps++;

        const g = sim.level.green;
        if (Math.abs(b.x - g.x) < g.cup && b.y > g.y + 2 && b.y < g.y + g.depth + 4) { sim.status = 'holed'; return; }
        if (b.y > H + BALL_R * 2) { sim.status = 'out'; return; }
        sim.still = Math.hypot(b.vx, b.vy) < STILL_SPEED ? sim.still + DT : 0;
        if (sim.still > STILL_TIME) sim.status = 'stuck';
        else if (sim.t > MAX_TIME) sim.status = 'timeout';
    }

    function simulate(level, placed) {
        const sim = createSim(level, placed);
        while (sim.status === 'running') step(sim);
        return sim;
    }

    const Core = { W, H, BALL_R, PIECES, PAR, DT, dateKey, puzzleNumber, generate, createSim, step, simulate, pieceColliders, segEnds, moverOffset, distToSeg };
    if (typeof module !== 'undefined' && module.exports) module.exports = Core;
    root.GravityGolf = Core;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
        else initUI();
    }

    // ================================================================ UI
    function initUI() {
        const canvas = document.getElementById('gg-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const SCALE = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
        canvas.width = W * SCALE; canvas.height = H * SCALE;

        const $ = id => document.getElementById(id);
        const els = {
            date: $('gg-date'), number: $('gg-number'), par: $('gg-par'), strokes: $('gg-strokes'),
            edit: $('gg-edit'), tray: $('gg-tray'), selected: $('gg-selected'), selectedName: $('gg-selected-name'),
            rotL: $('gg-rot-left'), rotR: $('gg-rot-right'), remove: $('gg-remove'),
            hint: $('gg-hint'), drop: $('gg-drop'), clear: $('gg-clear'), message: $('gg-message'),
            result: $('gg-result'), resultName: $('gg-result-name'), resultDetail: $('gg-result-detail'),
            share: $('gg-share'), replay: $('gg-replay'), countdown: $('gg-countdown'), toast: $('gg-toast'),
            statPlayed: $('gg-stat-played'), statStreak: $('gg-stat-streak'), statMax: $('gg-stat-max'), statAvg: $('gg-stat-avg'),
        };

        const key = dateKey(new Date());
        const level = generate(key);
        const SAVE_KEY = 'gg-day-' + key, STATS_KEY = 'gg-stats';

        const load = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(k)); return v || fallback; } catch { return fallback; } };
        const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };

        let save = load(SAVE_KEY, { placed: [], strokes: 0, done: false });
        // Drop anything that doesn't fit today's inventory (e.g. after a code change).
        const seen = {};
        save.placed = (save.placed || []).filter(p => PIECES[p.type] && (seen[p.type] = (seen[p.type] || 0) + 1) <= (level.inventory[p.type] || 0));
        const persist = () => store(SAVE_KEY, save);

        let mode = save.done ? 'done' : 'edit';   // edit | running | done
        let sim = null, simKind = null;            // simKind: stroke | replay
        let selectedId = null, placing = null, drag = null, pointer = null;
        let trail = [], lastTrail = [], confetti = [];
        let acc = 0, lastFrame = performance.now(), toastTimer = null;
        let nextId = save.placed.reduce((m, p) => Math.max(m, p.id || 0), 0) + 1;

        els.date.textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
        els.number.textContent = '#' + level.number;
        els.par.textContent = level.par;

        const remaining = type => (level.inventory[type] || 0) - save.placed.filter(p => p.type === type).length;
        const selected = () => save.placed.find(p => p.id === selectedId) || null;

        function toCourse(e) {
            const r = canvas.getBoundingClientRect();
            return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
        }

        function validSpot(x, y) {
            if (x < 14 || x > W - 14 || y < 70 || y > H - 14) return false;
            if (Math.hypot(x - level.drop.x, y - level.drop.y) < 44) return false;
            const g = level.green;
            if (Math.abs(x - g.x) < g.cup + 14 && y > g.y - 26 && y < g.y + g.depth + 10) return false;
            return true;
        }

        function pieceAt(x, y) {
            for (let i = save.placed.length - 1; i >= 0; i--) {
                const p = save.placed[i], d = PIECES[p.type];
                if (p.type === 'bumper') { if (Math.hypot(x - p.x, y - p.y) < d.r + 6) return p; }
                else { const s = segEnds(p, d.len); if (distToSeg(x, y, s.ax, s.ay, s.bx, s.by) < 14) return p; }
            }
            return null;
        }

        function rotate(delta) {
            const p = selected();
            if (!p || mode !== 'edit' || !PIECES[p.type].rotatable) return;
            let a = p.angle + delta;
            while (a > 180) a -= 360;
            while (a <= -180) a += 360;
            p.angle = a;
            persist(); renderPanel();
        }

        function removeSelected() {
            if (mode !== 'edit' || selectedId == null) return;
            save.placed = save.placed.filter(p => p.id !== selectedId);
            selectedId = null;
            persist(); renderPanel();
        }

        // ------------------------------------------------ input
        canvas.addEventListener('pointerdown', e => {
            if (mode !== 'edit') return;
            const pt = toCourse(e);
            pointer = pt;
            if (placing) {
                if (validSpot(pt.x, pt.y)) {
                    const p = { id: nextId++, type: placing, x: Math.round(pt.x), y: Math.round(pt.y), angle: PIECES[placing].angle };
                    save.placed.push(p);
                    selectedId = p.id;
                    placing = null;
                    persist();
                }
                renderPanel();
                return;
            }
            const hit = pieceAt(pt.x, pt.y);
            if (hit) {
                selectedId = hit.id;
                drag = { p: hit, dx: hit.x - pt.x, dy: hit.y - pt.y, ox: hit.x, oy: hit.y };
                canvas.setPointerCapture(e.pointerId);
            } else {
                selectedId = null;
            }
            renderPanel();
        });

        canvas.addEventListener('pointermove', e => {
            const pt = toCourse(e);
            pointer = pt;
            if (drag) {
                drag.p.x = Math.round(Math.max(0, Math.min(W, pt.x + drag.dx)));
                drag.p.y = Math.round(Math.max(0, Math.min(H, pt.y + drag.dy)));
            }
            canvas.style.cursor = mode !== 'edit' ? 'default'
                : placing ? 'crosshair'
                : drag ? 'grabbing'
                : pieceAt(pt.x, pt.y) ? 'grab' : 'default';
        });

        const endDrag = () => {
            if (!drag) return;
            if (!validSpot(drag.p.x, drag.p.y)) { drag.p.x = drag.ox; drag.p.y = drag.oy; }
            drag = null;
            persist();
        };
        canvas.addEventListener('pointerup', endDrag);
        canvas.addEventListener('pointercancel', endDrag);
        canvas.addEventListener('pointerleave', () => { if (!drag) pointer = null; });

        canvas.addEventListener('wheel', e => {
            const p = selected();
            if (!p || mode !== 'edit' || !PIECES[p.type].rotatable) return;
            e.preventDefault();
            rotate(e.deltaY > 0 ? 15 : -15);
        }, { passive: false });

        document.addEventListener('keydown', e => {
            if (mode !== 'edit') return;
            const k = e.key.toLowerCase();
            if (k === 'q') rotate(-15);
            else if (k === 'e') rotate(15);
            else if (k === 'delete' || k === 'backspace') { if (selectedId != null) { e.preventDefault(); removeSelected(); } }
            else if (k === 'escape') { placing = null; selectedId = null; renderPanel(); }
        });

        els.tray.addEventListener('click', e => {
            const btn = e.target.closest('[data-type]');
            if (!btn || mode !== 'edit') return;
            const type = btn.dataset.type;
            if (remaining(type) <= 0) return;
            placing = placing === type ? null : type;
            selectedId = null;
            renderPanel();
        });
        els.rotL.addEventListener('click', () => rotate(-15));
        els.rotR.addEventListener('click', () => rotate(15));
        els.remove.addEventListener('click', removeSelected);
        els.clear.addEventListener('click', () => {
            if (mode !== 'edit') return;
            save.placed = []; selectedId = null; placing = null;
            persist(); renderPanel();
        });
        els.drop.addEventListener('click', () => {
            if (mode === 'edit') startDrop('stroke');
            else if (mode === 'running' && simKind === 'stroke') finish('stopped');
        });
        els.replay.addEventListener('click', () => { if (mode === 'done') startDrop('replay'); });
        els.share.addEventListener('click', share);

        // ------------------------------------------------ game flow
        function startDrop(kind) {
            sim = createSim(level, save.placed);
            simKind = kind;
            trail = []; acc = 0; lastFrame = performance.now();
            mode = 'running';
            selectedId = null; placing = null; drag = null;
            if (kind === 'stroke') { save.strokes++; persist(); }
            setMessage('');
            renderPanel();
        }

        const MISS_TEXT = {
            out: 'Out of bounds! Adjust your pieces and try again.',
            stuck: 'The ball came to rest short of the hole.',
            timeout: 'Time\'s up. The ball never found the cup.',
            stopped: 'Ball stopped.',
        };

        function finish(status) {
            lastTrail = trail.slice();
            if (simKind === 'replay') { mode = 'done'; if (status !== 'holed') sim = null; renderPanel(); return; }
            if (status === 'holed') {
                save.done = true;
                save.finishedAt = Date.now();
                persist();
                recordWin();
                mode = 'done';
                celebrate();
                showToast(scoreName(save.strokes, level.par));
            } else {
                sim = null;
                mode = 'edit';
                setMessage(MISS_TEXT[status] || 'Missed.');
            }
            renderPanel();
        }

        function scoreName(strokes, par) {
            if (strokes === 1) return 'Hole in one!';
            const d = strokes - par;
            const names = { '-3': 'Albatross!', '-2': 'Eagle!', '-1': 'Birdie!', '0': 'Par', '1': 'Bogey', '2': 'Double bogey', '3': 'Triple bogey' };
            return names[d] || '+' + d;
        }

        function recordWin() {
            const st = load(STATS_KEY, { played: 0, streak: 0, maxStreak: 0, last: null, total: 0 });
            if (st.last === key) return;
            const y = new Date(); y.setDate(y.getDate() - 1);
            st.streak = st.last === dateKey(y) ? st.streak + 1 : 1;
            st.maxStreak = Math.max(st.maxStreak, st.streak);
            st.played++;
            st.total += save.strokes;
            st.last = key;
            store(STATS_KEY, st);
        }

        function shareText() {
            const s = save.strokes;
            return 'Gravity Golf #' + level.number + ' ⛳\n'
                + scoreName(s, level.par) + ' (' + s + ' stroke' + (s === 1 ? '' : 's') + ', par ' + level.par + ')\n'
                + '⚪'.repeat(Math.max(0, s - 1)) + '⛳';
        }

        async function share() {
            const text = shareText();
            try {
                await navigator.clipboard.writeText(text);
                showToast('Copied to clipboard');
            } catch {
                window.prompt('Copy your result:', text);
            }
        }

        function setMessage(text) { els.message.textContent = text; }

        function showToast(text) {
            els.toast.textContent = text;
            els.toast.hidden = false;
            els.toast.classList.remove('gg-toast-out');
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
                els.toast.classList.add('gg-toast-out');
                toastTimer = setTimeout(() => { els.toast.hidden = true; }, 400);
            }, 2200);
        }

        function celebrate() {
            const g = level.green;
            const colors = ['#ef476f', '#ffd166', '#06d6a0', '#4cc9f0', '#ffffff'];
            for (let i = 0; i < 90; i++) {
                const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.6, sp = 200 + Math.random() * 320;
                confetti.push({ x: g.x, y: g.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12, color: colors[i % colors.length], life: 2 + Math.random() });
            }
        }

        // ------------------------------------------------ panel
        const ICONS = {
            ramp: '<svg viewBox="0 0 40 24"><line x1="7" y1="18" x2="33" y2="6" stroke="#b07b3c" stroke-width="7" stroke-linecap="round"/><line x1="7" y1="18" x2="33" y2="6" stroke="#e0a458" stroke-width="4" stroke-linecap="round"/></svg>',
            bumper: '<svg viewBox="0 0 40 24"><circle cx="20" cy="12" r="9" fill="#ef476f" stroke="#ffe3ea" stroke-width="2"/><circle cx="20" cy="12" r="3.5" fill="#ffffff88"/></svg>',
            spring: '<svg viewBox="0 0 40 24"><polyline points="9,19 13,14 17,19 21,14 25,19 29,14 31,17" fill="none" stroke="#c9a227" stroke-width="2"/><line x1="7" y1="10" x2="33" y2="10" stroke="#ffd166" stroke-width="6" stroke-linecap="round"/></svg>',
            mover: '<svg viewBox="0 0 40 24"><line x1="3" y1="18" x2="37" y2="18" stroke="#4cc9f0" stroke-width="1.5" stroke-dasharray="3 3"/><path d="M5 18l4-3v6zM35 18l-4-3v6z" fill="#4cc9f0"/><line x1="12" y1="10" x2="28" y2="10" stroke="#4cc9f0" stroke-width="6" stroke-linecap="round"/></svg>',
        };
        const DESCRIPTIONS = {
            ramp: 'Redirects the ball',
            bumper: 'Kicks the ball away',
            spring: 'Launches the ball',
            mover: 'Slides side to side',
        };

        function renderPanel() {
            els.strokes.textContent = save.strokes;
            const editing = mode === 'edit';

            els.tray.innerHTML = Object.keys(PIECES)
                .filter(t => level.inventory[t] > 0)
                .map(t => {
                    const left = remaining(t);
                    return '<button type="button" class="gg-piece' + (placing === t ? ' active' : '') + '" data-type="' + t + '"'
                        + (left <= 0 || !editing ? ' disabled' : '') + '>'
                        + '<span class="gg-piece-icon">' + ICONS[t] + '</span>'
                        + '<span class="gg-piece-text"><strong>' + PIECES[t].name + '</strong><small>' + DESCRIPTIONS[t] + '</small></span>'
                        + '<span class="gg-piece-count">×' + left + '</span></button>';
                }).join('');

            const sel = selected();
            els.selected.hidden = !(sel && editing);
            if (sel) {
                els.selectedName.textContent = PIECES[sel.type].name + (PIECES[sel.type].rotatable ? ' · ' + sel.angle + '°' : '');
                els.rotL.disabled = els.rotR.disabled = !PIECES[sel.type].rotatable;
            }

            els.hint.textContent = placing
                ? 'Click the course to place the ' + PIECES[placing].name.toLowerCase() + '. Esc to cancel.'
                : sel ? 'Drag to move. Q/E or scroll to rotate. Delete to remove.'
                : 'Pick a piece, place it on the course, then drop the ball.';

            els.drop.disabled = !(editing || (mode === 'running' && simKind === 'stroke'));
            els.drop.textContent = mode === 'running' && simKind === 'stroke' ? 'Stop ball' : 'Drop ball — stroke ' + (save.strokes + 1);
            els.drop.classList.toggle('btn-success', mode !== 'running');
            els.drop.classList.toggle('btn-warning', mode === 'running');
            els.clear.disabled = !editing || save.placed.length === 0;

            els.edit.hidden = save.done;
            els.result.hidden = !save.done;
            if (save.done) {
                els.resultName.textContent = scoreName(save.strokes, level.par);
                els.resultDetail.textContent = 'Sunk in ' + save.strokes + ' stroke' + (save.strokes === 1 ? '' : 's') + ' on a par ' + level.par + '.';
                els.replay.disabled = mode !== 'done';
                const st = load(STATS_KEY, { played: 0, streak: 0, maxStreak: 0, total: 0 });
                els.statPlayed.textContent = st.played;
                els.statStreak.textContent = st.streak;
                els.statMax.textContent = st.maxStreak;
                els.statAvg.textContent = st.played ? (st.total / st.played).toFixed(1) : '–';
            }
        }

        function tickCountdown() {
            const now = new Date();
            const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
            const s = Math.max(0, Math.floor((next - now) / 1000));
            if (dateKey(now) !== key) { els.countdown.textContent = 'now — refresh the page'; return; }
            const pad = n => String(n).padStart(2, '0');
            els.countdown.textContent = pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
        }
        setInterval(tickCountdown, 1000);
        tickCountdown();

        // ------------------------------------------------ drawing
        function line(ax, ay, bx, by, color, width) {
            ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        }

        function drawBackground() {
            const grd = ctx.createLinearGradient(0, 0, 0, H);
            grd.addColorStop(0, '#0b1d33'); grd.addColorStop(1, '#11324a');
            ctx.fillStyle = grd; ctx.fillRect(0, 0, W, H);
            ctx.strokeStyle = 'rgba(255,255,255,0.035)'; ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = 40; x < W; x += 40) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
            for (let y = 40; y < H; y += 40) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
            ctx.stroke();
            const danger = ctx.createLinearGradient(0, H - 50, 0, H);
            danger.addColorStop(0, 'rgba(239,71,111,0)'); danger.addColorStop(1, 'rgba(239,71,111,0.28)');
            ctx.fillStyle = danger; ctx.fillRect(0, H - 50, W, 50);
            ctx.fillStyle = 'rgba(255,255,255,0.10)';
            ctx.fillRect(0, 0, 3, H); ctx.fillRect(W - 3, 0, 3, H);
        }

        function drawDrop(time) {
            const d = level.drop;
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(d.x, d.y, 16, 0, Math.PI * 2); ctx.stroke();
            ctx.restore();
            if (mode === 'edit') {
                const bob = Math.sin(time * 3) * 3;
                ctx.fillStyle = 'rgba(255,255,255,0.35)';
                ctx.beginPath();
                ctx.moveTo(d.x - 5, d.y + 22 + bob); ctx.lineTo(d.x + 5, d.y + 22 + bob); ctx.lineTo(d.x, d.y + 29 + bob);
                ctx.fill();
            }
        }

        function drawNoGo() {
            ctx.save();
            ctx.fillStyle = 'rgba(239,71,111,0.12)';
            ctx.strokeStyle = 'rgba(239,71,111,0.5)';
            ctx.setLineDash([3, 4]); ctx.lineWidth = 1;
            ctx.beginPath(); ctx.arc(level.drop.x, level.drop.y, 44, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            const g = level.green;
            ctx.beginPath(); ctx.rect(g.x - g.cup - 14, g.y - 26, (g.cup + 14) * 2, g.depth + 36); ctx.fill(); ctx.stroke();
            ctx.fillRect(0, 0, W, 70);
            ctx.restore();
        }

        function drawGreen(time) {
            const g = level.green, c = g.cup, y = g.y;
            ctx.fillStyle = '#1b4332';
            ctx.beginPath();
            ctx.moveTo(g.x - g.half, y - 5); ctx.lineTo(g.x - c, y); ctx.lineTo(g.x - c, y + g.depth);
            ctx.lineTo(g.x + c, y + g.depth); ctx.lineTo(g.x + c, y); ctx.lineTo(g.x + g.half, y - 5);
            ctx.lineTo(g.x + g.half - 8, y + g.depth + 16); ctx.lineTo(g.x - g.half + 8, y + g.depth + 16);
            ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#081c15';
            ctx.fillRect(g.x - c + 3, y, c * 2 - 6, g.depth - 3);
            line(g.x - g.half, y - 5, g.x - c, y, '#74c69d', 6);
            line(g.x + c, y, g.x + g.half, y - 5, '#74c69d', 6);

            // flagstick (decorative, the ball passes in front of it)
            const top = y - 72, wave = Math.sin(time * 4) * 3;
            line(g.x, y + g.depth - 3, g.x, top, '#e9ecef', 2);
            ctx.fillStyle = '#ef476f';
            ctx.beginPath();
            ctx.moveTo(g.x + 1, top); ctx.quadraticCurveTo(g.x + 16, top + 6 + wave, g.x + 30, top + 9 + wave);
            ctx.lineTo(g.x + 1, top + 20); ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.font = 'bold 9px system-ui, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(String(level.number), g.x + 11, top + 13);
        }

        function drawStatics() {
            for (const s of level.shelves) {
                line(s.ax, s.ay, s.bx, s.by, '#5c677d', 8);
                line(s.ax, s.ay, s.bx, s.by, '#8d99ae', 4);
            }
            for (const p of level.pegs) {
                ctx.fillStyle = '#adb5bd'; ctx.strokeStyle = '#495057'; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }
        }

        function drawPiece(p, t, opts) {
            const d = PIECES[p.type];
            const bad = opts && opts.invalid;
            ctx.save();
            ctx.globalAlpha = opts && opts.alpha != null ? opts.alpha : 1;
            if (opts && opts.selected) { ctx.shadowColor = 'rgba(255,255,255,0.9)'; ctx.shadowBlur = 14; }
            const hitAge = sim && sim.hits[p.id] != null ? sim.t - sim.hits[p.id] : 99;
            const flash = hitAge < 0.18 ? 1 - hitAge / 0.18 : 0;

            if (p.type === 'bumper') {
                const r = d.r * (1 + flash * 0.25);
                ctx.fillStyle = bad ? '#ff6b6b' : d.color;
                ctx.strokeStyle = flash ? '#ffffff' : '#ffe3ea'; ctx.lineWidth = 3;
                ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.shadowBlur = 0;
                ctx.fillStyle = 'rgba(255,255,255,0.45)';
                ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.4, 0, Math.PI * 2); ctx.fill();
            } else if (p.type === 'ramp') {
                const s = segEnds(p, d.len);
                line(s.ax, s.ay, s.bx, s.by, bad ? '#a33' : '#9c6a32', d.thick * 2 + 2);
                ctx.shadowBlur = 0;
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : d.color, d.thick * 2 - 3);
            } else if (p.type === 'spring') {
                const s = segEnds(p, d.len);
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : (flash ? '#fff3c4' : d.color), d.thick * 2);
                ctx.shadowBlur = 0;
                ctx.setLineDash([3, 4]);
                line(s.ax, s.ay, s.bx, s.by, 'rgba(60,45,0,0.75)', 3);
                ctx.setLineDash([]);
            } else if (p.type === 'mover') {
                const m = moverOffset(t);
                ctx.save();
                ctx.shadowBlur = 0; ctx.setLineDash([3, 5]);
                line(p.x - d.amp, p.y, p.x + d.amp, p.y, 'rgba(76,201,240,0.45)', 1.5);
                ctx.restore();
                ctx.fillStyle = 'rgba(76,201,240,0.6)';
                for (const dir of [-1, 1]) {
                    const ex = p.x + dir * d.amp;
                    ctx.beginPath(); ctx.moveTo(ex, p.y); ctx.lineTo(ex - dir * 6, p.y - 4); ctx.lineTo(ex - dir * 6, p.y + 4); ctx.fill();
                }
                const s = segEnds(p, d.len, m.dx);
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : d.color, d.thick * 2);
                ctx.shadowBlur = 0;
                line(s.ax, s.ay, s.bx, s.by, 'rgba(255,255,255,0.35)', 2);
            }
            ctx.restore();
        }

        function drawTrail() {
            if (mode === 'running' && trail.length > 1) {
                for (let i = 1; i < trail.length; i++) {
                    const a = Math.max(0.05, 1 - (trail.length - i) / 40) * 0.6;
                    line(trail[i - 1][0], trail[i - 1][1], trail[i][0], trail[i][1], 'rgba(255,255,255,' + a.toFixed(3) + ')', 2);
                }
            } else if (mode === 'edit' && lastTrail.length > 1) {
                ctx.fillStyle = 'rgba(255,255,255,0.28)';
                for (let i = 0; i < lastTrail.length; i += 3) {
                    ctx.beginPath(); ctx.arc(lastTrail[i][0], lastTrail[i][1], 1.5, 0, Math.PI * 2); ctx.fill();
                }
            }
        }

        function drawBall() {
            let x, y;
            if (sim) { x = sim.ball.x; y = sim.ball.y; }
            else if (save.done) { x = level.green.x; y = level.green.y + level.green.depth - BALL_R - 3; }
            else { x = level.drop.x; y = level.drop.y; }
            const grd = ctx.createRadialGradient(x - 3, y - 3, 1, x, y, BALL_R);
            grd.addColorStop(0, '#ffffff'); grd.addColorStop(1, '#c9d3d9');
            ctx.fillStyle = grd; ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.arc(x, y, BALL_R, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }

        function drawConfetti(dt) {
            for (const c of confetti) {
                c.vy += 600 * dt; c.vx *= 0.99;
                c.x += c.vx * dt; c.y += c.vy * dt; c.rot += c.vr * dt; c.life -= dt;
                ctx.save();
                ctx.globalAlpha = Math.max(0, Math.min(1, c.life));
                ctx.translate(c.x, c.y); ctx.rotate(c.rot);
                ctx.fillStyle = c.color; ctx.fillRect(-3, -1.5, 6, 3);
                ctx.restore();
            }
            confetti = confetti.filter(c => c.life > 0 && c.y < H + 20);
        }

        function frame(now) {
            const dt = Math.min(0.05, (now - lastFrame) / 1000);
            lastFrame = now;

            if (mode === 'running' && sim) {
                acc += dt;
                while (acc >= DT && sim.status === 'running') {
                    step(sim);
                    if (sim.steps % 3 === 0) trail.push([sim.ball.x, sim.ball.y]);
                    acc -= DT;
                }
                if (sim.status !== 'running') finish(sim.status);
            }

            const time = now / 1000;
            ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
            drawBackground();
            drawDrop(time);
            if (mode === 'edit' && (placing || drag)) drawNoGo();
            drawStatics();
            drawGreen(time);
            const t = sim ? sim.t : 0;
            for (const p of save.placed) {
                drawPiece(p, t, {
                    selected: p.id === selectedId && mode === 'edit',
                    invalid: drag && drag.p === p && !validSpot(p.x, p.y),
                });
            }
            if (mode === 'edit' && placing && pointer) {
                const ghost = { id: -1, type: placing, x: pointer.x, y: pointer.y, angle: PIECES[placing].angle };
                drawPiece(ghost, 0, { alpha: 0.55, invalid: !validSpot(pointer.x, pointer.y) });
            }
            drawTrail();
            drawBall();
            drawConfetti(dt);
            requestAnimationFrame(frame);
        }

        renderPanel();
        requestAnimationFrame(frame);
    }
})(typeof window !== 'undefined' ? window : globalThis);

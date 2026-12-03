/*
 * Drop-Golf (www.drop-golf.com): a daily physics puzzle.
 *
 * The course is three sections tall. Between sections sits a bar with a small
 * gap. The ball can bounce and roll along a bar; if it finds the gap it keeps
 * going, but if it comes to rest on the bar the stroke is over. That bar's gap
 * then widens a little, and the next drop starts from the top again.
 * (Older replays used bars as checkpoints; the sim still supports that through
 * opts.start / opts.cleared so those links keep playing as recorded.)
 *
 * Everything (course, obstacles, inventory) is generated from the date, and
 * physics runs at a fixed timestep, so the same layout always gives the same
 * shot for everyone.
 */
(function (root) {
    'use strict';

    // ================================================================ constants
    const W = 400, SECTION_H = 720, SECTIONS = 3, H = SECTION_H * SECTIONS;
    const BALL_R = 8;
    const GRAVITY = 900;
    const DT = 1 / 240;
    const MAX_SPEED = 1100;
    const MAX_TIME = 30;
    const STILL_SPEED = 14, STILL_TIME = 1.2;
    const BAR_REST_TIME = 0.4;    // how long the ball must sit still on a bar to end the stroke there
    const EPOCH_UTC = Date.UTC(2026, 10, 25);
    const PAR = 4;
    const GAP_W = 44, BAR_THICK = 4;
    // Each time the ball comes to rest on a bar, that bar's gap grows by GAP_GROW
    // (half on each side, so it stays centred), up to GAP_MAX.
    const GAP_GROW = 40, GAP_MAX = 300;
    const gapWidth = widened => Math.min(GAP_MAX, GAP_W + GAP_GROW * (widened || 0));
    const CURVE_R = 48;
    const STAR_R = 11;
    const FAN = { len: 160, width: 46, force: 2350 };

    const PIECES = {
        ramp:    { name: 'Ramp',    desc: 'Redirects the ball',    len: 90, thick: 4, rotatable: true,  angle: 25,  e: 0.35, fric: 0.0015, color: '#e0a458' },
        curve:   { name: 'Curve',   desc: 'Bends the ball’s path', thick: 4, rotatable: true,  angle: 0,   e: 0.3,  fric: 0.001,  color: '#f4a261' },
        bumper:  { name: 'Bumper',  desc: 'Kicks the ball away',   r: 15,             rotatable: false, angle: 0,   e: 0.9,  kick: 430,     color: '#ef476f' },
        spring:  { name: 'Spring',  desc: 'Launches the ball',     len: 44, thick: 5, rotatable: true,  angle: 0,   launch: 680,           color: '#ffd166' },
        mover:   { name: 'Mover',   desc: 'Slides side to side',   len: 70, thick: 5, rotatable: true,  angle: 0,   e: 0.4,  fric: 0.0015, amp: 50, period: 2.4, color: '#4cc9f0' },
        booster: { name: 'Booster', desc: 'Speeds the ball along', len: 70, thick: 4, rotatable: true,  angle: 0,   e: 0.2,  grip: 0.12, speed: 620, color: '#06d6a0' },
        fan:     { name: 'Fan',     desc: 'Blows the ball',        r: 10,             rotatable: true,  angle: -90, e: 0.3,                  color: '#ced4da' },
        portal:  { name: 'Portal',  desc: 'Teleports the ball',    r: 14, range: 180, rotatable: false, angle: 0, color: '#9b5de5', color2: '#f15bb5' },
        spinner: { name: 'Spinner', desc: 'Spins and swats the ball', len: 80, thick: 4, rotatable: true, angle: 0, omega: 2.4, e: 0.5, fric: 0.002, color: '#ff9f1c' },
        gwell:   { name: 'Gravity well', desc: 'Pulls the ball in', r: 9, field: 110, force: 4200, rotatable: false, angle: 0, color: '#7b61ff' },
        antigrav:{ name: 'Anti-gravity', desc: 'Makes the ball float up', r: 10, field: 65, lift: 2.2, rotatable: false, angle: 0, color: '#4ee0c1' },
    };
    const PIECE_ORDER = ['ramp', 'curve', 'bumper', 'spring', 'mover', 'booster', 'fan', 'portal', 'spinner', 'gwell', 'antigrav'];

    // ================================================================ helpers
    // Deterministic maths. Browsers may round Math.sin/cos/hypot slightly differently,
    // and in a bouncy simulation a last-digit difference can grow into a different
    // shot. These use only + - * / and sqrt, which IEEE-754 makes bit-identical in
    // every engine, so courses and replays come out the same on every device.
    const HALF_PI_HI = 1.5707963267341256, HALF_PI_LO = 6.077100506506192e-11;
    function dsincos(x, wantCos) {
        const k = Math.round(x * 0.6366197723675814);         // nearest multiple of pi/2
        const r = (x - k * HALF_PI_HI) - k * HALF_PI_LO;       // |r| <= pi/4
        const r2 = r * r;
        const s = r + r * r2 * (-1 / 6 + r2 * (1 / 120 + r2 * (-1 / 5040 + r2 * (1 / 362880 + r2 * (-1 / 39916800 + r2 * (1 / 6227020800))))));
        const c = 1 + r2 * (-0.5 + r2 * (1 / 24 + r2 * (-1 / 720 + r2 * (1 / 40320 + r2 * (-1 / 3628800 + r2 * (1 / 479001600 + r2 * (-1 / 87178291200)))))));
        const q = (((k + (wantCos ? 1 : 0)) % 4) + 4) % 4;
        return q === 0 ? s : q === 1 ? c : q === 2 ? -s : -c;
    }
    const dsin = x => dsincos(x, false);
    const dcos = x => dsincos(x, true);
    const hyp = (x, y) => Math.sqrt(x * x + y * y);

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

    // Inverse of puzzleNumber: hole #n -> its date key. Because each course is
    // generated from its date, any past hole can be rebuilt from its number.
    function keyForNumber(n) {
        const d = new Date(EPOCH_UTC + (n - 1) * 86400000);
        const pad = v => String(v).padStart(2, '0');
        return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
    }

    function distToSeg(px, py, ax, ay, bx, by) {
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        return hyp(px - (ax + t * dx), py - (ay + t * dy));
    }

    const rad = deg => deg * Math.PI / 180;

    function segEnds(p, len, offX) {
        const a = rad(p.angle);
        const hx = dcos(a) * len / 2, hy = dsin(a) * len / 2;
        const x = p.x + (offX || 0);
        return { ax: x - hx, ay: p.y - hy, bx: x + hx, by: p.y + hy };
    }

    function moverOffset(t) {
        const d = PIECES.mover, w = 2 * Math.PI / d.period;
        return { dx: d.amp * dsin(w * t), vx: d.amp * w * dcos(w * t) };
    }

    // Quarter-circle arc, centred on the piece position. At angle 0 it catches
    // a falling ball and sends it out to the left.
    function curvePoints(p) {
        const a = rad(p.angle), ca = dcos(a), sa = dsin(a), R = CURVE_R, pts = [];
        for (let i = 0; i <= 6; i++) {
            const th = i / 6 * Math.PI / 2;
            const lx = R * dcos(th) - R / 2, ly = R * dsin(th) - R / 2;
            pts.push([p.x + lx * ca - ly * sa, p.y + lx * sa + ly * ca]);
        }
        return pts;
    }

    function handleLocal(type) {
        if (type === 'curve') return [CURVE_R / 2 + 16, -CURVE_R / 2];
        if (type === 'fan') return [28, 0];
        return [PIECES[type].len / 2 + 16, 0];
    }

    function handlePos(p) {
        const [lx, ly] = handleLocal(p.type), a = rad(p.angle);
        return { x: p.x + lx * dcos(a) - ly * dsin(a), y: p.y + lx * dsin(a) + ly * dcos(a) };
    }

    function spinnerEnds(sp, t) {
        const a = sp.a0 + sp.omega * t, hx = dcos(a) * sp.len / 2, hy = dsin(a) * sp.len / 2;
        return { ax: sp.x - hx, ay: sp.y - hy, bx: sp.x + hx, by: sp.y + hy };
    }

    // ================================================================ level generation
    // Courses are a pure function of the date: the same date always rebuilds the
    // same course, which is what makes the archive work without a database.
    // Caution: changing the generator OR the physics (the empty-course check below
    // runs a simulation) changes past holes too. If you want past holes frozen,
    // keep the old generator around and pick it by hole number.
    //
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
        const rng = mulberry32(hashStr('gravity-golf-v2/' + key + (attempt ? '/' + attempt : '')));
        const rand = (a, b) => a + rng() * (b - a);
        const randInt = (a, b) => Math.floor(rand(a, b + 1));
        const sign = () => (rng() < 0.5 ? -1 : 1);

        const drop = { x: Math.round(rand(60, 340)), y: 34 };

        // Checkpoint bars: each gap sits well to the side of the one above it.
        const bars = [];
        let prevX = drop.x;
        for (let i = 1; i < SECTIONS; i++) {
            let gx = rand(50, 350);
            for (let k = 0; k < 30 && Math.abs(gx - prevX) < 90; k++) gx = rand(50, 350);
            bars.push({ y: i * SECTION_H, gapX: Math.round(gx) });
            prevX = gx;
        }

        let gx = rand(70, 330);
        for (let k = 0; k < 30 && Math.abs(gx - prevX) < 110; k++) gx = rand(70, 330);
        const green = { x: gx, y: rand(H - 130, H - 70), half: 56, cup: 14, depth: 22 };

        // Occupancy map, so obstacles keep clear of each other and of key spots.
        const occ = [];
        const clearance = (x, y) => {
            let m = Infinity;
            for (const o of occ) {
                const d = o.seg ? distToSeg(x, y, o.seg.ax, o.seg.ay, o.seg.bx, o.seg.by) - o.r : hyp(x - o.x, y - o.y) - o.r;
                if (d < m) m = d;
            }
            return m;
        };
        const segClearance = s => {
            let m = Infinity;
            for (let i = 0; i <= 4; i++) { const t = i / 4; m = Math.min(m, clearance(s.ax + (s.bx - s.ax) * t, s.ay + (s.by - s.ay) * t)); }
            return m;
        };
        const makeSeg = (x, y, len, angDeg) => {
            const a = rad(angDeg), hx = dcos(a) * len / 2, hy = dsin(a) * len / 2;
            return { ax: x - hx, ay: y - hy, bx: x + hx, by: y + hy };
        };
        const inside = s => Math.min(s.ax, s.bx) >= 14 && Math.max(s.ax, s.bx) <= W - 14;

        occ.push({ x: drop.x, y: drop.y + 20, r: 60 });
        for (const b of bars) {
            occ.push({ x: b.gapX, y: b.y - 50, r: 50 });
            occ.push({ x: b.gapX, y: b.y + 40, r: 45 });
        }
        occ.push({ x: green.x, y: green.y - 30, r: 85 });

        const shelves = [], pegs = [], spinners = [], conveyors = [], ponds = [], portals = [];
        let portalUsed = false;

        for (let s = 0; s < SECTIONS; s++) {
            const top = s * SECTION_H;
            const yMin = top + (s === 0 ? 110 : 70);
            const yMax = s < SECTIONS - 1 ? top + SECTION_H - 50 : H - 60;

            const kinds = ['spinner', 'conveyor', 'pond'];
            if (!portalUsed && rng() < 0.5) kinds.push('portal');
            for (let i = kinds.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
            const nSpecial = s === 0 ? 1 : randInt(1, 2);

            for (const kind of kinds.slice(0, nSpecial)) {
                for (let tries = 0; tries < 80; tries++) {
                    if (kind === 'spinner') {
                        const len = rand(80, 105), x = rand(70, 330), y = rand(yMin + 20, yMax - 20);
                        if (clearance(x, y) < len / 2 + 22) continue;
                        spinners.push({ x, y, len, a0: rand(0, Math.PI), omega: sign() * rand(1.0, 1.8) });
                        occ.push({ x, y, r: len / 2 + 6 });
                        break;
                    }
                    if (kind === 'conveyor') {
                        const seg = makeSeg(rand(60, 340), rand(yMin, yMax), rand(100, 140), rand(-12, 12));
                        if (!inside(seg) || segClearance(seg) < 34) continue;
                        conveyors.push(Object.assign(seg, { speed: sign() * rand(170, 280) }));
                        occ.push({ seg, r: 10 });
                        break;
                    }
                    if (kind === 'pond') {
                        const w = rand(60, 90), h = 18, cx = rand(w / 2 + 16, W - w / 2 - 16), cy = rand(yMin, yMax);
                        if (clearance(cx, cy) < w / 2 + 24) continue;
                        ponds.push({ x: cx - w / 2, y: cy - h / 2, w, h });
                        occ.push({ x: cx, y: cy, r: w / 2 + 8 });
                        break;
                    }
                    if (kind === 'portal') {
                        const ax = rand(40, 360), ay = rand(yMin, yMax), bx = rand(40, 360), by = rand(yMin, yMax);
                        if (hyp(ax - bx, ay - by) < 220 || clearance(ax, ay) < 40 || clearance(bx, by) < 40) continue;
                        portals.push({ ax, ay, bx, by });
                        occ.push({ x: ax, y: ay, r: 30 }, { x: bx, y: by, r: 30 });
                        portalUsed = true;
                        break;
                    }
                }
            }

            const nShelves = randInt(2, 3);
            for (let tries = 0, n = 0; n < nShelves && tries < 150; tries++) {
                const seg = makeSeg(rand(40, 360), rand(yMin, yMax), rand(50, 110), rand(-38, 38));
                if (!inside(seg) || segClearance(seg) < 30) continue;
                shelves.push(seg);
                occ.push({ seg, r: 8 });
                n++;
            }

            const nPegs = randInt(4, 8);
            for (let tries = 0, n = 0; n < nPegs && tries < 200; tries++) {
                const x = rand(25, 375), y = rand(yMin, yMax);
                if (clearance(x, y) < 26) continue;
                pegs.push({ x, y, r: 6 });
                occ.push({ x, y, r: 8 });
                n++;
            }
        }

        // Ramps and curves are unlimited. (Their old random counts are still drawn, so the
        // rng sequence, and with it every course and star position, stays the same.)
        rng(); rng();
        const inventory = {
            ramp: Infinity,
            curve: Infinity,
            bumper: 1 + (rng() < 0.5 ? 1 : 0),
            // every other piece type, one each, every day
            spring: 1, mover: 1, booster: 1, fan: 1, portal: 1, spinner: 1, gwell: 1, antigrav: 1,
        };

        // Bonus star in section 2 or 3, clear of obstacles. Drawn last so the rest of
        // every course (including past holes) stays exactly as it was.
        let star = null;
        const starSec = rng() < 0.5 ? 1 : 2;
        const starTop = starSec * SECTION_H + 80, starBottom = starSec === SECTIONS - 1 ? H - 120 : (starSec + 1) * SECTION_H - 80;
        for (let tries = 0; tries < 200 && !star; tries++) {
            const x = rand(40, 360), y = rand(starTop, starBottom);
            if (clearance(x, y) > 28 || tries === 199) star = { x: Math.round(x), y: Math.round(y), section: starSec };
        }

        return { key, number: puzzleNumber(key), drop, bars, green, shelves, pegs, spinners, conveyors, ponds, portals, star, inventory, par: PAR };
    }

    // ================================================================ physics
    function courseColliders(level, cleared, gaps) {
        const out = [];
        const seg = (s, props) => out.push(Object.assign({ kind: 'seg', ax: s.ax, ay: s.ay, bx: s.bx, by: s.by }, props));

        for (const s of level.shelves) seg(s, { thick: 4, e: 0.4, fric: 0.0015 });
        for (const p of level.pegs) out.push({ kind: 'circle', x: p.x, y: p.y, r: p.r, e: 0.55 });
        for (const c of level.conveyors) {
            const len = hyp(c.bx - c.ax, c.by - c.ay);
            seg(c, { thick: 5, e: 0.2, fric: 0.06, svx: (c.bx - c.ax) / len * c.speed, svy: (c.by - c.ay) / len * c.speed });
        }
        for (const p of level.ponds) {
            const rim = { thick: 3, e: 0.3, fric: 0.002 };
            seg({ ax: p.x, ay: p.y, bx: p.x, by: p.y + p.h }, rim);
            seg({ ax: p.x, ay: p.y + p.h, bx: p.x + p.w, by: p.y + p.h }, rim);
            seg({ ax: p.x + p.w, ay: p.y + p.h, bx: p.x + p.w, by: p.y }, rim);
        }
        level.bars.forEach((b, i) => {
            if (cleared.includes(i)) return;
            const props = { thick: BAR_THICK, e: 0.3, fric: 0.01, bar: i };
            const half = gapWidth(gaps && gaps[i]) / 2, l = b.gapX - half, r = b.gapX + half;
            if (l > -20) seg({ ax: -20, ay: b.y, bx: l, by: b.y }, props);
            if (r < W + 20) seg({ ax: r, ay: b.y, bx: W + 20, by: b.y }, props);
        });

        const g = level.green, c = g.cup, y = g.y;
        const gm = { thick: 3, e: 0.25, fric: 0.004 };
        seg({ ax: g.x - g.half, ay: y - 5, bx: g.x - c, by: y }, gm);      // green slopes gently into the cup
        seg({ ax: g.x + c, ay: y, bx: g.x + g.half, by: y - 5 }, gm);
        seg({ ax: g.x - c, ay: y, bx: g.x - c, by: y + g.depth }, gm);
        seg({ ax: g.x - c, ay: y + g.depth, bx: g.x + c, by: y + g.depth }, gm);
        seg({ ax: g.x + c, ay: y + g.depth, bx: g.x + c, by: y }, gm);
        return out;
    }

    function pieceColliders(p, t) {
        const d = PIECES[p.type];
        const seg = (s, props) => Object.assign({ kind: 'seg', id: p.id }, s, props);
        switch (p.type) {
            case 'bumper': return [{ kind: 'circle', x: p.x, y: p.y, r: d.r, e: d.e, kick: d.kick, id: p.id }];
            case 'fan': return [{ kind: 'circle', x: p.x, y: p.y, r: d.r, e: d.e, id: p.id }];
            case 'ramp': return [seg(segEnds(p, d.len), { thick: d.thick, e: d.e, fric: d.fric })];
            case 'spring': return [seg(segEnds(p, d.len), { thick: d.thick, launch: d.launch })];
            case 'curve': {
                const pts = curvePoints(p), out = [];
                for (let i = 1; i < pts.length; i++) {
                    out.push(seg({ ax: pts[i - 1][0], ay: pts[i - 1][1], bx: pts[i][0], by: pts[i][1] }, { thick: d.thick, e: d.e, fric: d.fric }));
                }
                return out;
            }
            case 'mover': {
                const m = moverOffset(t);
                return [seg(segEnds(p, d.len, m.dx), { thick: d.thick, e: d.e, fric: d.fric, svx: m.vx })];
            }
            case 'booster': {
                const a = rad(p.angle);
                return [seg(segEnds(p, d.len), { thick: d.thick, e: d.e, fric: d.grip, svx: dcos(a) * d.speed, svy: dsin(a) * d.speed })];
            }
        }
        return [];
    }

    function collide(b, c, sim) {
        let nx, ny, d, minD, px, py;
        if (c.kind === 'circle') {
            px = c.x; py = c.y;
            nx = b.x - c.x; ny = b.y - c.y; d = hyp(nx, ny);
            minD = BALL_R + c.r;
            if (d >= minD || d < 1e-6) return;
            nx /= d; ny /= d;
            b.x = c.x + nx * minD; b.y = c.y + ny * minD;
        } else {
            const dx = c.bx - c.ax, dy = c.by - c.ay;
            let t = ((b.x - c.ax) * dx + (b.y - c.ay) * dy) / (dx * dx + dy * dy);
            t = Math.max(0, Math.min(1, t));
            px = c.ax + t * dx; py = c.ay + t * dy;
            nx = b.x - px; ny = b.y - py; d = hyp(nx, ny);
            minD = BALL_R + c.thick;
            if (d >= minD || d < 1e-6) return;
            nx /= d; ny /= d;
            b.x = px + nx * minD; b.y = py + ny * minD;
        }

        // Remember when the ball is sitting on top of a checkpoint bar; step()
        // turns that into a checkpoint once the ball comes to rest there.
        if (c.bar != null && ny < -0.5 && sim) { sim.barContact = c.bar; sim.barStep = sim.steps; }
        if (sim && sim.touched && c.id != null) sim.touched[c.id] = true;      // for the build preview

        let svx = c.svx || 0, svy = c.svy || 0;
        if (c.omega) { svx = -c.omega * (py - c.cy); svy = c.omega * (px - c.cx); }
        const rvx = b.vx - svx, rvy = b.vy - svy;
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) return;

        const tx = -ny, ty = nx;
        const vt = (rvx * tx + rvy * ty) * (1 - (c.fric || 0));
        let out;
        if (c.launch) out = c.launch;
        else {
            out = -vn * c.e;
            if (out < 25) out = 0;               // kill micro-bounces so the ball can roll
            if (c.kick) out = Math.max(out, c.kick);
        }
        b.vx = svx + nx * out + tx * vt;
        b.vy = svy + ny * out + ty * vt;
        if (sim && c.id != null && (c.kick || c.launch)) sim.hits[c.id] = sim.t;
        // events for sound/vibration (only when the caller asked for them)
        if (sim && sim.events) {
            const kind = c.kick ? 'bumper' : c.launch ? 'spring' : c.bar != null ? 'bar' : 'hit';
            if (kind === 'bumper' || kind === 'spring' || -vn > 70) sim.events.push({ kind, v: -vn });
        }
    }

    function createSim(level, placed, opts) {
        opts = opts || {};
        const start = opts.start || level.drop;
        const cleared = (opts.cleared || []).slice();
        const gaps = (opts.gaps || []).slice();
        const colliders = courseColliders(level, cleared, gaps);
        const movers = [], fans = [], wells = [], antis = [];
        const spinners = level.spinners.slice(), portals = level.portals.slice();
        for (const p of placed) {
            switch (p.type) {
                case 'mover': movers.push(p); break;
                case 'spinner': spinners.push({ x: p.x, y: p.y, len: PIECES.spinner.len, a0: rad(p.angle), omega: (p.dir || 1) * PIECES.spinner.omega, id: p.id }); break;
                case 'portal': portals.push({ ax: p.x, ay: p.y, bx: p.x2, by: p.y2, id: p.id }); break;
                case 'gwell': wells.push(p); break;
                case 'antigrav': antis.push(p); break;
                default:
                    colliders.push(...pieceColliders(p, 0));
                    if (p.type === 'fan') fans.push({ x: p.x, y: p.y, dx: dcos(rad(p.angle)), dy: dsin(rad(p.angle)), id: p.id });
            }
        }
        return {
            level, colliders, movers, fans, wells, antis, spinners, portals, cleared, gaps,
            ball: { x: start.x, y: start.y, vx: 0, vy: 0 },
            t: 0, still: 0, steps: 0, hits: {}, passed: [], portalReady: 0, portalLock: null,
            status: 'running', checkpoint: null, barContact: null, barStep: -99, star: false,
            usedPortal: false, events: opts.events ? [] : null,
            touched: opts.touched ? {} : null,      // ids of placed pieces the ball met (preview only)
        };
    }

    function step(sim) {
        if (sim.status !== 'running') return;
        const b = sim.ball, level = sim.level;
        const prevY = b.y;

        b.vy += GRAVITY * DT;
        for (const f of sim.fans) {
            const dx = b.x - f.x, dy = b.y - f.y;
            const along = dx * f.dx + dy * f.dy;
            if (along > 0 && along < FAN.len && Math.abs(-dx * f.dy + dy * f.dx) < FAN.width / 2) {
                const k = FAN.force * (1 - 0.6 * along / FAN.len);
                b.vx += f.dx * k * DT; b.vy += f.dy * k * DT;
                if (sim.touched) sim.touched[f.id] = true;
            }
        }
        for (const w of sim.wells) {                       // pull toward the centre, strongest near it
            const dx = w.x - b.x, dy = w.y - b.y, d = hyp(dx, dy), gw = PIECES.gwell;
            if (d < gw.field && d > 1) { const a = gw.force * (1 - d / gw.field); b.vx += dx / d * a * DT; b.vy += dy / d * a * DT; if (sim.touched) sim.touched[w.id] = true; }
        }
        for (const a of sim.antis) {                       // gravity reversed inside the bubble, with a little drag
            const ag = PIECES.antigrav;
            if (hyp(b.x - a.x, b.y - a.y) < ag.field) { b.vy -= GRAVITY * ag.lift * DT; b.vx *= 0.996; b.vy *= 0.996; if (sim.touched) sim.touched[a.id] = true; }
        }
        const sp = hyp(b.vx, b.vy);
        if (sp > MAX_SPEED) { b.vx *= MAX_SPEED / sp; b.vy *= MAX_SPEED / sp; }
        b.x += b.vx * DT; b.y += b.vy * DT;

        const dyn = [];
        for (const p of sim.movers) dyn.push(...pieceColliders(p, sim.t));
        for (const s of sim.spinners) {
            dyn.push(Object.assign({ kind: 'seg', thick: 4, e: 0.5, fric: 0.002, omega: s.omega, cx: s.x, cy: s.y, id: s.id }, spinnerEnds(s, sim.t)));
        }
        for (let pass = 0; pass < 2; pass++) {
            for (const c of sim.colliders) collide(b, c, sim);
            for (const c of dyn) collide(b, c, sim);
            if (sim.status !== 'running') return;
        }

        if (b.x < BALL_R) { b.x = BALL_R; if (b.vx < 0) b.vx = -b.vx * 0.5; }
        if (b.x > W - BALL_R) { b.x = W - BALL_R; if (b.vx > 0) b.vx = -b.vx * 0.5; }
        if (b.y < BALL_R) { b.y = BALL_R; if (b.vy < 0) b.vy = -b.vy * 0.5; }

        // A portal that just fired stays shut until the ball has left both of its rings,
        // so a ball that lands on (or rests at) the far end isn't sent straight back.
        const lock = sim.portalLock;
        if (lock && hyp(b.x - lock.ax, b.y - lock.ay) >= 12 && hyp(b.x - lock.bx, b.y - lock.by) >= 12) sim.portalLock = null;
        if (sim.t >= sim.portalReady) {
            for (const pt of sim.portals) {
                if (pt === sim.portalLock) continue;
                // Course portals (no id) work both ways; a placed portal goes from its entrance to its exit only.
                const twoWay = pt.id == null;
                let tx = null, ty = null;
                if (hyp(b.x - pt.ax, b.y - pt.ay) < 12) { tx = pt.bx; ty = pt.by; }
                else if (twoWay && hyp(b.x - pt.bx, b.y - pt.by) < 12) { tx = pt.ax; ty = pt.ay; }
                if (tx !== null) {
                    b.x = tx; b.y = ty;
                    sim.portalReady = sim.t + 0.4;
                    sim.portalLock = pt;
                    sim.usedPortal = true;
                    if (sim.touched && pt.id != null) sim.touched[pt.id] = true;
                    if (sim.events) sim.events.push({ kind: 'portal' });
                    break;
                }
            }
        }

        sim.t += DT; sim.steps++;

        // bonus star: touching it collects it; it doesn't affect the ball
        const st = level.star;
        if (st && !sim.star && hyp(b.x - st.x, b.y - st.y) < BALL_R + STAR_R) sim.star = true;

        for (const p of level.ponds) {
            if (b.x > p.x + 3 && b.x < p.x + p.w - 3 && b.y > p.y + 4 && b.y < p.y + p.h) { sim.status = 'splash'; return; }
        }
        level.bars.forEach((bar, i) => {
            if (!sim.cleared.includes(i) && !sim.passed.includes(i) && prevY < bar.y && b.y >= bar.y) sim.passed.push(i);
        });

        const g = level.green;
        if (Math.abs(b.x - g.x) < g.cup && b.y > g.y + 2 && b.y < g.y + g.depth + 4) { sim.status = 'holed'; return; }
        if (b.y > H + BALL_R * 2) { sim.status = 'out'; return; }
        sim.still = hyp(b.vx, b.vy) < STILL_SPEED ? sim.still + DT : 0;
        const onBar = sim.barContact != null && sim.steps - sim.barStep <= 2;
        if (onBar && sim.still > BAR_REST_TIME) {
            sim.status = 'checkpoint';
            sim.checkpoint = { x: b.x, bar: sim.barContact };
            b.vx = 0; b.vy = 0;
        }
        else if (sim.still > STILL_TIME) sim.status = 'stuck';
        else if (sim.t > MAX_TIME) sim.status = 'timeout';
    }

    function simulate(level, placed, opts) {
        const sim = createSim(level, placed, opts);
        while (sim.status === 'running') step(sim);
        return sim;
    }

    // ================================================================ replays
    // A replay is the list of strokes in a round: where each started, which bars were
    // already gone, and the pieces on the course for that drop. The physics is
    // deterministic, so re-running those strokes reproduces the round exactly.
    // Packed into bytes, then base64url, so it fits in a link.
    // Version 2 adds a 1-byte "same as piece k of the previous stroke" reference (high
    // bit set), since most pieces don't move between strokes, and a locked flag.
    // Version 3 adds, per stroke, how many times each bar's gap had been widened.
    // (Shared links now carry only the final stroke, but the format allows more.)
    const REPLAY_VERSION = 3, MAX_REPLAY_SHOTS = 64, MAX_PIECES = 40;
    const pieceSig = p => [p.type, p.x, p.y, p.angle, p.dir || 1, p.x2, p.y2, p.locked ? 1 : 0].join();
    function encodeReplay(hole, totalStrokes, shots) {
        const bytes = [];
        const u8 = v => bytes.push(v & 255);
        const u16 = v => { v = Math.max(0, Math.min(65535, Math.round(v))); bytes.push(v >> 8, v & 255); };
        shots = shots.slice(-MAX_REPLAY_SHOTS);
        u8(REPLAY_VERSION); u16(hole); u8(Math.min(255, totalStrokes)); u8(shots.length);
        let prev = null, prevSigs = [];
        for (const s of shots) {
            u16(s.start.x); u16(s.start.y);
            u8((s.cleared || []).reduce((m, i) => m | (1 << i), 0));
            for (let j = 0; j < SECTIONS - 1; j++) u8(Math.min(255, (s.gaps && s.gaps[j]) || 0));
            const placed = s.placed.slice(0, MAX_PIECES), sigs = placed.map(pieceSig), sig = sigs.join('|');
            if (sig === prev) { u8(255); continue; }          // same layout as the previous stroke
            u8(placed.length);
            placed.forEach((p, k) => {
                const j = prevSigs.indexOf(sigs[k]);
                if (j >= 0 && j < 128) { u8(0x80 | j); return; }
                u8(PIECE_ORDER.indexOf(p.type));
                u16(p.x); u16(p.y); u16(p.angle + 32768);
                u8(((p.dir || 1) < 0 ? 1 : 0) | (p.locked ? 2 : 0));
                if (p.type === 'portal') { u16(p.x2); u16(p.y2); }
            });
            prev = sig; prevSigs = sigs;
        }
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    // Throws on anything malformed (links come from other people).
    function decodeReplay(str) {
        const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
        let i = 0;
        const u8 = () => { if (i >= bin.length) throw new Error('replay too short'); return bin.charCodeAt(i++); };
        const u16 = () => (u8() << 8) | u8();
        const inX = v => { if (v > W) throw new Error('bad x'); return v; };
        const inY = v => { if (v > H) throw new Error('bad y'); return v; };
        const version = u8();
        if (version < 1 || version > 3) throw new Error('unknown replay version');
        const hole = u16(), total = u8(), n = u8();
        if (!n || n > MAX_REPLAY_SHOTS) throw new Error('bad stroke count');
        const shots = [];
        let prev = null;
        for (let k = 0; k < n; k++) {
            const start = { x: inX(u16()), y: inY(u16()) };
            const mask = u8(), cleared = [];
            for (let j = 0; j < SECTIONS - 1; j++) if (mask & (1 << j)) cleared.push(j);
            const gaps = [];
            if (version >= 3) for (let j = 0; j < SECTIONS - 1; j++) gaps.push(u8());
            const count = u8();
            let placed;
            if (count === 255) {
                if (!prev) throw new Error('nothing to repeat');
                placed = prev.map(p => Object.assign({}, p));
            } else {
                if (count > 64) throw new Error('too many pieces');
                placed = [];
                for (let q = 0; q < count; q++) {
                    const b = u8();
                    if (version >= 2 && b & 0x80) {
                        const src = prev && prev[b & 127];
                        if (!src) throw new Error('bad piece reference');
                        placed.push(Object.assign({}, src, { id: q + 1 }));
                        continue;
                    }
                    const type = PIECE_ORDER[b];
                    if (!type) throw new Error('bad piece');
                    const p = { id: q + 1, type, x: inX(u16()), y: inY(u16()), angle: u16() - 32768 };
                    if (p.angle < -360 || p.angle > 360) throw new Error('bad angle');
                    const flags = u8();
                    if (type === 'spinner') p.dir = flags & 1 ? -1 : 1;
                    if (flags & 2) p.locked = true;
                    if (type === 'portal') { p.x2 = inX(u16()); p.y2 = inY(u16()); }
                    placed.push(p);
                }
            }
            prev = placed;
            shots.push({ start, cleared, gaps, placed });
        }
        return { hole, total: Math.max(total, n), shots };
    }

    // ================================================================ ball skins (cosmetic)
    // Each skin draws a ball of radius r at (x, y). rot is the rolling angle; (vx, vy)
    // is the velocity (the eyeball looks where it's going); t is the clock for sparkles.
    // Sizes are relative to r, so the same drawing works on the course and in previews.
    const TAU = Math.PI * 2;
    function skinBody(c, x, y, r, inner, outer) {
        const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
        g.addColorStop(0, inner); g.addColorStop(1, outer);
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
    }
    function skinGloss(c, x, y, r, a) {
        c.fillStyle = 'rgba(255,255,255,' + (a == null ? 0.35 : a) + ')';
        c.beginPath(); c.ellipse(x - r * 0.35, y - r * 0.42, r * 0.32, r * 0.2, -0.6, 0, TAU); c.fill();
    }
    function skinRim(c, x, y, r, col) {
        c.strokeStyle = col || 'rgba(0,0,0,0.35)'; c.lineWidth = Math.max(0.8, r * 0.09);
        c.beginPath(); c.arc(x, y, r, 0, TAU); c.stroke();
    }
    // run fn in the ball's rotated local frame, clipped to the ball
    function skinLocal(c, x, y, r, rot, fn) {
        c.save();
        c.beginPath(); c.arc(x, y, r, 0, TAU); c.clip();
        c.translate(x, y); c.rotate(rot);
        fn();
        c.restore();
    }
    function sparkle(c, x, y, s, a) {
        if (a <= 0) return;
        c.save();
        c.fillStyle = 'rgba(255,255,255,' + a.toFixed(2) + ')';
        c.beginPath();
        c.moveTo(x, y - s); c.quadraticCurveTo(x, y, x + s, y); c.quadraticCurveTo(x, y, x, y + s);
        c.quadraticCurveTo(x, y, x - s, y); c.quadraticCurveTo(x, y, x, y - s);
        c.fill();
        c.restore();
    }
    function seams(c, r, color, width, stitches) {
        c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'round';
        for (const side of [-1, 1]) {
            const cx = side * r * 1.3, a0 = side < 0 ? -0.75 : Math.PI - 0.75, a1 = a0 + 1.5;
            c.beginPath(); c.arc(cx, 0, r * 0.95, a0, a1); c.stroke();
            if (stitches) {
                c.lineWidth = width * 0.6;
                for (let a = a0 + 0.12; a < a1; a += 0.24) {
                    const px = cx + Math.cos(a) * r * 0.95, py = Math.sin(a) * r * 0.95, nx = Math.cos(a), ny = Math.sin(a);
                    c.beginPath(); c.moveTo(px - nx * r * 0.12 - ny * r * 0.06, py - ny * r * 0.12 + nx * r * 0.06);
                    c.lineTo(px + nx * r * 0.12 + ny * r * 0.06, py + ny * r * 0.12 - nx * r * 0.06); c.stroke();
                }
                c.lineWidth = width;
            }
        }
    }

    const BALL_SKINS = [
        { id: 'classic', name: 'Classic', stars: 0, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#ffffff', '#c9d3d9');
            skinLocal(c, x, y, r, rot, () => {
                c.fillStyle = 'rgba(0,0,0,0.09)';
                for (const [dx, dy] of [[-0.4, -0.1], [0.1, -0.45], [0.45, 0.05], [0.05, 0.4], [-0.35, 0.4], [-0.05, 0]]) { c.beginPath(); c.arc(dx * r, dy * r, r * 0.11, 0, TAU); c.fill(); }
            });
            skinRim(c, x, y, r);
        } },
        { id: 'baseball', name: 'Baseball', stars: 1, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#fffdf5', '#d8d0bd');
            skinLocal(c, x, y, r, rot, () => seams(c, r, '#d62828', r * 0.11, true));
            skinRim(c, x, y, r);
        } },
        { id: 'tennis', name: 'Tennis ball', stars: 2, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#eef56b', '#a3b51c');
            skinLocal(c, x, y, r, rot, () => seams(c, r, '#ffffff', r * 0.16, false));
            skinRim(c, x, y, r, 'rgba(60,70,0,0.4)');
        } },
        { id: 'eight', name: '8-Ball', stars: 3, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#555555', '#050505');
            skinLocal(c, x, y, r, rot, () => {
                c.fillStyle = '#ffffff'; c.beginPath(); c.arc(r * 0.18, -r * 0.12, r * 0.44, 0, TAU); c.fill();
                c.fillStyle = '#111111'; c.font = '800 ' + (r * 0.62).toFixed(2) + 'px system-ui, sans-serif';
                c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('8', r * 0.18, -r * 0.08);
            });
            skinGloss(c, x, y, r, 0.45);
        } },
        { id: 'beach', name: 'Beach ball', stars: 5, draw(c, x, y, r, rot) {
            const cols = ['#ef476f', '#ffffff', '#118ab2', '#ffffff', '#ffd166', '#ffffff'];
            skinLocal(c, x, y, r, rot, () => {
                cols.forEach((col, i) => { c.fillStyle = col; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, r * 1.05, i * TAU / 6, (i + 1) * TAU / 6); c.closePath(); c.fill(); });
                c.fillStyle = '#ffffff'; c.beginPath(); c.arc(0, 0, r * 0.2, 0, TAU); c.fill();
            });
            const shade = c.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.2, x, y, r);
            shade.addColorStop(0, 'rgba(255,255,255,0)'); shade.addColorStop(1, 'rgba(0,0,0,0.28)');
            c.fillStyle = shade; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
            skinGloss(c, x, y, r);
            skinRim(c, x, y, r, 'rgba(0,0,0,0.25)');
        } },
        { id: 'bowling', name: 'Bowling ball', stars: 7, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#8e5bd1', '#1e1038');
            skinLocal(c, x, y, r, rot, () => {
                c.strokeStyle = 'rgba(220,190,255,0.22)'; c.lineWidth = r * 0.14; c.lineCap = 'round';
                c.beginPath(); c.moveTo(-r, r * 0.2); c.bezierCurveTo(-r * 0.3, -r * 0.6, r * 0.2, r * 0.6, r, -r * 0.3); c.stroke();
                c.fillStyle = '#0b0614';
                for (const [hx, hy, hr] of [[0.05, -0.42, 0.14], [0.4, -0.28, 0.14], [0.3, 0.12, 0.17]]) { c.beginPath(); c.arc(hx * r, hy * r, hr * r, 0, TAU); c.fill(); }
            });
            skinGloss(c, x, y, r, 0.4);
        } },
        { id: 'eyeball', name: 'Eyeball', stars: 10, draw(c, x, y, r, rot, t, vx, vy) {
            skinBody(c, x, y, r, '#ffffff', '#e6d6d6');
            c.save(); c.beginPath(); c.arc(x, y, r, 0, TAU); c.clip();
            c.strokeStyle = 'rgba(200,30,40,0.45)'; c.lineWidth = Math.max(0.5, r * 0.05);
            for (let k = 0; k < 5; k++) {
                const a = k * 1.3 + 0.4;
                c.beginPath(); c.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
                c.quadraticCurveTo(x + Math.cos(a + 0.2) * r * 0.75, y + Math.sin(a + 0.2) * r * 0.75, x + Math.cos(a - 0.1) * r * 0.55, y + Math.sin(a - 0.1) * r * 0.55);
                c.stroke();
            }
            // look where it's going (or a little ahead and down when still)
            let lx = vx || 0, ly = vy || 0, ll = Math.hypot(lx, ly);
            if (ll < 20) { lx = 0.3; ly = 0.6; ll = Math.hypot(lx, ly); }
            const ix = x + lx / ll * r * 0.38, iy = y + ly / ll * r * 0.38;
            const ig = c.createRadialGradient(ix, iy, r * 0.05, ix, iy, r * 0.45);
            ig.addColorStop(0, '#7fd3ff'); ig.addColorStop(1, '#1b6fc2');
            c.fillStyle = ig; c.beginPath(); c.arc(ix, iy, r * 0.43, 0, TAU); c.fill();
            c.fillStyle = '#05080d'; c.beginPath(); c.arc(ix, iy, r * 0.2, 0, TAU); c.fill();
            c.fillStyle = 'rgba(255,255,255,0.9)'; c.beginPath(); c.arc(ix - r * 0.09, iy - r * 0.1, r * 0.07, 0, TAU); c.fill();
            c.restore();
            skinRim(c, x, y, r, 'rgba(120,40,40,0.35)');
        } },
        { id: 'planet', name: 'Planet', stars: 14, draw(c, x, y, r, rot) {
            const ring = (from, to) => {
                c.save(); c.translate(x, y); c.rotate(-0.38);
                c.strokeStyle = 'rgba(244,213,141,0.95)'; c.lineWidth = r * 0.17;
                c.beginPath(); c.ellipse(0, 0, r * 1.6, r * 0.42, 0, from, to); c.stroke();
                c.restore();
            };
            ring(Math.PI, TAU);                                   // back half of the ring
            skinBody(c, x, y, r, '#7fd1ff', '#1d4e89');
            skinLocal(c, x, y, r, rot * 0.5, () => {
                c.fillStyle = 'rgba(92,190,110,0.9)';
                for (const [bx, by, bw, bh] of [[-0.35, -0.3, 0.42, 0.24], [0.35, 0.15, 0.36, 0.28], [-0.2, 0.5, 0.3, 0.16]]) { c.beginPath(); c.ellipse(bx * r, by * r, bw * r, bh * r, 0.4, 0, TAU); c.fill(); }
            });
            skinGloss(c, x, y, r, 0.25);
            ring(0, Math.PI);                                     // front half
        } },
        { id: 'disco', name: 'Disco ball', stars: 18, draw(c, x, y, r, rot, t) {
            skinBody(c, x, y, r, '#f1f3f6', '#6c7684');
            skinLocal(c, x, y, r, 0, () => {
                const tile = r * 0.36, off = ((rot * r * 0.5) % tile + tile) % tile;
                for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) {
                    const tx = i * tile + off - tile / 2, ty = j * tile - tile / 2;
                    const h = Math.sin((i - Math.floor(rot * r * 0.5 / tile)) * 12.9898 + j * 78.233) * 43758.5453;
                    const v = 150 + Math.floor((h - Math.floor(h)) * 105);
                    c.fillStyle = 'rgba(' + v + ',' + v + ',' + (v + 10 > 255 ? 255 : v + 10) + ',0.55)';
                    c.fillRect(tx + r * 0.03, ty + r * 0.03, tile - r * 0.06, tile - r * 0.06);
                }
            });
            skinRim(c, x, y, r, 'rgba(40,50,60,0.45)');
            sparkle(c, x - r * 0.35, y - r * 0.4, r * 0.55, Math.sin(t * 5) * 0.9);
            sparkle(c, x + r * 0.45, y + r * 0.2, r * 0.42, Math.sin(t * 5 + 2.1) * 0.9);
            sparkle(c, x + r * 0.05, y + r * 0.55, r * 0.35, Math.sin(t * 5 + 4.2) * 0.9);
        } },
        { id: 'skull', name: 'Skull', stars: 24, draw(c, x, y, r, rot) {
            skinBody(c, x, y, r, '#fbf5e4', '#c4b58f');
            skinLocal(c, x, y, r, rot, () => {
                c.fillStyle = '#1c140c';
                c.beginPath(); c.ellipse(-r * 0.34, -r * 0.1, r * 0.24, r * 0.28, 0.2, 0, TAU); c.fill();
                c.beginPath(); c.ellipse(r * 0.34, -r * 0.1, r * 0.24, r * 0.28, -0.2, 0, TAU); c.fill();
                c.fillStyle = '#ff3b30';
                c.beginPath(); c.arc(-r * 0.32, -r * 0.06, r * 0.07, 0, TAU); c.fill();
                c.beginPath(); c.arc(r * 0.32, -r * 0.06, r * 0.07, 0, TAU); c.fill();
                c.fillStyle = '#1c140c';
                c.beginPath(); c.moveTo(0, r * 0.12); c.lineTo(-r * 0.1, r * 0.32); c.lineTo(r * 0.1, r * 0.32); c.closePath(); c.fill();
                c.fillRect(-r * 0.36, r * 0.48, r * 0.72, r * 0.08);
                c.strokeStyle = '#1c140c'; c.lineWidth = Math.max(0.5, r * 0.06);
                for (let k = -2; k <= 2; k++) { c.beginPath(); c.moveTo(k * r * 0.14, r * 0.42); c.lineTo(k * r * 0.14, r * 0.66); c.stroke(); }
            });
            skinRim(c, x, y, r, 'rgba(80,60,30,0.45)');
        } },
        { id: 'gold', name: 'Golden ball', stars: 30, draw(c, x, y, r, rot, t) {
            skinBody(c, x, y, r, '#fff6c2', '#b98510');
            skinLocal(c, x, y, r, rot, () => {
                c.fillStyle = 'rgba(140,95,10,0.25)';
                for (const [dx, dy] of [[-0.4, -0.1], [0.1, -0.45], [0.45, 0.05], [0.05, 0.4], [-0.35, 0.4], [-0.05, 0]]) { c.beginPath(); c.arc(dx * r, dy * r, r * 0.11, 0, TAU); c.fill(); }
            });
            skinGloss(c, x, y, r, 0.5);
            skinRim(c, x, y, r, 'rgba(120,80,0,0.6)');
            sparkle(c, x - r * 0.3, y - r * 0.45, r * 0.6, Math.sin(t * 3) * 0.95);
        } },
    ];

    const Core = {
        W, H, SECTION_H, SECTIONS, BALL_R, BAR_THICK, PIECES, PIECE_ORDER, PAR, DT,
        dateKey, puzzleNumber, keyForNumber, generate, createSim, step, simulate, pieceColliders, segEnds, distToSeg,
        BALL_SKINS, dsin, dcos, encodeReplay, decodeReplay, gapWidth,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = Core;
    root.DropGolf = Core;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
        else initUI();
    }

    // ================================================================ sound + vibration
    // All sounds are synthesized with Web Audio (no files). Browsers only allow audio
    // after a tap or key press, so unlock() is called on the first interaction.
    // Vibration uses navigator.vibrate (Android browsers; iPhones don't support it).
    function createFx() {
        const settings = { sound: true, vibrate: true };
        try { Object.assign(settings, JSON.parse(localStorage.getItem('gg-fx')) || {}); } catch { /* defaults */ }
        let ac = null, master = null;
        const last = {};

        function audio() {
            if (!settings.sound) return null;
            if (!ac) {
                const AC = window.AudioContext || window.webkitAudioContext;
                if (!AC) return null;
                ac = new AC();
                master = ac.createGain(); master.gain.value = 0.5; master.connect(ac.destination);
            }
            if (ac.state === 'suspended') ac.resume();
            return ac;
        }
        function tone({ type = 'sine', f0, f1, dur, vol = 0.3, delay = 0 }) {
            const c = audio(); if (!c) return;
            const t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
            o.type = type;
            o.frequency.setValueAtTime(f0, t);
            if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            o.connect(g); g.connect(master);
            o.start(t); o.stop(t + dur + 0.05);
        }
        function noise({ dur, vol = 0.3, freq = 800, delay = 0 }) {
            const c = audio(); if (!c) return;
            const t = c.currentTime + delay, len = Math.ceil(c.sampleRate * dur);
            const buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
            for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
            const src = c.createBufferSource(), filt = c.createBiquadFilter(), g = c.createGain();
            src.buffer = buf; filt.type = 'lowpass'; filt.frequency.value = freq; g.gain.value = vol;
            src.connect(filt); filt.connect(g); g.connect(master);
            src.start(t);
        }
        const buzz = pattern => { if (settings.vibrate && navigator.vibrate) { try { navigator.vibrate(pattern); } catch { /* ignore */ } } };
        const throttle = (k, ms) => { const n = performance.now(); if (last[k] && n - last[k] < ms) return false; last[k] = n; return true; };
        const arp = (freqs, opts) => freqs.forEach((f, i) => tone(Object.assign({ f0: f, delay: i * (opts.step || 0.07) }, opts)));

        const SOUNDS = {
            hit(v) { if (throttle('hit', 45)) tone({ type: 'triangle', f0: 480 + Math.random() * 90, f1: 240, dur: 0.07, vol: Math.min(0.22, 0.03 + v / 3200) }); },
            bar(v) { if (throttle('bar', 60)) { tone({ type: 'square', f0: 880, f1: 640, dur: 0.1, vol: Math.min(0.08, 0.02 + v / 6000) }); tone({ f0: 1320, dur: 0.2, vol: 0.05 }); } },
            bumper() { if (throttle('bumper', 70)) { tone({ f0: 220, f1: 700, dur: 0.16, vol: 0.28 }); buzz(15); } },
            spring() { if (throttle('spring', 90)) { tone({ type: 'sawtooth', f0: 160, f1: 900, dur: 0.22, vol: 0.1 }); buzz(20); } },
            portal() { tone({ f0: 300, f1: 1400, dur: 0.3, vol: 0.16 }); tone({ type: 'triangle', f0: 1400, f1: 300, dur: 0.3, vol: 0.07, delay: 0.05 }); buzz(12); },
            gap() { arp([660, 880, 1175], { type: 'triangle', dur: 0.12, vol: 0.14, step: 0.06 }); buzz(12); },
            checkpoint() { tone({ f0: 523, dur: 0.18, vol: 0.2 }); tone({ f0: 784, dur: 0.32, vol: 0.2, delay: 0.12 }); buzz(30); },
            star() { arp([1319, 1568, 2093, 2637], { dur: 0.25, vol: 0.12, step: 0.06 }); buzz([15, 30, 15]); },
            splash() { noise({ dur: 0.45, vol: 0.5, freq: 900 }); tone({ f0: 300, f1: 110, dur: 0.22, vol: 0.12 }); buzz(45); },
            miss() { tone({ f0: 180, f1: 90, dur: 0.3, vol: 0.18 }); buzz(25); },
            holed() {
                tone({ f0: 150, f1: 70, dur: 0.15, vol: 0.32 });          // the plunk into the cup, then a fanfare
                [523, 659, 784, 1047].forEach((f, i) => tone({ type: 'triangle', f0: f, dur: i === 3 ? 0.55 : 0.25, vol: 0.16, delay: 0.15 + i * 0.1 }));
                buzz([40, 60, 40, 60, 90]);
            },
            achievement() { arp([784, 988, 1175, 1568], { type: 'square', dur: 0.12, vol: 0.05, step: 0.08 }); buzz([20, 40, 20]); },
            click() { tone({ type: 'triangle', f0: 900, f1: 600, dur: 0.04, vol: 0.06 }); buzz(8); },
            drop() { tone({ f0: 700, f1: 300, dur: 0.12, vol: 0.1 }); },
        };
        return {
            settings,
            canVibrate: typeof navigator !== 'undefined' && 'vibrate' in navigator,
            play(name, arg) { const f = SOUNDS[name]; if (f) { try { f(arg); } catch { /* never let audio break the game */ } } },
            unlock() { try { audio(); } catch { /* ignore */ } },
            save() { try { localStorage.setItem('gg-fx', JSON.stringify(settings)); } catch { /* ignore */ } },
        };
    }

    // ================================================================ UI
    function initUI() {
        const canvas = document.getElementById('gg-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const stage = canvas.parentElement;

        const $ = id => document.getElementById(id);
        const els = {
            number: $('gg-number'), par: $('gg-par'), strokes: $('gg-strokes'),
            edit: $('gg-edit'), tray: $('gg-tray'), hint: $('gg-hint'),
            drop: $('gg-drop'), clear: $('gg-clear'), message: $('gg-message'),
            float: $('gg-float'), selectedName: $('gg-selected-name'),
            rotL: $('gg-rot-left'), rotR: $('gg-rot-right'), remove: $('gg-remove'), flip: $('gg-flip'),
            result: $('gg-result'), resultName: $('gg-result-name'), resultDetail: $('gg-result-detail'), resultLog: $('gg-result-log'),
            share: $('gg-share'), replay: $('gg-replay'), countdown: $('gg-countdown'), toast: $('gg-toast'),
            statPlayed: $('gg-stat-played'), statStreak: $('gg-stat-streak'), statMax: $('gg-stat-max'), statAvg: $('gg-stat-avg'),
            help: $('gg-help'), helpBtn: $('gg-help-btn'), helpClose: $('gg-help-close'),
            options: $('gg-options'), optionsBtn: $('gg-options-btn'), optionsClose: $('gg-options-close'),
            note: $('gg-note'), retry: $('gg-retry'), resultFirst: $('gg-result-first'), resultStar: $('gg-result-star'), archiveStars: $('gg-archive-stars'),
            nextWrap: $('gg-next-wrap'), todayLink: $('gg-today-link'),
            prev: $('gg-prev'), next: $('gg-next'),
            archive: $('gg-archive'), archiveBtn: $('gg-archive-btn'), archiveList: $('gg-archive-list'), archiveClose: $('gg-archive-close'),
            ballBtn: $('gg-ball-btn'), balls: $('gg-balls'), ballsGrid: $('gg-balls-grid'), ballsStars: $('gg-balls-stars'), ballsClose: $('gg-balls-close'),
            watch: $('gg-watch'), watchTitle: $('gg-watch-title'), watchDetail: $('gg-watch-detail'), watchAgain: $('gg-watch-again'), watchPlay: $('gg-watch-play'),
            setSound: $('gg-set-sound'), setVibrate: $('gg-set-vibrate'),
            tabBalls: $('gg-tab-balls'), tabAch: $('gg-tab-ach'), paneBalls: $('gg-pane-balls'), paneAch: $('gg-pane-ach'),
            achList: $('gg-ach-list'), achCount: $('gg-ach-count'),
            undo: $('gg-undo'), redo: $('gg-redo'),
            setHard: $('gg-set-hard'), setHardNote: $('gg-set-hard-note'), resultHard: $('gg-result-hard'),
            dist: $('gg-dist'), distN: $('gg-dist-n'),
            pb: $('gg-playback'), pbPlay: $('gg-pb-play'), pbSeek: $('gg-pb-seek'), pbSpeed: $('gg-pb-speed'), pbTime: $('gg-pb-time'),
        };

        const fx = createFx();
        const unlockAudio = () => fx.unlock();
        window.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });
        window.addEventListener('keydown', unlockAudio, { once: true, capture: true });
        // Opening another replay link on the same page only changes the #hash, so reload for it.
        window.addEventListener('hashchange', () => location.reload());

        // Which hole: today's by default, a past one via ?hole=N (rebuilt from its date),
        // or the hole in a shared replay link (#r=...), which is watched, not played.
        const todayKey = dateKey(new Date());
        const todayNum = puzzleNumber(todayKey);
        let watch = null;
        const replayMatch = location.hash.match(/^#r=([A-Za-z0-9_-]+)$/);
        if (replayMatch) {
            try {
                watch = decodeReplay(replayMatch[1]);
                // +1 allows for a friend in a timezone that's already on tomorrow's hole
                if (!(watch.hole >= 1 && watch.hole <= todayNum + 1)) watch = null;
            } catch { watch = null; }
        }
        const reqNum = parseInt(new URLSearchParams(location.search).get('hole'), 10);
        const holeNum = watch ? watch.hole : reqNum >= 1 && reqNum <= todayNum ? reqNum : todayNum;
        const key = keyForNumber(holeNum);
        const isToday = holeNum === todayNum;
        const level = generate(key);
        const SAVE_PREFIX = 'gg2-day-', SAVE_KEY = SAVE_PREFIX + key, STATS_KEY = 'gg-stats';

        const load = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(k)); return v || fallback; } catch { return fallback; } };
        const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } };

        // Watching a replay uses a throwaway in-memory game, so it never touches the
        // viewer's own saved progress on that hole.
        const save = watch
            ? { placed: watch.shots[0].placed, strokes: 0, done: false, start: watch.shots[0].start, cleared: watch.shots[0].cleared.slice(), gaps: watch.shots[0].gaps.slice(), log: [], result: null, round: 1, shots: [] }
            : Object.assign({ placed: [], strokes: 0, done: false, start: null, cleared: [], gaps: [], log: [], result: null, round: 1, shots: [] }, load(SAVE_KEY, {}));
        if (!save.shots) save.shots = [];
        if (!save.gaps) save.gaps = [];
        // save.start / save.cleared are only used to show old checkpoint-style replays.
        // A round saved part-way under the old checkpoint rules restarts from the top
        // (pieces kept, nothing locked).
        if (!watch) {
            if (!save.done) { save.start = null; save.cleared = []; }
            for (const p of save.placed) delete p.locked;
        }
        // Saves from before "Play again" existed: their finished round is the official result.
        if (save.done && !save.result) save.result = { strokes: save.strokes, log: save.log.slice(), finishedAt: save.finishedAt };
        if (!watch) {
            const seen = {};
            save.placed = save.placed.filter(p => PIECES[p.type]
                && (p.type !== 'portal' || (Number.isFinite(p.x2) && Number.isFinite(p.y2)))
                && (seen[p.type] = (seen[p.type] || 0) + 1) <= (level.inventory[p.type] || 0));
        }
        // Hard mode: no trajectory preview and no last-shot line. It's decided when a
        // round starts (nothing placed, no strokes yet), so a layout built with the
        // preview on can't then be dropped "in hard mode". Turning it off mid-round
        // gives up the hard-mode mark for that round.
        const HARD_KEY = 'gg-hard';
        let hardSetting = false;
        try { hardSetting = localStorage.getItem(HARD_KEY) === '1'; } catch { /* ignore */ }
        const freshRound = () => !save.done && save.strokes === 0 && save.placed.length === 0;
        if (!watch && save.hard === undefined) save.hard = hardSetting && freshRound();
        const showGuides = () => !watch && !hardSetting && !save.hard;

        let replayRun = null;            // playing back your own round (display only, never saved)
        const persist = () => { if (!watch && !replayRun) store(SAVE_KEY, save); };

        const holeHref = n => location.pathname + (n >= todayNum ? '' : '?hole=' + n);
        const dateLabel = k => new Date(k + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        const setNav = (a, n, ok) => { if (ok) a.href = holeHref(n); else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); } };
        setNav(els.prev, holeNum - 1, holeNum > 1);
        setNav(els.next, holeNum + 1, !isToday);
        if (!isToday) document.title = 'Drop-Golf: Hole #' + holeNum;

        let mode = watch ? 'watching' : save.done ? 'done' : 'edit';      // edit | running | done | watching
        let sim = null, simKind = null;
        let selectedId = null, gesture = null, activePointer = null, lastPointer = null;
        let trail = [], lastTrail = [], confetti = [];
        let acc = 0, lastFrame = performance.now(), toastTimer = null;
        let nextId = save.placed.reduce((m, p) => Math.max(m, p.id || 0), 0) + 1;

        // viewport: the course is W wide; the camera scrolls vertically
        let cssW = 1, cssH = 1, dpr = 1, scale = 1, viewH = 1, cam = 0, camTarget = null;

        els.number.textContent = '#' + level.number;
        els.par.textContent = level.par;

        const startPos = () => save.start || level.drop;
        const remaining = type => (level.inventory[type] || 0) - save.placed.filter(p => p.type === type).length;
        const selected = () => save.placed.find(p => p.id === selectedId) || null;
        const clampCam = v => Math.max(0, Math.min(H - viewH, v));
        const focusY = y => clampCam(y - viewH * 0.35);

        function resize() {
            const r = stage.getBoundingClientRect();
            cssW = Math.max(1, r.width); cssH = Math.max(1, r.height);
            dpr = window.devicePixelRatio || 1;
            canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
            scale = cssW / W; viewH = cssH / scale;
            // Until the player first scrolls or drops, keep the opening view right as the
            // layout settles: on phones the result panel appears after the first measure and
            // makes the course shorter, which used to leave the ball in the cup off screen.
            cam = !camSettled && (mode === 'edit' || mode === 'done') && !sim ? initialCam() : clampCam(cam);
        }
        let camSettled = false;
        const initialCam = () => save.done ? clampCam(level.green.y - viewH * 0.6) : focusY(startPos().y);
        new ResizeObserver(resize).observe(stage);
        resize();

        const screenPt = e => { const r = canvas.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; };
        const toWorld = (sx, sy) => ({ x: sx / scale, y: sy / scale + cam });

        function validSpot(x, y) {
            if (x < 14 || x > W - 14 || y < 60 || y > H - 14) return false;
            const s = startPos();
            if (Math.hypot(x - s.x, y - s.y) < 44) return false;
            for (let i = 0; i < level.bars.length; i++) {
                if (!save.cleared.includes(i) && Math.abs(y - level.bars[i].y) < 16) return false;
            }
            const g = level.green;
            if (Math.abs(x - g.x) < g.cup + 14 && y > g.y - 26 && y < g.y + g.depth + 10) return false;
            return true;
        }

        // A portal is one piece with two ends: entrance (x, y) and exit (x2, y2).
        const pieceValid = p => validSpot(p.x, p.y) && (p.type !== 'portal' || validSpot(p.x2, p.y2));

        function pieceDist(p, x, y) {
            const d = PIECES[p.type];
            if (p.type === 'portal') return Math.min(Math.hypot(x - p.x, y - p.y), Math.hypot(x - p.x2, y - p.y2)) - d.r;
            if (p.type === 'bumper' || p.type === 'fan' || p.type === 'gwell' || p.type === 'antigrav') return Math.hypot(x - p.x, y - p.y) - d.r;
            if (p.type === 'curve') {
                const pts = curvePoints(p);
                let m = Infinity;
                for (let i = 1; i < pts.length; i++) m = Math.min(m, distToSeg(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
                return m;
            }
            const s = segEnds(p, d.len);
            return distToSeg(x, y, s.ax, s.ay, s.bx, s.by);
        }

        function pieceAt(x, y, tol) {
            let best = null, bestD = tol;
            for (const p of save.placed) {
                const d = pieceDist(p, x, y);
                if (d < bestD) { best = p; bestD = d; }
            }
            return best;
        }

        // ------------------------------------------------ undo / redo (building only)
        // Snapshots of the layout taken before each change. Repeated taps of the same
        // kind (rotating one piece with Q/E) within a moment count as one step.
        const UNDO_MAX = 100;
        let undoStack = [], redoStack = [], undoTag = null, undoAt = 0;
        const layoutSnap = () => JSON.stringify(save.placed);
        function pushUndo(snap) {
            if (undoStack[undoStack.length - 1] === snap) return;
            undoStack.push(snap);
            if (undoStack.length > UNDO_MAX) undoStack.shift();
            redoStack = [];
        }
        function remember(tag) {          // call just before changing the layout
            const now = performance.now();
            if (tag && tag === undoTag && now - undoAt < 800) { undoAt = now; return; }
            undoTag = tag || null; undoAt = now;
            pushUndo(layoutSnap());
        }
        function stepHistory(from, to) {
            if (mode !== 'edit' || !from.length || gesture) return;
            to.push(layoutSnap());
            save.placed = JSON.parse(from.pop());
            if (!selected()) selectedId = null;
            nextId = Math.max(nextId, save.placed.reduce((m, p) => Math.max(m, p.id || 0), 0) + 1);
            undoTag = null;
            fx.play('click');
            setMessage('');
            persist(); renderPanel();
        }
        const undo = () => stepHistory(undoStack, redoStack);
        const redo = () => stepHistory(redoStack, undoStack);

        function rotate(delta) {
            const p = selected();
            if (!p || mode !== 'edit' || !PIECES[p.type].rotatable) return;
            remember('rot' + p.id);
            setAngle(p, p.angle + delta);
            persist(); renderPanel();
        }
        function setAngle(p, a) {
            a = Math.round(a);
            while (a > 180) a -= 360;
            while (a <= -180) a += 360;
            p.angle = a;
        }

        // Move the selected piece by (dx, dy). A portal moves as a pair, as when dragging
        // its entrance. Moves into a spot where pieces aren't allowed are ignored.
        function nudge(dx, dy) {
            const p = selected();
            if (!p || mode !== 'edit' || gesture) return;
            const nx = Math.max(0, Math.min(W, p.x + dx)), ny = Math.max(0, Math.min(H, p.y + dy));
            const moved = Object.assign({}, p, { x: nx, y: ny });
            if (p.type === 'portal') { moved.x2 = p.x2 + (nx - p.x); moved.y2 = p.y2 + (ny - p.y); }
            if ((nx === p.x && ny === p.y) || !pieceValid(moved)) return;
            remember('nudge' + p.id);
            Object.assign(p, moved);
            // keep it on screen
            if (p.y < cam + 30 || p.y > cam + viewH - 30) camTarget = focusY(p.y + viewH * 0.1);
            persist(); renderPanel();
        }

        function removeSelected() {
            if (mode !== 'edit' || selectedId == null) return;
            remember();
            save.placed = save.placed.filter(p => p.id !== selectedId);
            selectedId = null;
            persist(); renderPanel();
        }

        function addPiece(type) {
            if (mode !== 'edit' || remaining(type) <= 0) return;
            if (save.placed.length >= MAX_PIECES) { setMessage('That’s the most pieces one course can hold (' + MAX_PIECES + '). Remove one first.'); return; }
            const cx = W / 2, cy = cam + viewH * 0.45;     // where the player is looking
            for (const dy of [0, 40, -40, 80, -80, 120, -120, 160, -160]) {
                for (const dx of [0, -80, 80, -140, 140]) {
                    const x = cx + dx, y = cy + dy;
                    if (validSpot(x, y) && !pieceAt(x, y, 30)) {
                        const p = { id: nextId++, type, x: Math.round(x), y: Math.round(y), angle: PIECES[type].angle };
                        if (type === 'spinner') p.dir = 1;
                        if (type === 'portal') {
                            // put the exit nearby; the player then drags it where they want (within range)
                            const exit = [[0, 120], [90, 90], [-90, 90], [120, 0], [-120, 0], [0, -120], [60, 60], [-60, 60]]
                                .map(([ox, oy]) => ({ x: Math.round(x + ox), y: Math.round(y + oy) }))
                                .find(c => validSpot(c.x, c.y) && !pieceAt(c.x, c.y, 24));
                            if (!exit) continue;
                            p.x2 = exit.x; p.y2 = exit.y;
                        }
                        remember();
                        save.placed.push(p);
                        selectedId = p.id;
                        fx.play('click');
                        persist(); renderPanel();
                        return;
                    }
                }
            }
            setMessage('No room here. Scroll somewhere else and try again.');
        }

        // ------------------------------------------------ input
        function scrollTo(sy) { cam = clampCam((sy - 8) / (cssH - 16) * H - viewH / 2); camTarget = null; }

        function movePieceTo(sx, sy) {
            const g = gesture, w = toWorld(sx, sy), p = g.p;
            const nx = Math.round(Math.max(0, Math.min(W, w.x + g.dx)));
            const ny = Math.round(Math.max(0, Math.min(H, w.y + g.dy)));
            if (p.type === 'portal' && g.end === 'b') {
                // the exit stays within range of the entrance
                let dx = nx - p.x, dy = ny - p.y;
                const d = Math.hypot(dx, dy), R = PIECES.portal.range;
                if (d > R) { dx *= R / d; dy *= R / d; }
                p.x2 = Math.round(p.x + dx); p.y2 = Math.round(p.y + dy);
                return;
            }
            if (p.type === 'portal') { p.x2 += nx - p.x; p.y2 += ny - p.y; }   // dragging the entrance moves the pair
            p.x = nx; p.y = ny;
        }

        canvas.addEventListener('pointerdown', e => {
            camSettled = true;
            if (e.button > 0 || activePointer != null) return;
            const { sx, sy } = screenPt(e);
            lastPointer = { sx, sy };
            const tol = e.pointerType === 'mouse' ? 12 : 22;
            activePointer = e.pointerId;
            canvas.setPointerCapture(e.pointerId);

            if (sx > cssW - 26) { gesture = { kind: 'scroll' }; scrollTo(sy); return; }
            if (mode === 'running') { gesture = null; return; }
            const w = toWorld(sx, sy);
            if (mode === 'edit') {
                const sel = selected();
                if (sel && PIECES[sel.type].rotatable) {
                    const h = handlePos(sel);
                    if (Math.hypot(w.x - h.x, w.y - h.y) < tol + 4) { gesture = { kind: 'rotate', p: sel, before: layoutSnap() }; return; }
                }
                const hit = pieceAt(w.x, w.y, tol);
                if (hit) {
                    selectedId = hit.id;
                    const end = hit.type === 'portal' && Math.hypot(w.x - hit.x2, w.y - hit.y2) < Math.hypot(w.x - hit.x, w.y - hit.y) ? 'b' : 'a';
                    const gx = end === 'b' ? hit.x2 : hit.x, gy = end === 'b' ? hit.y2 : hit.y;
                    gesture = { kind: 'piece', p: hit, end, dx: gx - w.x, dy: gy - w.y, ox: hit.x, oy: hit.y, ox2: hit.x2, oy2: hit.y2, before: layoutSnap() };
                    renderPanel();
                    return;
                }            }
            gesture = { kind: 'pan', sy0: sy, cam0: cam, moved: false };
            camTarget = null;
        });

        canvas.addEventListener('pointermove', e => {
            const { sx, sy } = screenPt(e);
            if (activePointer != null && e.pointerId !== activePointer) return;
            lastPointer = { sx, sy };
            if (!gesture) {
                if (e.pointerType === 'mouse') {
                    const w = toWorld(sx, sy), sel = selected();
                    let cur = sx > cssW - 26 ? 'ns-resize' : 'grab';
                    if (mode === 'edit') {
                        if (sel && PIECES[sel.type].rotatable) { const h = handlePos(sel); if (Math.hypot(w.x - h.x, w.y - h.y) < 16) cur = 'alias'; }
                        if (pieceAt(w.x, w.y, 12)) cur = 'move';
                    }
                    if (mode === 'running') cur = 'default';
                    canvas.style.cursor = cur;
                }
                return;
            }
            if (gesture.kind === 'scroll') scrollTo(sy);
            else if (gesture.kind === 'pan') {
                const dy = sy - gesture.sy0;
                if (Math.abs(dy) > 6) gesture.moved = true;
                if (gesture.moved) cam = clampCam(gesture.cam0 - dy / scale);
            } else if (gesture.kind === 'piece') movePieceTo(sx, sy);
            else if (gesture.kind === 'rotate') {
                const w = toWorld(sx, sy), p = gesture.p, [lx, ly] = handleLocal(p.type);
                const deg = (Math.atan2(w.y - p.y, w.x - p.x) - Math.atan2(ly, lx)) * 180 / Math.PI;
                setAngle(p, Math.round(deg / 5) * 5);
                renderPanel();
            }
        });

        const endGesture = e => {
            if (e.pointerId !== activePointer) return;
            activePointer = null;
            const g = gesture;
            gesture = null;
            if (!g) return;
            if (g.kind === 'piece') {
                if (!pieceValid(g.p)) {
                    g.p.x = g.ox; g.p.y = g.oy;
                    if (g.p.type === 'portal') { g.p.x2 = g.ox2; g.p.y2 = g.oy2; }
                }
                if (layoutSnap() !== g.before) { pushUndo(g.before); undoTag = null; }
                persist();
            } else if (g.kind === 'rotate') {
                if (layoutSnap() !== g.before) { pushUndo(g.before); undoTag = null; }
                persist();
            }
            else if (g.kind === 'pan' && !g.moved && mode === 'edit') selectedId = null;
            renderPanel();
        };
        canvas.addEventListener('pointerup', endGesture);
        canvas.addEventListener('pointercancel', endGesture);

        canvas.addEventListener('wheel', e => {
            e.preventDefault();
            camSettled = true;
            const sel = selected();
            if (e.shiftKey && sel && mode === 'edit') { rotate(e.deltaY > 0 ? 15 : -15); return; }
            if (mode === 'running') return;
            const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
            cam = clampCam(cam + px / scale);
            camTarget = null;
        }, { passive: false });

        document.addEventListener('keydown', e => {
            if (document.querySelector('dialog[open]')) return;      // no game shortcuts while any dialog is open
            const k = e.key.toLowerCase();
            if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'range' && k.startsWith('arrow')) return;
            if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
                if (mode === 'edit') { e.preventDefault(); if (k === 'y' || e.shiftKey) redo(); else undo(); }
                return;
            }
            if (pb && (k === ' ' || k === 'k')) { e.preventDefault(); togglePause(); return; }
            if (pb && (k === 'arrowleft' || k === 'arrowright' || k === 'j' || k === 'l')) {
                e.preventDefault();
                seekPlayback(sim.t + (k === 'arrowleft' || k === 'j' ? -1 : 1));
                return;
            }
            // arrow keys nudge the selected piece (Shift: bigger steps); with nothing selected they scroll
            if (mode === 'edit' && selected() && k.startsWith('arrow') && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                const n = e.shiftKey ? 10 : 2;
                nudge(k === 'arrowleft' ? -n : k === 'arrowright' ? n : 0, k === 'arrowup' ? -n : k === 'arrowdown' ? n : 0);
                return;
            }
            if (mode === 'edit') {
                if (k === 'q') rotate(-15);
                else if (k === 'e') rotate(15);
                else if (k === 'delete' || k === 'backspace') { if (selectedId != null) { e.preventDefault(); removeSelected(); } }
                else if (k === 'escape') { selectedId = null; renderPanel(); }
            }
            if (mode !== 'running' && (k === 'arrowdown' || k === 'arrowup' || k === 'pagedown' || k === 'pageup')) {
                camSettled = true;
                const step = k.startsWith('page') ? viewH * 0.8 : 60;
                cam = clampCam(cam + (k.endsWith('down') ? step : -step));
                camTarget = null;
                e.preventDefault();
            }
        });

        els.tray.addEventListener('click', e => {
            const btn = e.target.closest('[data-type]');
            if (btn) addPiece(btn.dataset.type);
        });
        els.rotL.addEventListener('click', () => rotate(-15));
        els.rotR.addEventListener('click', () => rotate(15));
        els.remove.addEventListener('click', removeSelected);
        els.flip.addEventListener('click', () => {
            const p = selected();
            if (!p || p.type !== 'spinner' || mode !== 'edit') return;
            remember();
            p.dir = -(p.dir || 1);
            persist(); renderPanel();
        });
        els.clear.addEventListener('click', () => {
            if (mode !== 'edit' || !save.placed.length) return;
            remember();
            save.placed = []; selectedId = null;
            setMessage('Course cleared. Undo brings your pieces back.');
            persist(); renderPanel();
        });
        els.undo.addEventListener('click', undo);
        els.redo.addEventListener('click', redo);
        els.drop.addEventListener('click', () => {
            if (mode === 'edit') startDrop('stroke');
            else if (mode === 'running' && simKind === 'stroke') finish('stopped');
        });
        els.replay.addEventListener('click', () => { if (replayRun) skipReplay(); else if (mode === 'done') startReplay(); });
        els.retry.addEventListener('click', retry);
        els.share.addEventListener('click', share);

        els.archiveBtn.addEventListener('click', openArchive);
        els.archiveClose.addEventListener('click', () => els.archive.close());
        els.archive.addEventListener('click', e => { if (e.target === els.archive) els.archive.close(); });

        function openArchive() {
            const rows = [];
            let stars = 0;
            for (let n = todayNum; n >= 1; n--) {
                const k = keyForNumber(n), s = load(SAVE_PREFIX + k, null);
                const r = s && (s.result || (s.done ? s : null));
                const status = r ? scoreName(r.strokes, PAR) + ' · ' + r.strokes
                    : s && s.strokes ? 'In progress' : 'Not played';
                const got = !!(s && s.star);
                if (got) stars++;
                rows.push('<li><a href="' + holeHref(n) + '"' + (n === holeNum ? ' aria-current="page"' : '') + '>'
                    + '<strong>Hole #' + n + '</strong>'
                    + '<span>' + dateLabel(k) + (n === todayNum ? ' · Today' : '') + '</span>'
                    + '<em class="' + (r ? 'done' : s && s.strokes ? 'started' : '') + '">' + status + '</em>'
                    + '<i class="gg-star' + (got ? ' got' : '') + '" title="' + (got ? 'Star collected' : 'Star not collected') + '" aria-label="' + (got ? 'Star collected' : 'Star not collected') + '">★</i></a></li>');
            }
            els.archiveList.innerHTML = rows.join('');
            els.archiveStars.textContent = '★ ' + stars + ' of ' + todayNum + ' stars collected';
            els.archive.showModal();
            const cur = els.archiveList.querySelector('[aria-current]');
            if (cur) cur.scrollIntoView({ block: 'nearest' });
        }

        // Play a finished hole again. The first finished round stays as the official score.
        function retry() {
            if (mode !== 'done') return;
            Object.assign(save, { done: false, strokes: 0, log: [], start: null, cleared: [], gaps: [], lastStart: null, lastCleared: null, shots: [], hardLost: false });
            save.round = (save.round || 1) + 1;
            save.hard = hardSetting && freshRound();       // pieces carry over, so usually not
            sim = null; lastTrail = []; confetti = []; selectedId = null;
            mode = 'edit';
            camTarget = focusY(level.drop.y);
            setMessage('');
            persist();
            renderPanel();
        }

        // ------------------------------------------------ theme
        const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></svg>';
        const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>';
        const themeBtn = $('gg-theme-btn'), themeMeta = document.querySelector('meta[name="theme-color"]');
        const savedTheme = () => { try { return localStorage.getItem('gg-theme'); } catch { return null; } };
        function applyTheme(t) {
            document.documentElement.setAttribute('data-theme', t);
            themeBtn.innerHTML = t === 'dark' ? SUN : MOON;
            themeBtn.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
            themeBtn.title = themeBtn.getAttribute('aria-label');
            if (themeMeta) themeMeta.content = t === 'dark' ? '#060d18' : '#0b1d33';
        }
        themeBtn.addEventListener('click', () => {
            const t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
            try { localStorage.setItem('gg-theme', t); } catch { /* ignore */ }
            applyTheme(t);
        });
        // Follow the system setting live, until the player picks a theme themselves.
        matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => { if (!savedTheme()) applyTheme(e.matches ? 'dark' : 'light'); });
        applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

        // ------------------------------------------------ achievements
        // Earned on any real round (today's, archive holes and practice rounds); never
        // while watching someone else's replay.
        const ACH_KEY = 'gg-ach', ACH_SEEN_KEY = 'gg-ach-seen';
        const ACHIEVEMENTS = [
            { id: 'first', icon: '⛳', name: 'First Drop', desc: 'Finish your first hole.' },
            { id: 'under', icon: '🐦', name: 'Under Par', desc: 'Finish a hole under par.' },
            { id: 'eagle', icon: '🦅', name: 'Eagle Eye', desc: 'Finish a hole two or more under par.' },
            { id: 'ace', icon: '🎯', name: 'Hole in One', desc: 'Sink a hole with your very first drop.' },
            { id: 'needle', icon: '🧵', name: 'Thread the Needle', desc: 'Get the ball through the gap in a bar.' },
            { id: 'clean', icon: '🧹', name: 'Clean Sweep', desc: 'Finish a hole without the ball ever coming to rest on a bar.' },
            { id: 'portal', icon: '🌀', name: 'Wormhole', desc: 'Sink a drop that went through a portal.' },
            { id: 'minimal', icon: '✂️', name: 'Minimalist', desc: 'Sink a drop with 4 pieces or fewer on the course.' },
            { id: 'sink', icon: '🧰', name: 'Kitchen Sink', desc: 'Sink a drop with every type of piece on the course.' },
            { id: 'star1', icon: '⭐', name: 'Star Struck', desc: 'Collect your first bonus star.' },
            { id: 'perfect', icon: '💫', name: 'Perfect Drop', desc: 'Collect the star and sink the hole with the same drop.' },
            { id: 'star10', icon: '🌟', name: 'Constellation', desc: 'Collect 10 bonus stars.', goal: 10, progress: () => starCount },
            { id: 'holes10', icon: '🏌️', name: 'Regular', desc: 'Finish 10 holes.', goal: 10, progress: () => finishedSaves().length },
            { id: 'archive5', icon: '📚', name: 'Historian', desc: 'Finish 5 past holes from the archive.', goal: 5, progress: () => finishedPast() },
            { id: 'streak7', icon: '🔥', name: 'On Fire', desc: 'Finish the daily hole 7 days in a row.', goal: 7, progress: () => currentStreak() },
            { id: 'splash', icon: '💦', name: 'Splashdown', desc: 'Land in the water. It happens to everyone.' },
            { id: 'hard', icon: '🔥', name: 'No Training Wheels', desc: 'Finish a hole in hard mode.' },
            { id: 'hardpar', icon: '🌶️', name: 'Feeling the Heat', desc: 'Finish a hole at or under par in hard mode.' },
        ];
        const achDone = () => load(ACH_KEY, {});
        const achUnlockedCount = () => { const d = achDone(); return ACHIEVEMENTS.filter(a => d[a.id]).length; };
        function finishedSaves() {
            const out = [];
            try {
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (!k || !k.startsWith(SAVE_PREFIX)) continue;
                    const s = load(k, null);
                    if (s && s.result) out.push({ key: k.slice(SAVE_PREFIX.length), s });
                }
            } catch { /* storage unavailable */ }
            return out;
        }
        // a past hole = finished on a later day than its own date
        const finishedPast = () => finishedSaves().filter(({ key: k, s }) => s.result.finishedAt && dateKey(new Date(s.result.finishedAt)) > k).length;
        function currentStreak() {
            const st = load(STATS_KEY, {}), y = new Date();
            y.setDate(y.getDate() - 1);
            return st.last === todayKey || st.last === dateKey(y) ? st.streak || 0 : 0;
        }

        // Unlocks are announced together once the current moment is over, so the score
        // toast comes first and a big first win shows one "5 achievements" toast.
        let achPending = [];
        function unlockAch(id) {
            if (watch) return;
            const done = achDone();
            if (done[id]) return;
            done[id] = Date.now();
            store(ACH_KEY, done);
            achPending.push(ACHIEVEMENTS.find(x => x.id === id));
            if (achPending.length === 1) setTimeout(announceAch, 0);
        }
        function announceAch() {
            const list = achPending;
            achPending = [];
            if (!list.length) return;
            showToast(list.length === 1 ? '🏆 ' + list[0].name : '🏆 ' + list.length + ' achievements unlocked!');
            fx.play('achievement');
            renderBallButton();
        }
        function checkProgress() { for (const a of ACHIEVEMENTS) if (a.goal && a.progress() >= a.goal) unlockAch(a.id); }
        function checkStrokeAchievements(status, s) {
            if (watch || !s) return;
            if (s.passed.length) unlockAch('needle');
            if (status === 'splash') unlockAch('splash');
            if (status === 'holed') {
                if (s.usedPortal) unlockAch('portal');
                if (save.placed.length <= 4) unlockAch('minimal');
                if (PIECE_ORDER.every(t => save.placed.some(p => p.type === t))) unlockAch('sink');
                if (s.star) unlockAch('perfect');
            }
        }
        function checkHoleAchievements() {
            if (watch) return;
            unlockAch('first');
            if (save.strokes < level.par) unlockAch('under');
            if (save.strokes <= level.par - 2) unlockAch('eagle');
            if (save.strokes === 1) unlockAch('ace');
            if (!save.log.includes('checkpoint')) unlockAch('clean');
            if (save.hard) { unlockAch('hard'); if (save.strokes <= level.par) unlockAch('hardpar'); }
            checkProgress();
        }

        function renderAchList() {
            const done = achDone();
            els.achCount.textContent = '🏆 ' + achUnlockedCount() + ' of ' + ACHIEVEMENTS.length + ' unlocked';
            const fmt = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
            els.achList.innerHTML = ACHIEVEMENTS.map(a => {
                const got = done[a.id], prog = !got && a.goal ? Math.min(a.goal, a.progress()) : null;
                return '<li class="gg-ach' + (got ? ' got' : '') + '">'
                    + '<span class="gg-ach-icon" aria-hidden="true">' + a.icon + '</span>'
                    + '<span class="gg-ach-text"><strong>' + a.name + '</strong><small>' + a.desc + '</small>'
                    + (prog != null ? '<span class="gg-ach-bar"><i style="width:' + (100 * prog / a.goal).toFixed(0) + '%"></i></span><small class="gg-ach-prog">' + prog + ' / ' + a.goal + '</small>' : '')
                    + '</span>'
                    + (got ? '<em title="Unlocked">' + fmt(got) + '</em>' : '<em class="locked" aria-label="Locked">🔒</em>')
                    + '</li>';
            }).join('');
        }

        // ------------------------------------------------ ball collection
        // Balls unlock by total stars collected across all holes (counted from the saves).
        let ballRot = 0, lastBallX = null;
        const BALL_KEY = 'gg-ball', BALL_SEEN_KEY = 'gg-balls-seen';
        function totalStars() {
            let n = 0;
            try {
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (k && k.startsWith(SAVE_PREFIX) && load(k, {}).star) n++;
                }
            } catch { /* storage unavailable */ }
            return n;
        }
        let starCount = totalStars();
        const unlockedCount = () => BALL_SKINS.filter(s => s.stars <= starCount).length;
        function resolveSkin() {
            let id = null;
            try { id = localStorage.getItem(BALL_KEY); } catch { /* ignore */ }
            const s = BALL_SKINS.find(b => b.id === id);
            return s && s.stars <= starCount ? s : BALL_SKINS[0];
        }
        let skin = resolveSkin();
        const currentSkin = () => skin;

        function drawPreview(cv, s, size) {
            const d = window.devicePixelRatio || 1;
            cv.width = Math.round(size * d); cv.height = Math.round(size * d);
            cv.style.width = cv.style.height = size + 'px';
            const c = cv.getContext('2d');
            c.setTransform(d, 0, 0, d, 0, 0);
            c.clearRect(0, 0, size, size);
            s.draw(c, size / 2, size / 2, size * 0.3, -0.4, 0.3, 0.5, 0.4);
        }

        function renderBallButton() {
            starCount = totalStars();
            skin = resolveSkin();
            drawPreview(els.ballBtn.querySelector('canvas'), skin, 28);
            let seen = 1, achSeen = 0;
            try {
                seen = parseInt(localStorage.getItem(BALL_SEEN_KEY), 10) || 1;
                achSeen = parseInt(localStorage.getItem(ACH_SEEN_KEY), 10) || 0;
            } catch { /* ignore */ }
            const newAch = achUnlockedCount() > achSeen;
            els.ballBtn.classList.toggle('has-new', unlockedCount() > seen || newAch);
            els.tabAch.classList.toggle('has-new', newAch);
        }

        function showTab(which) {
            const ach = which === 'ach';
            els.tabBalls.setAttribute('aria-selected', String(!ach));
            els.tabAch.setAttribute('aria-selected', String(ach));
            els.paneBalls.hidden = ach;
            els.paneAch.hidden = !ach;
            if (ach) {
                renderAchList();
                try { localStorage.setItem(ACH_SEEN_KEY, String(achUnlockedCount())); } catch { /* ignore */ }
                renderBallButton();
            }
        }
        els.tabBalls.addEventListener('click', () => showTab('balls'));
        els.tabAch.addEventListener('click', () => showTab('ach'));

        function renderBallGrid() {
            els.ballsGrid.innerHTML = BALL_SKINS.map(s => {
                const locked = s.stars > starCount, sel = s.id === skin.id;
                return '<button type="button" class="gg-ball-item' + (locked ? ' locked' : '') + (sel ? ' selected' : '') + '" data-id="' + s.id + '"'
                    + (locked ? ' disabled aria-label="' + s.name + ', locked: needs ' + s.stars + ' stars"' : ' aria-pressed="' + sel + '"') + '>'
                    + '<canvas></canvas><strong>' + s.name + '</strong>'
                    + '<small>' + (locked ? '★ ' + s.stars : sel ? 'Selected' : 'Unlocked') + '</small></button>';
            }).join('');
            els.ballsGrid.querySelectorAll('.gg-ball-item').forEach((b, i) => drawPreview(b.querySelector('canvas'), BALL_SKINS[i], 56));
            const next = BALL_SKINS.find(s => s.stars > starCount);
            els.ballsStars.textContent = '★ ' + starCount + ' star' + (starCount === 1 ? '' : 's')
                + (next ? ' · next ball at ' + next.stars : ' · every ball unlocked!');
        }

        els.ballBtn.addEventListener('click', () => {
            starCount = totalStars(); skin = resolveSkin();
            renderBallGrid();
            // open on Achievements if that's what's new, otherwise on Balls
            let ballSeen = 1;
            try { ballSeen = parseInt(localStorage.getItem(BALL_SEEN_KEY), 10) || 1; } catch { /* ignore */ }
            const newBalls = unlockedCount() > ballSeen;
            try { localStorage.setItem(BALL_SEEN_KEY, String(unlockedCount())); } catch { /* ignore */ }
            showTab(!newBalls && els.tabAch.classList.contains('has-new') ? 'ach' : 'balls');
            renderBallButton();
            els.balls.showModal();
            els.ballsClose.focus();
        });
        els.ballsGrid.addEventListener('click', e => {
            const b = e.target.closest('.gg-ball-item');
            if (!b || b.disabled) return;
            try { localStorage.setItem(BALL_KEY, b.dataset.id); } catch { /* ignore */ }
            skin = resolveSkin();
            renderBallGrid();
            renderBallButton();
        });
        els.ballsClose.addEventListener('click', () => els.balls.close());
        els.balls.addEventListener('click', e => { if (e.target === els.balls) els.balls.close(); });
        renderBallButton();

        // ------------------------------------------------ settings (in the options dialog)
        els.setSound.checked = fx.settings.sound;
        els.setVibrate.checked = fx.settings.vibrate && fx.canVibrate;
        els.setVibrate.disabled = !fx.canVibrate;
        if (!fx.canVibrate) els.setVibrate.closest('label').title = 'This device or browser doesn’t support vibration';
        els.setSound.addEventListener('change', () => { fx.settings.sound = els.setSound.checked; fx.save(); fx.play('click'); });
        els.setVibrate.addEventListener('change', () => { fx.settings.vibrate = els.setVibrate.checked; fx.save(); fx.play('click'); });
        function renderHardNote() {
            let note = '';
            if (hardSetting && !save.hard && !watch) note = save.done ? 'Starts with your next hole.' : 'Starts with your next fresh hole. This one was already under way.';
            else if (!hardSetting && save.hard === false && save.hardLost) note = 'This round no longer counts as hard mode.';
            els.setHardNote.textContent = note;
            els.setHardNote.hidden = !note;
        }
        els.setHard.checked = hardSetting;
        els.setHard.addEventListener('change', () => {
            hardSetting = els.setHard.checked;
            try { localStorage.setItem(HARD_KEY, hardSetting ? '1' : '0'); } catch { /* ignore */ }
            if (!watch && !save.done) {
                if (hardSetting && freshRound()) { save.hard = true; undoStack = []; redoStack = []; }
                else if (!hardSetting && save.hard) { save.hard = false; save.hardLost = true; }
                persist();
            }
            fx.play('click');
            renderHardNote();
            renderPanel();
        });
        renderHardNote();

        // ------------------------------------------------ replay viewer buttons
        els.watchAgain.addEventListener('click', () => { if (mode === 'watched') playShot(0); });
        els.watchPlay.href = holeHref(Math.min(holeNum, todayNum));

        els.helpBtn.addEventListener('click', () => els.help.showModal());
        els.optionsBtn.addEventListener('click', () => { renderHardNote(); els.options.showModal(); });
        els.optionsClose.addEventListener('click', () => els.options.close());
        els.options.addEventListener('click', e => { if (e.target === els.options) els.options.close(); });

        // ------------------------------------------------ backup / restore progress
        // Everything the game saves lives in localStorage under keys starting with "gg".
        // A backup is those keys as JSON, gzipped when the browser can, in base64url:
        // "DG1.<gzip>" or "DG0.<plain>". Restoring replaces this device's progress.
        const isGameKey = k => /^gg/.test(k);
        const b64url = bytes => {
            let bin = '';
            for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        };
        const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

        async function makeBackup() {
            const data = {};
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && isGameKey(k)) data[k] = localStorage.getItem(k);
            }
            const bytes = new TextEncoder().encode(JSON.stringify({ app: 'drop-golf', v: 1, at: Date.now(), data }));
            if (typeof CompressionStream === 'function') {
                try { return 'DG1.' + b64url(await through(bytes, new CompressionStream('gzip'))); } catch { /* fall back to plain */ }
            }
            return 'DG0.' + b64url(bytes);
        }

        // Throws an Error with a message for the player if the code isn't a usable backup.
        async function readBackup(code) {
            const bad = () => new Error('That doesn’t look like a Drop-Golf backup code. Check that you copied all of it.');
            const m = String(code).replace(/\s+/g, '').match(/^DG([01])\.([A-Za-z0-9_-]+)$/);
            if (!m) throw bad();
            let bytes;
            try { bytes = unb64url(m[2]); } catch { throw bad(); }
            if (m[1] === '1') {
                if (typeof DecompressionStream !== 'function') throw new Error('This browser can’t read that backup. Try restoring it in Chrome.');
                try { bytes = await through(bytes, new DecompressionStream('gzip')); } catch { throw bad(); }
            }
            let obj;
            try { obj = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw bad(); }
            if (!obj || obj.app !== 'drop-golf' || !obj.data || typeof obj.data !== 'object') throw bad();
            const entries = Object.entries(obj.data);
            if (entries.length > 20000 || entries.some(([k, v]) => !isGameKey(k) || typeof v !== 'string')) throw bad();
            return obj;
        }

        function summarize(data) {
            let holes = 0, stars = 0;
            for (const [k, v] of Object.entries(data)) {
                if (!k.startsWith(SAVE_PREFIX)) continue;
                try { const s = JSON.parse(v); if (s && s.result) holes++; if (s && s.star) stars++; } catch { /* skip */ }
            }
            return holes + ' finished hole' + (holes === 1 ? '' : 's') + ' and ' + stars + ' star' + (stars === 1 ? '' : 's');
        }

        const backupEls = {
            exportBtn: $('gg-export-btn'), importBtn: $('gg-import-btn'),
            exp: $('gg-export'), expCode: $('gg-export-code'), expInfo: $('gg-export-info'), expCopy: $('gg-export-copy'), expFile: $('gg-export-file'), expClose: $('gg-export-close'),
            imp: $('gg-import'), impCode: $('gg-import-code'), impError: $('gg-import-error'), impGo: $('gg-import-go'), impFile: $('gg-import-file'), impFileInput: $('gg-import-file-input'), impClose: $('gg-import-close'),
        };
        let backupCode = '';
        backupEls.exportBtn.addEventListener('click', async () => {
            els.options.close();
            backupEls.expCode.value = 'Making your backup…';
            backupEls.expInfo.textContent = '';
            backupEls.expCopy.textContent = 'Copy code';
            backupEls.exp.showModal();
            try {
                backupCode = await makeBackup();
                backupEls.expCode.value = backupCode;
                const data = {};
                for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && isGameKey(k)) data[k] = localStorage.getItem(k); }
                backupEls.expInfo.textContent = 'Includes ' + summarize(data) + ', plus your stats, achievements and settings.';
            } catch {
                backupCode = '';
                backupEls.expCode.value = '';
                backupEls.expInfo.textContent = 'Couldn’t make a backup: this browser isn’t letting the game read its saved data.';
            }
        });
        backupEls.expCopy.addEventListener('click', async () => {
            if (!backupCode) return;
            try { await navigator.clipboard.writeText(backupCode); }
            catch { backupEls.expCode.select(); try { document.execCommand('copy'); } catch { /* the code is selected for copying by hand */ } }
            backupEls.expCopy.textContent = 'Copied!';
            fx.play('click');
        });
        backupEls.expFile.addEventListener('click', () => {
            if (!backupCode) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([backupCode + '\n'], { type: 'text/plain' }));
            a.download = 'drop-golf-backup-' + dateKey(new Date()) + '.txt';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);
        });
        backupEls.expClose.addEventListener('click', () => backupEls.exp.close());
        backupEls.exp.addEventListener('click', e => { if (e.target === backupEls.exp) backupEls.exp.close(); });

        const showImportError = msg => { backupEls.impError.textContent = msg; backupEls.impError.hidden = !msg; };
        backupEls.importBtn.addEventListener('click', () => {
            els.options.close();
            backupEls.impCode.value = '';
            showImportError('');
            backupEls.imp.showModal();
            backupEls.impCode.focus();
        });
        async function doRestore() {
            showImportError('');
            const code = backupEls.impCode.value.trim();
            if (!code) { showImportError('Paste a backup code first, or choose a backup file.'); return; }
            let backup;
            try { backup = await readBackup(code); } catch (err) { showImportError(err.message); return; }
            const when = backup.at ? ' from ' + new Date(backup.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
            if (!window.confirm('Restore the backup' + when + ' (' + summarize(backup.data) + ')?\n\nThis replaces all Drop-Golf progress on this device.')) return;
            try {
                const old = [];
                for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && isGameKey(k)) old.push(k); }
                old.forEach(k => localStorage.removeItem(k));
                for (const [k, v] of Object.entries(backup.data)) localStorage.setItem(k, v);
            } catch {
                showImportError('Couldn’t save the backup on this device. Its storage may be full or turned off.');
                return;
            }
            location.replace(location.pathname);       // reload on today's hole with the restored progress
        }
        backupEls.impGo.addEventListener('click', doRestore);
        backupEls.impFile.addEventListener('click', () => backupEls.impFileInput.click());
        backupEls.impFileInput.addEventListener('change', async () => {
            const f = backupEls.impFileInput.files && backupEls.impFileInput.files[0];
            backupEls.impFileInput.value = '';
            if (!f) return;
            if (f.size > 20 * 1024 * 1024) { showImportError('That file is too big to be a Drop-Golf backup.'); return; }
            backupEls.impCode.value = (await f.text()).trim();
            doRestore();
        });
        backupEls.impClose.addEventListener('click', () => backupEls.imp.close());
        backupEls.imp.addEventListener('click', e => { if (e.target === backupEls.imp) backupEls.imp.close(); });

        // ------------------------------------------------ keep saved progress
        // Ask the browser not to clear the game's storage when the device runs low on space.
        // Chrome decides silently (installed apps are normally allowed); Firefox asks the
        // player, so this only runs once there's progress worth keeping.
        function keepProgress() {
            try {
                if (watch || !navigator.storage || !navigator.storage.persist) return;
                navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => { /* not allowed: fine */ });
            } catch { /* ignore */ }
        }

        // ------------------------------------------------ portrait on phones
        // In the installed app (and fullscreen) the browser lets the game lock the screen to
        // portrait; elsewhere this is refused and the CSS asks the player to turn the phone.
        // Tablets and computers keep both orientations.
        try {
            const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
            if (phone && screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => { /* not allowed here */ });
        } catch { /* ignore */ }
        els.helpClose.addEventListener('click', () => els.help.close());
        els.help.addEventListener('click', e => { if (e.target === els.help) els.help.close(); });
        let seenHelp = true;           // if storage is blocked, don't pop the help every visit
        try { seenHelp = !!localStorage.getItem('gg-seen-help-v4'); } catch { /* storage unavailable */ }
        if (!watch && !seenHelp) {         // v4: bars widen instead of checkpoints
            try { localStorage.setItem('gg-seen-help-v4', '1'); } catch { /* ignore */ }
            els.help.showModal();
        }

        // ------------------------------------------------ game flow
        function startDrop(kind) {
            sim = createSim(level, save.placed, { start: level.drop, gaps: save.gaps, events: true });
            simKind = kind;
            camSettled = true;
            trail = []; acc = 0; lastFrame = performance.now();
            mode = 'running';
            selectedId = null; gesture = null; camTarget = null;
            if (kind === 'stroke') {
                save.strokes++;
                save.lastStart = Object.assign({}, level.drop);
                save.lastCleared = [];
                // remember exactly what this drop was, for replays (only the final one is shared)
                save.shots.push({ placed: save.placed.map(p => Object.assign({}, p)), start: Object.assign({}, level.drop), cleared: [], gaps: save.gaps.slice() });                persist();
            }
            fx.play('drop');
            setMessage('');
            renderPanel();
        }

        // ------------------------------------------------ replay playback controls
        // Pause, slow motion and a scrub bar for replays (yours and shared ones). The
        // physics is deterministic, so seeking just re-runs the drop up to that moment.
        const SPEEDS = [1, 0.5, 0.25, 2];
        let pb = null, pbSpeed = 1, pbDragging = false;
        function startPlayback(placed, opts) {
            const end = simulate(level, placed, opts);
            pb = { placed, opts, duration: Math.max(DT, end.t), paused: false };
            renderPlayback();
        }
        function stopPlayback() { pb = null; renderPlayback(); }
        function seekPlayback(T) {
            if (!pb || mode !== 'running') return;
            T = Math.max(0, Math.min(pb.duration, T));
            const s = createSim(level, pb.placed, Object.assign({}, pb.opts, { events: true }));
            const tr = [];
            while (s.status === 'running' && s.t < T - 1e-9) { step(s); if (s.steps % 3 === 0) tr.push([s.ball.x, s.ball.y]); }
            s.events.length = 0;                 // no sound burst for the skipped stretch
            save.star = !!s.star;                // so the star pops again when scrubbing back before it
            sim = s; trail = tr; acc = 0;
            renderPlayback();
        }
        function togglePause() {
            if (!pb) return;
            pb.paused = !pb.paused;
            renderPlayback();
        }
        const fmtT = t => t.toFixed(1) + 's';
        function renderPlayback() {
            els.pb.hidden = !pb;
            if (!pb) return;
            els.pbPlay.textContent = pb.paused ? '▶' : '❚❚';
            els.pbPlay.setAttribute('aria-label', pb.paused ? 'Play' : 'Pause');
            els.pbPlay.title = (pb.paused ? 'Play' : 'Pause') + ' (Space)';
            els.pbSpeed.textContent = (pbSpeed === 0.25 ? '¼' : pbSpeed === 0.5 ? '½' : pbSpeed) + '×';
            els.pbSpeed.classList.toggle('slow', pbSpeed < 1);
            updatePlaybackPos();
        }
        function updatePlaybackPos() {
            if (!pb || !sim) return;
            if (!pbDragging) els.pbSeek.value = String(Math.round(sim.t / pb.duration * 1000));
            els.pbTime.textContent = fmtT(Math.min(sim.t, pb.duration)) + ' / ' + fmtT(pb.duration);
        }
        els.pbPlay.addEventListener('click', togglePause);
        els.pbSpeed.addEventListener('click', () => {
            pbSpeed = SPEEDS[(SPEEDS.indexOf(pbSpeed) + 1) % SPEEDS.length];
            renderPlayback();
        });
        els.pbSeek.addEventListener('pointerdown', () => { pbDragging = true; });
        const endSeekDrag = () => { pbDragging = false; };
        els.pbSeek.addEventListener('pointerup', endSeekDrag);
        els.pbSeek.addEventListener('pointercancel', endSeekDrag);
        els.pbSeek.addEventListener('change', endSeekDrag);
        els.pbSeek.addEventListener('input', () => { if (pb) seekPlayback(els.pbSeek.value / 1000 * pb.duration); });

        // ------------------------------------------------ replaying your own round
        // Plays the stroke that sank the ball (the failed ones aren't shown). The course is
        // swapped to that stroke's layout for display, then put back; persist() is off
        // meanwhile. The machinery handles several strokes, for old shared links.
        function replayShots() {
            if (save.shots && save.shots.length) return save.shots.slice(-1);
            // rounds from before replays existed only know their final drop
            return save.lastStart ? [{ placed: save.placed, start: save.lastStart, cleared: save.lastCleared || [] }] : [];
        }
        function startReplay() {
            const shots = replayShots();
            if (!shots.length) return;
            camSettled = true;
            replayRun = { shots, i: 0, offset: save.strokes - shots.length,
                keep: { placed: save.placed, cleared: save.cleared, gaps: save.gaps, start: save.start, star: save.star } };
            save.star = false;
            lastTrail = []; confetti = [];
            playReplayShot(0);
        }
        function playReplayShot(i) {
            const s = replayRun.shots[i];
            replayRun.i = i;
            save.placed = s.placed; save.cleared = s.cleared.slice(); save.start = s.start; save.gaps = (s.gaps || []).slice();
            sim = createSim(level, s.placed, { start: s.start, cleared: s.cleared, gaps: s.gaps, events: true });
            startPlayback(s.placed, { start: s.start, cleared: s.cleared, gaps: s.gaps });
            simKind = 'replay';
            trail = []; acc = 0; lastFrame = performance.now();
            mode = 'running';
            selectedId = null; camTarget = null;
            fx.play('drop');
            renderPanel();
        }
        function finishReplayShot(status) {
            const r = replayRun;
            stopPlayback();
            lastTrail = trail.slice();
            playStatusSound(status);
            if (status === 'holed') celebrate();
            if (status !== 'holed') sim = null;
            if (r.i + 1 < r.shots.length) {
                mode = 'replaying';
                setTimeout(() => { if (replayRun === r && mode === 'replaying') playReplayShot(r.i + 1); }, 1100);
            } else endReplay();
            renderPanel();
        }
        function endReplay() {
            Object.assign(save, replayRun.keep);
            replayRun = null;
            mode = 'done';
        }
        // Jump to the end: the ball sitting in the cup after the final stroke.
        function skipReplay() {
            const last = replayRun.shots[replayRun.shots.length - 1];
            sim = simulate(level, last.placed, { start: last.start, cleared: last.cleared, gaps: last.gaps });
            trail = []; lastTrail = [];
            stopPlayback();
            endReplay();
            camTarget = clampCam(level.green.y - viewH * 0.6);
            renderPanel();
        }

        // ------------------------------------------------ watching a shared replay
        function playShot(i) {
            const s = watch.shots[i];
            watch.i = i;
            if (i === 0) { save.log = []; save.star = false; lastTrail = []; confetti = []; }
            save.placed = s.placed; save.start = s.start; save.cleared = s.cleared.slice(); save.gaps = s.gaps.slice();
            save.strokes = watch.total - watch.shots.length + i + 1;
            sim = createSim(level, save.placed, { start: s.start, cleared: s.cleared, gaps: s.gaps, events: true });
            startPlayback(save.placed, { start: s.start, cleared: s.cleared, gaps: s.gaps });
            simKind = 'watch';
            trail = []; acc = 0; lastFrame = performance.now();
            mode = 'running';
            camTarget = null;
            fx.play('drop');
            renderPanel();
        }

        function finishWatch(status) {
            stopPlayback();
            lastTrail = trail.slice();
            save.log.push(status);
            playStatusSound(status);
            if (status === 'holed') { celebrate(); showToast(scoreName(save.strokes, level.par)); }
            else if (status === 'checkpoint') showToast('Checkpoint!');      // only in old checkpoint-era links
            if (status !== 'holed') sim = null;
            if (watch.i + 1 < watch.shots.length) {
                mode = 'watching';
                setTimeout(() => { if (mode === 'watching') playShot(watch.i + 1); }, 1100);
            } else mode = 'watched';
            renderPanel();
        }

        function playStatusSound(status) {
            fx.play(status === 'holed' ? 'holed' : status === 'checkpoint' ? (watch ? 'checkpoint' : 'miss') : status === 'splash' ? 'splash' : status === 'stopped' ? null : 'miss');
        }

        const MISS_TEXT = {
            out: 'Out of bounds! Adjust your pieces and try again.',
            stuck: 'The ball came to rest short of the hole.',
            timeout: 'Time’s up. The ball never found the cup.',
            splash: 'Splash! Your ball found the water.',
            stopped: 'Ball stopped.',
        };

        function finish(status) {
            if (simKind === 'watch') { finishWatch(status); return; }
            lastTrail = trail.slice();
            if (simKind === 'replay') { finishReplayShot(status); return; }
            save.log.push(status);
            playStatusSound(status);
            checkStrokeAchievements(status, sim);
            if (status === 'holed') {
                save.done = true;
                save.finishedAt = Date.now();
                if (!save.result) {
                    save.result = { strokes: save.strokes, log: save.log.slice(), finishedAt: save.finishedAt, star: !!save.star, shots: save.shots.slice(), par: level.par, hard: !!save.hard };
                    if (isToday) recordWin();       // only today's hole, first round, counts toward stats
                }
                mode = 'done';
                celebrate();
                showToast(scoreName(save.strokes, level.par));
                persist();
                checkHoleAchievements();
                keepProgress();
            } else if (status === 'checkpoint') {
                // ('checkpoint' is the sim's name for "came to rest on a bar".) That bar's
                // gap widens, and the next drop starts from the top again.
                const i = sim.checkpoint.bar, before = gapWidth(save.gaps[i]);
                save.gaps[i] = (save.gaps[i] || 0) + 1;
                const grew = gapWidth(save.gaps[i]) > before;
                sim = null;
                mode = 'edit';
                showToast(grew ? 'Gap widened!' : 'Stuck on the bar');
                setMessage('The ball came to rest on bar ' + (i + 1) + '. '
                    + (grew ? 'Its gap is wider now. ' : 'Its gap is already as wide as it gets. ')
                    + 'Your next drop starts from the top.');
                camTarget = focusY(level.bars[i].y);
            } else {
                sim = null;
                mode = 'edit';
                setMessage(MISS_TEXT[status] || 'Missed.');
                camTarget = focusY(startPos().y);
            }
            persist();
            renderPanel();
        }

        function scoreName(strokes, par) {
            if (strokes === 1) return 'Hole in one!';
            const d = strokes - par;
            const names = { '-3': 'Albatross!', '-2': 'Eagle!', '-1': 'Birdie!', '0': 'Par', '1': 'Bogey', '2': 'Double bogey', '3': 'Triple bogey' };
            return names[d] || '+' + d;
        }

        const LOG_EMOJI = { holed: '⛳', checkpoint: '🟪', splash: '💧' };
        const logEmoji = s => LOG_EMOJI[s] || '⬜';

        function recordWin() {
            const st = load(STATS_KEY, { played: 0, streak: 0, maxStreak: 0, last: null, total: 0 });
            if (st.last === key) return;
            // The day before this hole's date, not before "now": a hole loaded before
            // midnight and finished after it still continues the streak.
            st.streak = st.last === keyForNumber(level.number - 1) ? st.streak + 1 : 1;
            st.maxStreak = Math.max(st.maxStreak, st.streak);
            st.played++;
            st.total += save.strokes;
            st.last = key;
            store(STATS_KEY, st);
        }

        // Link that replays the official round's final stroke, the one that sank it. The
        // stroke count still goes in the link, so viewers see the score.
        function replayLink() {
            const r = save.result;
            let shots = r && r.shots && r.shots.slice(-1);
            // results from before replays existed only know their final drop
            if ((!shots || !shots.length) && save.lastStart) shots = [{ placed: save.placed, start: save.lastStart, cleared: save.lastCleared || [] }];
            if (!shots || !shots.length) return null;
            const code = encodeReplay(level.number, r ? r.strokes : save.strokes, shots);
            return shareBase() + '?hole=' + level.number + '#r=' + code;
        }
        // Shared links always use the real address, so a round played on the Azure default
        // address or a preview build doesn't share a link to it. Local testing keeps its own.
        const SITE_URL = 'https://www.drop-golf.com/';
        function shareBase() {
            const local = location.protocol.startsWith('http') && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
            return local ? location.origin + location.pathname : SITE_URL;
        }

        // Always shares the official (first) round.
        function shareText() {
            const r = save.result || save, s = r.strokes, link = replayLink();
            return 'Drop-Golf #' + level.number + ' ⛳\n'
                + scoreName(s, level.par) + ' (' + s + ' stroke' + (s === 1 ? '' : 's') + ', par ' + level.par + ')' + (r.star ? ' ⭐' : '') + (r.hard ? ' 🔥 Hard mode' : '') + '\n'
                + r.log.map(logEmoji).join('') + '\n'
                + (link ? 'Watch my round: ' + link : shareBase() + (isToday ? '' : '?hole=' + level.number));
        }

        async function share() {
            const text = shareText();
            try {
                if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ text }); return; }
                await navigator.clipboard.writeText(text);
                showToast('Copied to clipboard');
            } catch (err) {
                if (err && err.name === 'AbortError') return;
                window.prompt('Copy your result:', text);
            }
        }

        function setMessage(text) { els.message.textContent = text; }

        // Toasts queue up, so e.g. "Birdie!" and an achievement don't overwrite each other.
        const toastQueue = [];
        let toastBusy = false;
        function showToast(text) {
            toastQueue.push(text);
            if (!toastBusy) nextToast();
        }
        function nextToast() {
            const text = toastQueue.shift();
            if (text == null) { toastBusy = false; return; }
            toastBusy = true;
            els.toast.textContent = text;
            els.toast.hidden = false;
            els.toast.classList.remove('gg-toast-out');
            els.toast.style.animation = 'none'; void els.toast.offsetWidth; els.toast.style.animation = '';   // restart the pop
            clearTimeout(toastTimer);
            toastTimer = setTimeout(() => {
                els.toast.classList.add('gg-toast-out');
                toastTimer = setTimeout(() => { els.toast.hidden = true; nextToast(); }, 300);
            }, toastQueue.length ? 1200 : 1800);
        }

        function celebrate() {
            burst(level.green.x, level.green.y, ['#ef476f', '#ffd166', '#06d6a0', '#4cc9f0', '#ffffff'], 90);
        }

        function burst(x, y, colors, count) {
            for (let i = 0; i < count; i++) {
                const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.6, sp = 200 + Math.random() * 320;
                confetti.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12, color: colors[i % colors.length], life: 2 + Math.random() });
            }
        }

        // ------------------------------------------------ panel
        const ICONS = {
            ramp: '<svg viewBox="0 0 40 24"><line x1="7" y1="18" x2="33" y2="6" stroke="#9c6a32" stroke-width="7" stroke-linecap="round"/><line x1="7" y1="18" x2="33" y2="6" stroke="#e0a458" stroke-width="4" stroke-linecap="round"/></svg>',
            curve: '<svg viewBox="0 0 40 24"><path d="M32 3 A 18 18 0 0 1 12 21" fill="none" stroke="#b5651d" stroke-width="7" stroke-linecap="round"/><path d="M32 3 A 18 18 0 0 1 12 21" fill="none" stroke="#f4a261" stroke-width="4" stroke-linecap="round"/></svg>',
            bumper: '<svg viewBox="0 0 40 24"><circle cx="20" cy="12" r="9" fill="#ef476f" stroke="#ffe3ea" stroke-width="2"/><circle cx="20" cy="12" r="3.5" fill="#ffffff88"/></svg>',
            spring: '<svg viewBox="0 0 40 24"><polyline points="9,19 13,14 17,19 21,14 25,19 29,14 31,17" fill="none" stroke="#c9a227" stroke-width="2"/><line x1="7" y1="10" x2="33" y2="10" stroke="#ffd166" stroke-width="6" stroke-linecap="round"/></svg>',
            mover: '<svg viewBox="0 0 40 24"><line x1="3" y1="18" x2="37" y2="18" stroke="#4cc9f0" stroke-width="1.5" stroke-dasharray="3 3"/><path d="M5 18l4-3v6zM35 18l-4-3v6z" fill="#4cc9f0"/><line x1="12" y1="10" x2="28" y2="10" stroke="#4cc9f0" stroke-width="6" stroke-linecap="round"/></svg>',
            booster: '<svg viewBox="0 0 40 24"><line x1="7" y1="12" x2="33" y2="12" stroke="#06d6a0" stroke-width="8" stroke-linecap="round"/><path d="M13 9l4 3-4 3M20 9l4 3-4 3M27 9l4 3-4 3" fill="none" stroke="#073b2f" stroke-width="1.8"/></svg>',
            fan: '<svg viewBox="0 0 40 24"><path d="M16 10h18M16 14h14M16 6h10" stroke="#ced4da" stroke-width="1.5" stroke-dasharray="3 2" opacity=".7"/><circle cx="10" cy="12" r="7" fill="#495057" stroke="#ced4da" stroke-width="2"/><path d="M10 12l0-5M10 12l4.3 2.5M10 12l-4.3 2.5" stroke="#ced4da" stroke-width="2"/></svg>',
            portal: '<svg viewBox="0 0 40 24"><path d="M15 12h10" stroke="#ffffff66" stroke-width="1.5" stroke-dasharray="2 2"/><circle cx="9" cy="12" r="6.5" fill="#9b5de533" stroke="#9b5de5" stroke-width="2.5" stroke-dasharray="4 2"/><circle cx="31" cy="12" r="6.5" fill="#f15bb533" stroke="#f15bb5" stroke-width="2.5" stroke-dasharray="4 2"/></svg>',
            spinner: '<svg viewBox="0 0 40 24"><path d="M28 4.5a10 10 0 0 1 2 9" fill="none" stroke="#ff9f1c88" stroke-width="1.5"/><line x1="11" y1="18" x2="29" y2="6" stroke="#ff9f1c" stroke-width="5" stroke-linecap="round"/><circle cx="20" cy="12" r="2.6" fill="#0b1d33" stroke="#ffe0b0" stroke-width="1.5"/></svg>',
            gwell: '<svg viewBox="0 0 40 24"><circle cx="20" cy="12" r="10.5" fill="none" stroke="#7b61ff55" stroke-width="1.2"/><circle cx="20" cy="12" r="7" fill="none" stroke="#7b61ff99" stroke-width="1.4"/><circle cx="20" cy="12" r="3.6" fill="#7b61ff" stroke="#d4ccff" stroke-width="1.2"/></svg>',
            antigrav: '<svg viewBox="0 0 40 24"><circle cx="20" cy="12" r="10.5" fill="#4ee0c122" stroke="#4ee0c1" stroke-width="1.4" stroke-dasharray="3 2"/><path d="M16 14l4-4 4 4M16 19l4-4 4 4" fill="none" stroke="#4ee0c1" stroke-width="1.8" stroke-linecap="round"/></svg>',
        };

        function renderWatchPanel() {
            els.edit.hidden = true;
            els.result.hidden = true;
            els.watch.hidden = false;
            els.float.hidden = true;
            const n = watch.shots.length, last = save.log[save.log.length - 1];
            if (mode === 'watched') {
                els.watchTitle.textContent = last === 'holed'
                    ? scoreName(watch.total, level.par) + ' in ' + watch.total + ' stroke' + (watch.total === 1 ? '' : 's')
                    : 'Round in progress';
                els.watchDetail.textContent = (watch.total > n ? (n === 1 ? 'That was the drop that sank it, on stroke ' + watch.total + '. ' : 'Showing the last ' + n + ' of ' + watch.total + ' strokes. ') : '')
                    + 'Think you can beat it?';
            } else {
                els.watchTitle.textContent = n === 1
                    ? (watch.total > 1 ? 'Watching the winning drop (stroke ' + watch.total + ')' : 'Watching a hole in one')
                    : 'Watching stroke ' + save.strokes + ' of ' + watch.total;
                els.watchDetail.textContent = 'A friend’s round on Hole #' + holeNum + ' (' + dateLabel(key) + ').';
            }
            els.watchAgain.disabled = mode !== 'watched';
        }

        function renderPanel() {
            els.strokes.textContent = replayRun ? replayRun.offset + replayRun.i + 1 : save.strokes;
            if (watch) { renderWatchPanel(); return; }
            const editing = mode === 'edit';

            els.tray.innerHTML = PIECE_ORDER
                .filter(t => level.inventory[t] > 0)
                .map(t => {
                    const left = remaining(t), unlimited = left === Infinity;
                    return '<button type="button" class="gg-piece" data-type="' + t + '"'
                        + (left <= 0 || !editing ? ' disabled' : '') + ' title="' + PIECES[t].desc + (unlimited ? ' (unlimited)' : '') + '">'
                        + '<span class="gg-piece-icon">' + ICONS[t] + '</span>'
                        + '<span class="gg-piece-text"><strong>' + PIECES[t].name + '</strong><small>' + PIECES[t].desc + '</small></span>'
                        + '<span class="gg-piece-count' + (unlimited ? ' unlimited' : '') + '"'
                        + (unlimited ? ' aria-label="unlimited">∞' : '>' + left) + '</span></button>';
                }).join('');

            const sel = selected();
            els.float.hidden = !(sel && editing);
            if (sel) {
                const def = PIECES[sel.type];
                els.selectedName.textContent = def.name + (def.rotatable ? ' ' + sel.angle + '°' : '')
                    + (sel.type === 'spinner' ? ((sel.dir || 1) > 0 ? ' ↻' : ' ↺') : '');
                els.rotL.disabled = els.rotR.disabled = !def.rotatable;
                els.flip.hidden = sel.type !== 'spinner';
            }

            const touch = matchMedia('(pointer: coarse)').matches;
            const SEL_HINT = {
                portal: 'Drag the purple ring to move the portal. Drag the pink exit ring to aim it. The exit must stay inside the circle.',
                spinner: 'Drag to move. Drag the white knob to set its starting angle, and use ⇄ to flip the spin.',
                gwell: 'Drag to move. The ball is pulled toward the centre while it’s inside the circle.',
                antigrav: 'Drag to move. Inside the bubble, gravity points up.',
            };
            els.hint.textContent = sel
                ? (SEL_HINT[sel.type] || (PIECES[sel.type].rotatable ? 'Drag to move. Drag the white knob to rotate.' : 'Drag to move it.'))
                    + (touch ? '' : ' Arrow keys nudge it (hold Shift for bigger steps).')
                : 'Tap a piece to add it, then drag it into place. ' + (touch ? 'Drag the course to scroll.' : 'Scroll or drag the course to move up and down.');

            const running = mode === 'running' && simKind === 'stroke';
            els.drop.disabled = !(editing || running);
            els.drop.textContent = running ? 'Stop ball' : 'Drop ball — stroke ' + (save.strokes + 1);
            els.drop.classList.toggle('btn-success', !running);
            els.drop.classList.toggle('btn-warning', running);
            els.clear.disabled = !editing || save.placed.length === 0;
            els.undo.disabled = !editing || !undoStack.length;
            els.redo.disabled = !editing || !redoStack.length;

            const plural = n => n + ' stroke' + (n === 1 ? '' : 's');
            const official = save.result ? scoreName(save.result.strokes, level.par) + ' (' + plural(save.result.strokes) + ')' : '';
            const notes = [];
            if (!isToday) notes.push('Archive hole from ' + dateLabel(key) + '. It doesn’t count toward your streak.');
            if (save.result && !save.done) notes.push('Practice round ' + save.round + '. Your score for this hole stays ' + official + '.');
            els.note.textContent = notes.join(' ');
            els.note.hidden = notes.length === 0;

            els.edit.hidden = save.done;
            els.result.hidden = !save.done;
            if (save.done) {
                const practice = save.round > 1;
                els.resultName.textContent = scoreName(save.strokes, level.par);
                els.resultDetail.textContent = (practice ? 'Round ' + save.round + ': sunk in ' : 'Sunk in ') + plural(save.strokes) + ' on a par ' + level.par + '.';
                els.resultLog.textContent = save.log.map(logEmoji).join(' ');
                els.resultFirst.textContent = 'Your official score: ' + official;
                els.resultFirst.hidden = !practice;
                const gotStar = replayRun ? replayRun.keep.star : save.star;
                els.resultStar.textContent = gotStar ? '⭐ Bonus star collected!' : '☆ You missed the bonus star. It’s hidden in section ' + (level.star.section + 1) + '.';
                els.resultStar.classList.toggle('got', !!gotStar);
                els.replay.disabled = !replayRun && (mode !== 'done' || !replayShots().length);
                els.replay.textContent = replayRun ? 'Skip' : 'Replay';
                els.replay.title = replayRun ? 'Skip to the end of the replay' : 'Watch the drop that sank it';
                els.retry.disabled = mode !== 'done';
                els.nextWrap.hidden = !isToday;
                els.todayLink.hidden = isToday;
                els.todayLink.href = holeHref(todayNum);
                const st = load(STATS_KEY, { played: 0, streak: 0, maxStreak: 0, total: 0 });
                els.statPlayed.textContent = st.played;
                els.statStreak.textContent = currentStreak();      // 0 once a day has been missed
                els.statMax.textContent = st.maxStreak;
                els.statAvg.textContent = st.played ? (st.total / st.played).toFixed(1) : '–';
                els.resultHard.hidden = !save.hard;
                renderDist();
            }
        }

        // Score chart on the result screen: how often each score has come up across
        // every hole's official result, with this hole's score highlighted.
        const DIST = [
            { name: 'Eagle or better', short: 'Eagle+', test: d => d <= -2 },
            { name: 'Birdie', short: 'Birdie', test: d => d === -1 },
            { name: 'Par', short: 'Par', test: d => d === 0 },
            { name: 'Bogey', short: 'Bogey', test: d => d === 1 },
            { name: 'Double bogey', short: 'Double', test: d => d === 2 },
            { name: 'Triple bogey or worse', short: 'Triple+', test: d => d >= 3 },
        ];
        const distBucket = d => DIST.findIndex(b => b.test(d));
        function renderDist() {
            const counts = DIST.map(() => 0);
            for (const { key: k, s } of finishedSaves()) {
                if (!s.result.par) {        // results from before par was saved with them
                    s.result.par = generate(k).par;
                    store(SAVE_PREFIX + k, s);
                    if (k === key && save.result) save.result.par = s.result.par;
                }
                counts[distBucket(s.result.strokes - s.result.par)]++;
            }
            const total = counts.reduce((a, b) => a + b, 0), max = Math.max(1, ...counts);
            const mine = save.result ? distBucket(save.result.strokes - level.par) : -1;
            els.distN.textContent = total ? '(' + total + ' hole' + (total === 1 ? '' : 's') + ')' : '';
            els.dist.innerHTML = DIST.map((b, i) => {
                const n = counts[i], pct = total ? Math.round(100 * n / total) : 0;
                const tip = b.name + ': ' + n + ' hole' + (n === 1 ? '' : 's') + ' (' + pct + '%)' + (i === mine ? ', including this one' : '');
                return '<li class="' + (i === mine ? 'current' : '') + '" title="' + tip + '" aria-label="' + tip + '">'
                    + '<span class="gg-dist-label">' + b.short + '</span>'
                    + '<span class="gg-dist-track"><i style="width:' + (n ? Math.max(3, 100 * n / max) : 0).toFixed(1) + '%"></i></span>'
                    + '<span class="gg-dist-n">' + n + '</span></li>';
            }).join('');
        }

        // After midnight the page is still on yesterday's hole. Offer a link to the new
        // one, and reload by itself when the player comes back to the tab, unless they're
        // part-way through a round (which would otherwise be cut short).
        let newDayShown = false;
        const newDay = () => dateKey(new Date()) !== todayKey;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && newDay() && isToday && !watch && (save.done || freshRound())) location.reload();
        });
        function tickCountdown() {
            const now = new Date();
            const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
            const s = Math.max(0, Math.floor((next - now) / 1000));
            if (newDay()) {
                if (!newDayShown) {
                    newDayShown = true;
                    els.nextWrap.innerHTML = '';
                    const a = document.createElement('a');
                    a.href = location.pathname;          // no ?hole= means today's hole
                    a.className = 'gg-today-link';
                    a.textContent = 'A new hole is out. Play it →';
                    els.nextWrap.appendChild(a);
                }
                return;
            }
            const pad = n => String(n).padStart(2, '0');
            els.countdown.textContent = pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
        }
        setInterval(tickCountdown, 1000);
        tickCountdown();

        // ------------------------------------------------ drawing (world units)
        function line(ax, ay, bx, by, color, width) {
            ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        }
        function circle(x, y, r, fill, stroke, lw) {
            ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
            if (fill) { ctx.fillStyle = fill; ctx.fill(); }
            if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
        }
        const visible = (y, pad) => y > cam - (pad || 80) && y < cam + viewH + (pad || 80);

        const SECTION_COLORS = [['#0b1d33', '#10304a'], ['#151a3d', '#22285a'], ['#0d2b2b', '#12403a']];
        function drawBackground() {
            for (let s = 0; s < SECTIONS; s++) {
                const top = s * SECTION_H;
                if (!visible(top, SECTION_H)) continue;
                const grd = ctx.createLinearGradient(0, top, 0, top + SECTION_H);
                grd.addColorStop(0, SECTION_COLORS[s][0]); grd.addColorStop(1, SECTION_COLORS[s][1]);
                ctx.fillStyle = grd; ctx.fillRect(0, top, W, SECTION_H);
                ctx.fillStyle = 'rgba(255,255,255,0.07)';
                ctx.font = '800 48px system-ui, sans-serif'; ctx.textAlign = 'left';
                ctx.fillText(String(s + 1), 14, top + 62);
            }
            ctx.strokeStyle = 'rgba(255,255,255,0.035)'; ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = 40; x < W; x += 40) { ctx.moveTo(x, cam); ctx.lineTo(x, cam + viewH); }
            for (let y = Math.ceil(cam / 40) * 40; y < cam + viewH; y += 40) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
            ctx.stroke();
            const danger = ctx.createLinearGradient(0, H - 50, 0, H);
            danger.addColorStop(0, 'rgba(239,71,111,0)'); danger.addColorStop(1, 'rgba(239,71,111,0.3)');
            ctx.fillStyle = danger; ctx.fillRect(0, H - 50, W, 50);
            ctx.fillStyle = 'rgba(255,255,255,0.10)';
            ctx.fillRect(0, cam, 3, viewH); ctx.fillRect(W - 3, cam, 3, viewH);
        }

        function drawStart(time) {
            const s = startPos();
            ctx.save();
            ctx.setLineDash([4, 4]);
            circle(s.x, s.y, 16, null, 'rgba(255,255,255,0.4)', 1.5);
            ctx.restore();
            if (mode === 'edit') {
                const bob = Math.sin(time * 3) * 3;
                ctx.fillStyle = 'rgba(255,255,255,0.4)';
                ctx.beginPath();
                ctx.moveTo(s.x - 5, s.y + 22 + bob); ctx.lineTo(s.x + 5, s.y + 22 + bob); ctx.lineTo(s.x, s.y + 29 + bob);
                ctx.fill();
            }
        }

        // The drawn gap eases toward its real width, so a widening is visible as it happens.
        const shownGap = [];
        function drawBars() {
            const gaps = sim ? sim.gaps : save.gaps;
            level.bars.forEach((b, i) => {
                const target = gapWidth(gaps[i]);
                shownGap[i] = shownGap[i] == null ? target : shownGap[i] + (target - shownGap[i]) * 0.12;
                if (Math.abs(target - shownGap[i]) < 0.3) shownGap[i] = target;
                if (!visible(b.y)) return;
                const cleared = (sim ? sim.cleared : save.cleared).includes(i);
                const l = b.gapX - shownGap[i] / 2, r = b.gapX + shownGap[i] / 2;
                if (cleared) {
                    ctx.save(); ctx.setLineDash([6, 8]);
                    line(0, b.y, W, b.y, 'rgba(199,125,255,0.25)', 2);
                    ctx.restore();
                    return;
                }
                if (l > -10) line(-10, b.y, l, b.y, '#7b2cbf', BAR_THICK * 2 + 2);
                if (r < W + 10) line(r, b.y, W + 10, b.y, '#7b2cbf', BAR_THICK * 2 + 2);
                ctx.save(); ctx.setLineDash([10, 10]);
                if (l > 0) line(0, b.y, l, b.y, '#c77dff', 3);
                if (r < W) line(r, b.y, W, b.y, '#c77dff', 3);
                ctx.restore();
                // gap markers
                ctx.fillStyle = '#e0aaff';
                for (const x of [l, r]) { if (x < 0 || x > W) continue; ctx.beginPath(); ctx.moveTo(x, b.y - 7); ctx.lineTo(x - 5, b.y - 16); ctx.lineTo(x + 5, b.y - 16); ctx.fill(); }
                if (gaps[i]) {
                    ctx.fillStyle = 'rgba(224,170,255,0.7)'; ctx.font = '700 10px system-ui, sans-serif'; ctx.textAlign = 'center';
                    ctx.fillText('GAP WIDENED ×' + gaps[i], Math.max(60, Math.min(W - 60, b.gapX)), b.y + 20);
                }
            });
        }

        function drawCourse(t, time) {
            for (const s of level.shelves) {
                if (!visible(s.ay) && !visible(s.by)) continue;
                line(s.ax, s.ay, s.bx, s.by, '#5c677d', 8);
                line(s.ax, s.ay, s.bx, s.by, '#8d99ae', 4);
            }
            for (const p of level.pegs) if (visible(p.y)) circle(p.x, p.y, p.r, '#adb5bd', '#495057', 2);

            for (const c of level.conveyors) {
                if (!visible(c.ay)) continue;
                const len = Math.hypot(c.bx - c.ax, c.by - c.ay), ux = (c.bx - c.ax) / len, uy = (c.by - c.ay) / len;
                line(c.ax, c.ay, c.bx, c.by, '#212529', 12);
                line(c.ax, c.ay, c.bx, c.by, '#343a40', 8);
                const dir = Math.sign(c.speed), spacing = 16, off = ((time * Math.abs(c.speed) * 0.25) % spacing) * dir;
                ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
                ctx.beginPath();
                for (let d = 8; d < len - 6; d += spacing) {
                    let k = d + off; k = ((k - 6) % (len - 12) + (len - 12)) % (len - 12) + 6;
                    const x = c.ax + ux * k, y = c.ay + uy * k;
                    ctx.moveTo(x - ux * 3 * dir - uy * 3, y - uy * 3 * dir + ux * 3);
                    ctx.lineTo(x + ux * 2 * dir, y + uy * 2 * dir);
                    ctx.lineTo(x - ux * 3 * dir + uy * 3, y - uy * 3 * dir - ux * 3);
                }
                ctx.stroke();
                circle(c.ax, c.ay, 4, '#6c757d'); circle(c.bx, c.by, 4, '#6c757d');
            }

            for (const p of level.ponds) {
                if (!visible(p.y)) continue;
                ctx.fillStyle = '#1e6091';
                ctx.fillRect(p.x + 3, p.y + 5, p.w - 6, p.h - 8);
                ctx.strokeStyle = '#76c8f0'; ctx.lineWidth = 1.5;
                ctx.beginPath();
                for (let x = p.x + 4; x <= p.x + p.w - 4; x += 2) {
                    const y = p.y + 6 + Math.sin(x * 0.25 + time * 3) * 1.2;
                    if (x === p.x + 4) ctx.moveTo(x, y); else ctx.lineTo(x, y);
                }
                ctx.stroke();
                ctx.strokeStyle = '#5c677d'; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
                ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, p.y + p.h); ctx.lineTo(p.x + p.w, p.y + p.h); ctx.lineTo(p.x + p.w, p.y); ctx.stroke();
            }

            for (const sp of level.spinners) {
                if (!visible(sp.y)) continue;
                const s = spinnerEnds(sp, t);
                ctx.save();
                ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.lineWidth = 1.5; ctx.setLineDash([3, 5]);
                ctx.beginPath(); ctx.arc(sp.x, sp.y, sp.len / 2, 0, Math.PI * 2); ctx.stroke();
                ctx.restore();
                // direction arrow on the swept circle
                const ah = sp.a0 + sp.omega * t + Math.PI / 2, ar = sp.len / 2, dir = Math.sign(sp.omega);
                const axp = sp.x + Math.cos(ah) * ar, ayp = sp.y + Math.sin(ah) * ar;
                ctx.fillStyle = 'rgba(255,255,255,0.3)';
                ctx.beginPath();
                ctx.moveTo(axp - Math.sin(ah) * 6 * dir, ayp + Math.cos(ah) * 6 * dir);
                ctx.lineTo(axp + Math.cos(ah) * 4, ayp + Math.sin(ah) * 4);
                ctx.lineTo(axp - Math.cos(ah) * 4, ayp - Math.sin(ah) * 4);
                ctx.fill();
                line(s.ax, s.ay, s.bx, s.by, '#adb5bd', 9);
                line(s.ax, s.ay, s.bx, s.by, '#e9ecef', 4);
                circle(sp.x, sp.y, 5, '#495057', '#e9ecef', 2);
            }

            for (const pt of level.portals) {
                for (const [x, y, col] of [[pt.ax, pt.ay, '#4cc9f0'], [pt.bx, pt.by, '#f77f00']]) {
                    if (!visible(y)) continue;
                    circle(x, y, 14, col + '33');
                    ctx.save();
                    ctx.translate(x, y); ctx.rotate(time * (col === '#4cc9f0' ? 2 : -2));
                    ctx.setLineDash([6, 4]);
                    circle(0, 0, 14, null, col, 3);
                    ctx.restore();
                    circle(x, y, 6, col + '88');
                }
            }
        }

        function drawStar(time) {
            const s = level.star;
            if (!s || !visible(s.y)) return;
            const got = save.star || (sim && sim.star);
            const pts = r => {                                   // 5-point star path
                ctx.beginPath();
                for (let i = 0; i < 10; i++) {
                    const a = -Math.PI / 2 + i * Math.PI / 5 + (got ? 0 : Math.sin(time * 1.5) * 0.15);
                    const rr = i % 2 ? r * 0.45 : r;
                    ctx.lineTo(s.x + Math.cos(a) * rr, s.y + Math.sin(a) * rr);
                }
                ctx.closePath();
            };
            ctx.save();
            if (got) {
                // already collected: a faint outline marks where it was
                ctx.setLineDash([3, 3]);
                pts(STAR_R); ctx.strokeStyle = 'rgba(255,209,102,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
            } else {
                const pulse = 1 + Math.sin(time * 4) * 0.08;
                circle(s.x, s.y, STAR_R * 2.1 * pulse, 'rgba(255,209,102,0.10)');
                ctx.shadowColor = 'rgba(255,209,102,0.9)'; ctx.shadowBlur = 16;
                pts(STAR_R * pulse);
                const grd = ctx.createRadialGradient(s.x - 2, s.y - 3, 1, s.x, s.y, STAR_R);
                grd.addColorStop(0, '#fff6d6'); grd.addColorStop(0.5, '#ffd166'); grd.addColorStop(1, '#f4a261');
                ctx.fillStyle = grd; ctx.fill();
                ctx.shadowBlur = 0;
                ctx.strokeStyle = '#fff1c2'; ctx.lineWidth = 1.2; ctx.stroke();
            }
            ctx.restore();
        }

        function drawGreen(time) {
            const g = level.green, c = g.cup, y = g.y;
            if (!visible(y, 120)) return;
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
            const top = y - 72, wave = Math.sin(time * 4) * 3;
            line(g.x, y + g.depth - 3, g.x, top, '#e9ecef', 2);
            ctx.fillStyle = '#ef476f';
            ctx.beginPath();
            ctx.moveTo(g.x + 1, top); ctx.quadraticCurveTo(g.x + 16, top + 6 + wave, g.x + 30, top + 9 + wave);
            ctx.lineTo(g.x + 1, top + 20); ctx.closePath(); ctx.fill();
            ctx.fillStyle = '#fff'; ctx.font = 'bold 9px system-ui, sans-serif'; ctx.textAlign = 'center';
            ctx.fillText(String(level.number), g.x + 11, top + 13);
        }

        function drawPiece(p, t, time, opts) {
            const d = PIECES[p.type];
            const bad = opts.invalid;
            ctx.save();
            if (opts.selected) { ctx.shadowColor = 'rgba(255,255,255,0.95)'; ctx.shadowBlur = 14; }
            else if (opts.touched) { ctx.shadowColor = 'rgba(255,214,102,0.95)'; ctx.shadowBlur = 9 + 4 * Math.sin(time * 5); }
            const hitAge = sim && sim.hits[p.id] != null ? sim.t - sim.hits[p.id] : 99;
            const flash = hitAge < 0.18 ? 1 - hitAge / 0.18 : 0;
            const a = rad(p.angle);

            if (p.type === 'bumper') {
                const r = d.r * (1 + flash * 0.25);
                circle(p.x, p.y, r, bad ? '#ff6b6b' : d.color, flash ? '#ffffff' : '#ffe3ea', 3);
                ctx.shadowBlur = 0;
                circle(p.x, p.y, r * 0.4, 'rgba(255,255,255,0.45)');
            } else if (p.type === 'ramp') {
                const s = segEnds(p, d.len);
                line(s.ax, s.ay, s.bx, s.by, bad ? '#a33' : '#9c6a32', d.thick * 2 + 2);
                ctx.shadowBlur = 0;
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : d.color, d.thick * 2 - 3);
            } else if (p.type === 'curve') {
                const pts = curvePoints(p);
                const path = width => { ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.stroke(); };
                ctx.strokeStyle = bad ? '#a33' : '#b5651d'; path(d.thick * 2 + 2);
                ctx.shadowBlur = 0;
                ctx.strokeStyle = bad ? '#ff6b6b' : d.color; path(d.thick * 2 - 3);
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
            } else if (p.type === 'booster') {
                const s = segEnds(p, d.len), ux = Math.cos(a), uy = Math.sin(a);
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : d.color, d.thick * 2 + 2);
                ctx.shadowBlur = 0;
                const off = (time * 30) % 12;
                ctx.strokeStyle = '#073b2f'; ctx.lineWidth = 1.8; ctx.lineCap = 'round';
                ctx.beginPath();
                for (let k = -d.len / 2 + 8 + off; k < d.len / 2 - 4; k += 12) {
                    const x = p.x + ux * k, y = p.y + uy * k;
                    ctx.moveTo(x - ux * 3 - uy * 3, y - uy * 3 + ux * 3);
                    ctx.lineTo(x + ux * 2, y + uy * 2);
                    ctx.lineTo(x - ux * 3 + uy * 3, y - uy * 3 - ux * 3);
                }
                ctx.stroke();
            } else if (p.type === 'fan') {
                const ux = Math.cos(a), uy = Math.sin(a);
                ctx.save();
                ctx.shadowBlur = 0;
                ctx.translate(p.x, p.y); ctx.rotate(a);
                ctx.fillStyle = 'rgba(206,212,218,0.07)';
                ctx.fillRect(0, -FAN.width / 2, FAN.len, FAN.width);
                ctx.strokeStyle = 'rgba(206,212,218,0.35)'; ctx.lineWidth = 1.2; ctx.setLineDash([8, 10]);
                ctx.lineDashOffset = -time * 60;
                for (const off of [-14, 0, 14]) { ctx.beginPath(); ctx.moveTo(14, off); ctx.lineTo(FAN.len - 10, off); ctx.stroke(); }
                ctx.restore();
                circle(p.x, p.y, d.r + 1, bad ? '#ff6b6b' : '#495057', d.color, 2.5);
                ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(time * 12);
                ctx.strokeStyle = d.color; ctx.lineWidth = 2;
                for (let k = 0; k < 3; k++) { ctx.rotate(Math.PI * 2 / 3); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -d.r + 2); ctx.stroke(); }
                ctx.restore();
                // nozzle showing direction
                line(p.x + ux * (d.r + 2) - uy * 7, p.y + uy * (d.r + 2) + ux * 7, p.x + ux * (d.r + 2) + uy * 7, p.y + uy * (d.r + 2) - ux * 7, d.color, 3);
            } else if (p.type === 'portal') {
                ctx.shadowBlur = 0;
                if (opts.selected || opts.dragging) {           // the exit must stay inside this circle
                    ctx.save(); ctx.setLineDash([4, 6]);
                    circle(p.x, p.y, d.range, 'rgba(155,93,229,0.06)', 'rgba(155,93,229,0.45)', 1.2);
                    ctx.restore();
                }
                // link from entrance to exit
                const lx = p.x2 - p.x, ly = p.y2 - p.y, ll = Math.hypot(lx, ly) || 1, ux = lx / ll, uy = ly / ll;
                ctx.save(); ctx.setLineDash([3, 5]); ctx.lineDashOffset = -time * 20;
                line(p.x + ux * (d.r + 2), p.y + uy * (d.r + 2), p.x2 - ux * (d.r + 6), p.y2 - uy * (d.r + 6), 'rgba(255,255,255,0.35)', 1.5);
                ctx.restore();
                const tx = p.x2 - ux * (d.r + 3), ty = p.y2 - uy * (d.r + 3);
                ctx.fillStyle = 'rgba(255,255,255,0.5)';
                ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(tx - ux * 7 - uy * 4, ty - uy * 7 + ux * 4); ctx.lineTo(tx - ux * 7 + uy * 4, ty - uy * 7 - ux * 4); ctx.fill();
                if (opts.selected) { ctx.shadowColor = 'rgba(255,255,255,0.95)'; ctx.shadowBlur = 14; }
                for (const [x, y, col, dir] of [[p.x, p.y, d.color, 1], [p.x2, p.y2, d.color2, -1]]) {
                    circle(x, y, d.r, bad ? 'rgba(255,107,107,0.3)' : col + '33');
                    ctx.save();
                    ctx.translate(x, y); ctx.rotate(time * 2.5 * dir);
                    ctx.setLineDash([6, 4]);
                    circle(0, 0, d.r, null, bad ? '#ff6b6b' : col, 3);
                    ctx.restore();
                    circle(x, y, 5, col + 'aa');
                }
            } else if (p.type === 'spinner') {
                const s = spinnerEnds({ x: p.x, y: p.y, len: d.len, a0: a, omega: (p.dir || 1) * d.omega }, t);
                ctx.save();
                ctx.shadowBlur = 0; ctx.setLineDash([3, 5]);
                circle(p.x, p.y, d.len / 2, null, 'rgba(255,159,28,0.3)', 1.2);
                ctx.restore();
                // spin direction arrow on the swept circle
                const ah = a + (p.dir || 1) * d.omega * t + Math.PI / 2, ar = d.len / 2, dir = p.dir || 1;
                const axp = p.x + Math.cos(ah) * ar, ayp = p.y + Math.sin(ah) * ar;
                ctx.fillStyle = 'rgba(255,159,28,0.7)';
                ctx.beginPath();
                ctx.moveTo(axp - Math.sin(ah) * 7 * dir, ayp + Math.cos(ah) * 7 * dir);
                ctx.lineTo(axp + Math.cos(ah) * 4.5, ayp + Math.sin(ah) * 4.5);
                ctx.lineTo(axp - Math.cos(ah) * 4.5, ayp - Math.sin(ah) * 4.5);
                ctx.fill();
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff6b6b' : '#c46f00', d.thick * 2 + 2);
                ctx.shadowBlur = 0;
                line(s.ax, s.ay, s.bx, s.by, bad ? '#ff9b9b' : d.color, d.thick * 2 - 3);
                circle(p.x, p.y, 4.5, '#0b1d33', '#ffe0b0', 2);
            } else if (p.type === 'gwell') {
                ctx.shadowBlur = 0;
                circle(p.x, p.y, d.field, 'rgba(123,97,255,0.07)', 'rgba(123,97,255,0.35)', 1);
                for (let k = 0; k < 3; k++) {                   // rings flowing inward
                    const f = 1 - ((time * 0.45 + k / 3) % 1), r = 12 + (d.field - 12) * f;
                    circle(p.x, p.y, r, null, 'rgba(160,140,255,' + (0.5 * (1 - f) + 0.08).toFixed(2) + ')', 1.4);
                }
                if (opts.selected) { ctx.shadowColor = 'rgba(255,255,255,0.95)'; ctx.shadowBlur = 14; }
                const grd = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, d.r + 4);
                grd.addColorStop(0, '#ffffff'); grd.addColorStop(0.35, bad ? '#ff6b6b' : '#a594ff'); grd.addColorStop(1, bad ? '#a33' : d.color);
                circle(p.x, p.y, d.r, grd, '#d4ccff', 1.5);
            } else if (p.type === 'antigrav') {
                ctx.shadowBlur = 0;
                circle(p.x, p.y, d.field, bad ? 'rgba(255,107,107,0.15)' : 'rgba(78,224,193,0.12)');
                ctx.save();
                ctx.beginPath(); ctx.arc(p.x, p.y, d.field, 0, Math.PI * 2); ctx.clip();
                ctx.strokeStyle = 'rgba(78,224,193,0.55)'; ctx.lineWidth = 1.8; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
                ctx.beginPath();
                for (let k = 0; k < 5; k++) {                   // chevrons drifting upward
                    const cx = p.x + (k - 2) * 24, cy = p.y + d.field - ((time * 28 + k * 37) % (d.field * 2));
                    ctx.moveTo(cx - 5, cy + 3); ctx.lineTo(cx, cy - 2); ctx.lineTo(cx + 5, cy + 3);
                }
                ctx.stroke();
                ctx.restore();
                if (opts.selected) { ctx.shadowColor = 'rgba(255,255,255,0.95)'; ctx.shadowBlur = 14; }
                ctx.save(); ctx.setLineDash([5, 4]);
                circle(p.x, p.y, d.field, null, bad ? '#ff6b6b' : '#4ee0c1', 1.5);
                ctx.restore();
                circle(p.x, p.y, d.r - 3, bad ? '#ff6b6b' : '#4ee0c1', '#d8fff6', 1.5);
            }
            ctx.restore();

            if (opts.selected && d.rotatable) {
                const h = handlePos(p);
                ctx.save(); ctx.setLineDash([2, 3]);
                line(p.x, p.y, h.x, h.y, 'rgba(255,255,255,0.5)', 1.2);
                ctx.restore();
                circle(h.x, h.y, 9, '#ffffff', 'rgba(0,0,0,0.35)', 1.5);
                ctx.strokeStyle = '#0b1d33'; ctx.lineWidth = 1.6;
                ctx.beginPath(); ctx.arc(h.x, h.y, 4.5, -Math.PI * 0.9, Math.PI * 0.4); ctx.stroke();
            }
        }

        function drawNoGo() {
            ctx.save();
            ctx.fillStyle = 'rgba(239,71,111,0.12)';
            ctx.strokeStyle = 'rgba(239,71,111,0.5)';
            ctx.setLineDash([3, 4]); ctx.lineWidth = 1;
            const s = startPos();
            ctx.beginPath(); ctx.arc(s.x, s.y, 44, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            const g = level.green;
            ctx.beginPath(); ctx.rect(g.x - g.cup - 14, g.y - 26, (g.cup + 14) * 2, g.depth + 36); ctx.fill(); ctx.stroke();
            level.bars.forEach((b, i) => { if (!save.cleared.includes(i)) ctx.fillRect(0, b.y - 16, W, 32); });
            ctx.fillRect(0, 0, W, 60);
            ctx.restore();
        }

        function drawTrail() {
            if (mode === 'running' && trail.length > 1) {
                for (let i = Math.max(1, trail.length - 120); i < trail.length; i++) {
                    const a = Math.max(0.05, 1 - (trail.length - i) / 40) * 0.6;
                    line(trail[i - 1][0], trail[i - 1][1], trail[i][0], trail[i][1], 'rgba(255,255,255,' + a.toFixed(3) + ')', 2);
                }
            } else if (mode === 'edit' && lastTrail.length > 1 && showGuides()) {
                ctx.fillStyle = 'rgba(255,255,255,0.28)';
                for (let i = 0; i < lastTrail.length; i += 3) {
                    const [x, y] = lastTrail[i];
                    if (!visible(y, 10)) continue;
                    ctx.beginPath(); ctx.arc(x, y, 1.5, 0, Math.PI * 2); ctx.fill();
                }
            }
        }

        // ------------------------------------------------ trajectory preview
        // While building, show where the next drop will go for its first few seconds,
        // through gaps and into later sections if it gets there. Physics is
        // deterministic, so this is exactly what the real drop will do over that stretch.
        // Recomputed only when the layout changes.
        const PREVIEW_TIME = 1.33;          // seconds of ball travel shown (less only if the drop ends sooner)
        let trajectory = { sig: null, pts: [], len: [], at: 0, touched: {} };
        function updateTrajectory() {
            const s = startPos();
            const sig = JSON.stringify([save.placed, s, save.cleared, save.gaps]);
            if (sig === trajectory.sig) return;
            // while a piece is being dragged, recompute ~12 times a second, not every frame
            const now = performance.now();
            if (gesture && now - trajectory.at < 80) return;
            const ps = createSim(level, save.placed, { start: s, cleared: save.cleared, gaps: save.gaps, touched: true });
            const pts = [[ps.ball.x, ps.ball.y]];
            while (ps.status === 'running' && ps.t < PREVIEW_TIME) {
                step(ps);
                if (ps.steps % 3 === 0) pts.push([ps.ball.x, ps.ball.y]);
            }
            pts.push([ps.ball.x, ps.ball.y]);
            // cumulative path length, so dots can be spaced evenly along the path
            const len = [0];
            for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
            trajectory = { sig, pts, len, at: now, touched: ps.touched };
        }
        const DOT_GAP = 10;                 // px between preview dots
        function drawTrajectory(time) {
            updateTrajectory();
            const { pts, len } = trajectory, n = pts.length;
            if (n < 2) return;
            const total = len[n - 1];
            if (total < 1) return;
            ctx.save();
            // evenly spaced round dots that drift forward along the path, shrinking
            // and fading toward the end; each sits on a soft dark halo so it reads on
            // both light and dark courses
            let i = 1;
            for (let d = (time * 28) % DOT_GAP + BALL_R; d < total; d += DOT_GAP) {
                while (i < n - 1 && len[i] < d) i++;
                const seg = len[i] - len[i - 1] || 1, f = (d - len[i - 1]) / seg;
                const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f;
                const y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f;
                if (!visible(y, 10)) continue;
                const u = d / total;                        // 0 at the ball, 1 at the end
                let a = 1 - 0.75 * u;
                if (total - d < 24) a *= (total - d) / 24;  // ease out right at the tip
                const r = 2.6 - 1.1 * u;
                ctx.beginPath(); ctx.arc(x, y, r + 1.3, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(10,20,35,' + (0.28 * a).toFixed(3) + ')'; ctx.fill();
                ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(255,214,102,' + (0.95 * a).toFixed(3) + ')'; ctx.fill();
            }
            // faint ghost ball where the preview ends
            const [ex, ey] = pts[n - 1];
            if (visible(ey, BALL_R + 4)) {
                ctx.setLineDash([3, 3]);
                circle(ex, ey, BALL_R, 'rgba(255,214,102,0.10)', 'rgba(255,214,102,0.5)', 1.2);
                ctx.setLineDash([]);
            }
            ctx.restore();
        }

        function ballPos() {
            if (sim) return sim.ball;
            if (save.done) return { x: level.green.x, y: level.green.y + level.green.depth - BALL_R - 3 };
            return startPos();
        }

        function drawBall(time) {
            const { x, y } = ballPos();
            // fake rolling: turn the design by how far the ball moved sideways
            if (lastBallX != null && Math.abs(x - lastBallX) < 60) ballRot += (x - lastBallX) / BALL_R;
            lastBallX = x;
            ctx.save();
            currentSkin().draw(ctx, x, y, BALL_R, ballRot, time, sim ? sim.ball.vx : 0, sim ? sim.ball.vy : 0);
            ctx.restore();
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

        // Course map along the right edge (screen units). Tap or drag it to jump.
        function drawMap() {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            const x = cssW - 11, top = 8, h = cssH - 16, toY = y => top + y / H * h;
            ctx.fillStyle = 'rgba(0,0,0,0.35)';
            roundRect(x - 4, top - 4, 14, h + 8, 7); ctx.fill();
            ctx.fillStyle = 'rgba(255,255,255,0.12)';
            roundRect(x, top, 6, h, 3); ctx.fill();
            ctx.fillStyle = 'rgba(255,255,255,0.35)';
            roundRect(x - 1, toY(cam), 8, Math.max(10, viewH / H * h), 4); ctx.fill();
            level.bars.forEach((b, i) => {
                ctx.fillStyle = save.cleared.includes(i) ? 'rgba(199,125,255,0.3)' : '#c77dff';
                ctx.fillRect(x - 2, toY(b.y) - 1, 10, 2);
            });
            circle(x + 3, toY(level.green.y), 3, '#ef476f');
            if (level.star && !save.star) circle(x + 3, toY(level.star.y), 2.6, '#ffd166');
            const b = ballPos();
            circle(x + 3, toY(b.y), 3, '#ffffff', 'rgba(0,0,0,0.5)', 1);
        }
        function roundRect(x, y, w, h, r) {
            ctx.beginPath();
            ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
            ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
        }

        function frame(now) {
            const dt = Math.min(0.05, (now - lastFrame) / 1000);
            lastFrame = now;

            if (mode === 'running' && sim) {
                acc += pb ? (pb.paused ? 0 : dt * pbSpeed) : dt;
                const passedBefore = sim.passed.length;
                while (acc >= DT && sim.status === 'running') {
                    step(sim);
                    if (sim.steps % 3 === 0) trail.push([sim.ball.x, sim.ball.y]);
                    acc -= DT;
                }
                // sounds for what happened this frame
                if (sim.events) {
                    for (const e of sim.events) fx.play(e.kind, e.v);
                    sim.events.length = 0;
                }
                if (sim.passed.length > passedBefore) { showToast('Through the gap!'); fx.play('gap'); }
                // the star counts as soon as it's touched, even if this stroke then misses
                const starColors = ['#ffd166', '#ffe8a3', '#fff6d6', '#f4a261'];
                if (sim.star && simKind === 'stroke' && !save.star) {
                    save.star = true;
                    persist();
                    burst(level.star.x, level.star.y, starColors, 40);
                    fx.play('star');
                    const unlocked = BALL_SKINS.find(s => s.stars === totalStars());
                    showToast(unlocked ? '⭐ New ball unlocked: ' + unlocked.name + '!' : '⭐ Star collected!');
                    renderPanel();
                    renderBallButton();
                    unlockAch('star1');
                    checkProgress();
                } else if (sim.star && (simKind === 'watch' || simKind === 'replay') && !save.star) {
                    save.star = true;                       // in-memory only while watching (replays restore it after)
                    burst(level.star.x, level.star.y, starColors, 40);
                    fx.play('star');
                    showToast('⭐ Star!');
                }
                const target = clampCam(sim.ball.y - viewH * 0.4);
                cam += (target - cam) * Math.min(1, dt * 6);
                updatePlaybackPos();
                if (sim.status !== 'running') finish(sim.status);
            } else if (camTarget != null && !gesture) {
                cam += (camTarget - cam) * Math.min(1, dt * 5);
                if (Math.abs(camTarget - cam) < 0.5) { cam = camTarget; camTarget = null; }
            }

            // auto-scroll while dragging a piece near the top or bottom edge
            if (gesture && gesture.kind === 'piece' && lastPointer) {
                const edge = 56, speed = 600 * dt;
                let d = 0;
                if (lastPointer.sy < edge) d = -speed * (1 - lastPointer.sy / edge);
                else if (lastPointer.sy > cssH - edge) d = speed * (1 - (cssH - lastPointer.sy) / edge);
                if (d) { cam = clampCam(cam + d); movePieceTo(lastPointer.sx, lastPointer.sy); }
            }

            const time = now / 1000;
            const t = sim ? sim.t : 0;
            ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, -cam * dpr * scale);
            drawBackground();
            if (mode === 'edit' && gesture && gesture.kind === 'piece') drawNoGo();
            drawCourse(t, time);
            drawBars();
            drawGreen(time);
            drawStar(time);
            drawStart(time);
            for (const p of save.placed) {
                drawPiece(p, t, time, {
                    selected: p.id === selectedId && mode === 'edit',
                    invalid: gesture && gesture.kind === 'piece' && gesture.p === p && !pieceValid(p),
                    dragging: gesture && gesture.kind === 'piece' && gesture.p === p,
                    touched: mode === 'edit' && showGuides() && trajectory.touched && trajectory.touched[p.id],
                });
            }
            drawTrail();
            if (mode === 'edit' && showGuides()) drawTrajectory(time);
            drawBall(time);
            drawConfetti(dt);
            drawMap();
            requestAnimationFrame(frame);
        }

        renderPanel();
        requestAnimationFrame(frame);
        if (watch) setTimeout(() => playShot(0), 700);
        if (finishedSaves().length) keepProgress();
    }
})(typeof window !== 'undefined' ? window : globalThis);

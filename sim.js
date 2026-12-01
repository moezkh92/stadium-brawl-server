// Authoritative fight simulation for Clown vs Tifo - Stadium Brawl.
// Faithful Node port of the browser game's step()/updateF() logic (src/game.ts).
// Frame-based: one tick = one frame at 60 fps. No DOM, no rendering, no cosmetics.

const W = 800, H = 450, GROUND = 372;

const NAMES = { clown: 'ZA3LA', tifo: 'DANDOUK' };
const MOVES = {
  punch:   { dur: 18, a0: 5,  a1: 9,  dmg: 7,  reach: 96,  stun: 14, kb: 5 },
  kick:    { dur: 28, a0: 9,  a1: 15, dmg: 11, reach: 118, stun: 20, kb: 9 },
  special: { dur: 36, a0: 12, a1: 12, dmg: 18, reach: 0,   stun: 24, kb: 12 },
};

function newInp() { return { l: false, r: false, u: false, b: false, p: false, k: false, s: false }; }

function mk(kind, x, face) {
  return { kind, x, y: 0, vy: 0, face, hp: 100, meter: 0, state: 'idle', at: 0, dur: 0, done: false, wins: 0, flash: 0, vx: 0 };
}

class Sim {
  constructor() {
    this.inp = [newInp(), newInp()];
    this.projs = [];
    this.shake = 0;
    this.onEnd = null; // (winnerMessage) => {}
    this.startMatch();
  }

  startMatch() {
    this.f = [mk('clown', 260, 1), mk('tifo', 560, -1)];
    this.round = 1;
    this.resetRound();
  }

  resetRound() {
    const [a, b] = this.f;
    for (const [f, x, face] of [[a, 260, 1], [b, 560, -1]]) {
      f.x = x; f.y = 0; f.vy = 0; f.vx = 0; f.face = face; f.hp = 100; f.meter = 0; f.state = 'idle'; f.at = 0; f.flash = 0;
    }
    this.projs = []; this.timer = 60 * 60; this.phase = 'intro'; this.phaseT = 0;
    this.msg = 'ROUND ' + this.round; this.sub = '';
  }

  setInput(i, inp) {
    if (i !== 0 && i !== 1 || !inp) return;
    const cur = this.inp[i];
    cur.l = !!inp.l; cur.r = !!inp.r; cur.u = !!inp.u; cur.b = !!inp.b;
    if (inp.p) cur.p = true;   // edge-triggered: latched until the next tick consumes it
    if (inp.k) cur.k = true;
    if (inp.s) cur.s = true;
  }

  clearInput(i) { this.inp[i] = newInp(); }

  canAct(f) { return f.state === 'idle' || f.state === 'walk' || f.state === 'block'; }
  grounded(f) { return f.y >= 0; }

  startAttack(f, s) { f.state = s; f.at = 0; f.dur = MOVES[s].dur; f.done = false; }

  hurt(t, from, dmg, stun, kb, dirx) {
    if (t.state === 'ko') return;
    if (t.state === 'block' && t.face === -dirx) { t.hp -= dmg * 0.12; t.vx = dirx * kb * 0.4; t.meter = Math.min(100, t.meter + 3); t.flash = 4; return; }
    t.hp -= dmg; t.state = 'hit'; t.at = 0; t.dur = stun; t.vx = dirx * kb; t.flash = 6;
    t.meter = Math.min(100, t.meter + dmg * 0.8);
    if (from) from.meter = Math.min(100, from.meter + dmg * 1.2);
    this.shake = dmg > 10 ? 8 : 4;
    if (t.hp <= 0) { t.hp = 0; t.state = 'ko'; t.at = 0; t.vx = dirx * 6; t.vy = -8; }
  }

  step() {
    if (this.shake > 0) this.shake *= 0.8;
    this.phaseT++;
    if (this.phase === 'intro') { if (this.phaseT > 70) { this.phase = 'fight'; this.phaseT = 0; this.msg = ''; } }
    const [a, b] = this.f;
    if (this.phase === 'fight') {
      if (this.phaseT === 1) { this.msg = 'FIGHT!'; }
      if (this.phaseT > 45 && this.msg === 'FIGHT!') this.msg = '';
      this.timer--;
    }
    for (let i = 0; i < 2; i++) {
      const f = this.f[i], o = this.f[1 - i];
      const inp = this.phase !== 'fight' ? newInp() : this.inp[i];
      this.updateF(f, o, inp, this.phase === 'fight');
    }
    for (const p of this.inp) { p.p = false; p.k = false; p.s = false; }
    if (Math.abs(a.x - b.x) < 66 && a.y > -60 && b.y > -60) { const push = (66 - Math.abs(a.x - b.x)) / 2; if (a.x < b.x) { a.x -= push; b.x += push; } else { a.x += push; b.x -= push; } }
    for (const f of this.f) f.x = Math.max(75, Math.min(W - 75, f.x));
    for (const p of this.projs) {
      p.x += p.vx; p.life--;
      const t = this.f[1 - p.owner];
      if (Math.abs(p.x - t.x) < 34 && Math.abs((GROUND + t.y - 120) - p.y) < 100 && t.state !== 'ko') {
        this.hurt(t, this.f[p.owner], p.dmg, MOVES.special.stun, MOVES.special.kb, Math.sign(p.vx)); p.life = 0;
      }
    }
    this.projs = this.projs.filter(p => p.life > 0 && p.x > -40 && p.x < W + 40);
    if (this.phase === 'fight') {
      const ko = a.hp <= 0 || b.hp <= 0, timeUp = this.timer <= 0;
      if (ko || timeUp) {
        const w = a.hp === b.hp ? -1 : a.hp > b.hp ? 0 : 1;
        if (w >= 0) this.f[w].wins++;
        this.msg = ko ? 'K.O.!' : 'TIME!'; this.sub = w < 0 ? 'Draw' : NAMES[this.f[w].kind] + ' wins the round';
        this.phase = 'roundend'; this.phaseT = 0;
      }
    } else if (this.phase === 'roundend' && this.phaseT > 130) {
      if (a.wins >= 2 || b.wins >= 2 || this.round >= 3) {
        const w = a.wins === b.wins ? -1 : a.wins > b.wins ? 0 : 1;
        this.phase = 'matchend'; this.phaseT = 0;
        this.msg = w < 0 ? 'DRAW' : NAMES[this.f[w].kind] + ' WINS!';
        this.sub = 'Both players press READY for a rematch';
        if (this.onEnd) this.onEnd(this.msg);
      } else { this.round++; this.resetRound(); }
    }
  }

  updateF(f, o, inp, active) {
    if (f.y < 0 || f.vy < 0) { f.vy += 0.8; f.y += f.vy; if (f.y >= 0) { f.y = 0; f.vy = 0; } }
    f.x += f.vx; f.vx *= 0.82; if (Math.abs(f.vx) < 0.1) f.vx = 0;
    if (f.flash > 0) f.flash--;
    if (f.state === 'ko') { f.at++; return; }
    const g = this.grounded(f);
    if (f.state === 'idle' || f.state === 'walk' || f.state === 'block') {
      if (g) f.face = o.x >= f.x ? 1 : -1;
    }
    if (f.state === 'punch' || f.state === 'kick' || f.state === 'special' || f.state === 'hit') {
      f.at++;
      const m = f.state === 'hit' ? null : MOVES[f.state];
      if (m && !f.done && f.at >= m.a0 && f.at <= m.a1) {
        if (f.state === 'special') {
          f.done = true; f.meter = 0;
          this.projs.push({ x: f.x + f.face * 80, y: GROUND + f.y - 140, vx: f.face * 9, owner: f === this.f[0] ? 0 : 1, dmg: m.dmg, kind: f.kind, life: 120 });
        } else {
          const dx = (o.x - f.x) * f.face;
          if (dx > 0 && dx < m.reach && Math.abs(o.y - f.y) < 70) {
            f.done = true; this.hurt(o, f, m.dmg, m.stun, m.kb, f.face);
          }
        }
      }
      if (f.at >= f.dur) { f.state = 'idle'; f.at = 0; }
      return;
    }
    if (!active) { f.state = 'idle'; return; }
    if (inp.b && g) { f.state = 'block'; return; }
    f.state = 'idle';
    if (inp.s && f.meter >= 100 && g) { this.startAttack(f, 'special'); return; }
    if (inp.p) { this.startAttack(f, 'punch'); return; }
    if (inp.k) { this.startAttack(f, 'kick'); return; }
    const sp = 4.2;
    if (inp.l) { f.x -= sp; f.state = 'walk'; }
    if (inp.r) { f.x += sp; f.state = 'walk'; }
    if (inp.u && g) { f.vy = -14.5; f.y = -0.01; }
  }

  // Same compact snapshot shape the browser client's applyState() already understands.
  getState() {
    return {
      f: this.f.map(f => [f.x, f.y, f.vy, f.vx, f.face, f.hp, f.meter, f.state, f.at, f.dur, f.wins, f.flash]),
      p: this.projs.map(p => [p.x, p.y, p.vx, p.owner, p.dmg, p.kind, p.life]),
      ph: this.phase, pt: this.phaseT, t: this.timer, r: this.round, m: this.msg, s: this.sub, sh: this.shake,
    };
  }
}

// Force the match to end with `winnerSlot` as champion (forfeit path).
Sim.prototype.forceWin = function (winnerSlot) {
  const w = this.f[winnerSlot];
  this.phase = 'matchend'; this.phaseT = 0;
  this.msg = NAMES[w.kind] + ' WINS!';
  this.sub = 'Opponent disconnected';
  if (this.onEnd) this.onEnd(this.msg);
};

module.exports = { Sim, newInp, NAMES };

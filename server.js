// Stadium Brawl - authoritative 1v1 game server (Colyseus 0.16).
// Rooms: Quick Match (joinOrCreate) and private rooms (join by 5-letter code).
// The server runs the simulation; clients send inputs only, so HP, score and
// match results cannot be tampered with client-side.

const http = require('http');
const { Server, Room } = require('colyseus');
const { WebSocketTransport } = require('@colyseus/ws-transport');
const { Sim, newInp, NAMES } = require('./sim');

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function genCode() {
  let s = '';
  for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

// code -> roomId, single-process lookup for private rooms
const CODE_MAP = new Map();
function registerCode(roomId) {
  if (CODE_MAP.size > 500) CODE_MAP.delete(CODE_MAP.keys().next().value);
  let code = genCode();
  while (CODE_MAP.has(code)) code = genCode();
  CODE_MAP.set(code, roomId);
  return code;
}

const KINDS = ['clown', 'tifo'];
const COUNTDOWN_TICKS = 5 * 60; // 5 seconds at 60 ticks/s

class FightRoom extends Room {
  onCreate(options) {
    this.maxClients = 2;
    this.autoDispose = true;
    this.mode = options && options.mode === 'quick' ? 'quick' : 'private';
    if (this.mode === 'private') {
      this.setPrivate(true); // only joinable by id, never through Quick Match
      this.code = registerCode(this.roomId);
    }
    this.slots = [null, null];       // sessionId per seat
    this.ready = [false, false];
    this.connected = [false, false];
    this.phase = 'lobby';            // lobby | countdown | fight | ended
    this.countdown = -1;             // ticks left, when counting down
    this.sim = new Sim();
    this.sim.onEnd = () => {
      if (this.phase === 'fight') {
        this.phase = 'ended';
        this.ready = [false, false];
        this.broadcastLobby();
      }
    };
    this.tickN = 0;
    this.setSimulationInterval(() => this.tick(), 1000 / 60);

    this.onMessage('i', (client, m) => {
      const slot = this.slotOf(client.sessionId);
      if (slot === -1) return;
      this.sim.setInput(slot, {
        l: !!m.l, r: !!m.r, u: !!m.u, b: !!m.b, p: !!m.p, k: !!m.k, s: !!m.s,
      });
    });
    this.onMessage('ready', (client, m) => {
      const slot = this.slotOf(client.sessionId);
      if (slot === -1) return;
      if (this.phase !== 'lobby' && this.phase !== 'ended' && this.phase !== 'countdown') return;
      this.ready[slot] = !!(m && m.ready);
      if (this.ready[0] && this.ready[1] && this.slots[0] && this.slots[1]) {
        this.phase = 'countdown';
        this.countdown = COUNTDOWN_TICKS;
      } else if (this.phase === 'countdown') {
        this.phase = 'lobby';
        this.countdown = -1;
      }
      this.broadcastLobby();
    });
    this.onMessage('ping', (client, m) => { client.send('pong', m); });
  }

  slotOf(sessionId) {
    if (this.slots[0] === sessionId) return 0;
    if (this.slots[1] === sessionId) return 1;
    return -1;
  }

  lobbyState() {
    return {
      t: 'lobby',
      mode: this.mode,
      code: this.code || null,
      roomId: this.roomId,
      phase: this.phase,
      countdown: this.phase === 'countdown' ? Math.ceil(this.countdown / 60) : -1,
      players: [0, 1].map(i => ({
        slot: i,
        name: 'Player ' + (i + 1),
        kind: KINDS[i],
        label: NAMES[KINDS[i]],
        present: this.slots[i] !== null,
        connected: this.connected[i],
        ready: this.ready[i],
      })),
    };
  }

  broadcastLobby() { this.broadcast('lobby', this.lobbyState()); }

  onJoin(client) {
    const slot = this.slots[0] === null ? 0 : (this.slots[1] === null ? 1 : -1);
    if (slot === -1) { client.leave(4000); return; }
    this.slots[slot] = client.sessionId;
    this.connected[slot] = true;
    client.send('seat', { slot, kind: KINDS[slot], label: NAMES[KINDS[slot]] });
    this.broadcastLobby();
  }

  async onLeave(client, consented) {
    const slot = this.slotOf(client.sessionId);
    if (slot === -1) return;
    if (consented) { this.dropPlayer(slot, true); return; }
    // Unintentional drop: hold the seat and let the same player back in.
    this.connected[slot] = false;
    this.ready[slot] = false;
    if (this.phase === 'countdown') { this.phase = 'lobby'; this.countdown = -1; }
    this.broadcastLobby();
    try {
      await this.allowReconnection(client, 30);
      this.connected[slot] = true;
      this.broadcastLobby();
    } catch (e) {
      this.dropPlayer(slot, false);
    }
  }

  dropPlayer(slot, consented) {
    this.slots[slot] = null;
    this.connected[slot] = false;
    this.ready[slot] = false;
    if (this.phase === 'countdown') { this.phase = 'lobby'; this.countdown = -1; }
    if (this.phase === 'fight') {
      const other = 1 - slot;
      if (this.slots[other] !== null) {
        this.sim.forceWin(other);
        this.broadcast('s', this.sim.getState());
        this.phase = 'ended';
      }
    }
    this.broadcastLobby();
  }

  tick() {
    this.tickN++;
    if (this.phase === 'countdown') {
      this.countdown--;
      if (this.countdown <= 0) {
        this.phase = 'fight';
        this.countdown = -1;
        this.sim.startMatch();
        this.broadcast('start', {});
        this.broadcastLobby();
      } else if (this.countdown % 60 === 0) {
        this.broadcastLobby();
      }
      return;
    }
    if (this.phase !== 'fight') return;
    this.sim.step();
    if (this.tickN % 2 === 0) this.broadcast('s', this.sim.getState()); // 30 snapshots/s
  }

  onDispose() {
    if (this.code && CODE_MAP.get(this.code) === this.roomId) CODE_MAP.delete(this.code);
  }
}

const PORT = process.env.PORT || 2567;

const httpServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const url = (req.url || '').split('?')[0];
  if (url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  if (url.startsWith('/code/')) {
    const code = decodeURIComponent(url.slice(6)).toUpperCase().trim();
    const roomId = CODE_MAP.get(code);
    res.writeHead(roomId ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(roomId ? { roomId } : { error: 'no room with that code' }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('stadium-brawl-server');
});

const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

gameServer.define('fight', FightRoom);
gameServer.listen(PORT).then(() => {
  console.log('stadium-brawl-server listening on :' + PORT);
});

/* FreakRating jump boost panel. Runs in the page's MAIN world. */
(() => {
  'use strict';
  if (window.__frJumpPanel) return;
  window.__frJumpPanel = true;

  /* Сайт грузит больше 250 ресурсов, и движок выпадает из стандартного буфера
     resource timing. Увеличиваем буфер до того, как страница начнёт грузиться. */
  try { performance.setResourceTimingBufferSize(10000); } catch {}

  const STORE = 'fr:jump';
  const MIN = 1;
  const MAX = 10;
  const STEP = 0.25;
  const PRESETS = [1, 1.5, 2, 3, 4, 5, 8, 10];
  const ACCENT = '#22d3ee';
  const VALUE = '#fde047';
  /* Обычный прыжок: v=8.4, g=32 → высота v²/(2g) ≈ 1.1 блока. */
  const BASE_HEIGHT = 1.1;
  /* Движок роняет в рэгдолл при приземлении быстрее 17; после буста гасим падение чуть ниже порога. */
  const FALL_CAP = 16.5;
  const SUMMIT_ROOM = 'mall-climb';
  /* Вторая ступень подиума под колоколом (верх 240.6): до центра колокола (15.5; 0) 1 м. */
  const SUMMIT_POSE = [15.5, 240.6, 1.0, -Math.PI / 2, 0.05];

  let boost = 1;
  let hooked = false;
  let engineSeen = false;
  let installing = false;
  let warned = false;
  let panel = null;
  let slider = null;
  let valueEl = null;
  let heightEl = null;
  let statusEl = null;
  let diagEl = null;
  let flyEl = null;
  let noclipEl = null;
  let presetEls = [];
  let summitEl = null;
  let jumpApplied = false;
  let boostedAir = false;
  let flyOn = false;
  let flyOwned = false;
  let noclipOn = false;
  let cheatLatched = false;
  /* Скорость полёта — как обычная ходьба (4.3): сервер точно принимает такую скорость.
     Если сервер всё же пришлёт fix, возвращаемся в его точку и снижаем скорость. */
  let flySpeed = 4;
  let fixCount = 0;
  let lastFix = null;
  let lastFixAt = 0;
  let lastFixFrame = null;
  /* Диагностика полёта: что реально ушло на сервер и куда он вернул. */
  let sentCount = 0;
  let sentPose = null;
  let lastFixFrom = null;
  const fixLog = [];
  let live = null;
  let summitEntry = false;
  let summitInjected = 0;
  let summitPending = null;
  let lastSwitchFrame = null;
  let lastSwitchReply = null;
  let lastRoomId = null;
  const wrapped = new WeakSet();

  /* ================= Баскетбол: автобросок в кольцо =================
     Игра (election-*.js) шлёт на сервер hoop_shoot {yaw, pitch, power}, а сервер
     сам считает полёт мяча той же физикой, что и клиент. Значит, можно посчитать
     идеальный бросок из текущей позиции игрока и отправить его событием LiveView.
     Кольца есть только в спортзале (court = gym, x=±16, z=0). */

  /* Константы и коллайдеры мяча 1:1 из election-*.js. */
  const D2R = Math.PI / 180;
  const BR = 0.22;            // радиус мяча
  const GRAV = 11;
  const REST = 0.78;          // отскок от пола
  const WALL_REST = 0.6;
  const CEIL_REST = 0.5;
  const RIM_R = 0.55;         // радиус кольца
  const RIM_H = 3.05;         // высота кольца
  const RIM_TUBE = 0.24;      // толщина дужки
  const RING_REST = 0.55;
  const AIR_DRAG = 0.05;      // сопротивление воздуха в полёте
  const MAX_BALL_SPEED = 18;
  const STOP_SPEED = 0.05;
  const RELEASE_UP = 1.45;    // точка выброса над ногами
  const RELEASE_FWD = 0.5;    // и на сколько вперёд
  const BASE_POWER = 3;       // сила = 3 + 11 * power
  const EXTRA_POWER = 11;
  const LIFT = 1.2;

  const GYM = {
    walls: { minX: -18, maxX: 18, minZ: -14, maxZ: 14 },
    ceiling: 10,
    hoops: [{ x: -16, z: 0 }, { x: 16, z: 0 }],
    boxes: [
      ...[-1, 1].map((e) => { const t = e * 16.75; return [t - 0.04, t + 0.04, 2.9, 4, -1, 1, 0.62]; }),
      [-8, 8, 0, 0.45, -12.4, -11.6, 0.6],
      [-8, 8, 0, 0.9, -13.2, -12.4, 0.6],
      [-8, 8, 0, 1.35, -14, -13.2, 0.6],
      [13.4, 17.9, 0, 0.5, 10.4, 13.9, 0.2]
    ]
  };

  const clampN = (v, a, b) => Math.min(Math.max(v, a), b);
  const floorAt = (court, p) => {
    let top = 0;
    for (const [x0, x1, , y1, z0, z1] of court.boxes) {
      if (y1 > top && p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1 && p.y - BR >= y1 - 0.02) top = y1;
    }
    return top;
  };
  const restingOn = (p, floor) => p.y <= floor + BR + 1e-6 && p.vy === 0;
  const bounceWalls = (p, ax, vx, lo, hi) => {
    const v = Math.abs(p[vx]);
    if (p[ax] < lo) { p[ax] = lo; p[vx] = v * WALL_REST; }
    else if (p[ax] > hi) { p[ax] = hi; p[vx] = -v * WALL_REST; }
  };
  const bounceOff = (p, nx, ny, nz, depth, rest) => {
    p.x += nx * depth; p.y += ny * depth; p.z += nz * depth;
    const vn = p.vx * nx + p.vy * ny + p.vz * nz;
    if (vn >= 0) return 0;
    const k = (1 + rest) * vn;
    p.vx -= k * nx; p.vy -= k * ny; p.vz -= k * nz;
    return -vn;
  };
  const hitRim = (p, h) => {
    const dx = p.x - h.x, dz = p.z - h.z, d = Math.hypot(dx, dz);
    const ux = d > 1e-9 ? dx / d : 1, uz = d > 1e-9 ? dz / d : 0;
    const cx = h.x + ux * RIM_R, cz = h.z + uz * RIM_R;
    const side = d < 0.55 ? -0.04 : 0.04;
    const rx = p.x - cx + ux * side * BR, ry = p.y - RIM_H, rz = p.z - cz + uz * side * BR;
    const dist = Math.hypot(rx, ry, rz);
    if (dist >= RIM_TUBE) return 0;
    if (dist > 1e-9) return bounceOff(p, rx / dist, ry / dist, rz / dist, RIM_TUBE - dist, RING_REST);
    return bounceOff(p, 0, 1, 0, RIM_TUBE, RING_REST);
  };
  const hitBox = (p, box) => {
    const [x0, x1, y0, y1, z0, z1, rest] = box;
    const cx = p.x - clampN(p.x, x0, x1), cy = p.y - clampN(p.y, y0, y1), cz = p.z - clampN(p.z, z0, z1);
    const d2 = cx * cx + cy * cy + cz * cz;
    if (d2 >= BR * BR) return 0;
    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      return bounceOff(p, cx / d, cy / d, cz / d, BR - d, rest);
    }
    const faces = [
      [p.x - x0, -1, 0, 0], [x1 - p.x, 1, 0, 0], [p.y - y0, 0, -1, 0],
      [y1 - p.y, 0, 1, 0], [p.z - z0, 0, 0, -1], [z1 - p.z, 0, 0, 1]
    ].sort((a, b) => a[0] - b[0]);
    const [d, nx, ny, nz] = faces[0];
    return bounceOff(p, nx, ny, nz, d + BR, rest);
  };
  const shootVelocity = (x, y, z, yaw, pitch, power) => {
    const v = BASE_POWER + EXTRA_POWER * clampN(power, 0, 1);
    const sx = -Math.sin(yaw), sz = -Math.cos(yaw), cp = Math.cos(pitch);
    return {
      x: x + sx * RELEASE_FWD, y: y + RELEASE_UP, z: z + sz * RELEASE_FWD,
      vx: sx * cp * v, vy: Math.sin(pitch) * v + LIFT, vz: sz * cp * v
    };
  };

  /* Полёт мяча; шаг 1/120 с, как в игре. free=true — без столкновений (только
     для прицеливания): так траектория монотонно зависит от силы броска. */
  function simBall(court, start, free) {
    const e = { ...start }, dt = 1 / 120;
    let apex = e.y, rim = 0, basket = null, cross = null, hitCeil = false;
    for (let i = 0; i < 1200; i++) {
      const prevY = e.y;
      const fl = free ? 0 : floorAt(court, e);
      const vyNext = e.vy - GRAV * dt;
      e.x += e.vx * dt;
      e.y += ((e.vy + vyNext) / 2) * dt;
      e.z += e.vz * dt;
      e.vy = vyNext;
      if (!free && e.y < fl + BR) {
        const q = e.vy < 0 ? -e.vy * REST : e.vy;
        e.y = fl + BR;
        e.vy = q < 0.8 ? 0 : q;
      }
      if (court.ceiling !== null && e.y > court.ceiling - BR) {
        hitCeil = true;
        e.y = court.ceiling - BR;
        e.vy = -Math.abs(e.vy) * CEIL_REST;
      }
      const l = Math.hypot(e.vx, e.vz);
      const u = Math.min(!free && restingOn(e, fl) ? Math.max(l - (0.6 + 0.5 * l) * dt, 0) : l * (1 - AIR_DRAG * dt), MAX_BALL_SPEED);
      const k = l > 0 ? u / l : 0;
      e.vx *= k; e.vz *= k;
      if (!free) {
        bounceWalls(e, 'x', 'vx', court.walls.minX + BR, court.walls.maxX - BR);
        bounceWalls(e, 'z', 'vz', court.walls.minZ + BR, court.walls.maxZ - BR);
        for (const b of court.boxes) hitBox(e, b);
        for (const h of court.hoops) rim = Math.max(rim, hitRim(e, h));
      }
      apex = Math.max(apex, e.y);
      if (basket === null && prevY >= RIM_H && e.y < RIM_H) {
        const idx = court.hoops.findIndex((h) => (e.x - h.x) ** 2 + (e.z - h.z) ** 2 < RIM_R * RIM_R);
        if (cross === null) cross = { x: e.x, z: e.z };
        if (idx >= 0) {
          basket = idx;
          if (!free) { e.vx *= 0.25; e.vz *= 0.25; e.vy = Math.min(e.vy, -1); }
        }
      }
      if (basket !== null) break;
      if (cross !== null && e.y < RIM_H - 0.25) break;
      if (e.y < -1) break;
      if (!free && cross === null && i > 40 && restingOn(e, fl) && Math.hypot(e.vx, e.vz) < STOP_SPEED) break;
    }
    return { basket, cross, apex, rim, hitCeil };
  }

  /* Подбирает yaw/pitch/power так, чтобы мяч из (px,py,pz) опустился точно в кольцо hi. */
  function solveHoop(court, px, py, pz, hi) {
    const hoop = court.hoops[hi];
    let yaw = Math.atan2(-(hoop.x - px), -(hoop.z - pz));
    for (let it = 0; it < 4; it++) {
      const rx = px - Math.sin(yaw) * RELEASE_FWD, rz = pz - Math.cos(yaw) * RELEASE_FWD;
      yaw = Math.atan2(-(hoop.x - rx), -(hoop.z - rz));
    }
    const dirx = -Math.sin(yaw), dirz = -Math.cos(yaw);
    const maxApex = court.ceiling !== null ? court.ceiling - 0.45 : 1e9;
    const errAt = (pitch, power) => {
      const r = simBall(court, shootVelocity(px, py, pz, yaw, pitch, power), true);
      if (r.cross === null) return { reach: false, apex: r.apex, hitCeil: r.hitCeil };
      const ex = r.cross.x - hoop.x, ez = r.cross.z - hoop.z;
      return {
        reach: true, along: ex * dirx + ez * dirz, apex: r.apex,
        hitCeil: r.hitCeil, basket: r.basket
      };
    };
    /* Сначала пробуем средние углы, потом круче и ниже — берём первый рабочий. */
    const pitches = [52, 47, 58, 42, 63, 37, 68, 32, 73, 28, 78, 24, 83, 20, 87, 88];
    for (const pd of pitches) {
      const pitch = pd * D2R;
      /* Ограничение по потолку: apex растёт с силой. */
      let hiP = 1;
      const r1 = errAt(pitch, 1);
      if (r1.hitCeil || r1.apex > maxApex) {
        let a = 0, b = 1;
        for (let i = 0; i < 12; i++) {
          const m = (a + b) / 2;
          const rr = simBall(court, shootVelocity(px, py, pz, yaw, pitch, m), true);
          if (rr.hitCeil || rr.apex > maxApex) b = m; else a = m;
        }
        hiP = a;
      }
      if (hiP < 0.02) continue;
      const rHi = errAt(pitch, hiP);
      if (!rHi.reach || rHi.along < 0) continue;
      /* Дальность растёт с силой — ищем силу, при которой мяч опускается в центр кольца. */
      let power = hiP;
      if (rHi.along > 0) {
        let lo = 0, hi2 = hiP;
        for (let i = 0; i < 18; i++) {
          const m = (lo + hi2) / 2;
          const r = errAt(pitch, m);
          if (!r.reach || r.along < 0) lo = m; else hi2 = m;
        }
        power = (lo + hi2) / 2;
      }
      /* Проверяем полной симуляцией и чуть сдвигаем силу, если задел дужку. */
      for (const delta of [0, 0.004, -0.004, 0.01, -0.01, 0.02]) {
        const pw = Math.min(hiP, Math.max(0, power + delta));
        const s = shootVelocity(px, py, pz, yaw, pitch, pw);
        const rr = simBall(court, s);
        if (rr.hitCeil || rr.apex > maxApex) continue;
        if (rr.basket === hi) return { yaw, pitch, power: pw, apex: rr.apex };
      }
    }
    return null;
  }

  /* --- LiveView-сокет: шлём hoop_shoot от имени игры --- */
  const sockList = new Set();
  const wsSeen = new WeakMap();
  let wsHooked = false;

  function noteFrame(st, raw) {
    if (typeof raw !== 'string') return;
    let f; try { f = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(f) || typeof f[2] !== 'string') return;
    const ref = parseInt(f[1], 10);
    if (ref > st.maxRef) st.maxRef = ref;
    const topic = f[2];
    /* На одном сокете и LiveView-канал (lv:*), и канал мира (world:live):
       запоминаем join_ref именно LiveView-канала. */
    if (f[3] === 'phx_join' && topic.startsWith('lv:')) {
      st.lvTopic = topic; st.lvJoinRef = f[0];
    } else if (topic === st.lvTopic && f[0] != null) {
      st.lvJoinRef = f[0];
    }
    if (f[3] === 'event' && topic.startsWith('lv:')) {
      if (!st.lvTopic) { st.lvTopic = topic; st.lvJoinRef = f[0]; }
      const pl = f[4];
      if (pl && typeof pl === 'object' && pl.type === 'hook' && pl.cid !== undefined) {
        st.cid = pl.cid;
        if (pl.event) st.cids[pl.event] = pl.cid;
      }
    }
  }

  function readFrame(st, raw) {
    if (typeof raw !== 'string') return;
    let f; try { f = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(f)) return;
    if (f[2] === 'world:live' && f[3] === 'fix') lastFixFrame = f;
    if (summitPending && f[2] === summitPending.topic && String(f[1]) === String(summitPending.ref) && f[3] === 'phx_reply') {
      let resp = (f[4] && f[4].response !== undefined ? f[4].response : f[4]) || null;
      if (resp && resp.reply && typeof resp.reply === 'object') resp = resp.reply;
      lastSwitchReply = resp;
      summitPending = null;
      if (resp && resp.ok === false) hoopSay('сервер отклонил вход на вершину: ' + (resp.error || resp.hint || 'отказ'));
    }
    if (!st.waits.size || f[3] !== 'phx_reply') return;
    const key = String(f[1]);
    const cb = st.waits.get(key);
    if (!cb) return;
    st.waits.delete(key);
    try { cb(f[4] && f[4].response); } catch {}
  }

  /* При входе в комнату сервер принимает позу от клиента (switch_room). Подменяем
     позу входа в «Колонну» на площадку под колоколом — остальной поток смены
     комнаты остаётся штатным, а серверная позиция становится на вершине. */
  function rewriteSwitchFrame(raw) {
    if (!summitEntry || typeof raw !== 'string') return raw;
    let f; try { f = JSON.parse(raw); } catch { return raw; }
    if (!Array.isArray(f) || f[3] !== 'event' || !f[4] || typeof f[4] !== 'object') return raw;
    const pl = f[4];
    if (pl.type !== 'hook' || pl.event !== 'switch_room' || !pl.value || pl.value.room !== SUMMIT_ROOM) return raw;
    pl.value.pose = SUMMIT_POSE.slice();
    lastSwitchFrame = f;
    summitInjected++;
    summitPending = { topic: f[2], ref: f[1] };
    hoopSay('вход в «Колонну»: отправлена поза вершины');
    return JSON.stringify(f);
  }

  function hookSockets() {
    if (wsHooked) return;
    const Native = window.WebSocket;
    if (typeof Native !== 'function') return;
    wsHooked = true;
    class FRWebSocket extends Native {
      constructor(...args) {
        super(...args);
        const st = { maxRef: 0, lvTopic: null, lvJoinRef: null, cid: undefined, cids: {}, waits: new Map() };
        wsSeen.set(this, st);
        sockList.add(this);
        const send = this.send.bind(this);
        this.send = (data) => {
          const out = rewriteSwitchFrame(data);
          noteFrame(st, out);
          return send(out);
        };
        this.addEventListener('message', (ev) => readFrame(st, ev.data));
        this.addEventListener('close', () => sockList.delete(this));
      }
    }
    window.WebSocket = FRWebSocket;
  }

  /* Отправляет hook-событие LiveVue в текущую LiveView-сессию. */
  function sendLive(event, value, onReply) {
    for (const ws of sockList) {
      const st = wsSeen.get(ws);
      if (!st || ws.readyState !== 1 || !st.lvTopic) continue;
      const ref = String(++st.maxRef);
      const payload = { type: 'hook', event, value };
      /* cid компонента LiveVue: для hoop_shoot сначала ищем cid того же хука (hoop_state). */
      const cid = st.cids[event] !== undefined ? st.cids[event] : st.cid;
      if (typeof cid === 'number') payload.cid = cid;
      if (onReply) st.waits.set(ref, onReply);
      ws.send(JSON.stringify([st.lvJoinRef, ref, st.lvTopic, 'event', payload]));
      return true;
    }
    return false;
  }

  let hoopMsgEl = null;
  let hoopMsgTimer = 0;
  function hoopSay(text, sticky) {
    if (!hoopMsgEl) return;
    hoopMsgEl.textContent = text;
    if (hoopMsgTimer) { clearTimeout(hoopMsgTimer); hoopMsgTimer = 0; }
    if (!sticky) hoopMsgTimer = setTimeout(() => { if (hoopMsgEl) hoopMsgEl.textContent = HOOP_HINT; hoopMsgTimer = 0; }, 4000);
  }
  const HOOP_HINT = 'в спортзале, держа мяч: F8 — бросок в кольцо';

  function shootHoop() {
    const p = live && live.position;
    if (!p) return hoopSay('движок ещё не в мире');
    if (p.x < -17.6 || p.x > 17.6 || p.z < -13.6 || p.z > 13.9) return hoopSay('кольца — в спортзале (зал выборов)');
    const hi = Math.hypot(p.x + 16, p.z) <= Math.hypot(p.x - 16, p.z) ? 0 : 1;
    let sol = null;
    try { sol = solveHoop(GYM, p.x, p.y, p.z, hi); } catch {}
    if (!sol) return hoopSay('отсюда не добросить — подойди ближе к кольцу');
    const sent = sendLive('hoop_shoot', { yaw: sol.yaw, pitch: sol.pitch, power: sol.power }, (resp) => {
      const r = resp && resp.reply && typeof resp.reply === 'object' ? resp.reply : resp;
      if (r && r.ok === false) hoopSay('сервер: ' + (r.error || 'бросок отклонён'));
      else hoopSay('бросок в кольцо отправлен ✓');
    });
    if (!sent) return hoopSay('нет связи с сервером — бросок не отправлен');
    hoopSay('бросаю: угол ' + Math.round(sol.pitch / D2R) + '°, сила ' + Math.round(sol.power * 100) + '%');
  }

  /* Колокол на вершине «Колонны» (mall-climb, 240 м, центр площадки x≈15.5, z≈0):
     клиент шлёт climb_top, сервер проверяет высоту и выдаёт плащ покорителя. */
  function ringBell() {
    const p = live && live.position;
    if (!p) return hoopSay('движок ещё не в мире');
    if (live.roomId && live.roomId !== SUMMIT_ROOM) return hoopSay('колокол — на вершине «Колонны» (mall-climb), а ты в комнате ' + live.roomId);
    const dist = Math.hypot(p.x - 15.5, p.z);
    /* Если вход на вершину подменялся, локальная поза может отставать от серверной —
       отправляем запрос, пусть решает сервер. */
    if (!summitInjected && (p.y <= 239 || dist >= 1.8)) {
      return hoopSay('до колокола далеко: ты (' + p.x.toFixed(1) + '; ' + p.y.toFixed(1) + '; ' + p.z.toFixed(1) +
        '), нужно (15.5; >239; 0), до центра ' + dist.toFixed(1) + ' м — лети к центру площадки');
    }
    const sent = sendLive('climb_top', { _room: SUMMIT_ROOM }, (resp) => {
      const r = resp && resp.reply && typeof resp.reply === 'object' ? resp.reply : resp;
      if (!r || r.ok === false) return hoopSay('сервер: ' + ((r && r.error) || 'звонок отклонён'));
      const secs = typeof r.seconds === 'number' ? ' за ' + Math.round(r.seconds) + ' с' : '';
      hoopSay('Вершина взята' + secs + '!' + (r.cape ? ' Плащ покорителя твой — надень у гардероба.' : r.first ? ' Приз — в кладовке квартиры.' : ''), true);
    });
    if (!sent) return hoopSay('нет связи с сервером — звонок не отправлен');
    hoopSay('бью в колокол…');
  }

  hookSockets();
  try {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'F8') { e.preventDefault(); shootHoop(); }
      else if (e.code === 'F9') { e.preventDefault(); ringBell(); }
    }, true);
  } catch {}

  const clamp = (n) => {
    n = Number(n);
    if (!Number.isFinite(n)) n = 1;
    return Math.min(MAX, Math.max(MIN, Math.round(n / STEP) * STEP));
  };
  const fmt = (n) => String(Math.round(n * 100) / 100);

  try {
    const saved = parseFloat(localStorage.getItem(STORE));
    if (Number.isFinite(saved)) boost = clamp(saved);
  } catch {}
  if (boost > 1) cheatLatched = true;

  /* stepPhysics передаёт импульс прыжка в room.solids.advance(...) последним аргументом opts.jump.
     Умножаем его — это ускоряет обычный прыжок, воду и трюки с трамплинов, не трогая гравитацию. */
  function wrapSolids(solids) {
    if (!solids || wrapped.has(solids)) return;
    const advance = solids.advance;
    if (typeof advance !== 'function') return;
    wrapped.add(solids);
    solids.advance = function (pos, dx, dz, vy, dt, opts) {
      if (boost > 1 && opts && typeof opts.jump === 'number' && opts.jump > 0) {
        opts.jump *= boost;
        jumpApplied = true;
      }
      if (noclipOn) {
        /* Вертикаль считает движок (гравитация, пол, прыжок), горизонталь
           двигаем сами — стены и мебель больше не мешают. */
        const probe = pos && typeof pos.clone === 'function' ? pos.clone() : { x: pos.x, y: pos.y, z: pos.z };
        const res = advance.call(solids, probe, 0, 0, vy, dt, opts);
        pos.x += dx;
        pos.z += dz;
        pos.y = probe.y;
        return res;
      }
      return advance.call(solids, pos, dx, dz, vy, dt, opts);
    };
  }

  function patchEngine(P) {
    if (!P || P.__frJumpHooked || typeof P.stepPhysics !== 'function') return false;
    P.__frJumpHooked = true;

    /* Сервер присылает fix и клиент вызывает correct() — это и есть телепорт назад.
       После первого включения буста/полёта игнорируем возвраты до перезагрузки страницы:
       сервер шлёт fix с координатами спавна ещё некоторое время и после выключения. */
    if (typeof P.correct === 'function') {
      const correct = P.correct;
      P.correct = function (at, look) {
        /* В полёте fix — это ответ сервера «твоя поза не принята, вот последняя принятая».
           Игнорировать его нельзя: локально мы улетим, а другие останутся видеть нас
           на старом месте. Возвращаемся в точку сервера; если fix повторился сразу —
           значит скорость всё ещё выше лимита, снижаем её. */
        if (flyOn) {
          fixCount++;
          lastFix = at;
          lastFixFrom = [this.position.x, this.position.y, this.position.z];
          fixLog.push({ t: Date.now(), at: [at[0], at[1], at[2]], from: lastFixFrom });
          if (fixLog.length > 10) fixLog.shift();
          const now = Date.now();
          if (now - lastFixAt < 2000 && flySpeed > 1.25) {
            flySpeed = Math.max(1.25, Math.round(flySpeed * 0.75 * 4) / 4);
            hoopSay('сервер вернул на место — скорость полёта ' + fmt(flySpeed) + ' бл/с');
          }
          lastFixAt = now;
          return correct.call(this, at, look);
        }
        if (boost > 1 || cheatLatched) return;
        return correct.call(this, at, look);
      };
    }

    const step = P.stepPhysics;
    P.stepPhysics = function (dt) {
      if (!engineSeen) {
        engineSeen = true;
        updateStatus();
      }
      live = this;
      /* Позы уходят в сеть из callbacks.move (engine.frame → move), а не из stepPhysics.
         Считаем их, чтобы панель показывала, что сервер реально получил. */
      const cb = this.callbacks;
      if (cb && typeof cb.move === 'function' && !cb.__frMoveHooked) {
        const move = cb.move;
        cb.__frMoveHooked = true;
        cb.move = function (pose) {
          sentCount++;
          sentPose = [pose[0], pose[1], pose[2]];
          return move.apply(this, arguments);
        };
      }
      if (this.roomId !== lastRoomId) {
        if (lastRoomId === SUMMIT_ROOM) summitInjected = 0;
        lastRoomId = this.roomId;
      }
      try {
        const solids = this.room && this.room.solids;
        if (solids) wrapSolids(solids);
      } catch {}
      /* Полёт: движок уже умеет свободный полёт в режиме motion='noclip'
         (WASD, Space — вверх, Shift — вниз, без коллизий). */
      if (flyOn) {
        if (this.motion === 'walk') {
          this.motion = 'noclip';
          flyOwned = true;
          this.velocityY = 0;
        }
        /* Летим сами с ограниченной скоростью: встроенный noclip-полёт даёт
           13 блока/с, сервер такую позу отбрасывает. */
        const keys = this.keys || new Set();
        const fwd = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
        const side = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
        const up = Number(keys.has('Space')) - Number(this.sprintDown || keys.has('ShiftLeft') || keys.has('ShiftRight'));
        if (fwd || side || up) {
          const yaw = this.yaw || 0;
          let mx = -Math.sin(yaw) * fwd + Math.cos(yaw) * side;
          let mz = -Math.cos(yaw) * fwd - Math.sin(yaw) * side;
          let my = up;
          const len = Math.hypot(mx, mz, my) || 1;
          const k = (flySpeed * dt) / len;
          this.position.x += mx * k;
          this.position.z += mz * k;
          this.position.y += my * k;
        }
        this.velocityY = 0;
        /* В полёте считаемся «на земле»: комната «Колонна» (mall-climb) следит за
           высотой только у приземлённого игрока и шлёт серверу climb_mark. */
        this.onGround = true;
        /* За пределами габаритов комнаты сервер позы не принимает — не вылетаем. */
        if (this.roomId === 'mall-climb') {
          this.position.x = clampN(this.position.x, -0.5, 30.5);
          this.position.y = clampN(this.position.y, 0, 241);
          this.position.z = clampN(this.position.z, -12, 12);
        }
        if (this.knockback && this.knockback.set) this.knockback.set(0, 0, 0);
        return;
      } else if (flyOwned) {
        flyOwned = false;
        if (this.motion === 'noclip') {
          this.motion = 'walk';
          this.velocityY = 0;
        }
        this.onGround = false;
        boostedAir = true;
        try { this.lastSent = ''; } catch {}
      }
      jumpApplied = false;
      if (boostedAir && this.velocityY < -FALL_CAP) this.velocityY = -FALL_CAP;
      const wasGround = this.onGround;
      const res = step.call(this, dt);
      if (this.onGround || this.flying || this.ferried) boostedAir = false;
      else if (wasGround && jumpApplied) boostedAir = true;
      return res;
    };
    return true;
  }

  function engineUrl() {
    try {
      const hit = performance.getEntriesByType('resource')
        .map((e) => e.name)
        .find((n) => /\/assets\/(?:world)?engine-[A-Za-z0-9_-]+\.js(?:$|[?#])/.test(n));
      if (hit) return hit.split('#')[0];
    } catch {}
    return null;
  }

  async function install() {
    if (hooked || installing) return;
    installing = true;
    try {
      const url = engineUrl();
      if (!url) return;
      const mod = await import(url);
      const proto = mod && mod.WorldEngine && mod.WorldEngine.prototype;
      if (proto && patchEngine(proto)) hooked = true;
    } catch (e) {
      if (!warned) {
        warned = true;
        console.warn('[jump]', e);
      }
    } finally {
      installing = false;
    }
  }

  const CSS = [
    '#fr-jump-panel{position:fixed;left:16px;top:16px;z-index:2147483647;width:360px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:16px;background:rgba(9,9,11,.94);border:2px solid ' + ACCENT + ';border-radius:18px;color:#fff;font:13px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;box-shadow:0 0 0 3px rgba(0,0,0,.45),0 14px 44px rgba(0,0,0,.6);user-select:none;-webkit-user-select:none}',
    '#fr-jump-panel *{box-sizing:border-box}',
    '#fr-jump-panel .frj-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '#fr-jump-panel .frj-title{font-size:12px;letter-spacing:.24em;color:#a5f3fc}',
    '#fr-jump-panel .frj-value{margin:2px 0 0;display:flex;align-items:baseline;justify-content:center;gap:8px}',
    '#fr-jump-panel .frj-value b{font-size:52px;line-height:1;letter-spacing:-.05em;color:' + VALUE + ';text-shadow:0 0 22px rgba(253,224,71,.35)}',
    '#fr-jump-panel .frj-value span{font-size:11px;color:#a1a1aa}',
    '#fr-jump-panel .frj-range{-webkit-appearance:none;appearance:none;width:100%;height:10px;margin:16px 0 14px;background:#27272a;border-radius:999px;outline:none;cursor:pointer}',
    '#fr-jump-panel .frj-range::-webkit-slider-thumb{-webkit-appearance:none;width:26px;height:26px;border-radius:50%;background:' + VALUE + ';border:3px solid #09090b;box-shadow:0 0 0 2px ' + ACCENT + ';cursor:pointer}',
    '#fr-jump-panel .frj-range::-moz-range-thumb{width:24px;height:24px;border-radius:50%;background:' + VALUE + ';border:3px solid #09090b;box-shadow:0 0 0 2px ' + ACCENT + ';cursor:pointer}',
    '#fr-jump-panel .frj-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}',
    '#fr-jump-panel .frj-preset{padding:9px 0;font:inherit;font-size:13px;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-preset:hover{border-color:' + ACCENT + '}',
    '#fr-jump-panel .frj-preset.on{background:' + ACCENT + ';border-color:' + ACCENT + ';color:#09090b;font-weight:700}',
    '#fr-jump-panel .frj-fly{width:100%;margin-top:8px;padding:10px 0;font:inherit;font-size:12px;letter-spacing:.08em;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-fly:hover{border-color:' + ACCENT + '}',
    '#fr-jump-panel .frj-fly.on{background:' + ACCENT + ';border-color:' + ACCENT + ';color:#09090b;font-weight:700}',
    '#fr-jump-panel .frj-noclip{width:100%;margin-top:6px;padding:10px 0;font:inherit;font-size:12px;letter-spacing:.08em;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-noclip:hover{border-color:' + ACCENT + '}',
    '#fr-jump-panel .frj-noclip.on{background:#a78bfa;border-color:#a78bfa;color:#09090b;font-weight:700}',
    '#fr-jump-panel .frj-summit{width:100%;margin-top:6px;padding:10px 0;font:inherit;font-size:12px;letter-spacing:.08em;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-summit:hover{border-color:#4ade80}',
    '#fr-jump-panel .frj-summit.on{background:#4ade80;border-color:#4ade80;color:#09090b;font-weight:700}',
    '#fr-jump-panel .frj-hoop{width:100%;margin-top:6px;padding:10px 0;font:inherit;font-size:12px;letter-spacing:.08em;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-hoop:hover{border-color:#f97316}',
    '#fr-jump-panel .frj-bell{width:100%;margin-top:6px;padding:10px 0;font:inherit;font-size:12px;letter-spacing:.08em;background:#18181b;color:#e4e4e7;border:1px solid #3f3f46;border-radius:9px;cursor:pointer}',
    '#fr-jump-panel .frj-bell:hover{border-color:#facc15}',
    '#fr-jump-panel .frj-hoop-msg{margin-top:6px;font-size:10px;line-height:1.35;color:#fdba74;min-height:14px}',
    '#fr-jump-panel .frj-diag{margin-top:6px;font-size:10px;line-height:1.35;color:#67e8f9;cursor:pointer}',
    '#fr-jump-panel .frj-diag:hover{color:#a5f3fc}',
    '#fr-jump-panel .frj-foot{margin-top:10px;display:flex;align-items:flex-end;justify-content:space-between;gap:10px;font-size:10px;line-height:1.45;color:#a1a1aa}',
    '#fr-jump-panel .frj-foot #frj-status{color:#d4d4d8}',
    '#fr-jump-panel .frj-keys{text-align:right;white-space:nowrap}',
    '@media (max-width:560px){#fr-jump-panel{left:8px;top:8px;width:calc(100vw - 16px);padding:12px}#fr-jump-panel .frj-value b{font-size:42px}}'
  ].join('\n');

  function setStatus(text) {
    if (statusEl && statusEl.textContent !== text) statusEl.textContent = text;
  }

  function updateStatus() {
    if (!engineSeen) return;
    const parts = [];
    if (boost > 1) parts.push('буст ×' + fmt(boost));
    if (flyOn) parts.push('полёт');
    if (noclipOn) parts.push('ноуклип');
    if (summitEntry) parts.push('вход на вершину');
    if (!parts.length) { setStatus(cheatLatched ? 'обычный прыжок · античит обойдён' : 'обычный прыжок'); return; }
    setStatus(parts.join(' · ') + ' активен · античит обойдён');
  }

  /* Диагностика полёта прямо в панели: не нужно лезть в консоль. */
  function diagText() {
    if (!flyOn && !sentCount && !fixCount && !summitInjected) return '';
    const bits = [];
    if (flyOn) bits.push('полёт ' + fmt(flySpeed) + ' бл/с');
    if (sentCount) bits.push('поз ' + sentCount);
    if (fixCount) {
      const age = lastFixAt ? Math.max(0, (Date.now() - lastFixAt) / 1000) : 0;
      let s = 'fix ' + fixCount + ' · ' + (age < 90 ? fmt(age) + ' с назад' : Math.round(age / 60) + ' мин назад');
      if (lastFix && lastFixFrom) {
        const d = Math.hypot(lastFixFrom[0] - lastFix[0], lastFixFrom[1] - lastFix[1], lastFixFrom[2] - lastFix[2]);
        s += ' · откат ' + fmt(d) + ' бл';
      }
      bits.push(s);
    }
    if (summitInjected) bits.push('вершина ' + summitInjected);
    return bits.join(' · ') + ' · 📋';
  }

  function paintDiag() {
    if (!diagEl) return;
    const text = diagText();
    if (diagEl.hidden !== !text) diagEl.hidden = !text;
    if (diagEl.textContent !== text) diagEl.textContent = text;
  }

  function diagJson() {
    return JSON.stringify({
      room: live ? live.roomId : null,
      pos: live ? [live.position.x, live.position.y, live.position.z] : null,
      fly: flyOn, flySpeed, fixes: fixCount, sent: sentCount, sentPose,
      lastFix, lastFixFrom, lastFixAt, fixLog,
      summitEntry, summitInjected, lastSwitchReply
    }, null, 1);
  }

  function copyDiag() {
    const text = diagJson();
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      hoopSay('диагностика в буфере — вставь в чат', false);
    } catch {
      hoopSay('буфер недоступен: ' + text.slice(0, 120), false);
    }
  }

  function paintFly() {
    if (flyEl) {
      flyEl.classList.toggle('on', flyOn);
      flyEl.setAttribute('aria-pressed', String(flyOn));
      flyEl.textContent = flyOn ? '✈ ЛЕТАТЬ: ВКЛ' : '✈ ЛЕТАТЬ: ВЫКЛ';
    }
    if (noclipEl) {
      noclipEl.classList.toggle('on', noclipOn);
      noclipEl.setAttribute('aria-pressed', String(noclipOn));
      noclipEl.textContent = noclipOn ? '◈ НОУКЛИП: ВКЛ' : '◈ НОУКЛИП: ВЫКЛ';
    }
  }

  function setFly(on) {
    flyOn = !!on;
    if (flyOn) cheatLatched = true;
    paintFly();
    updateStatus();
  }

  function setNoclip(on) {
    noclipOn = !!on;
    if (noclipOn) cheatLatched = true;
    paintFly();
    updateStatus();
  }

  function paintSummit() {
    if (!summitEl) return;
    summitEl.classList.toggle('on', summitEntry);
    summitEl.setAttribute('aria-pressed', String(summitEntry));
    summitEl.textContent = summitEntry ? '🏔 ВХОД НА ВЕРШИНУ: ВКЛ' : '🏔 ВХОД НА ВЕРШИНУ: ВЫКЛ';
  }

  function setSummitEntry(on) {
    summitEntry = !!on;
    if (summitEntry) cheatLatched = true;
    paintSummit();
    updateStatus();
    hoopSay(summitEntry
      ? 'вход на вершину: вкл — зайди в «Колонну» через меню комнат: поза входа станет площадкой у колокола'
      : 'вход на вершину: выкл', false);
  }

  function paint() {
    if (slider) slider.value = String(boost);
    if (valueEl) valueEl.textContent = '×' + fmt(boost);
    if (heightEl) {
      const h = BASE_HEIGHT * boost * boost;
      heightEl.textContent = 'высота ≈ ' + (h >= 100 ? Math.round(h) : Math.round(h * 10) / 10) + ' бл.';
    }
    for (const b of presetEls) {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.boost) - boost) < 1e-6);
    }
  }

  function setBoost(n, save) {
    boost = clamp(n);
    if (boost > 1) cheatLatched = true;
    paint();
    if (save) {
      try { localStorage.setItem(STORE, fmt(boost)); } catch {}
    }
    updateStatus();
  }

  /* Если рядом стоит панель скорости — сдвигаем свою вправо или вниз, чтобы не перекрываться. */
  function place() {
    if (!panel) return;
    panel.style.left = '';
    panel.style.top = '';
    let r = null;
    for (const id of ['fr-speed-panel', 'fr-speed-mini']) {
      const el = document.getElementById(id);
      if (!el || !el.getClientRects) continue;
      if (!el.getClientRects().length) continue;
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) { r = b; break; }
    }
    if (!r) return;
    const w = panel.offsetWidth || 360;
    if (r.right + 12 + w <= window.innerWidth - 8) panel.style.left = Math.round(r.right + 12) + 'px';
    else if (r.left - 12 - w >= 8) panel.style.left = Math.round(r.left - 12 - w) + 'px';
    else panel.style.top = Math.round(r.bottom + 12) + 'px';
  }

  function build() {
    if (panel || !document.body) return;

    const style = document.createElement('style');
    style.id = 'fr-jump-style';
    style.textContent = CSS;
    (document.head || document.documentElement).append(style);

    panel = document.createElement('div');
    panel.id = 'fr-jump-panel';
    panel.innerHTML = [
      '<div class="frj-head"><span class="frj-title">ЖАМП БУСТ</span></div>',
      '<div class="frj-value"><b id="frj-value">×1</b><span id="frj-height">высота ≈ 1.1 бл.</span></div>',
      '<input id="frj-range" class="frj-range" type="range" min="' + MIN + '" max="' + MAX + '" step="' + STEP + '" aria-label="Жамп буст">',
      '<div class="frj-presets"></div>',
      '<button id="frj-fly" class="frj-fly" type="button" aria-pressed="false">✈ ЛЕТАТЬ: ВЫКЛ</button>',
      '<button id="frj-noclip" class="frj-noclip" type="button" aria-pressed="false">◈ НОУКЛИП: ВЫКЛ</button>',
      '<button id="frj-summit" class="frj-summit" type="button" aria-pressed="false">🏔 ВХОД НА ВЕРШИНУ: ВЫКЛ</button>',
      '<button id="frj-bell" class="frj-bell" type="button">🔔 УДАРИТЬ В КОЛОКОЛ · F9</button>',
      '<button id="frj-hoop" class="frj-hoop" type="button">🏀 ТОЧНЫЙ БРОСОК · F8</button>',
      '<div class="frj-hoop-msg" id="frj-hoop-msg">' + HOOP_HINT + '</div>',
      '<div class="frj-diag" id="frj-diag" hidden title="нажми, чтобы скопировать"></div>',
      '<div class="frj-foot"><span id="frj-status">ищу движок… (войди в мир)</span>',
      '<span class="frj-keys">Esc — мышь</span></div>'
    ].join('');
    document.body.append(panel);

    valueEl = panel.querySelector('#frj-value');
    heightEl = panel.querySelector('#frj-height');
    slider = panel.querySelector('#frj-range');
    statusEl = panel.querySelector('#frj-status');
    diagEl = panel.querySelector('#frj-diag');
    diagEl.addEventListener('click', copyDiag);
    flyEl = panel.querySelector('#frj-fly');
    flyEl.addEventListener('click', () => {
      setFly(!flyOn);
      flyEl.blur();
    });
    noclipEl = panel.querySelector('#frj-noclip');
    noclipEl.addEventListener('click', () => {
      setNoclip(!noclipOn);
      noclipEl.blur();
    });
    summitEl = panel.querySelector('#frj-summit');
    summitEl.addEventListener('click', () => {
      setSummitEntry(!summitEntry);
      summitEl.blur();
    });
    hoopMsgEl = panel.querySelector('#frj-hoop-msg');
    const bellEl = panel.querySelector('#frj-bell');
    bellEl.addEventListener('click', () => {
      ringBell();
      bellEl.blur();
    });
    const hoopEl = panel.querySelector('#frj-hoop');
    hoopEl.addEventListener('click', () => {
      shootHoop();
      hoopEl.blur();
    });
    const box = panel.querySelector('.frj-presets');
    for (const p of PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'frj-preset';
      b.dataset.boost = String(p);
      b.textContent = fmt(p) + '×';
      b.addEventListener('click', () => {
        setBoost(p, true);
        b.blur();
      });
      box.append(b);
      presetEls.push(b);
    }

    slider.addEventListener('input', () => setBoost(parseFloat(slider.value), true));

    paint();
    paintFly();
    paintSummit();
    place();
    paintDiag();
    if (hooked) setStatus('движок подключён, жду мир…');
  }

  function tick() {
    if (!panel && document.body && document.getElementById('world-root')) build();
    if (!panel) return;
    place();
    paintDiag();
    if (engineSeen) updateStatus();
    else if (hooked) setStatus('движок подключён, жду мир…');
    else setStatus('ищу движок… (войди в мир)');
  }

  /* Небольшой API для тестов и отладки из консоли. */
  window.__frJump = {
    setBoost: (n) => setBoost(n, true),
    setFly,
    setNoclip,
    setSummitEntry,
    setFlySpeed: (n) => { flySpeed = Math.max(1, Math.min(20, Number(n) || 6.5)); },
    shoot: shootHoop,
    ring: ringBell,
    solveHoop: (px, py, pz, hi) => solveHoop(GYM, px, py, pz, hi),
    get fly() { return flyOn; },
    get noclip() { return noclipOn; },
    get boost() { return boost; },
    get flySpeed() { return flySpeed; },
    get fixes() { return fixCount; },
    get sent() { return sentCount; },
    get lastFixFrom() { return lastFixFrom; },
    get fixLog() { return fixLog.slice(); },
    diag: () => JSON.parse(diagJson()),
    copyDiag,
    get lastFix() { return lastFix; },
    get lastFixFrame() { return lastFixFrame; },
    get summitEntry() { return summitEntry; },
    get summitInjected() { return summitInjected; },
    get lastSwitchFrame() { return lastSwitchFrame; },
    get lastSwitchReply() { return lastSwitchReply; }
  };

  setInterval(tick, 400);
  setInterval(install, 1000);
  tick();
  install();
})();

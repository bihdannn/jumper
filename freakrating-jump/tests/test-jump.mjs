/* Self-check: run with `node tests/test-jump.mjs`. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const code = fs.readFileSync(path.join(here, '..', 'jump.js'), 'utf8');
const mockPath = path.join(here, 'assets', 'engine-mock.js');
let runId = 0;
let fakeSocket = null;

/* Фейковый WebSocket: ловит кадры LiveView, которые шлёт расширение. */
class FakeWS {
  constructor() { this.readyState = 1; this.sent = []; this.listeners = {}; fakeSocket = this; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(data); }
  emit(type, data) { for (const fn of this.listeners[type] || []) fn({ data }); }
}

async function load(saved, withWS) {
  const url = pathToFileURL(mockPath).href + '?run=' + ++runId;
  const { WorldEngine } = await import(url);
  Object.defineProperty(globalThis, 'performance', {
    value: { getEntriesByType: () => [{ name: url }] },
    configurable: true
  });
  globalThis.localStorage = { getItem: () => saved, setItem() {} };
  fakeSocket = null;
  globalThis.window = { addEventListener() {}, __frJump: null, WebSocket: withWS ? FakeWS : undefined };
  globalThis.document = { body: null, getElementById: () => null };
  globalThis.setInterval = () => 0;

  new Function(code)();
  for (let i = 0; i < 200 && !WorldEngine.prototype.__frJumpHooked; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(WorldEngine.prototype.__frJumpHooked, true, 'движок должен подключиться');
  return new WorldEngine();
}

function jump(engine, dt = 1 / 60, maxSteps = 6000) {
  engine.position.y = 0;
  engine.velocityY = 0;
  engine.onGround = true;
  engine.flop.falls = 0;
  engine.keys.add('Space');
  let peak = 0;
  let landed = false;
  for (let i = 0; i < maxSteps; i++) {
    engine.stepPhysics(dt);
    if (i === 0) engine.keys.delete('Space');
    peak = Math.max(peak, engine.position.y);
    if (i > 2 && engine.onGround) {
      landed = true;
      break;
    }
  }
  return { peak, landed, falls: engine.flop.falls };
}

function drop(engine, height = 100, dt = 1 / 60) {
  engine.position.y = height;
  engine.velocityY = 0;
  engine.onGround = false;
  engine.flop.falls = 0;
  for (let i = 0; i < 2000 && !engine.onGround; i++) engine.stepPhysics(dt);
  return engine.flop.falls;
}

const baseEng = await load(null);
const base = jump(baseEng);
assert.ok(base.landed, 'обычный прыжок приземляется');
assert.ok(Math.abs(base.peak / 1.1 - 1) < 0.1, 'обычная высота ≈ 1.1 блока, получено ' + base.peak);
assert.equal(base.falls, 0, 'обычный прыжок без рэгдолла');
baseEng.position.x = 5; baseEng.position.y = 6; baseEng.corrections = 0;
baseEng.correct([0, 0, 0]);
assert.equal(baseEng.position.x, 0, 'на ×1 возврат античита работает');
assert.equal(baseEng.corrections, 1);

for (const [saved, k] of [['2', 2], ['5', 5], ['10', 10], ['999', 10], ['0', 1]]) {
  const eng = await load(saved);
  const res = jump(eng);
  assert.ok(res.landed, `прыжок ×${k} приземляется`);
  if (k === 1) {
    assert.ok(Math.abs(res.peak / base.peak - 1) < 0.02, 'значение 0 сбрасывается к ×1');
  } else {
    const ratio = res.peak / base.peak;
    assert.ok(Math.abs(ratio / (k * k) - 1) < 0.08, `высота ×${k} растёт как ${k}², получено ${ratio.toFixed(2)}`);
  }
  assert.equal(res.falls, 0, `приземление после буста ×${k} без рэгдолла`);

  eng.position.x = 5;
  eng.corrections = 0;
  eng.correct([0, 0, 0]);
  assert.equal(eng.position.x, k === 1 ? 0 : 5, `возврат античита при ×${k}`);
  assert.equal(eng.corrections, k === 1 ? 1 : 0);

  const ledgeFall = drop(eng);
  assert.equal(ledgeFall, 1, `обычное падение с высоты при ×${k} всё ещё роняет в рэгдолл`);
}

// Полёт: включается на ×1, свободно двигает по WASD/Space, античит игнорируется, выключение возвращает walk.
{
  const eng = await load(null);
  const api = globalThis.window.__frJump;
  assert.ok(api && typeof api.setFly === 'function', 'есть переключатель полёта');
  eng.position.x = 0; eng.position.y = 4; eng.position.z = 0;
  api.setFly(true);
  assert.equal(api.fly, true);
  assert.equal(api.boost, 1);
  eng.keys.add('KeyW');
  eng.keys.add('Space');
  for (let i = 0; i < 60; i++) eng.stepPhysics(1 / 60);
  eng.keys.clear();
  assert.equal(eng.motion, 'noclip', 'в полёте движок в режиме noclip');
  // Скорость полёта — как ходьба (4 бл/с): по диагонали W+Space — по 4/√2 на ось.
  const diag = 4 / Math.SQRT2;
  assert.ok(Math.abs(eng.position.y - (4 + diag)) < 1e-6, 'Space поднимает вверх, y=' + eng.position.y);
  assert.ok(Math.abs(eng.position.z + diag) < 1e-6, 'W летит вперёд, z=' + eng.position.z);
  const speed = Math.hypot(eng.position.y - 4, eng.position.z) / 1;
  assert.ok(speed <= 4 + 1e-6, 'скорость полёта не больше 4, получено ' + speed);
  assert.equal(eng.onGround, true, 'в полёте считается «на земле» (нужно комнате «Колонна» для climb_mark)');
  // Поза уходит на сервер как есть, без подмены — координаты настоящие.
  eng.callbacks.move(eng.pose());
  const raw = eng.sent.at(-1);
  assert.ok(raw[0] === eng.position.x && raw[1] === eng.position.y && raw[2] === eng.position.z, 'исходящая поза = реальные координаты');
  // fix от сервера в полёте — не игнорируем: возвращаемся в принятую сервером точку,
  // иначе другие видят игрока на старом месте. Повторный fix снижает скорость.
  eng.position.x = 5; eng.corrections = 0;
  eng.correct([0, 10, 0]);
  assert.equal(eng.position.x, 0, 'в полёте fix возвращает в точку сервера');
  assert.equal(eng.corrections, 1);
  assert.equal(api.fixes, 1);
  assert.equal(api.flySpeed, 4, 'одиночный fix скорость не режет');
  eng.position.x = 5;
  eng.correct([0, 10, 0]);
  assert.equal(eng.position.x, 0, 'повторный fix тоже возвращает в точку сервера');
  assert.equal(eng.corrections, 2);
  assert.equal(api.flySpeed, 3, 'повторный fix подряд снижает скорость полёта');
  // Диагностика для панели: сколько поз ушло, куда сервер вернул, история fix.
  assert.equal(api.sent, 1, 'панель считает исходящие позы');
  const d = api.diag();
  assert.equal(d.fixes, 2, 'диагностика видит оба fix');
  assert.deepEqual(d.lastFix, [0, 10, 0], 'диагностика помнит точку сервера');
  assert.equal(d.lastFixFrom[0], 5, 'диагностика помнит, откуда вернули');
  assert.equal(d.fixLog.length, 2, 'история fix');
  assert.equal(d.fixLog[1].at[1], 10, 'в истории точка сервера');
  assert.equal(d.fly, true);
  api.setFly(false);
  eng.stepPhysics(1 / 60);
  assert.equal(eng.motion, 'walk', 'после выключения полёта обычный режим');
  assert.equal(eng.onGround, false, 'после выключения полёта игрок падает');
  eng.position.x = 5; eng.corrections = 0;
  eng.correct([0, 0, 0]);
  assert.equal(eng.position.x, 5, 'после выключения полёта запоздалый возврат античита всё ещё игнорируется');
  assert.equal(eng.corrections, 0);
  for (let i = 0; i < 600 && !eng.onGround; i++) eng.stepPhysics(1 / 60);
  eng.correct([0, 0, 0]);
  assert.equal(eng.position.x, 5, 'после приземления возврат античита игнорируется до перезагрузки');
  assert.equal(eng.corrections, 0);
}

// Ноуклип: обычная ходьба упирается в стену x=2, с ноуклипом проходим сквозь неё.
{
  const eng = await load(null);
  const api = globalThis.window.__frJump;
  assert.ok(api && typeof api.setNoclip === 'function', 'есть переключатель ноуклипа');
  eng.position.x = 1.9; eng.position.y = 0; eng.position.z = 0; eng.yaw = -Math.PI / 2;
  eng.keys.add('KeyW');
  for (let i = 0; i < 60; i++) eng.stepPhysics(1 / 60);
  assert.ok(Math.abs(eng.position.x - 2) < 1e-6, 'без ноуклипа стена держит, x=' + eng.position.x);
  api.setNoclip(true);
  assert.equal(api.noclip, true);
  for (let i = 0; i < 60; i++) eng.stepPhysics(1 / 60);
  eng.keys.clear();
  assert.ok(eng.position.x > 5, 'с ноуклипом прошли сквозь стену, x=' + eng.position.x);
  assert.ok(Math.abs(eng.position.y) < 1e-6, 'ноуклип сохраняет гравитацию и пол, y=' + eng.position.y);
  eng.position.x = 5; eng.corrections = 0;
  eng.correct([0, 0, 0]);
  assert.equal(eng.position.x, 5, 'при ноуклипе возврат античита игнорируется');
}

// Баскетбол: солвер точного броска и отправка hoop_shoot через LiveView-сокет.
{
  const eng = await load(null, true);
  const api = globalThis.window.__frJump;
  assert.equal(typeof api.solveHoop, 'function', 'есть солвер броска');
  assert.equal(typeof api.shoot, 'function', 'есть автобросок');
  const sol = api.solveHoop(8, 0, 5, 1);
  assert.ok(sol, 'солвер находит бросок из (8,5) в правое кольцо');
  assert.ok(sol.power > 0 && sol.power <= 1, 'сила в пределах 0…1');
  assert.ok(sol.pitch > 0.2 && sol.pitch < Math.PI / 2, 'угол в разумных пределах');
  const rx = 8 - Math.sin(sol.yaw) * 0.5, rz = 5 - Math.cos(sol.yaw) * 0.5;
  const fx = -Math.sin(sol.yaw), fz = -Math.cos(sol.yaw);
  const dot = ((16 - rx) * fx + (0 - rz) * fz) / Math.hypot(16 - rx, -rz);
  assert.ok(dot > 0.9999, 'yaw направлен в кольцо, dot=' + dot);
  for (const [x, z, hi] of [[-8, 5, 0], [0, 0, 1], [0, 0, 0], [-14, -2, 0], [10, -8, 1], [8, 8, 1], [-12, -8, 0]]) {
    assert.ok(api.solveHoop(x, 0, z, hi), `солвер находит бросок из (${x},${z}) в кольцо ${hi}`);
  }
  assert.equal(api.solveHoop(8, 0, 5, 0), null, 'с другого конца зала (24 м) не добросить — null');

  eng.position.x = 8; eng.position.y = 0; eng.position.z = 5;
  eng.stepPhysics(1 / 60);
  const ws = new globalThis.window.WebSocket('wss://test/live/websocket');
  assert.ok(ws && fakeSocket === ws && ws instanceof FakeWS, 'сокет перехвачен обёрткой');
  assert.equal(ws.readyState, 1);
  ws.send(JSON.stringify(['1', '1', 'lv:world', 'phx_join', {}]));
  // Канал мира join'ится на том же сокете позже LiveView — топик lv: не должен теряться.
  ws.send(JSON.stringify(['7', '2', 'world:live', 'phx_join', {}]));
  ws.send(JSON.stringify(['1', '2', 'lv:world', 'event', { type: 'hook', event: 'hoop_state', value: {}, cid: 11 }]));
  api.shoot();
  const frame = JSON.parse(ws.sent.at(-1));
  assert.equal(frame[0], '1', 'join_ref из сессии');
  assert.equal(frame[2], 'lv:world', 'топик LiveView');
  assert.equal(frame[3], 'event');
  assert.equal(frame[4].type, 'hook');
  assert.equal(frame[4].event, 'hoop_shoot');
  assert.equal(frame[4].cid, 11, 'cid компонента LiveVue');
  assert.ok(Number(frame[1]) > 2, 'ref больше виденных');
  const again = api.solveHoop(8, 0, 5, 1);
  assert.ok(Math.abs(frame[4].value.yaw - again.yaw) < 1e-9 && Math.abs(frame[4].value.pitch - again.pitch) < 1e-9 && Math.abs(frame[4].value.power - again.power) < 1e-9, 'в кадре yaw/pitch/power солвера');
  // Ответ сервера (отказ) не ломает расширение.
  ws.emit('message', JSON.stringify(['1', frame[1], 'lv:world', 'phx_reply', { status: 'ok', response: { ok: false, error: 'Мяч не у тебя' } }]));
  const count = ws.sent.length;
  // Вне спортзала бросок не отправляется.
  eng.position.x = 100; eng.position.y = 0; eng.position.z = 100;
  eng.stepPhysics(1 / 60);
  api.shoot();
  assert.equal(ws.sent.length, count, 'вне зала ничего не отправляется');
}

// Колокол на вершине «Колонны»: полёт не вылетает за габариты комнаты, climb_top уходит на сервер.
{
  const eng = await load(null, true);
  const api = globalThis.window.__frJump;
  const ws = new globalThis.window.WebSocket('wss://test/live/websocket');
  ws.send(JSON.stringify(['1', '1', 'lv:world', 'phx_join', {}]));
  ws.send(JSON.stringify(['1', '2', 'lv:world', 'event', { type: 'hook', event: 'climb_mark', value: { tier: 1, _room: 'mall-climb' }, cid: 7 }]));
  eng.roomId = 'mall-climb';
  api.setFly(true);
  eng.position.x = 40; eng.position.y = 300; eng.position.z = -20;
  eng.stepPhysics(1 / 60);
  assert.ok(eng.position.x <= 30.5 && eng.position.x >= -0.5 && Math.abs(eng.position.z) <= 12 && eng.position.y <= 241,
    'в «Колонне» полёт не вылетает за габариты комнаты: ' + JSON.stringify(eng.position));
  // Вдали от колокола climb_top не шлём.
  let count = ws.sent.length;
  api.ring();
  assert.equal(ws.sent.length, count, 'вдали от колокола звонок не отправляется');
  // На вершине у колокола — шлём climb_top с _room.
  eng.position.x = 15.5; eng.position.y = 239.6; eng.position.z = 0;
  eng.stepPhysics(1 / 60);
  api.ring();
  const frame = JSON.parse(ws.sent.at(-1));
  assert.equal(frame[4].type, 'hook');
  assert.equal(frame[4].event, 'climb_top');
  assert.equal(frame[4].value._room, 'mall-climb');
  assert.equal(frame[4].cid, 7, 'cid компонента LiveVue');
  // Ответ сервера (отказ) обрабатывается и не ломает расширение.
  ws.emit('message', JSON.stringify(['1', frame[1], 'lv:world', 'phx_reply', { status: 'ok', response: { reply: { ok: false, error: 'До вершины ещё лезть.' } } }]));
  assert.equal(api.fly, true, 'после ответа сервера полёт продолжает работать');
}

// Вход на вершину «Колонны»: подмена позы в исходящем switch_room и звонок после неё.
{
  const eng = await load(null, true);
  const api = globalThis.window.__frJump;
  const ws = new globalThis.window.WebSocket('wss://test/live/websocket');
  ws.send(JSON.stringify(['1', '1', 'lv:world', 'phx_join', {}]));
  ws.send(JSON.stringify(['7', '2', 'world:live', 'phx_join', {}]));
  ws.send(JSON.stringify(['1', '3', 'lv:world', 'event', { type: 'hook', event: 'switch_room', value: { room: 'mall-climb', pose: [2, 0, 0, -Math.PI / 2, 0], via: 'menu' }, cid: 3 }]));
  let last = JSON.parse(ws.sent.at(-1));
  assert.deepEqual(last[4].value.pose, [2, 0, 0, -Math.PI / 2, 0], 'без входа на вершину поза не меняется');
  assert.equal(api.summitInjected, 0);

  api.setSummitEntry(true);
  assert.equal(api.summitEntry, true, 'вход на вершину включается');
  ws.send(JSON.stringify(['1', '4', 'lv:world', 'event', { type: 'hook', event: 'switch_room', value: { room: 'lobby', pose: [1, 0, 1, 0, 0], via: 'menu' } }]));
  last = JSON.parse(ws.sent.at(-1));
  assert.deepEqual(last[4].value.pose, [1, 0, 1, 0, 0], 'другие комнаты не трогаем');

  ws.send(JSON.stringify(['1', '5', 'lv:world', 'event', { type: 'hook', event: 'switch_room', value: { room: 'mall-climb', pose: [2, 0, 0, -Math.PI / 2, 0], via: 'menu', safe_mode: false }, cid: 3 }]));
  last = JSON.parse(ws.sent.at(-1));
  assert.deepEqual(last[4].value.pose, [15.5, 240.6, 1.0, -Math.PI / 2, 0.05], 'поза входа в «Колонну» заменена на площадку колокола');
  assert.equal(last[4].value.room, 'mall-climb');
  assert.equal(last[4].value.via, 'menu');
  assert.equal(last[4].value.safe_mode, false);
  assert.equal(last[4].event, 'switch_room');
  assert.equal(last[2], 'lv:world');
  assert.equal(api.summitInjected, 1);
  assert.ok(api.lastSwitchFrame, 'подменённый кадр сохранён для отладки');

  ws.emit('message', JSON.stringify(['1', '5', 'lv:world', 'phx_reply', { status: 'ok', response: { ok: false, error: 'нельзя так входить' } }]));
  assert.equal(api.lastSwitchReply.error, 'нельзя так входить', 'ответ сервера на подменённый вход виден в API');

  eng.roomId = 'mall-climb';
  eng.position.x = 2; eng.position.y = 0; eng.position.z = 0;
  eng.stepPhysics(1 / 60);
  const count = ws.sent.length;
  api.ring();
  assert.equal(ws.sent.length, count + 1, 'после подмены входа climb_top уходит на сервер даже из старой локальной позиции');
  const ringFrame = JSON.parse(ws.sent.at(-1));
  assert.equal(ringFrame[4].event, 'climb_top');
  assert.equal(ringFrame[2], 'lv:world', 'hook-событие уходит в LiveView-топик, а не в world:live');
  assert.equal(ringFrame[0], '1', 'join_ref LiveView-канала');
  assert.equal(ringFrame[4].value._room, 'mall-climb');

  eng.roomId = 'lobby';
  eng.stepPhysics(1 / 60);
  assert.equal(api.summitInjected, 0, 'после выхода из «Колонны» флаг подмены сбрасывается');
  api.setSummitEntry(false);
  ws.send(JSON.stringify(['1', '6', 'lv:world', 'event', { type: 'hook', event: 'switch_room', value: { room: 'mall-climb', pose: [2, 0, 0, -Math.PI / 2, 0], via: 'menu' } }]));
  last = JSON.parse(ws.sent.at(-1));
  assert.deepEqual(last[4].value.pose, [2, 0, 0, -Math.PI / 2, 0], 'после выключения поза снова обычная');
}

console.log('ok: jump boost ×1…×10, высота, клэмп, отсутствие рэгдолла после буста, полёт и обход античита (включая запоздалый fix после выключения), точный бросок в кольцо, колокол на вершине, подмена входа на вершину через switch_room');

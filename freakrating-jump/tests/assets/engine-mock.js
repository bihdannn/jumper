/* Minimal stand-in for the FreakRating WorldEngine physics. */
export const BASE_JUMP = 8.4;
export const GRAVITY = 32;
export const FLOP_SPEED = 17;

export class WorldEngine {
  constructor() {
    this.position = { x: 0, y: 0, z: 0 };
    this.velocityY = 0;
    this.onGround = true;
    this.motion = 'walk';
    this.yaw = 0;
    this.sprintDown = false;
    this.keys = new Set();
    this.sent = [];
    this.callbacks = { move: (pose) => { this.sent.push(pose.slice()); } };
    this.corrections = 0;
    this.flop = {
      falls: 0,
      fall(kind) {
        if (kind === 'fall') this.falls++;
        return true;
      }
    };
    this.room = {
      solids: {
        advance(pos, dx, dz, vy, dt, opts) {
          // Стена x = 2: обычная ходьба упирается, ноуклип проходит сквозь неё.
          if (dx > 0 && pos.x <= 2 && pos.x + dx > 2) dx = 2 - pos.x;
          else if (dx < 0 && pos.x >= 2 && pos.x + dx < 2) dx = 2 - pos.x;
          pos.x += dx;
          pos.z += dz;
          if (pos.y <= 1e-6 && vy <= 1e-6 && opts && opts.jump != null) vy = opts.jump;
          vy -= (opts && opts.gravity != null ? opts.gravity : GRAVITY) * dt;
          pos.y += vy * dt;
          if (pos.y <= 0) {
            pos.y = 0;
            return { velocityY: 0, onGround: true };
          }
          return { velocityY: vy, onGround: false };
        }
      }
    };
  }

  pose() {
    return [this.position.x, this.position.y, this.position.z, this.yaw, 0];
  }

  correct(at) {
    this.position.x = at[0];
    this.position.y = at[1];
    this.position.z = at[2];
    this.velocityY = 0;
    this.corrections++;
  }

  stepPhysics(dt) {
    if (this.motion !== 'walk') {
      const forward = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'));
      const side = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
      const up = Number(this.keys.has('Space')) - Number(this.sprintDown);
      this.position.x += (-Math.sin(this.yaw) * forward + Math.cos(this.yaw) * side) * 13 * dt;
      this.position.z += (-Math.cos(this.yaw) * forward - Math.sin(this.yaw) * side) * 13 * dt;
      this.position.y += up * 9 * dt;
      this.onGround = false;
      return;
    }
    const x = -this.velocityY;
    const jump = this.onGround && this.keys.has('Space') ? BASE_JUMP : null;
    const opts = { gravity: GRAVITY, jump };
    const fwd = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'));
    const side = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'));
    const dx = (-Math.sin(this.yaw) * fwd + Math.cos(this.yaw) * side) * 4.3 * dt;
    const dz = (-Math.cos(this.yaw) * fwd - Math.sin(this.yaw) * side) * 4.3 * dt;
    const S = this.room.solids.advance(this.position, dx, dz, this.velocityY, dt, opts);
    this.velocityY = S.velocityY;
    this.onGround = S.onGround;
    if (x > FLOP_SPEED && S.velocityY >= 0) this.flop.fall('fall', 0, -2, 0);
  }
}

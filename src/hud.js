export class Hud {
  constructor() {
    this.speed = document.getElementById('speed');
    this.dist = document.getElementById('dist');
    this.air = document.getElementById('air');
    this.msg = document.getElementById('msg');
    this._msgTimer = 0;
  }
  update(dt, skier) {
    this.speed.textContent = Math.round(skier.speed * 3.6);
    this.dist.textContent = Math.round(skier.distance);
    if (skier.airborne) this.air.textContent = skier.airTime.toFixed(1);
    if (this._msgTimer > 0) {
      this._msgTimer -= dt;
      if (this._msgTimer <= 0) this.msg.classList.remove('show');
    }
  }
  flash(text, time = 1.4) {
    this.msg.textContent = text;
    this.msg.classList.add('show');
    this._msgTimer = time;
  }
}

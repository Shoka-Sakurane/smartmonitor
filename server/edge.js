// Pasarela de borde (Edge) SIMULADA: muestrea sensores localmente, evalúa alertas en el borde,
// agrega datos y los envía a la nube con almacenamiento y reenvío si se pierde el enlace.
const { nextValue } = require('./simulator');

class EdgeGateway {
  constructor({ getSensors, transport, sampleMs = 500, windowMs = 5000, maxBuffer = 5000, now = () => Date.now() }) {
    Object.assign(this, { getSensors, transport, sampleMs, windowMs, maxBuffer, now });
    this.state = new Map();
    this.outbox = [];
    this.linkUp = true;
    this.windowStart = this.now();
    this.stats = { rawSamples: 0, rawBytes: 0, producedMessages: 0, producedBytes: 0, localAlerts: 0, sent: 0, dropped: 0, sendFailures: 0, maxBuffered: 0, lastSync: null };
  }

  setLink(up) { this.linkUp = !!up; }

  // Un ciclo de muestreo local (el borde mide mucho más seguido que lo que envía).
  sample() {
    const ts = new Date(this.now()).toISOString();
    for (const s of this.getSensors()) {
      const st = this.state.get(s.id) || { last: null, acc: [], alarm: false };
      const v = nextValue(s.type, st.last);
      st.last = v;
      st.acc.push(v);
      this.stats.rawSamples++;
      this.stats.rawBytes += JSON.stringify({ sensor_id: s.id, value: v, ts }).length;
      const o = v > s.max_value ? ['máximo', s.max_value] : v < s.min_value ? ['mínimo', s.min_value] : null;
      if (o && !st.alarm) { // alerta local: no espera a la nube
        const gap = Math.abs(v - o[1]) / (s.max_value - s.min_value);
        this.push({ type: 'event', sensor_id: s.id, value: v, limit_type: o[0], threshold: o[1], severity: gap > 0.2 ? 'crítica' : 'advertencia', ts });
        this.stats.localAlerts++;
      }
      st.alarm = !!o;
      this.state.set(s.id, st);
    }
    if (this.now() - this.windowStart >= this.windowMs) this.closeWindow(ts);
  }

  // Reducción de datos: muchas muestras crudas se resumen en un solo valor por ventana.
  closeWindow(ts) {
    for (const [id, st] of this.state) {
      if (!st.acc.length) continue;
      const avg = st.acc.reduce((a, b) => a + b, 0) / st.acc.length;
      this.push({ type: 'reading', sensor_id: id, value: Math.round(avg * 100) / 100, n: st.acc.length, ts });
      st.acc = [];
    }
    this.windowStart = this.now();
  }

  push(msg) {
    if (this.outbox.length >= this.maxBuffer) { this.outbox.shift(); this.stats.dropped++; }
    this.outbox.push(msg);
    this.stats.producedMessages++;
    this.stats.producedBytes += JSON.stringify(msg).length;
    this.stats.maxBuffered = Math.max(this.stats.maxBuffered, this.outbox.length);
  }

  // Envío a la nube; si falla, los mensajes se conservan para el siguiente intento.
  async flush() {
    while (this.outbox.length) {
      const batch = this.outbox.slice(0, 500);
      try {
        if (!this.linkUp) throw new Error('sin enlace');
        await this.transport(batch);
        this.outbox.splice(0, batch.length);
        this.stats.sent += batch.length;
        this.stats.lastSync = new Date(this.now()).toISOString();
      } catch {
        this.stats.sendFailures++;
        return false;
      }
    }
    return true;
  }

  status() {
    const r = this.stats;
    return { enabled: true, link: this.linkUp ? 'conectado' : 'sin enlace', buffered: this.outbox.length, ...r,
      reductionPct: r.rawBytes ? Math.round((1 - r.producedBytes / r.rawBytes) * 100) : 0 };
  }

  start() {
    const a = setInterval(() => this.sample(), this.sampleMs);
    const b = setInterval(() => this.flush(), this.windowMs);
    return () => { clearInterval(a); clearInterval(b); };
  }
}

module.exports = { EdgeGateway };

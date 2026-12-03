// Demostración del modo Edge con reloj simulado: 10 min de operación con un corte de enlace de 3 min.
const { openDb } = require('../server/db');
const { createApp } = require('../server/app');
const { EdgeGateway } = require('../server/edge');

(async () => {
  const db = openDb(':memory:');
  const srv = createApp(db).listen(0);
  const url = `http://127.0.0.1:${srv.address().port}/api/edge/ingest`;
  let t = Date.now() - 10 * 60 * 1000;
  const gw = new EdgeGateway({
    getSensors: () => db.prepare('SELECT * FROM sensors WHERE active = 1').all(),
    transport: async (b) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-edge-key': 'edge-dev-key' }, body: JSON.stringify(b) }); if (!r.ok) throw new Error('HTTP ' + r.status); },
    now: () => t,
  });
  const cycles = (10 * 60 * 1000) / gw.sampleMs;
  for (let i = 1; i <= cycles; i++) {
    t += gw.sampleMs;
    const min = (i * gw.sampleMs) / 60000;
    gw.setLink(!(min > 3 && min <= 6)); // enlace caído entre el minuto 3 y el 6
    gw.sample();
    if (i % (gw.windowMs / gw.sampleMs) === 0) await gw.flush();
  }
  gw.setLink(true);
  await gw.flush();
  const s = gw.status();
  const enNube = { lecturas: db.prepare('SELECT COUNT(*) c FROM readings').get().c, eventos: db.prepare('SELECT COUNT(*) c FROM events').get().c };
  console.log('Muestras crudas medidas en el borde:', s.rawSamples, `(${(s.rawBytes / 1024).toFixed(1)} KB)`);
  console.log('Mensajes producidos para la nube:   ', s.producedMessages, `(${(s.producedBytes / 1024).toFixed(1)} KB)`);
  console.log('Reducción de datos:                  ', s.reductionPct + ' %');
  console.log('Alertas locales:                     ', s.localAlerts);
  console.log('Máximo de mensajes en búfer (corte): ', s.maxBuffered);
  console.log('Fallos de envío durante el corte:    ', s.sendFailures);
  console.log('Mensajes descartados:                ', s.dropped);
  console.log('Mensajes pendientes al final:        ', s.buffered);
  console.log('En la nube: lecturas', enNube.lecturas, '| eventos', enNube.eventos, '| mensajes recibidos', enNube.lecturas + enNube.eventos, 'de', s.producedMessages);
  srv.close();
})();

import { getDb } from './db.js';
import { runExtraction } from './extractor.js';

getDb();

console.log('=== Extração CLI — Prospecção Google Maps ===');
runExtraction({
  onEvent(ev) {
    if (ev.type === 'log') {
      const time = new Date(ev.timestamp).toLocaleTimeString('pt-BR');
      console.log(`[${time}] [${ev.level.toUpperCase()}] ${ev.message}`);
    }
  },
})
  .then(({ stats, csv }) => {
    console.log('\nResumo final:', stats);
    console.log('CSV gerado:', csv);
    process.exit(0);
  })
  .catch((err) => {
    console.error('Erro na extração:', err);
    process.exit(1);
  });

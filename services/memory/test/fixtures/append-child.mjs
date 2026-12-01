// Run as a separate process by the concurrency test. Node strips the types of the imported .ts file.
import { appendLine } from '../../src/append-line.ts';

const [file, worker, count] = process.argv.slice(2);
const padding = 'x'.repeat(4000);
for (let i = 0; i < Number(count); i++) {
  await appendLine(file, JSON.stringify({ worker, i, padding }));
}

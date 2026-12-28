import { writeFileSync } from 'node:fs';

const marker = process.argv[2];
try { if (marker) writeFileSync(marker, 'ok'); } catch {}
process.exit(0);

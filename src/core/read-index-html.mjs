import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble } from './public-assets.mjs';

export const INDEX_HTML = 'ui/public/index.html';
const PUBLIC_DIR = path.dirname(fileURLToPath(new URL('../../ui/public/index.html', import.meta.url)));

export const readIndexHtml = (publicDir = PUBLIC_DIR) => assemble('html', 'index.html', publicDir).text;

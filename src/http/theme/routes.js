import { readFileSync } from 'node:fs';

const CSS = 'text/css; charset=utf-8';
const JAVASCRIPT = 'text/javascript; charset=utf-8';
const TEXT = 'text/plain; charset=utf-8';

const assets = [
  { path: '/favicon.svg', filename: 'favicon.svg', contentType: 'image/svg+xml' },
  { path: '/theme/lucide-license.txt', filename: 'lucide-license.txt', contentType: TEXT },
  { path: '/theme/icons-license.txt', filename: 'nicolabz/LICENSE', contentType: TEXT },
  { path: '/theme/icons.svg', filename: 'nicolabz/icons.svg', contentType: 'image/svg+xml' },
  ...['theme', 'typography', 'components', 'tables', 'icons', 'decorations', 'layout']
    .map(name => ({ path: `/theme/${name}.css`, filename: `nicolabz/${name}.css`, contentType: CSS })),
  ...['theme', 'components']
    .map(name => ({ path: `/theme/${name}.js`, filename: `nicolabz/${name}.js`, contentType: JAVASCRIPT })),
  { path: '/layout/base.css', filename: '../layout/base.css', contentType: CSS },
  { path: '/layout/header.js', filename: '../layout/header.js', contentType: JAVASCRIPT }
].map(asset => ({
  ...asset,
  content: readFileSync(new URL(asset.filename, import.meta.url))
}));

export function registerThemeRoutes(app) {
  for (const asset of assets) {
    app.get(asset.path, (_request, reply) => reply
      .header('Cache-Control', 'no-store')
      .type(asset.contentType)
      .send(asset.content));
  }
}

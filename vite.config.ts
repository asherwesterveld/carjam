import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Generates static /print/index.html (with route-specific title & canonical URL)
 * and /404.html so direct visits to https://carjam.asherwesterveld.com/print
 * return HTTP 200 on GitHub Pages.
 */
function staticRoutesPlugin() {
  return {
    name: 'static-routes-plugin',
    closeBundle() {
      const distDir = resolve(__dirname, 'dist');
      const indexHtmlPath = resolve(distDir, 'index.html');
      const printDir = resolve(distDir, 'print');
      mkdirSync(printDir, { recursive: true });

      const indexHtml = readFileSync(indexHtmlPath, 'utf8');
      const printDesc =
        'Bulk-generate and print exact-scale 56×87 mm Rush Hour challenge cards (9 cards per 3×3 US Letter or A4 sheet) from 443,130 verified 6×6 puzzles, complete with mirrored duplex solution backs, vehicle letters, and scannable QR codes.';
      const printTitle =
        'Car Jam — Printable 56×87 mm Rush Hour Card Generator & Print Studio';
      const printHtml = indexHtml
        .replace(/<title>.*?<\/title>/, `<title>${printTitle}</title>`)
        .replace(
          /(<meta\s+name="description"\s+content=")[^"]*(")/s,
          `$1${printDesc}$2`
        )
        .replace(
          /(<meta\s+property="og:title"\s+content=")[^"]*(")/s,
          `$1${printTitle}$2`
        )
        .replace(
          /(<meta\s+property="og:description"\s+content=")[^"]*(")/s,
          `$1${printDesc}$2`
        )
        .replace(
          'href="https://carjam.asherwesterveld.com/"',
          'href="https://carjam.asherwesterveld.com/print"'
        )
        .replace(
          'content="https://carjam.asherwesterveld.com/"',
          'content="https://carjam.asherwesterveld.com/print"'
        );

      writeFileSync(resolve(printDir, 'index.html'), printHtml, 'utf8');
      copyFileSync(indexHtmlPath, resolve(distDir, '404.html'));
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), staticRoutesPlugin()],
  worker: {
    format: 'es',
  },
});

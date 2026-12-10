import { brotliCompressSync } from 'node:zlib';
import { mkdir, readFile, copyFile, writeFile } from 'node:fs/promises';
import { relative, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rollup } from 'rollup';

async function compile(root, mode, shell) {
  const output = join(root, mode);
  const compiled = await rollup({ input: 'storefront/root.js' });
  try {
    const assets = await compiled.write({
      dir: output,
      format: 'es',
      entryFileNames: 'assets/counter-[hash].js',
      chunkFileNames: 'assets/[name]-[hash].js',
      inlineDynamicImports: mode === 'single',
      manualChunks: mode === 'single' ? undefined : (id => {
        if (/\/storefront\/(parts|http)\.js$/.test(id) || /\/fulfillment\/catalog\.js$/.test(id)) {
          return 'shared';
        }
        return undefined;
      }),
    });
    const scripts = assets.output.filter(chunk => chunk.type === 'chunk').map(chunk => ({
      path: '/' + chunk.fileName,
      entry: chunk.isEntry,
      body: Buffer.byteLength(chunk.code),
      brotli: brotliCompressSync(chunk.code).length,
      imports: chunk.imports.map(name => '/' + name),
      dynamic: chunk.dynamicImports.map(name => '/' + name),
      modules: Object.entries(chunk.modules).filter(([, part]) => part.renderedLength > 0)
        .map(([path]) => relative(process.cwd(), path)).sort(),
    }));
    const entry = scripts.find(file => file.entry).path;
    await Promise.all([
      writeFile(join(output, 'index.html'), shell.replace('__ENTRY__', entry)),
      copyFile('storefront/counter.css', join(output, 'counter.css')),
      writeFile(join(output, 'manifest.json'), JSON.stringify({ mode, entry, scripts }, null, 2) + '\n'),
    ]);
    return { mode, entry, scripts };
  } finally {
    await compiled.close();
  }
}

export async function bundle(root) {
  await mkdir(root, { recursive: true });
  const shell = await readFile('storefront/index.html', 'utf8');
  const modes = ['split', 'single'];
  const manifests = await Promise.all(modes.map(mode => compile(root, mode, shell)));
  return Object.fromEntries(manifests.map(plan => [plan.mode, plan]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await bundle(resolve('dist'));
  for (const plan of Object.values(result)) {
    console.log(plan.mode, plan.scripts.map(({ path, body, brotli }) => ({ path, body, brotli })));
  }
}

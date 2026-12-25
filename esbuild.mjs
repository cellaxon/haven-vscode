import * as esbuild from 'esbuild'

const watch = process.argv.includes('--watch')

const context = await esbuild.context({
  entryPoints: { extension: 'src/extension/extension.ts' },
  bundle: true,
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
})

if (watch) {
  await context.watch()
} else {
  await context.rebuild()
  await context.dispose()
}

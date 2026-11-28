// Vercel function: every /api/* request runs the Tideline engine. Node strips the TypeScript
// types at runtime, so the engine's own source files are imported as they are.
let ready;

async function boot() {
  const { handler } = await import('../src/api/server.ts');
  const { loadEngine } = await import('../src/runtime.ts');
  const engine = await loadEngine();
  return handler(engine, { freshEngine: loadEngine });
}

export default async function tideline(req, res) {
  ready ??= boot().catch((err) => { ready = undefined; throw err; });
  const handle = await ready;
  return handle(req, res);
}

const base = new URL('../../veil-vpn/deploy/api/package.json', import.meta.url).href;
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx); }
  catch (e) {
    if (spec.startsWith('.') || spec.startsWith('/') || spec.includes(':')) throw e;
    return next(spec, { ...ctx, parentURL: base });
  }
}

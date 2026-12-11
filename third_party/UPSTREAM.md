# Vendored upstream: InfinitumCorp/infinitum-crypto

- Repo: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Upstream commit: **6d7b7751354059ee594cf3635e9cdf07780da371** ("Add README and SECURITY-ENCRYPTION.md")
- Vendored into `third_party/inf512-v1/`:
  - `src/format.ts`, `src/node.ts`, `src/web.ts`, `src/index.ts` — byte-identical to upstream
  - `vectors/inf512-v1.json` — byte-identical to upstream (frozen known-answer vectors)
  - `README.md`, `SECURITY-ENCRYPTION.md` — byte-identical to upstream
  - `dist/*.js` — compiled from those exact sources; the sources stay untouched.

## Why dist is committed alongside src

veil-vpn runs plain Node ESM with no TypeScript toolchain ("no third-party packages" in the root
package.json). The compiled `.js` files are produced from the vendored sources exactly as built here:

```
npx typescript@5.6.3 --target es2022 --module nodenext --moduleResolution nodenext \
  --strict --skipLibCheck third_party/inf512-v1/src/index.ts third_party/inf512-v1/src/web.ts
```

(`@types/node@24` was present for type resolution only; it does not affect emitted JS.)

To update: copy newer files from upstream, re-run the same command, and update this SHA.
Do not edit vendored sources by hand; the vectors are the contract.

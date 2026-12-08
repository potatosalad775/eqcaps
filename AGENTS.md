# eqcaps: agent rules

A vendor-neutral database of EQ constraint profiles (what each hardware DSP or software EQ
accepts), with the engine, client, device bridge and inspector around it.

Run `npm run lint`, `npm run check` and `npm test` before a commit, and `npm run data:validate`
after touching `data/`. They say what they want when they fail.

## Never

- Copy vendor code, app bundles or reverse-engineered vendor material, nor anything from
  devicePEQ's `fiio-js-capture/`, `walkplayJS/`, `walkplayPreprocessor/walkplay.js`, `Q5K/`,
  `bluetooth_tools/`. Facts only, cited as sources (D25).
- Write how a vendor app was read (tools, steps, vendor addresses, scripts), or a name from inside
  the app (in source refs too), in this repository (D52).
- Edit `../modernGraphTool`, `../devicePEQ` or `../uniPEQ` from a task in this repo.
- Publish a release: it is the owner's.

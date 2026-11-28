import { loadTypeScript } from './load-typescript.mjs';

const atlas = await loadTypeScript('src/lib/credential-atlas-bindings.ts');
export const bindingAdapter = await loadTypeScript('src/lib/credential-binding-payload.ts', {
  './credential-atlas-bindings': atlas,
});

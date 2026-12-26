'use strict';
// Runs the unmodified upstream script in a sandbox with a stub jQuery, so the
// tests can compare this project's generator against it.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, 'pressure_linear_advance.js'),
  'utf8'
);

function upstreamGcode(overrides) {
  // Every jQuery call returns the same object, so chained form lookups made
  // while the script loads do nothing.
  const chain = new Proxy(function () {}, {
    get: (_target, prop) => (prop === 'extend' ? Object.assign : chain),
    apply: () => chain,
  });
  const context = vm.createContext({ $: chain, jQuery: chain, window: {} });
  vm.runInContext(source, context);

  context.overrides = {
    ...overrides,
    // Upstream substitutes defaults for many settings unless both are ticked.
    expert_mode: true,
    pattern_options_enable: true,
    extruder_name_enable: Boolean(overrides.extruder_name),
  };
  return vm.runInContext(
    'config = Object.assign(Object.create(Settings), overrides); genGcode(); state.pa_script',
    context
  );
}

module.exports = { upstreamGcode };

/** The retraction tower page: what it adds to the shared shell in app.js. */
(function () {
  'use strict';

  const R = RetractTower;

  /** The value typed into "Best band on your print", or NaN when empty. */
  const bestValue = () => {
    const text = document.getElementById('best').value.trim();
    return text === '' ? NaN : Number(text);
  };

  function renderStats(app, plan) {
    const { values, duration } = app;
    const accel = values.acceleration_enable ? values.acceleration : 0;
    const now = R.estimate(app.gcode, accel);
    app.showStats(
      [
        ['Bands', plan.bands.length],
        ['Tower height', `${app.fmt(plan.height)} mm`],
        ['Base', `${Math.round(plan.width)} × ${Math.round(plan.depth)} mm`],
        ['Wall speed', `${Math.round(R.wallSpeed(values, plan))} mm/s`],
        ['Print time', `about ${duration(now.seconds)}`],
        ['Filament', `${(now.filament / 1000).toFixed(2)} m`],
      ],
      accel
    );
  }

  /** The settings a picked value is saved into. Z hop of 0 means hop off. */
  function picked(values) {
    const best = bestValue();
    const { replaces } = R.PARAMS[values.ret_param];
    if (!(best >= 0) || (best === 0 && values.ret_param !== 'zhop' && values.ret_param !== 'distance')) return null;
    return { [replaces]: best, ...(values.ret_param === 'zhop' ? { zhop_enable: best > 0 } : {}) };
  }

  function renderUse(app) {
    const { label, unit } = R.PARAMS[app.values.ret_param];
    const name = label.toLowerCase();
    const changes = picked(app.values);
    const button = app.byId('use-value');
    button.disabled = !changes;
    button.textContent = changes ? `Use ${app.fmt(bestValue())} ${unit} as the ${name} on every page` : `Use it as the ${name} on every page`;
    app.byId('best-unit').textContent = unit;
    app.byId('use-help').textContent = changes
      ? `Set ${app.fmt(bestValue())} ${unit} as the ${name} in your slicer's printer or filament profile. ` +
        'The button stores it here, where the three tools share it, so the next test uses it.'
      : 'Enter the value of the band you picked.';
  }

  PAApp.start({
    id: 'ret',
    settings: R,
    own: ['filename', 'band_height', 'min_layer_time'],
    presetOwn: ['hotend_temp'],
    // Its presets are the pressure advance tool's.
    presetGroup: 'pa',
    generate: (values) => R.generate(values),
    gcodeDefault: (key, values) =>
      key === 'start_gcode' ? R.startGCode({ ...values, start_gcode: '' }) : R.endGCodeDefault(values),
    startPreview: (values) => R.startGCode(values, true),
    bandOf: PAApp.towerBandOf,
    placeCamera: PAApp.sideView,

    /** A range in millimetres means nothing as a speed, so a new setting gets its own starting range. */
    adjust(all, before, changes) {
      if (!('ret_param' in all) || all.ret_param === before.ret_param) return;
      // A value picked for the previous setting would be offered in the wrong unit.
      document.getElementById('best').value = '';
      const [ret_start, ret_end, ret_step] = R.PARAMS[all.ret_param].sweep;
      Object.assign(all, { ret_start, ret_end, ret_step }, changes);
    },

    build(app) {
      app.byId('best').addEventListener('input', app.refresh);
      app.byId('use-value').addEventListener('click', () => app.set(picked(app.values)));
    },

    render(app) {
      renderUse(app);
      if (!app.ok) return;
      const plan = R.plan(app.values);
      const best = bestValue();
      const { unit } = R.PARAMS[app.values.ret_param];
      app.showBands(plan.bands.map((band) => ({ ...band, value: `${band.value} ${unit}`, best: band.value === best })));
      renderStats(app, plan);
    },
  });
})();

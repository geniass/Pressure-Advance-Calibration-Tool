/** The temperature tower page: what it adds to the shared shell in app.js. */
(function () {
  'use strict';

  const T = TempTower;

  /** The temperature typed into "Best band on your print", or NaN when empty. */
  const bestValue = () => {
    const text = document.getElementById('best').value.trim();
    return text === '' ? NaN : Number(text);
  };

  function renderStats(app, plan) {
    const { values, duration } = app;
    const accel = values.acceleration_enable ? values.acceleration : 0;
    const now = T.estimate(app.gcode, accel);
    const speeds = [T.wallSpeed(values, plan, 0), T.wallSpeed(values, plan, plan.wallLayers - 1)].map(Math.round);
    app.showStats(
      [
        ['Bands', plan.bands.length],
        ['Tower height', `${app.fmt(plan.height)} mm`],
        ['Base', `${Math.round(plan.width)} × ${Math.round(plan.depth)} mm`],
        ['Wall speed', speeds[0] === speeds[1] ? `${speeds[0]} mm/s` : `${speeds[0]} to ${speeds[1]} mm/s`],
        ['Print time', `about ${duration(now.seconds)}`],
        ['Filament', `${(now.filament / 1000).toFixed(2)} m`],
      ],
      accel
    );
  }

  function renderUse(app) {
    const best = bestValue();
    const known = best > 0;
    const button = app.byId('use-in-pa');
    button.disabled = !known;
    button.textContent = known ? `Use ${app.fmt(best)} °C on the pressure advance page` : 'Use it on the pressure advance page';
    app.byId('use-help').textContent = known
      ? `Set ${app.fmt(best)} °C as the nozzle temperature in this filament's profile in your slicer. ` +
        'The button copies it into the pressure advance page and opens that page.'
      : 'Enter the temperature of the band you picked.';
  }

  PAApp.start({
    id: 'temp',
    settings: T,
    own: ['filename', 'band_height'],
    presetOwn: ['temp_start', 'temp_end', 'temp_step'],
    generate: (values) => T.generate(values),
    gcodeDefault: (key, values) =>
      key === 'start_gcode' ? T.startGCode({ ...values, start_gcode: '' }) : T.endGCodeDefault(values),
    startPreview: (values) => T.startGCode(values, true),
    bandOf: PAApp.towerBandOf,
    placeCamera: PAApp.sideView,

    build(app) {
      app.byId('best').addEventListener('input', app.refresh);
      app.byId('use-in-pa').addEventListener('click', () => {
        PAApp.share({ hotend_temp: bestValue() });
        location.href = 'index.html';
      });
    },

    render(app) {
      renderUse(app);
      if (!app.ok) return;
      const plan = T.plan(app.values);
      const best = bestValue();
      app.showBands(plan.bands.map((band) => ({ ...band, value: `${band.temp} °C`, best: band.temp === best })));
      renderStats(app, plan);
    },
  });
})();

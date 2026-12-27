/** The temperature tower page: what it adds to the shared shell in app.js. */
(function () {
  'use strict';

  const T = TempTower;

  /** The temperature typed into "Best band on your print", or NaN when empty. */
  const bestValue = () => {
    const text = document.getElementById('best').value.trim();
    return text === '' ? NaN : Number(text);
  };

  /** The tower drawn as a stack, top band first, as it stands on the bed. */
  function renderBands(app, plan) {
    const { el } = app;
    const best = bestValue();
    const rows = plan.bands
      .map((band, k) =>
        el(
          'li',
          { className: `band band-${k % 2}${band.temp === best ? ' best' : ''}` },
          el('span', { className: 'band-n' }, `Band ${k + 1}`),
          el('strong', {}, `${band.temp} °C`),
          el('span', { className: 'band-z' }, `${app.fmt(band.from)} to ${app.fmt(band.to)} mm`)
        )
      )
      .reverse();
    app.byId('strip').replaceChildren(
      el('p', { className: 'help' }, 'Top of the tower'),
      el('ol', { className: 'bands', reversed: true }, ...rows),
      el('p', { className: 'help' }, 'Bed. Heights are measured from it; each band ends in a solid floor you can see from the side.')
    );
  }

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
    own: ['filename'],
    presetOwn: ['temp_start', 'temp_end', 'temp_step'],
    generate: (values) => T.generate(values),
    gcodeDefault: (key, values) =>
      key === 'start_gcode' ? T.startGCode({ ...values, start_gcode: '' }) : T.endGCodeDefault(values),
    startPreview: (values) => T.startGCode(values, true),
    bandOf(line) {
      if (line === '; Base') return 1;
      const band = /^; Band (\d+):/.exec(line);
      return band ? Number(band[1]) - 1 : undefined;
    },

    /**
     * A view from the front left, where the wing is. The viewer's default
     * camera height is half the footprint, which is inside a tower.
     */
    placeCamera(viewer) {
      const { min, max } = viewer.parser;
      const centre = [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2];
      const radius = Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z) / 2;
      // A narrow field of view puts the camera far enough away that the near
      // bands are not drawn much larger than the far ones.
      viewer.camera.fov = 25;
      viewer.camera.updateProjectionMatrix();
      const distance = radius / Math.tan((viewer.camera.fov * Math.PI) / 360);
      viewer.camera.up.set(0, 0, 1);
      viewer.camera.position.set(centre[0] - 0.45 * distance, centre[1] - 0.85 * distance, centre[2] + 0.3 * distance);
      viewer.cameraControl.target.set(...centre);
      viewer.cameraControl.update();
      viewer.draw();
    },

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
      renderBands(app, plan);
      renderStats(app, plan);
    },
  });
})();

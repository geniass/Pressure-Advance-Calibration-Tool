/** The pressure advance page: what it adds to the shared shell in app.js. */
(function () {
  'use strict';

  const G = PAGenerator;
  const S = PASettings;

  /** The value typed into "Best pattern on your print", or NaN when empty. */
  const bestValue = () => {
    const text = document.getElementById('best').value.trim();
    return text === '' ? NaN : Number(text);
  };

  function renderSweepPresets(app, row) {
    const { el, values } = app;
    row.replaceChildren(
      el('span', {}, 'Typical first sweep:'),
      ...S.sweepPresets(values.firmware).map(({ label, ...sweep }) => {
        const active = Object.keys(sweep).every((k) => values[k] === sweep[k]);
        const button = el(
          'button',
          { type: 'button', className: active ? 'chip active' : 'chip' },
          `${label}: ${sweep.pa_start} to ${sweep.pa_end}, step ${sweep.pa_step}`
        );
        button.setAttribute('aria-pressed', active);
        button.addEventListener('click', () => app.set(sweep));
        return button;
      })
    );
  }

  function renderStrip(app, list, best) {
    const unit = 24;
    const height = 30;
    const every = list.length <= 21 ? 2 : list.length <= 41 ? 4 : 8;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${Math.max(list.length * unit, 240)} ${height + 22}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${list.length} patterns, from ${list[0]} to ${list[list.length - 1]}`);
    const bestAt = list.indexOf(best);
    list.forEach((value, i) => {
      const x = i * unit + 4;
      const mark = document.createElementNS(ns, 'polyline');
      mark.setAttribute('points', `${x},1 ${x + height / 2},${height / 2} ${x},${height - 1}`);
      if (value === best) mark.setAttribute('class', 'best');
      svg.append(mark);
      const crowdsBest = bestAt !== -1 && i !== bestAt && Math.abs(i - bestAt) < every;
      if ((i % every === 0 && !crowdsBest) || i === bestAt) {
        const text = document.createElementNS(ns, 'text');
        text.setAttribute('x', x);
        text.setAttribute('y', height + 16);
        if (value === best) text.setAttribute('class', 'best');
        text.textContent = app.fmt(value);
        svg.append(text);
      }
    });
    app.byId('strip').replaceChildren(svg);
  }

  function renderStats(app, resolved) {
    const { values, duration } = app;
    const accel = values.acceleration_enable ? values.acceleration : 0;
    const now = S.estimate(app.gcode, accel);
    const oneMore = S.estimate(G.generate({ ...values, num_layers: values.num_layers + 1 }), accel);
    app.showStats(
      [
        ['Patterns', resolved.numPatterns()],
        ['Print size', `${Math.round(resolved.fitWidth())} × ${Math.round(resolved.fitHeight())} mm`],
        ['Print time', `about ${duration(now.seconds)}`],
        ['Each extra layer', `about ${duration(oneMore.seconds - now.seconds)}`],
        ['Filament', `${(now.filament / 1000).toFixed(2)} m`],
      ],
      accel
    );
  }

  function renderSaveHow(app) {
    const { el, values } = app;
    const best = bestValue();
    const v = Number.isFinite(best) ? app.fmt(best) : '<value>';
    const smooth = values.firmware === 'klipper' && values.pa_smooth;
    const how = {
      smooth: [['Per filament', `This sweep tested smooth time. Add to the filament's custom g-code in your slicer:\nSET_PRESSURE_ADVANCE SMOOTH_TIME=${v}`]],
      klipper: [
        ['Permanently', `In the [extruder] section of printer.cfg set\npressure_advance: ${v}\nthen run RESTART.`],
        ['Per filament', `Add to the filament's custom g-code in your slicer:\nSET_PRESSURE_ADVANCE ADVANCE=${v}`],
      ],
      marlin: [['Per filament', `Add to the filament's custom g-code in your slicer:\nM900 K${v}\nMarlin does not keep it between prints unless you set the default in Configuration_adv.h and reflash.`]],
      rrf3: [['Per filament', `Add to the filament's custom g-code or your start macro:\nM572 S${v}\nIt must be set for every print.`]],
    }[smooth ? 'smooth' : S.isMarlin(values) ? 'marlin' : values.firmware];
    app.byId('save-how').replaceChildren(
      ...how.flatMap(([title, text]) => [el('h3', {}, title), el('pre', { className: 'gcode' }, text)])
    );
  }

  /** One current step either side of the best value, at a fifth of the step. */
  function finerSweep(values) {
    const best = bestValue();
    const step = +(values.pa_step / 5).toFixed(4);
    if (!(best >= 0) || step < 0.0001) return null;
    return {
      pa_start: +Math.max(0, best - values.pa_step).toFixed(4),
      pa_end: +(best + values.pa_step).toFixed(4),
      pa_step: step,
    };
  }

  function renderRefine(app) {
    const sweep = finerSweep(app.values);
    app.byId('refine').disabled = !sweep;
    app.byId('refine-help').textContent = sweep
      ? `Changes the sweep to ${sweep.pa_start} to ${sweep.pa_end} in steps of ${sweep.pa_step}. Print again and pick again.`
      : 'Enter the value of the pattern you picked. The sweep is then narrowed to one step either side of it, with a step five times finer.';
  }

  let presetRow;

  PAApp.start({
    id: 'pa',
    settings: S,
    presetOwn: ['hotend_temp'],
    generate: (values) => G.generate(values),
    gcodeDefault: (key, values) =>
      key === 'start_gcode' ? G.resolve({ ...values, start_gcode: '' }).startGCode() : G.END_GCODES[values.firmware],
    startPreview: (values) => G.resolve(values).startGCode(true),
    bandOf: (line) => (line.includes('; Draw perimeter') || line.includes('; Fill') ? 1 : 0),

    /** Marlin 1.1.8 uses a different scale, so a sweep does not carry across. */
    adjust(all, before, changes) {
      if ('firmware' in all && (before.firmware === 'marlin1_1_8') !== (all.firmware === 'marlin1_1_8')) {
        const { label, ...sweep } = S.sweepPresets(all.firmware)[0];
        Object.assign(all, sweep, changes);
      }
    },

    build(app) {
      presetRow = app.el('div', { className: 'presets' });
      app.fields.firmware.wrap.after(presetRow);
      app.byId('best').addEventListener('input', app.refresh);
      app.byId('refine').addEventListener('click', () => {
        app.set(finerSweep(app.values));
        app.groups.sweep.details.open = true;
        app.groups.sweep.details.scrollIntoView({ block: 'start' });
      });
    },

    render(app) {
      renderSweepPresets(app, presetRow);
      renderRefine(app);
      renderSaveHow(app);
      app.byId('marlin-note').hidden = !S.isMarlin(app.values);
      if (!app.ok) return;
      const resolved = G.resolve(app.values);
      renderStrip(app, G.paValues(resolved), bestValue());
      renderStats(app, resolved);
    },
  });
})();

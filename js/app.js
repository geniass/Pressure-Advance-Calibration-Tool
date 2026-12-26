(function () {
  'use strict';

  const G = PAGenerator;
  const S = PASettings;
  const STORE = 'pa-tuning';
  const byId = (id) => document.getElementById(id);

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  // ---- state ---------------------------------------------------------------

  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(STORE)) || {};
    } catch {
      return {};
    }
  })();

  const values = { ...S.DEFAULTS };
  for (const key of Object.keys(values)) {
    const stored = (saved.values || {})[key];
    const choices = S.FIELDS[key]?.options;
    const offered = !choices || choices.some((o) => String(o.value) === String(stored));
    if (typeof stored === typeof values[key] && offered) values[key] = stored;
  }
  const open = saved.open || {};
  let gcode = '';

  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ values, open }));
    } catch {
      // Storage can be unavailable (private windows). The page still works.
    }
  }

  // ---- fields --------------------------------------------------------------

  const fields = {};
  const groups = {};
  const call = (x) => (typeof x === 'function' ? x(values) : x || '');

  /** What an unedited g-code box contains: the firmware's default. */
  const gcodeDefault = (key) =>
    key === 'start_gcode'
      ? G.resolve({ ...values, start_gcode: '' }).startGCode()
      : G.END_GCODES[values.firmware];

  function buildControl(key, id) {
    const f = S.FIELDS[key];
    switch (f.type) {
      case 'select':
        return el('select', { id }, ...f.options.map((o) => el('option', { value: o.value }, o.label)));
      case 'checkbox':
        return el('input', { id, type: 'checkbox' });
      case 'textarea':
        return el('textarea', { id, rows: 6, spellcheck: false });
      case 'choice':
        return el(
          'div',
          { id, className: 'choices', role: 'radiogroup' },
          ...f.options.map((o) =>
            el(
              'label',
              { className: 'choice' },
              el('input', { type: 'radio', name: key, value: o.value }),
              el('img', { src: o.image, alt: '', width: 126, height: 90 }),
              el('strong', {}, o.label),
              el('span', {}, o.help)
            )
          )
        );
      case 'number':
        return el('input', { id, type: 'number', inputMode: 'decimal', step: f.step, min: f.min ?? 0 });
      default:
        return el('input', { id, type: 'text', placeholder: f.placeholder || '', autocomplete: 'off' });
    }
  }

  function buildField(key) {
    const f = S.FIELDS[key];
    const id = `f-${key}`;
    const control = buildControl(key, id);
    const label = el(f.type === 'choice' ? 'span' : 'label', { className: 'field-label' });
    if (f.type !== 'choice') label.htmlFor = id;
    const reset = el('button', { type: 'button', className: 'reset', title: 'Reset to the default' });
    reset.addEventListener('click', () => set({ [key]: S.DEFAULTS[key] }));
    const help = el('p', { className: 'help' });
    const extra = el('div', { className: 'field-extra' });

    const wrap = el(
      'div',
      { className: `field field-${f.type}` },
      label,
      el('div', { className: 'control' }, control, f.unit ? el('span', { className: 'unit' }, f.unit) : null),
      reset,
      help,
      extra
    );
    fields[key] = { wrap, control, label, reset, help, extra };
    return wrap;
  }

  function read(key) {
    const { control } = fields[key];
    const f = S.FIELDS[key];
    if (f.type === 'checkbox') return control.checked;
    if (f.type === 'choice') return control.querySelector('input:checked').value;
    if (f.type === 'textarea') {
      const text = control.value.trim();
      return text === gcodeDefault(key).trim() ? '' : text;
    }
    if (typeof S.DEFAULTS[key] === 'number') {
      return control.value.trim() === '' ? NaN : Number(control.value);
    }
    return control.value;
  }

  function write(key) {
    const { control } = fields[key];
    const f = S.FIELDS[key];
    const value = values[key];
    if (f.type === 'checkbox') control.checked = value;
    else if (f.type === 'choice') control.querySelector(`input[value="${value}"]`).checked = true;
    else if (f.type === 'textarea') control.value = value || gcodeDefault(key);
    else control.value = Number.isNaN(value) ? '' : value;
  }

  /**
   * Every change to the settings goes through here, typed or programmatic, so
   * the settings that follow firmware and material stay consistent.
   * @param {string} [typedIn] the field the user is editing; its control
   *   already shows the value and is not rewritten.
   */
  function set(changes, typedIn) {
    const before = { ...values };
    const all = { ...changes };

    if ('firmware' in all && all.firmware !== before.firmware) {
      const scaleChanged = (before.firmware === 'marlin1_1_8') !== (all.firmware === 'marlin1_1_8');
      if (scaleChanged) {
        const { label, ...sweep } = S.sweepPresets(all.firmware)[0];
        Object.assign(all, sweep, changes);
      }
      // Unedited g-code boxes show the firmware default, which just changed.
      all.start_gcode ??= before.start_gcode;
      all.end_gcode ??= before.end_gcode;
    }
    const preset = S.MATERIALS[all.material];
    if (preset && all.material !== before.material) {
      // Undo what the previous material set, so its values do not carry over
      // into a material whose preset leaves them alone.
      const undo = Object.keys(S.MATERIALS[before.material]?.set || {}).map((k) => [k, S.DEFAULTS[k]]);
      Object.assign(all, Object.fromEntries(undo), preset.set, changes);
    }

    Object.assign(values, all);
    Object.keys(all).forEach((key) => key !== typedIn && fields[key] && write(key));
    refresh();
  }

  const onInput = (key) => set({ [key]: read(key) }, key);

  // ---- extras inside the form ----------------------------------------------

  const fmt = (n) => String(+Number(n).toFixed(4));

  const presetRow = el('div', { className: 'presets' });

  function renderSweepPresets() {
    presetRow.replaceChildren(
      el('span', {}, 'Typical first sweep:'),
      ...S.sweepPresets(values.firmware).map(({ label, ...sweep }) => {
        const active = Object.keys(sweep).every((k) => values[k] === sweep[k]);
        const button = el(
          'button',
          { type: 'button', className: active ? 'chip active' : 'chip' },
          `${label}: ${sweep.pa_start} to ${sweep.pa_end}, step ${sweep.pa_step}`
        );
        button.setAttribute('aria-pressed', active);
        button.addEventListener('click', () => set(sweep));
        return button;
      })
    );
  }

  function renderMaterialNote() {
    const material = S.MATERIALS[values.material];
    const box = fields.material.extra;
    if (!material) return box.replaceChildren();
    const applied = Object.entries(material.set)
      .map(([key, value]) => `${S.labelOf(key, values).toLowerCase()} ${value}${S.FIELDS[key].unit ? ' ' + S.FIELDS[key].unit : ''}`)
      .join(', ');
    box.replaceChildren(
      el(
        'p',
        { className: 'help' },
        `Sets ${applied}. ${material.note || ''} `,
        el('a', { href: material.source, target: '_blank', rel: 'noopener' }, 'Source: Prusa material guide')
      )
    );
  }

  function renderStartPreview() {
    const lines = [G.resolve(values).startGCode(true), 'G21 ; Millimeter units', 'G90 ; Absolute XYZ', 'M83 ; Relative E', 'G92 E0 ; Reset extruder distance'];
    fields.start_gcode.extra.replaceChildren(
      el('p', { className: 'field-label' }, 'What the file will run before the pattern'),
      el('pre', { className: 'gcode' }, lines.join('\n'))
    );
  }

  // ---- result panel --------------------------------------------------------

  function renderStrip(list, best) {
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
        text.textContent = fmt(value);
        svg.append(text);
      }
    });
    byId('strip').replaceChildren(svg);
  }

  const duration = (seconds) => {
    const s = Math.round(seconds);
    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
  };

  function renderStats(resolved) {
    const accel = values.acceleration_enable ? values.acceleration : 0;
    const now = S.estimate(gcode, accel);
    const oneMore = S.estimate(G.generate({ ...values, num_layers: values.num_layers + 1 }), accel);
    const rows = [
      ['Patterns', resolved.numPatterns()],
      ['Print size', `${Math.round(resolved.fitWidth())} × ${Math.round(resolved.fitHeight())} mm`],
      ['Print time', `about ${duration(now.seconds)}`],
      ['Each extra layer', `about ${duration(oneMore.seconds - now.seconds)}`],
      ['Filament', `${(now.filament / 1000).toFixed(2)} m`],
    ];
    byId('stats').replaceChildren(
      ...rows.flatMap(([term, value]) => [el('dt', {}, term), el('dd', {}, String(value))]),
      el(
        'p',
        { className: 'help' },
        accel
          ? 'Time assumes the head stops at every corner. Heating and homing are not included.'
          : 'Time is at the commanded speeds with instant acceleration, so the real print takes longer. Heating and homing are not included.'
      )
    );
  }

  let viewer = null;
  let previewTimer = 0;

  function renderPreview() {
    const box = byId('viewer');
    if (viewer) {
      viewer.dispose();
      viewer.renderer.dispose();
      // Browsers cap the number of live WebGL contexts; each redraw creates one.
      viewer.renderer.forceContextLoss();
      viewer = null;
    }
    try {
      const css = getComputedStyle(document.documentElement);
      const colour = (name) => new gcodeViewer.Color(css.getPropertyValue(name).trim());
      const pattern = colour('--preview-pattern');
      const anchor = colour('--preview-anchor');
      const ranges = [];
      gcode.split('\n').forEach((line, i) => {
        const c = line.includes('; Draw perimeter') || line.includes('; Fill') ? anchor : pattern;
        if (ranges.length && ranges[ranges.length - 1].color === c) ranges[ranges.length - 1].toLine = i;
        else ranges.push({ toLine: i, color: c });
      });
      // The viewer's camera fit assumes a 4:3 canvas.
      viewer = new gcodeViewer.GCodeRenderer(gcode, 480, 360, colour('--preview-ground'));
      viewer.colorizer = new gcodeViewer.LineColorizer(ranges);
      viewer.travelWidth = 0;
      box.replaceChildren(viewer.element());
      viewer.render();
    } catch (error) {
      console.error(error);
      box.replaceChildren(el('p', { className: 'help' }, 'The 3D preview needs WebGL, which this browser did not provide. The file is not affected.'));
    }
  }

  /** Without path separators, wildcards, line breaks and wiki-link syntax characters. */
  const safeName = (name) => name.trim().replace(/[\\/:*?"<>|#^[\]\r\n]+/g, '-');

  function renderFileName() {
    const auto = S.fileName(values);
    const input = byId('filename');
    if (document.activeElement !== input) input.value = values.filename || auto;
    const help = byId('filename-help');
    if (!values.filename) {
      help.replaceChildren('Built from the settings that change the result. Edit it to use your own name.');
      return;
    }
    const restore = el('button', { type: 'button', className: 'quiet' }, 'Use the automatic name');
    restore.addEventListener('click', () => set({ filename: '' }));
    help.replaceChildren('Your own name. It no longer follows the settings. ', restore);
  }

  /** The value typed into "Best pattern on your print", or NaN when empty. */
  const bestValue = () => {
    const text = byId('best').value.trim();
    return text === '' ? NaN : Number(text);
  };

  function renderSaveHow() {
    const best = bestValue();
    const v = Number.isFinite(best) ? fmt(best) : '<value>';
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
    byId('save-how').replaceChildren(
      ...how.flatMap(([title, text]) => [el('h3', {}, title), el('pre', { className: 'gcode' }, text)])
    );
  }

  /** One current step either side of the best value, at a fifth of the step. */
  function finerSweep() {
    const best = bestValue();
    const step = +(values.pa_step / 5).toFixed(4);
    if (!(best >= 0) || step < 0.0001) return null;
    return {
      pa_start: +Math.max(0, best - values.pa_step).toFixed(4),
      pa_end: +(best + values.pa_step).toFixed(4),
      pa_step: step,
    };
  }

  function refineSweep() {
    set(finerSweep());
    groups.sweep.details.open = true;
    groups.sweep.details.scrollIntoView({ block: 'start' });
  }

  function renderRefine() {
    const sweep = finerSweep();
    byId('refine').disabled = !sweep;
    byId('refine-help').textContent = sweep
      ? `Changes the sweep to ${sweep.pa_start} to ${sweep.pa_end} in steps of ${sweep.pa_step}. Print again and pick again.`
      : 'Enter the value of the pattern you picked. The sweep is then narrowed to one step either side of it, with a step five times finer.';
  }

  // ---- refresh -------------------------------------------------------------

  function describeDefault(key) {
    const f = S.FIELDS[key];
    const d = S.DEFAULTS[key];
    if (f.type === 'checkbox') return d ? 'on' : 'off';
    if (f.type === 'textarea') return 'firmware default';
    if (f.options) return f.options.find((o) => String(o.value) === String(d)).label;
    if (d === '') return 'empty';
    return f.unit ? `${d}${f.unit.startsWith('%') ? '%' : ' ' + f.unit}` : String(d);
  }

  function refresh() {
    // An emptied field that is now hidden cannot be corrected by the user.
    for (const key of Object.keys(fields)) {
      if (Number.isNaN(values[key]) && !S.fieldVisible(key, values)) {
        values[key] = S.DEFAULTS[key];
        write(key);
      }
    }
    const { errors, warnings } = S.validate(values);
    const invalid = new Set(errors.flatMap((e) => e.keys));
    let changedTotal = 0;

    for (const group of S.GROUPS) {
      let changed = 0;
      for (const key of group.fields) {
        const field = fields[key];
        const visible = S.fieldVisible(key, values);
        const isChanged = visible && !Object.is(values[key], S.DEFAULTS[key]);
        field.wrap.hidden = !visible;
        field.wrap.classList.toggle('changed', isChanged);
        field.wrap.classList.toggle('invalid', invalid.has(key));
        field.label.textContent = S.labelOf(key, values);
        field.help.textContent = call(S.FIELDS[key].help);
        field.reset.hidden = !isChanged;
        field.reset.textContent = `Default: ${describeDefault(key)}`;
        if (isChanged) changed += 1;
      }
      changedTotal += changed;
      const g = groups[group.id];
      g.summary.textContent = group.summary(values);
      g.changed.textContent = changed ? `${changed} changed` : '';
      g.problem.hidden = !group.fields.some((key) => invalid.has(key));
    }
    byId('changed-total').textContent = changedTotal
      ? `${changedTotal} ${changedTotal === 1 ? 'setting differs' : 'settings differ'} from the defaults. Each is marked, with a button to reset it.`
      : 'Every setting is at its default.';

    renderSweepPresets();
    renderMaterialNote();
    renderStartPreview();
    renderFileName();
    renderRefine();
    renderSaveHow();
    byId('marlin-note').hidden = !S.isMarlin(values);

    byId('messages').replaceChildren(
      ...errors.map((e) => el('li', { className: 'error' }, e.message)),
      ...warnings.map((w) => el('li', { className: 'warning' }, w.message))
    );
    const ok = errors.length === 0;
    byId('download').disabled = !ok;
    document.body.classList.toggle('stale', !ok);
    if (ok) {
      gcode = G.generate(values);
      const resolved = G.resolve(values);
      renderStrip(G.paValues(resolved), bestValue());
      renderStats(resolved);
      clearTimeout(previewTimer);
      previewTimer = setTimeout(renderPreview, 200);
    }
    save();
  }

  // ---- start ---------------------------------------------------------------

  function build() {
    const container = byId('groups');
    for (const group of S.GROUPS) {
      const summary = el('span', { className: 'group-summary' });
      const changed = el('span', { className: 'group-changed' });
      const problem = el('span', { className: 'group-problem', hidden: true }, 'needs attention');
      const details = el(
        'details',
        { className: 'group', open: open[group.id] ?? Boolean(group.open) },
        el('summary', {}, el('span', { className: 'group-title' }, group.title), summary, changed, problem),
        group.intro ? el('p', { className: 'group-intro' }, group.intro) : null,
        el('div', { className: 'fields' }, ...group.fields.map(buildField))
      );
      details.addEventListener('toggle', () => {
        open[group.id] = details.open;
        save();
      });
      groups[group.id] = { details, summary, changed, problem };
      container.append(details);
    }
    fields.firmware.wrap.after(presetRow);

    for (const key of Object.keys(fields)) {
      write(key);
      fields[key].control.addEventListener('input', () => onInput(key));
      // Shows the firmware default again in a g-code box that was emptied.
      fields[key].control.addEventListener('change', () => S.FIELDS[key].type === 'textarea' && write(key));
    }

    byId('filename').addEventListener('input', (event) => {
      const name = safeName(event.target.value);
      values.filename = name === S.fileName(values) ? '' : name;
      refresh();
    });
    byId('filename').addEventListener('blur', renderFileName);
    byId('best').addEventListener('input', refresh);
    byId('refine').addEventListener('click', refineSweep);
    byId('reset-all').addEventListener('click', () => {
      if (confirm('Reset every setting, including start and end g-code, to its default?')) set({ ...S.DEFAULTS });
    });
    byId('download').addEventListener('click', () => {
      const link = el('a', {
        href: URL.createObjectURL(new Blob([gcode], { type: 'text/plain' })),
        download: `${safeName(values.filename || S.fileName(values))}.gcode`,
      });
      link.click();
      URL.revokeObjectURL(link.href);
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderPreview);

    refresh();
  }

  build();
})();

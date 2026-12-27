/**
 * The page shell shared by every tool: the settings form built from a schema,
 * change markers, validation messages, the 3D preview, the file name and the
 * download. A page script calls `PAApp.start(tool)`.
 *
 * A tool provides:
 *   id            key for what is stored per tool
 *   settings      { DEFAULTS, GROUPS, FIELDS, MATERIALS, fieldVisible, labelOf, validate, fileName }
 *   own           setting names stored per tool; every other setting is shared between tools
 *   presetOwn     the settings in this tool's material presets that no tool outside its preset group sets
 *   presetGroup   optional id shared by tools whose presets set the same settings; defaults to `id`
 *   generate      (values) => the g-code file
 *   gcodeDefault  (key, values) => what an unedited start or end g-code box holds
 *   startPreview  (values) => the start g-code as the file will run it
 *   adjust        optional (all, before, changes): add follow-on changes to `all`
 *   bandOf        (line) => index into the preview colours for a g-code line, or undefined to keep the last
 *   placeCamera   optional (viewer): replace the preview's default view from straight above
 *   build, render (app) hooks for the tool's own parts of the page
 */
const PAApp = (function () {
  'use strict';

  const STORE = 'pa-tuning';
  const byId = (id) => document.getElementById(id);

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c !== null && c !== undefined));
    return node;
  }

  const fmt = (n) => String(+Number(n).toFixed(4));
  const duration = (seconds) => {
    const s = Math.round(seconds);
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
    return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  };

  /** Without path separators, wildcards, line breaks and wiki-link syntax characters. */
  const safeName = (name) => name.trim().replace(/[\\/:*?"<>|#^[\]\r\n]+/g, '-');

  function readStore() {
    try {
      return JSON.parse(localStorage.getItem(STORE)) || {};
    } catch {
      return {};
    }
  }

  const storedAs = (tool, key) => ((tool.own || []).includes(key) ? `${tool.id}_${key}` : key);

  /**
   * The changes that move the settings from one material's preset to another's.
   * @param {string[]} [only] limit the changes to these settings
   */
  function presetChanges(S, from, to, only) {
    if (from === to || !S.MATERIALS[to]) return {};
    // Undo what the previous material set, so its values do not carry over
    // into a material whose preset leaves them alone.
    const undo = Object.keys(S.MATERIALS[from]?.set || {}).map((k) => [k, S.DEFAULTS[k]]);
    const all = { ...Object.fromEntries(undo), ...S.MATERIALS[to].set };
    return only ? Object.fromEntries(Object.entries(all).filter(([key]) => only.includes(key))) : all;
  }

  /** Tools whose presets set the same settings record one applied material between them. */
  const presetGroup = (tool) => tool.presetGroup || tool.id;

  /** The settings a page starts with, from what is stored. */
  function initialValues(saved, tool) {
    const S = tool.settings;
    const values = { ...S.DEFAULTS };
    for (const key of Object.keys(values)) {
      const stored = (saved.values || {})[storedAs(tool, key)];
      const choices = S.FIELDS[key]?.options;
      const offered = !choices || choices.some((o) => String(o.value) === String(stored));
      if (typeof stored === typeof values[key] && offered) values[key] = stored;
    }
    // The material is shared between tools, and the tool where it was chosen
    // applied the settings both presets have. What is left for this tool is
    // the part of its preset that no other tool sets. Stores written before
    // tools existed have no record; the pressure advance tool wrote those
    // with its preset applied.
    const applied = (saved.applied || {})[presetGroup(tool)] ?? (presetGroup(tool) === 'pa' ? values.material : '');
    return Object.assign(values, presetChanges(S, applied, values.material, tool.presetOwn));
  }

  function start(tool) {
    const S = tool.settings;

    // ---- state -------------------------------------------------------------

    const saved = readStore();
    const values = initialValues(saved, tool);
    const open = saved.open || {};
    let gcode = '';

    function save() {
      const latest = readStore();
      const all = { ...latest.values };
      for (const key of Object.keys(values)) all[storedAs(tool, key)] = values[key];
      try {
        localStorage.setItem(STORE, JSON.stringify({
          values: all,
          open: { ...latest.open, ...open },
          applied: { ...latest.applied, [presetGroup(tool)]: values.material },
        }));
      } catch {
        // Storage can be unavailable (private windows). The page still works.
      }
    }

    // ---- fields ------------------------------------------------------------

    const fields = {};
    const groups = {};
    const call = (x) => (typeof x === 'function' ? x(values) : x || '');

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
        return text === tool.gcodeDefault(key, values).trim() ? '' : text;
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
      else if (f.type === 'textarea') control.value = value || tool.gcodeDefault(key, values);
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

      tool.adjust?.(all, before, changes);
      if ('firmware' in all && all.firmware !== before.firmware) {
        // Unedited g-code boxes show the firmware default, which just changed.
        all.start_gcode ??= before.start_gcode;
        all.end_gcode ??= before.end_gcode;
      }
      if ('material' in all) Object.assign(all, presetChanges(S, before.material, all.material), changes);

      Object.assign(values, all);
      Object.keys(all).forEach((key) => key !== typedIn && fields[key] && write(key));
      refresh();
    }

    const onInput = (key) => set({ [key]: read(key) }, key);

    // ---- parts of the page every tool has -----------------------------------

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
      const lines = [tool.startPreview(values), 'G21 ; Millimeter units', 'G90 ; Absolute XYZ', 'M83 ; Relative E', 'G92 E0 ; Reset extruder distance'];
      fields.start_gcode.extra.replaceChildren(
        el('p', { className: 'field-label' }, 'What the file will run before the print'),
        el('pre', { className: 'gcode' }, lines.join('\n'))
      );
    }

    /** Fills the figures beside the preview. `rows` are [term, value] pairs. */
    function showStats(rows, acceleration) {
      byId('stats').replaceChildren(
        ...rows.flatMap(([term, value]) => [el('dt', {}, term), el('dd', {}, String(value))]),
        el(
          'p',
          { className: 'help' },
          acceleration
            ? 'Time assumes the head stops at every corner. Heating and homing are not included.'
            : 'Time is at the commanded speeds with instant acceleration, so the real print takes longer. Heating and homing are not included.'
        )
      );
    }

    /**
     * A tower drawn as a stack beside the preview, top band first, as it
     * stands on the bed. `bands` are { value, from, to, best }, bottom first.
     */
    function showBands(bands) {
      const rows = bands
        .map((band, k) =>
          el(
            'li',
            { className: `band band-${k % 2}${band.best ? ' best' : ''}` },
            el('span', { className: 'band-n' }, `Band ${k + 1}`),
            el('strong', {}, band.value),
            el('span', { className: 'band-z' }, `${fmt(band.from)} to ${fmt(band.to)} mm`)
          )
        )
        .reverse();
      byId('strip').replaceChildren(
        el('p', { className: 'help' }, 'Top of the tower'),
        el('ol', { className: 'bands', reversed: true }, ...rows),
        el('p', { className: 'help' }, 'Bed. Heights are measured from it.')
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
        const colours = [colour('--preview-pattern'), colour('--preview-anchor')];
        const ranges = [];
        let band = 0;
        gcode.split('\n').forEach((line, i) => {
          band = tool.bandOf(line) ?? band;
          const c = colours[band % colours.length];
          if (ranges.length && ranges[ranges.length - 1].color === c) ranges[ranges.length - 1].toLine = i;
          else ranges.push({ toLine: i, color: c });
        });
        // The viewer's camera fit assumes a 4:3 canvas.
        viewer = new gcodeViewer.GCodeRenderer(gcode, 480, 360, colour('--preview-ground'));
        viewer.colorizer = new gcodeViewer.LineColorizer(ranges);
        viewer.travelWidth = 0;
        if (tool.placeCamera) {
          const fromAbove = viewer.setupScene;
          viewer.setupScene = () => {
            fromAbove();
            tool.placeCamera(viewer);
          };
        }
        box.replaceChildren(viewer.element());
        viewer.render();
      } catch (error) {
        console.error(error);
        box.replaceChildren(el('p', { className: 'help' }, 'The 3D preview needs WebGL, which this browser did not provide. The file is not affected.'));
      }
    }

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

    // ---- refresh -----------------------------------------------------------

    function describeDefault(key) {
      const f = S.FIELDS[key];
      const d = S.DEFAULTS[key];
      if (f.type === 'checkbox') return d ? 'on' : 'off';
      if (f.type === 'textarea') return 'firmware default';
      if (f.options) return f.options.find((o) => String(o.value) === String(d)).label;
      if (d === '') return 'empty';
      return f.unit ? `${d}${f.unit.startsWith('%') ? '%' : ' ' + f.unit}` : String(d);
    }

    const app = { values, fields, groups, set, refresh, showStats, showBands, el, byId, fmt, duration, ok: false, gcode: '' };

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

      renderMaterialNote();
      renderStartPreview();
      renderFileName();

      byId('messages').replaceChildren(
        ...errors.map((e) => el('li', { className: 'error' }, e.message)),
        ...warnings.map((w) => el('li', { className: 'warning' }, w.message))
      );
      const ok = errors.length === 0;
      byId('download').disabled = !ok;
      document.body.classList.toggle('stale', !ok);
      if (ok) {
        gcode = tool.generate(values);
        clearTimeout(previewTimer);
        previewTimer = setTimeout(renderPreview, 200);
      }
      Object.assign(app, { ok, gcode });
      tool.render(app);
      save();
    }

    // ---- start -------------------------------------------------------------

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
    byId('reset-all').addEventListener('click', () => {
      if (confirm('Reset every setting on this page, including start and end g-code, to its default? Settings the other pages also have are reset there too.')) set({ ...S.DEFAULTS });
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
    // A page restored from the back/forward cache still holds the settings
    // it had before the other page changed them, and would save them back.
    addEventListener('pageshow', (event) => event.persisted && location.reload());

    tool.build(app);
    refresh();
  }

  /** Writes settings another tool will read, without going through this page's form. */
  function share(changes) {
    const latest = readStore();
    try {
      localStorage.setItem(STORE, JSON.stringify({ ...latest, values: { ...latest.values, ...changes } }));
    } catch {
      // Storage can be unavailable (private windows).
    }
  }

  /**
   * A `placeCamera` for tall prints: a view from the front left. The viewer's
   * default camera height is half the footprint, which is inside a tower.
   */
  function sideView(viewer) {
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
  }

  /** A `bandOf` for g-code that marks its parts with `; Base` and `; Band N:` comment lines. */
  function towerBandOf(line) {
    if (line === '; Base') return 1;
    const band = /^; Band (\d+):/.exec(line);
    return band ? Number(band[1]) - 1 : undefined;
  }

  return { start, share, initialValues, sideView, towerBandOf };
})();

if (typeof module !== 'undefined') {
  module.exports = PAApp;
}

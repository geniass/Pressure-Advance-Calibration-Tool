/**
 * What the tower tools share: path helpers, the g-code writer, and the parts
 * of the settings schema that are the same on each tower page.
 *
 * No DOM access, so it runs under Node for tests.
 */
const PrintJob = (function (gen, PS) {
  'use strict';

  /** Settings stored once and used by every tool. */
  const SHARED = [
    'firmware', 'material', 'label', 'filename', 'bed_temp', 'nozzle_diameter', 'speed_perimeter',
    'acceleration_enable', 'acceleration', 'height_layer', 'line_ratio', 'fan_speed', 'ext_mult',
    'bed_shape', 'bed_x', 'bed_y', 'origin_center', 'speed_travel', 'filament_diameter',
    'fw_retract', 'retract_dist', 'speed_retract', 'speed_unretract', 'zhop_enable', 'zhop_height',
    'extruder_name', 'tool_index', 'height_firstlayer', 'speed_firstlayer', 'fan_speed_firstlayer',
    'start_gcode', 'start_gcode_no_homing', 'start_gcode_no_heating', 'end_gcode',
  ];
  const pick = (source, keys) => Object.fromEntries(keys.map((key) => [key, source[key]]));

  /** Walls are never slowed below this, in mm/s, to reach the minimum layer time. */
  const MIN_SPEED = 10;

  // ---- paths -----------------------------------------------------------------

  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

  /** Back-and-forth lines covering a rectangle, as one continuous path. */
  function fill(x0, y0, x1, y1, alongX, spacing) {
    const span = alongX ? y1 - y0 : x1 - x0;
    const count = Math.max(1, Math.round(span / spacing));
    const points = [];
    for (let j = 0; j <= count; j++) {
      const across = (alongX ? y0 : x0) + (span * j) / count;
      const ends = alongX ? [x0, x1] : [y0, y1];
      if (j % 2) ends.reverse();
      for (const along of ends) points.push(alongX ? [along, across] : [across, along]);
    }
    return points;
  }

  const pathLength = (points) =>
    points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);

  const lineWidth = (c) => (c.nozzle_diameter * c.line_ratio) / 100;
  /** Centre-to-centre distance of touching lines, as Slic3r-family slicers compute it. */
  const lineSpacing = (c) => lineWidth(c) - c.height_layer * (1 - Math.PI / 4);

  /** The offset that puts a footprint from `min` to `max` at the centre of the bed. */
  function centreOnBed(c, min, max) {
    const cfg = gen.resolve(c);
    const centre = cfg.originCenter() ? [0, 0] : [cfg.bedX() / 2, cfg.bedY() / 2];
    return [centre[0] - (min[0] + max[0]) / 2, centre[1] - (min[1] + max[1]) / 2];
  }

  /** Speed in mm/s for a layer whose printed paths are `paths`, slowed to reach the minimum layer time. */
  function slowedSpeed(c, paths) {
    const length = paths.reduce((sum, path) => sum + pathLength(path), 0);
    const slowed = c.min_layer_time > 0 ? Math.max(MIN_SPEED, length / c.min_layer_time) : Infinity;
    return Math.min(c.speed_perimeter, slowed);
  }

  // ---- g-code ----------------------------------------------------------------

  /**
   * Starts a file and returns the functions that add to it.
   *
   * @param {object} c settings
   * @param {object} o
   * @param {number} o.hotend temperature the start g-code heats to
   * @param {number[]} o.offset added to every X and Y
   * @param {string[]} o.header comment lines for the top of the file
   */
  function start(c, o) {
    const cfg = gen.resolve({ ...c, hotend_temp: o.hotend });
    const out = [...o.header];
    const r3 = (n) => +n.toFixed(3);
    const feed = (mmPerSecond) => Math.round(mmPerSecond * 60);
    const travelFeed = feed(c.speed_travel);
    const xy = ([x, y]) => `X${r3(x + o.offset[0])} Y${r3(y + o.offset[1])}`;
    const filamentArea = Math.PI * (c.filament_diameter / 2) ** 2;
    const width = lineWidth(c);
    // A line's cross-section taken as a rectangle with round ends, as in the
    // pressure advance generator.
    const filamentPerMm = (height) =>
      (((width - height) * height + Math.PI * (height / 2) ** 2) * c.ext_mult) / filamentArea;

    /** How retractions are written. A tool may change these between bands. */
    const retraction = {
      distance: c.retract_dist,
      retractSpeed: c.speed_retract,
      unretractSpeed: c.speed_unretract,
      hop: c.zhop_enable ? c.zhop_height : 0,
    };

    let z = 0;
    let at = null;
    let retracted = false;

    function retract() {
      if (retracted) return;
      retracted = true;
      if (c.fw_retract) out.push('G10 ; Retract');
      else if (retraction.distance > 0) out.push(`G1 E-${r3(retraction.distance)} F${feed(retraction.retractSpeed)} ; Retract`);
    }
    function unretract() {
      if (!retracted) return;
      retracted = false;
      if (c.fw_retract) out.push('G11 ; Unretract');
      else if (retraction.distance > 0) out.push(`G1 E${r3(retraction.distance)} F${feed(retraction.unretractSpeed)} ; Unretract`);
    }
    function travel(to) {
      const far = Math.hypot(to[0] - at[0], to[1] - at[1]) > 2;
      const hop = far && retraction.hop > 0;
      if (far) retract();
      if (hop) out.push(`G0 Z${r3(z + retraction.hop)} F${travelFeed} ; Z hop`);
      out.push(`G0 ${xy(to)} F${travelFeed} ; Travel`);
      if (hop) out.push(`G0 Z${r3(z)} F${travelFeed} ; Z hop return`);
      unretract();
      at = to;
    }
    /** Retracts and moves to `to`, staying retracted until the next `draw`. */
    function park(to) {
      retract();
      out.push(`G0 ${xy(to)} F${travelFeed} ; Park`);
      at = to;
    }
    function draw(points, speed, height, comment) {
      travel(points[0]);
      for (const to of points.slice(1)) {
        const e = Math.hypot(to[0] - at[0], to[1] - at[1]) * filamentPerMm(height);
        out.push(`G1 ${xy(to)} E${+e.toFixed(5)} F${feed(speed)} ; ${comment}`);
        at = to;
      }
    }
    function layer(height) {
      z += height;
      out.push(`G0 Z${r3(z)} F${travelFeed} ; Layer at ${r3(z)} mm`);
    }
    const fan = (percent) =>
      `M106 S${Math.round(percent * 2.55)}${PS.isMarlin(c) && c.tool_index ? ` P${c.tool_index}` : ''} ; Set fan speed`;

    /** Start g-code, then the nozzle on the first layer at `from`, primed. */
    function begin(from) {
      out.push(';', '; Prepare printing', ';');
      if (c.firmware === 'klipper' && c.extruder_name) out.push(`ACTIVATE_EXTRUDER EXTRUDER=${c.extruder_name} ; Activate extruder`);
      if (c.firmware !== 'klipper' && c.tool_index) out.push(`T${c.tool_index} ; Activate extruder`);
      out.push(
        cfg.startGCode(true),
        'G21 ; Millimeter units',
        'G90 ; Absolute XYZ',
        'M83 ; Relative E',
        'G92 E0 ; Reset extruder distance',
        ';',
        '; Begin printing',
        ';',
        fan(c.fan_speed_firstlayer)
      );
      if (c.acceleration_enable) {
        out.push(
          c.firmware === 'klipper'
            ? `SET_VELOCITY_LIMIT ACCEL=${c.acceleration} ; Set printing acceleration`
            : `M204 P${c.acceleration} ; Set printing acceleration`
        );
      }
      at = from;
      retract();
      out.push(`G0 Z5 F${travelFeed} ; Z raise`, `G0 ${xy(at)} F${travelFeed} ; Move to start position`);
      layer(c.height_firstlayer);
      unretract();
    }

    /** Two solid layers over the rectangle `min` to `max`, the first already at its height. */
    function base(min, max) {
      const s = lineSpacing(c);
      out.push('; Base');
      draw(rect(...min, ...max), c.speed_firstlayer, c.height_firstlayer, 'Base');
      draw(fill(min[0] + s, min[1] + s, max[0] - s, max[1] - s, true, s), c.speed_firstlayer, c.height_firstlayer, 'Base');
      layer(c.height_layer);
      out.push(fan(c.fan_speed));
      draw(fill(...min, ...max, false, s), c.speed_perimeter, c.height_layer, 'Base');
    }

    /** @returns {string} the finished file */
    function end() {
      retract();
      out.push(
        `G0 Z${r3(z + 5)} F${travelFeed} ; Z raise`,
        'M104 S0 ; Turn off hotend',
        'M140 S0 ; Turn off bed',
        'M107 ; Turn off fan',
        ';',
        '; End G-code',
        ';',
        cfg.endGCode(),
        ';',
        '; FINISH',
        ';',
        ''
      );
      return out.join('\n');
    }

    return { out, retraction, begin, base, draw, park, layer, end };
  }

  /** Comment lines recording the settings, start and end g-code of a run. */
  function settingsHeader(c, defaults, hotend) {
    const cfg = gen.resolve({ ...c, hotend_temp: hotend });
    const commented = (text) => text.replace(/^/gm, ';     ');
    return [
      '; Settings:',
      ...Object.keys(defaults)
        .filter((key) => !['start_gcode', 'end_gcode', 'filename'].includes(key))
        .map((key) => `;  - ${key} = ${c[key]}`),
      ';',
      '; Start g-code:',
      commented(cfg.startGCode(true)),
      ';',
      '; End g-code:',
      commented(cfg.endGCode()),
    ];
  }

  // ---- schema ----------------------------------------------------------------

  const F = PS.FIELDS;
  const group = (id) => PS.GROUPS.find((g) => g.id === id);

  /** The shared settings' fields, with help that does not mention pressure advance. */
  const FIELDS = {
    ...pick(F, SHARED.filter((key) => key !== 'filename')),
    firmware: {
      ...F.firmware,
      help:
        'Decides the acceleration command and the default start and end g-code. ' +
        'Changing firmware resets unedited start and end g-code to that firmware\'s default.',
    },
    nozzle_diameter: { ...F.nozzle_diameter, help: '' },
    acceleration_enable: { ...F.acceleration_enable, help: 'Turn on if your slicer controls acceleration. When off, the printer uses its maximum.' },
    height_layer: { ...F.height_layer, help: (c) => `The layer height you normally print at. ${PS.ofNozzle(c.height_layer, c)}` },
    bed_x: { ...F.bed_x, help: 'The print is centred on the bed.' },
    speed_firstlayer: { ...F.speed_firstlayer, help: '' },
    speed_perimeter: {
      ...F.speed_perimeter,
      help: 'Your outer wall speed. Walls print slower than this when the minimum layer time requires it.',
    },
  };

  const minLayerTime = (speedNow) => ({
    label: 'Minimum layer time',
    type: 'number',
    unit: 's',
    step: 1,
    help: (c) => {
      const speed = speedNow(c);
      return (
        'The print is small, so a layer at full speed is finished before the one below has cooled. ' +
        'Walls are slowed until a layer takes this long, as a slicer\'s "slow down if layer time is below" setting does. ' +
        `Never below ${MIN_SPEED} mm/s. 0 turns it off.` +
        (Number.isFinite(speed) ? ` Walls now print at about ${Math.round(speed)} mm/s.` : '')
      );
    },
  });

  const GROUPS = {
    printer: { ...group('printer'), fields: ['firmware', ...group('printer').fields] },
    firstlayer: {
      id: 'towerfirstlayer',
      title: 'First layer',
      fields: ['height_firstlayer', 'speed_firstlayer', 'fan_speed_firstlayer'],
      summary: (c) => `${c.height_firstlayer} mm at ${c.speed_firstlayer} mm/s`,
    },
    gcode: {
      ...group('gcode'),
      intro:
        'Paste the start and end g-code from your slicer. Check the preview before printing: ' +
        'the file does exactly what it shows, then prints the test.',
    },
  };

  /** Checks every tower shares, after `PS.checkShared`. */
  function checkTower(c, errors, minBandLayers) {
    const error = (keys, message) => errors.push({ keys, message });
    const width = lineWidth(c);
    if (c.height_firstlayer >= width) {
      error(['height_firstlayer', 'line_ratio'], `First layer height (${c.height_firstlayer} mm) must be less than the line width (${+width.toFixed(3)} mm).`);
    }
    if (c.height_layer > 0 && Math.round(c.band_height / c.height_layer) < minBandLayers) {
      error(
        ['band_height', 'height_layer'],
        `A band needs at least ${minBandLayers} layers, which is ${+(minBandLayers * c.height_layer).toFixed(2)} mm at this layer height.`
      );
    }
  }

  const cleanName = (text) => String(text).trim().replace(/[^A-Za-z0-9.+-]+/g, '-').replace(/^-+|-+$/g, '');

  return {
    SHARED, MIN_SPEED, FIELDS, GROUPS,
    pick, rect, fill, pathLength, lineWidth, lineSpacing, centreOnBed, slowedSpeed,
    start, settingsHeader, minLayerTime, checkTower, cleanName,
    startGCode: (c, hotend, replace) => gen.resolve({ ...c, hotend_temp: hotend }).startGCode(replace),
    endGCodeDefault: (c) => gen.END_GCODES[c.firmware],
  };
})(
  typeof PAGenerator !== 'undefined' ? PAGenerator : require('./generator.js'),
  typeof PASettings !== 'undefined' ? PASettings : require('./settings.js')
);

if (typeof module !== 'undefined') {
  module.exports = PrintJob;
}

/**
 * Temperature tower: its settings schema and its g-code.
 *
 * The tower is a stack of bands, one per temperature. Each band is two hollow
 * columns with a gap between them (stringing), a wing on one column that
 * leans out at increasing angles (overhangs), and a floor across the top
 * whose first layer spans the gap unsupported (bridging).
 *
 * No DOM access, so it runs under Node for tests.
 */
const TempTower = (function (gen, PS) {
  'use strict';

  // Millimetres.
  const COLUMN = 15;
  const GAP = 20;
  const BRIM = 3;
  const WING_START = 1.5;
  /** Overhang angles from vertical, each used for an equal share of a band's wall layers. */
  const ANGLES = [30, 45, 60];
  const BASE_LAYERS = 2;
  /** The first floor layer is the bridge; the rest give the next band something solid to stand on. */
  const FLOOR_LAYERS = 3;
  const MIN_BAND_LAYERS = 12;
  const MAX_BANDS = 20;
  /** Walls are never slowed below this, in mm/s, to reach the minimum layer time. */
  const MIN_SPEED = 10;
  /** Klipper `min_extrude_temp` and Marlin `EXTRUDE_MINTEMP` both default to this. */
  const COLD_EXTRUSION = 170;
  /** Degrees either side of a material's usual temperature that its preset tests. */
  const SPREAD = 15;

  const SHARED = [
    'firmware', 'material', 'label', 'filename', 'bed_temp', 'nozzle_diameter', 'speed_perimeter',
    'acceleration_enable', 'acceleration', 'height_layer', 'line_ratio', 'fan_speed', 'ext_mult',
    'bed_shape', 'bed_x', 'bed_y', 'origin_center', 'speed_travel', 'filament_diameter',
    'fw_retract', 'retract_dist', 'speed_retract', 'speed_unretract', 'zhop_enable', 'zhop_height',
    'extruder_name', 'tool_index', 'height_firstlayer', 'speed_firstlayer', 'fan_speed_firstlayer',
    'start_gcode', 'start_gcode_no_homing', 'start_gcode_no_heating', 'end_gcode',
  ];
  const pick = (source, keys) => Object.fromEntries(keys.map((key) => [key, source[key]]));

  const DEFAULTS = Object.freeze({
    ...pick(PS.DEFAULTS, SHARED),
    temp_start: 225,
    temp_end: 195,
    temp_step: 5,
    band_height: 6,
    speed_bridge: 30,
    min_layer_time: 10,
  });

  // ---- geometry --------------------------------------------------------------

  /** The temperature of each band, bottom first. */
  function temperatures(c) {
    const span = c.temp_end - c.temp_start;
    if (!(c.temp_step > 0) || !Number.isFinite(span)) return [c.temp_start];
    const count = Math.min(Math.round(Math.abs(span) / c.temp_step), 100) + 1;
    return Array.from({ length: count }, (_, i) => +(c.temp_start + Math.sign(span) * i * c.temp_step).toFixed(2));
  }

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

  /** Sizes and positions that follow from the settings, without generating g-code. */
  function plan(c) {
    const h = c.height_layer;
    const lineWidth = (c.nozzle_diameter * c.line_ratio) / 100;
    // Centre-to-centre distance of touching lines, as Slic3r-family slicers compute it.
    const spacing = lineWidth - h * (1 - Math.PI / 4);
    const temps = temperatures(c);
    const bandLayers = Math.round(c.band_height / h);
    const wallLayers = bandLayers - FLOOR_LAYERS;

    const reach = [WING_START];
    for (let i = 1; i < wallLayers; i++) {
      const angle = ANGLES[Math.floor(((i - 1) * ANGLES.length) / wallLayers)];
      reach.push(reach[i - 1] + h * Math.tan((angle * Math.PI) / 180));
    }
    const maxReach = reach[reach.length - 1];

    const min = [-maxReach - BRIM, -BRIM];
    const max = [2 * COLUMN + GAP + BRIM, COLUMN + BRIM];
    const cfg = gen.resolve(c);
    const centre = cfg.originCenter() ? [0, 0] : [cfg.bedX() / 2, cfg.bedY() / 2];
    const baseTop = c.height_firstlayer + (BASE_LAYERS - 1) * h;
    const bandHeight = bandLayers * h;

    return {
      lineWidth, spacing, temps, bandLayers, wallLayers, reach, maxReach, min, max,
      width: max[0] - min[0],
      depth: max[1] - min[1],
      height: baseTop + temps.length * bandHeight,
      offset: [centre[0] - (min[0] + max[0]) / 2, centre[1] - (min[1] + max[1]) / 2],
      baseTop,
      bands: temps.map((temp, k) => ({ temp, from: baseTop + k * bandHeight, to: baseTop + (k + 1) * bandHeight })),
    };
  }

  /** The paths of one wall layer, in print order. `i` counts wall layers within the band. */
  function wallPaths(p, i) {
    const s = p.spacing;
    const d = p.reach[i];
    const column = (x) => [rect(x + s, s, x + COLUMN - s, COLUMN - s), rect(x, 0, x + COLUMN, COLUMN)];
    // Open paths that start and end against the left column's wall. The inner
    // one is printed first so the overhanging outer line has a neighbour to
    // stick to. The outer one starts where the inner one ends.
    const wing = [
      [[-s / 2, s], [-d + s, s], [-d + s, COLUMN - s], [-s / 2, COLUMN - s]],
      [[-s / 2, COLUMN], [-d, COLUMN], [-d, 0], [-s / 2, 0]],
    ];
    const left = [...column(0), ...wing];
    const right = column(COLUMN + GAP);
    // Alternating the order gives one travel across the gap per layer.
    return i % 2 ? [...right, ...left] : [...left, ...right];
  }

  /** Wall speed in mm/s for wall layer `i`, after slowing to reach the minimum layer time. */
  function wallSpeed(c, p, i) {
    const length = wallPaths(p, i).reduce((sum, path) => sum + pathLength(path), 0);
    const slowed = c.min_layer_time > 0 ? Math.max(MIN_SPEED, length / c.min_layer_time) : Infinity;
    return Math.min(c.speed_perimeter, slowed);
  }

  // ---- g-code ----------------------------------------------------------------

  function setTemperature(c, temp) {
    if (c.firmware === 'klipper') {
      return c.extruder_name ? `SET_HEATER_TEMPERATURE HEATER=${c.extruder_name} TARGET=${temp}` : `M104 S${temp}`;
    }
    return `M104 S${temp}${c.tool_index ? ` T${c.tool_index}` : ''}`;
  }

  const startConfig = (c) => gen.resolve({ ...c, hotend_temp: temperatures(c)[0] });

  /** What an unedited start g-code box holds, and what the file runs before the tower. */
  const startGCode = (c, replace) => startConfig(c).startGCode(replace);

  function header(c, p, now) {
    const commented = (text) => text.replace(/^/gm, ';     ');
    const settings = Object.keys(DEFAULTS)
      .filter((key) => !['start_gcode', 'end_gcode', 'filename'].includes(key))
      .map((key) => `;  - ${key} = ${c[key]}`);
    const cfg = startConfig(c);
    return [
      '; ### Temperature tower ###',
      ';',
      `; Generated: ${now.toISOString()}`,
      ';',
      '; Bands, bottom first:',
      ...p.bands.map((b, k) => `;  - band ${k + 1}: ${b.temp} C, Z ${+b.from.toFixed(3)} to ${+b.to.toFixed(3)} mm`),
      ';',
      '; Settings:',
      ...settings,
      ';',
      '; Start g-code:',
      commented(cfg.startGCode(true)),
      ';',
      '; End g-code:',
      commented(cfg.endGCode()),
      ';',
      '; Calculated:',
      `;  - print size = ${+p.width.toFixed(2)} x ${+p.depth.toFixed(2)} x ${+p.height.toFixed(2)} mm`,
    ];
  }

  /**
   * @param {object} c a complete settings object (see DEFAULTS)
   * @param {Date} now timestamp written to the header comment
   * @returns {string} the complete g-code file
   */
  function generate(c, now = new Date()) {
    const p = plan(c);
    const cfg = startConfig(c);
    const out = header(c, p, now);
    const h = c.height_layer;
    const r3 = (n) => +n.toFixed(3);
    const feed = (mmPerSecond) => Math.round(mmPerSecond * 60);
    const travelFeed = feed(c.speed_travel);
    const xy = ([x, y]) => `X${r3(x + p.offset[0])} Y${r3(y + p.offset[1])}`;
    const filamentArea = Math.PI * (c.filament_diameter / 2) ** 2;
    // A line's cross-section taken as a rectangle with round ends, as in the
    // pressure advance generator.
    const filamentPerMm = (height) =>
      (((p.lineWidth - height) * height + Math.PI * (height / 2) ** 2) * c.ext_mult) / filamentArea;

    let z = 0;
    let at = null;
    let retracted = false;

    function retract() {
      if (retracted) return;
      retracted = true;
      if (c.fw_retract) out.push('G10 ; Retract');
      else if (c.retract_dist > 0) out.push(`G1 E-${c.retract_dist} F${feed(c.speed_retract)} ; Retract`);
    }
    function unretract() {
      if (!retracted) return;
      retracted = false;
      if (c.fw_retract) out.push('G11 ; Unretract');
      else if (c.retract_dist > 0) out.push(`G1 E${c.retract_dist} F${feed(c.speed_unretract)} ; Unretract`);
    }
    function travel(to) {
      const far = Math.hypot(to[0] - at[0], to[1] - at[1]) > 2;
      if (far) {
        retract();
        if (c.zhop_enable) out.push(`G0 Z${r3(z + c.zhop_height)} F${travelFeed} ; Z hop`);
      }
      out.push(`G0 ${xy(to)} F${travelFeed} ; Travel`);
      if (far && c.zhop_enable) out.push(`G0 Z${r3(z)} F${travelFeed} ; Z hop return`);
      unretract();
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

    const base = [...p.min, ...p.max];
    const s = p.spacing;
    at = [base[0], base[1]];
    retract();
    out.push(`G0 Z5 F${travelFeed} ; Z raise`, `G0 ${xy(at)} F${travelFeed} ; Move to start position`);
    layer(c.height_firstlayer);
    unretract();

    out.push('; Base');
    draw(rect(...base), c.speed_firstlayer, c.height_firstlayer, 'Base');
    draw(fill(base[0] + s, base[1] + s, base[2] - s, base[3] - s, true, s), c.speed_firstlayer, c.height_firstlayer, 'Base');
    for (let i = 1; i < BASE_LAYERS; i++) {
      layer(h);
      if (i === 1) out.push(fan(c.fan_speed));
      draw(fill(...base, i % 2 === 0, s), c.speed_perimeter, h, 'Base');
    }

    const floor = [-p.maxReach, 0, 2 * COLUMN + GAP, COLUMN];
    p.bands.forEach((band, k) => {
      out.push(`; Band ${k + 1}: ${band.temp} C`);
      for (let i = 0; i < p.wallLayers; i++) {
        layer(h);
        const speed = wallSpeed(c, p, i);
        for (const path of wallPaths(p, i)) draw(path, speed, h, 'Wall');
      }
      for (let i = 0; i < FLOOR_LAYERS; i++) {
        layer(h);
        draw(fill(...floor, i % 2 === 0, s), i ? c.speed_perimeter : c.speed_bridge, h, i ? 'Floor' : 'Bridge');
        // Changed after the bridge, so every feature of a band prints at its
        // own temperature and the hotend has the rest of the floor to settle.
        if (i === 0 && k + 1 < p.bands.length) {
          out.push(`${setTemperature(c, p.bands[k + 1].temp)} ; Temperature for band ${k + 2}`);
        }
      }
    });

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

  // ---- schema ----------------------------------------------------------------

  const MATERIALS = Object.fromEntries(
    Object.entries(PS.MATERIALS).map(([name, m]) => {
      const { hotend_temp, ...rest } = m.set;
      return [name, {
        ...m,
        set: { temp_start: hotend_temp + SPREAD, temp_end: hotend_temp - SPREAD, temp_step: DEFAULTS.temp_step, ...rest },
        note:
          `The range is ${SPREAD} °C either side of the ${hotend_temp} °C Prusa lists; the spread is this tool's choice. ` +
          (m.about || m.note || ''),
      }];
    })
  );

  const GROUPS = [
    {
      id: 'range',
      title: 'Temperatures to test',
      open: true,
      fields: ['temp_start', 'temp_end', 'temp_step', 'band_height'],
      summary: (c) => `${c.temp_start} to ${c.temp_end} °C, step ${c.temp_step}, ${temperatures(c).length} bands`,
    },
    {
      id: 'towerprofile',
      title: 'Match your slicer profile',
      intro:
        'The best temperature depends on how fast plastic goes through the nozzle and how hard it is cooled. ' +
        'Copy these from the profile you print with.',
      open: true,
      fields: [
        'material', 'label', 'bed_temp', 'nozzle_diameter', 'speed_perimeter', 'min_layer_time', 'speed_bridge',
        'acceleration_enable', 'acceleration', 'height_layer', 'line_ratio', 'fan_speed', 'ext_mult',
      ],
      summary: (c) => `${c.material || 'No material'}, ${c.speed_perimeter} mm/s, fan ${c.fan_speed}%, ${c.height_layer} mm layers`,
    },
    {
      ...PS.GROUPS.find((g) => g.id === 'printer'),
      fields: ['firmware', ...PS.GROUPS.find((g) => g.id === 'printer').fields],
    },
    {
      id: 'towerfirstlayer',
      title: 'First layer',
      fields: ['height_firstlayer', 'speed_firstlayer', 'fan_speed_firstlayer'],
      summary: (c) => `${c.height_firstlayer} mm at ${c.speed_firstlayer} mm/s`,
    },
    {
      ...PS.GROUPS.find((g) => g.id === 'gcode'),
      intro:
        'Paste the start and end g-code from your slicer. Check the preview before printing: ' +
        'the file does exactly what it shows, then prints the tower.',
    },
  ];

  const F = PS.FIELDS;
  const FIELDS = {
    ...pick(F, SHARED.filter((key) => key !== 'filename')),

    temp_start: {
      label: 'Bottom band',
      type: 'number',
      unit: '°C',
      step: 5,
      help:
        'Printed first. With the hottest band at the bottom, a band too cold to extrude properly fails ' +
        'after the bands below it are already printed.',
    },
    temp_end: { label: 'Top band', type: 'number', unit: '°C', step: 5 },
    temp_step: {
      label: 'Step',
      type: 'number',
      unit: '°C',
      step: 1,
      help: 'Each band changes the temperature by this much. Bottom and top must be a whole number of steps apart.',
    },
    band_height: {
      label: 'Band height',
      type: 'number',
      unit: 'mm',
      step: 1,
      help:
        `Each band has two columns with a ${GAP} mm gap between them, a wing that leans out at ` +
        `${ANGLES.join('°, ')}° from vertical, and a bridge across the top. ` +
        'A taller band gives more wall to judge and a longer overhang, and takes longer to print.',
    },
    min_layer_time: {
      label: 'Minimum layer time',
      type: 'number',
      unit: 's',
      step: 1,
      help: (c) => {
        const speed = wallSpeed(c, plan(c), 0);
        return (
          'The tower is small, so a layer at full speed is finished before the one below has cooled. ' +
          'Walls are slowed until a layer takes this long, as a slicer\'s "slow down if layer time is below" setting does. ' +
          `Never below ${MIN_SPEED} mm/s. 0 turns it off.` +
          (Number.isFinite(speed) ? ` Walls now print at about ${Math.round(speed)} mm/s.` : '')
        );
      },
    },
    speed_bridge: { label: 'Bridge speed', type: 'number', unit: 'mm/s', step: 1, help: 'For the bridge that closes each band.' },

    firmware: {
      ...F.firmware,
      help:
        'Decides the acceleration command and the default start and end g-code. ' +
        'Changing firmware resets unedited start and end g-code to that firmware\'s default.',
    },
    material: { ...F.material, help: 'Fills in a temperature range and the settings below that the maker publishes a number for. Goes into the file name.' },
    nozzle_diameter: { ...F.nozzle_diameter, help: '' },
    speed_perimeter: {
      ...F.speed_perimeter,
      help: 'Your outer wall speed. Walls print slower than this when the minimum layer time requires it.',
    },
    acceleration_enable: { ...F.acceleration_enable, help: 'Turn on if your slicer controls acceleration. When off, the printer uses its maximum.' },
    height_layer: { ...F.height_layer, help: (c) => `The layer height you normally print at. ${PS.ofNozzle(c.height_layer, c)}` },
    bed_x: { ...F.bed_x, help: 'The tower is centred on the bed.' },
    extruder_name: {
      ...F.extruder_name,
      help:
        'For printers with several toolheads. The config section name, such as extruder1. Case sensitive. ' +
        'Adds ACTIVATE_EXTRUDER, and sets band temperatures with SET_HEATER_TEMPERATURE for that heater.',
    },
    speed_firstlayer: { ...F.speed_firstlayer, help: '' },
    start_gcode: {
      ...F.start_gcode,
      help:
        'Slicer temperature variables from PrusaSlicer, SuperSlicer, OrcaSlicer and Cura are replaced with the ' +
        'bottom band\'s temperature and the bed temperature, as are [HOTEND_TEMP], [BED_TEMP], [EXTRUDER_NAME] and [TOOL_INDEX]. ' +
        'Replace any other slicer variable with a real value.',
    },
  };

  const labelOf = (key, c) => PS.labelOf(key, c, FIELDS);
  const fieldVisible = (key, c) => !FIELDS[key].show || FIELDS[key].show(c);

  /** Errors block the download. Warnings do not. */
  function validate(c) {
    const errors = [];
    const warnings = [];
    const error = (keys, message) => errors.push({ keys, message });
    if (!PS.checkShared(c, FIELDS, errors, warnings)) return { errors, warnings };

    const range = ['temp_start', 'temp_end', 'temp_step'];
    const steps = Math.abs(c.temp_end - c.temp_start) / c.temp_step;
    if (c.temp_step <= 0) {
      error(['temp_step'], 'Step must be more than 0.');
    } else if (c.temp_start === c.temp_end) {
      error(['temp_start', 'temp_end'], 'Bottom and top are the same temperature. A tower needs at least two bands.');
    } else if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      const direction = Math.sign(c.temp_end - c.temp_start);
      const nearer = +(c.temp_start + direction * Math.floor(steps) * c.temp_step).toFixed(2);
      const further = +(nearer + direction * c.temp_step).toFixed(2);
      error(range, `Bottom and top are not a whole number of steps apart. Use ${nearer} or ${further} as the top.`);
    } else if (steps + 1 > MAX_BANDS) {
      error(range, `That is ${Math.round(steps) + 1} bands. Use at most ${MAX_BANDS}: a larger step or a narrower range.`);
    }

    const lineWidth = (c.nozzle_diameter * c.line_ratio) / 100;
    if (c.height_firstlayer >= lineWidth) {
      error(['height_firstlayer', 'line_ratio'], `First layer height (${c.height_firstlayer} mm) must be less than the line width (${+lineWidth.toFixed(3)} mm).`);
    }
    if (c.speed_bridge === 0) error(['speed_bridge'], 'Bridge speed must be more than 0.');
    if (c.height_layer > 0 && Math.round(c.band_height / c.height_layer) < MIN_BAND_LAYERS) {
      error(
        ['band_height', 'height_layer'],
        `A band needs at least ${MIN_BAND_LAYERS} layers, which is ${+(MIN_BAND_LAYERS * c.height_layer).toFixed(2)} mm at this layer height.`
      );
    }
    if (errors.length) return { errors, warnings };

    const p = plan(c);
    if (!PS.fitsBed(c, p.width, p.depth)) {
      error(
        ['band_height', 'bed_x', ...(c.bed_shape === 'Round' ? [] : ['bed_y'])],
        `The tower's base (${Math.round(p.width)} × ${Math.round(p.depth)} mm) does not fit ${PS.bedName(c)}. A shorter band has a shorter overhang.`
      );
    }
    const coldest = Math.min(...p.temps);
    if (coldest < COLD_EXTRUSION) {
      warnings.push({
        keys: ['temp_start', 'temp_end'],
        message: `The coldest band is ${coldest} °C. Klipper and Marlin refuse to extrude below ${COLD_EXTRUSION} °C unless configured otherwise.`,
      });
    }
    return { errors, warnings };
  }

  /** File name built from the settings that change the result. */
  function fileName(c) {
    const clean = (text) => String(text).trim().replace(/[^A-Za-z0-9.+-]+/g, '-').replace(/^-+|-+$/g, '');
    return [
      'TEMP',
      clean(c.material),
      clean(c.label),
      `${c.temp_start}-${c.temp_end}x${c.temp_step}C`,
      `${c.speed_perimeter}mms`,
      `fan${c.fan_speed}`,
      `n${c.nozzle_diameter}`,
      `lh${c.height_layer}`,
      c.band_height !== DEFAULTS.band_height ? `bh${c.band_height}` : '',
    ].filter(Boolean).join('_');
  }

  return {
    DEFAULTS, MATERIALS, GROUPS, FIELDS,
    fieldVisible, labelOf, validate, fileName, estimate: PS.estimate,
    generate, plan, temperatures, wallSpeed, startGCode, endGCodeDefault: (c) => gen.END_GCODES[c.firmware],
  };
})(
  typeof PAGenerator !== 'undefined' ? PAGenerator : require('./generator.js'),
  typeof PASettings !== 'undefined' ? PASettings : require('./settings.js')
);

if (typeof module !== 'undefined') {
  module.exports = TempTower;
}

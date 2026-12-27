/**
 * Temperature tower: its settings schema and its g-code.
 *
 * The tower is a stack of bands, one per temperature. Each band is two hollow
 * columns with a gap between them (stringing), a wing on one column that
 * leans out at increasing angles (overhangs), a spike beside the wing that can
 * be snapped off (layer bonding), and a floor across the top whose first layer
 * spans the gap unsupported (bridging). The spike stands on the part of the
 * floor that covers the wing of the band below.
 *
 * No DOM access, so it runs under Node for tests.
 */
const TempTower = (function (PS, J) {
  'use strict';

  // Millimetres.
  const COLUMN = 5;
  const DEPTH = 10;
  const GAP = 15;
  const BRIM = 3;
  const WING_START = 1.5;
  /** Overhang angles from vertical, each used for an equal share of a band's wall layers. */
  const ANGLES = [30, 45, 60];
  const SPIKE_BASE = 4;
  /** Least distance kept between the wing and the spike, at the spike's base and at its tip. */
  const SPIKE_CLEARANCE = 1;
  /** Wall layers left empty above the spike, so the wing leaning over it does not weld to its tip. */
  const SPIKE_HEADROOM = 6;
  /** The first floor layer is the bridge; the rest give the next band something solid to stand on. */
  const FLOOR_LAYERS = 3;
  const MIN_BAND_LAYERS = 15;
  const MAX_BANDS = 20;
  /** Klipper `min_extrude_temp` and Marlin `EXTRUDE_MINTEMP` both default to this. */
  const COLD_EXTRUSION = 170;
  /** Degrees either side of a band's temperature that the Klipper wait accepts. */
  const WAIT_TOLERANCE = 2;
  /** Degrees either side of a material's usual temperature that its preset tests. */
  const SPREAD = 15;

  const DEFAULTS = Object.freeze({
    ...J.pick(PS.DEFAULTS, J.SHARED),
    temp_start: 225,
    temp_end: 195,
    temp_step: 5,
    band_height: 6,
    temp_wait: true,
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

  /** Sizes and positions that follow from the settings, without generating g-code. */
  function plan(c) {
    const h = c.height_layer;
    const temps = temperatures(c);
    const bandLayers = Math.round(c.band_height / h);
    const wallLayers = bandLayers - FLOOR_LAYERS;

    const reach = [WING_START];
    for (let i = 1; i < wallLayers; i++) {
      const angle = ANGLES[Math.floor(((i - 1) * ANGLES.length) / wallLayers)];
      reach.push(reach[i - 1] + h * Math.tan((angle * Math.PI) / 180));
    }
    const maxReach = reach[reach.length - 1];
    const spacing = J.lineSpacing(c);
    // The spike's tip is one line across at the floor's edge. It stops at the
    // last layer where the wing is still `SPIKE_CLEARANCE` short of it.
    let spikeLayers = wallLayers - SPIKE_HEADROOM;
    while (spikeLayers > 1 && maxReach - reach[spikeLayers - 1] < 2 * spacing + SPIKE_CLEARANCE) spikeLayers -= 1;

    const min = [-maxReach - BRIM, -BRIM];
    const max = [2 * COLUMN + GAP + BRIM, DEPTH + BRIM];
    const baseTop = c.height_firstlayer + h;
    const bandHeight = bandLayers * h;

    return {
      spacing, spikeLayers,
      temps, bandLayers, wallLayers, reach, maxReach, min, max,
      width: max[0] - min[0],
      depth: max[1] - min[1],
      height: baseTop + temps.length * bandHeight,
      offset: J.centreOnBed(c, min, max),
      baseTop,
      bands: temps.map((temp, k) => ({ temp, from: baseTop + k * bandHeight, to: baseTop + (k + 1) * bandHeight })),
    };
  }

  /**
   * The spike's concentric squares on wall layer `i`, outermost last. It
   * tapers from `SPIKE_BASE` to two lines wide and is solid, so it breaks
   * between layers and not through a wall.
   */
  function spikePaths(p, i) {
    if (i >= p.spikeLayers) return [];
    const s = p.spacing;
    const tip = s;
    // The wing starts `WING_START` out from the column, so a short band's
    // floor has less room than `SPIKE_BASE` beside it.
    const base = Math.max(tip, Math.min(SPIKE_BASE, p.maxReach - WING_START - SPIKE_CLEARANCE) - s);
    const side = base - ((base - tip) * i) / Math.max(1, p.spikeLayers - 1);
    // Its outer face is vertical, above the wall of the wing below, so the
    // taper moves its inner face away from the wing as the wing leans out.
    const cx = -p.maxReach + side / 2;
    const cy = DEPTH / 2;
    // Evenly spaced from one line across at the centre, which leaves no hole,
    // out to `side`. Neighbours may sit up to a quarter further apart than
    // touching lines before another loop is added.
    const count = Math.max(0, Math.ceil((side - tip) / (2 * s) - 0.25)) + 1;
    return Array.from({ length: count }, (_, j) => {
      const a = count === 1 ? side : tip + ((side - tip) * j) / (count - 1);
      return J.rect(cx - a / 2, cy - a / 2, cx + a / 2, cy + a / 2);
    });
  }

  /** The paths of one wall layer, in print order. `i` counts wall layers within the band. */
  function wallPaths(p, i) {
    const s = p.spacing;
    const d = p.reach[i];
    const column = (x) => [J.rect(x + s, s, x + COLUMN - s, DEPTH - s), J.rect(x, 0, x + COLUMN, DEPTH)];
    // Open paths that start and end against the left column's wall. The inner
    // one is printed first so the overhanging outer line has a neighbour to
    // stick to. The outer one starts where the inner one ends.
    const wing = [
      [[-s / 2, s], [-d + s, s], [-d + s, DEPTH - s], [-s / 2, DEPTH - s]],
      [[-s / 2, DEPTH], [-d, DEPTH], [-d, 0], [-s / 2, 0]],
    ];
    const spike = spikePaths(p, i);
    const right = column(COLUMN + GAP);
    // Alternating the order gives one travel across the gap per layer.
    return i % 2 ? [...right, ...column(0), ...wing, ...spike] : [...spike, ...column(0), ...wing, ...right];
  }

  /** Wall speed in mm/s for wall layer `i`, after slowing to reach the minimum layer time. */
  const wallSpeed = (c, p, i) => J.slowedSpeed(c, wallPaths(p, i));

  // ---- g-code ----------------------------------------------------------------

  function setTemperature(c, temp) {
    if (c.firmware === 'klipper') {
      return c.extruder_name ? `SET_HEATER_TEMPERATURE HEATER=${c.extruder_name} TARGET=${temp}` : `M104 S${temp}`;
    }
    return `M104 S${temp}${c.tool_index ? ` T${c.tool_index}` : ''}`;
  }

  /**
   * The command that holds the print until the hotend reaches `temp`, sent
   * after `setTemperature`. Each firmware needs its own, because the towers
   * usually cool from band to band:
   *  - Marlin's `M109 S` waits only when heating; `M109 R` also waits when cooling.
   *  - Klipper's `M109` does not wait for cooling under watermark control
   *    (`ControlBangBang.check_busy` in klippy/extras/heaters.py), so the
   *    wait is on the sensor reading.
   *  - RepRapFirmware's `M116` waits until every heater is within tolerance
   *    of its target, in either direction.
   */
  function waitForTemperature(c, temp) {
    if (c.firmware === 'klipper') {
      return `TEMPERATURE_WAIT SENSOR=${c.extruder_name || 'extruder'} MINIMUM=${temp - WAIT_TOLERANCE} MAXIMUM=${temp + WAIT_TOLERANCE}`;
    }
    if (c.firmware === 'rrf3') return 'M116';
    return `M109 R${temp}${c.tool_index ? ` T${c.tool_index}` : ''}`;
  }

  /** What an unedited start g-code box holds, and what the file runs before the tower. */
  const startGCode = (c, replace) => J.startGCode(c, temperatures(c)[0], replace);

  /**
   * @param {object} c a complete settings object (see DEFAULTS)
   * @param {Date} now timestamp written to the header comment
   * @returns {string} the complete g-code file
   */
  function generate(c, now = new Date()) {
    const p = plan(c);
    const h = c.height_layer;
    const job = J.start(c, {
      hotend: p.temps[0],
      offset: p.offset,
      header: [
        '; ### Temperature tower ###',
        ';',
        `; Generated: ${now.toISOString()}`,
        ';',
        '; Bands, bottom first:',
        ...p.bands.map((b, k) => `;  - band ${k + 1}: ${b.temp} C, Z ${+b.from.toFixed(3)} to ${+b.to.toFixed(3)} mm`),
        ';',
        ...J.settingsHeader(c, DEFAULTS, p.temps[0]),
        ';',
        '; Calculated:',
        `;  - print size = ${+p.width.toFixed(2)} x ${+p.depth.toFixed(2)} x ${+p.height.toFixed(2)} mm`,
      ],
    });

    job.begin(p.min);
    job.base(p.min, p.max);

    const floor = [-p.maxReach, 0, 2 * COLUMN + GAP, DEPTH];
    p.bands.forEach((band, k) => {
      job.out.push(`; Band ${k + 1}: ${band.temp} C`);
      for (let i = 0; i < p.wallLayers; i++) {
        job.layer(h);
        const speed = wallSpeed(c, p, i);
        for (const path of wallPaths(p, i)) job.draw(path, speed, h, 'Wall');
      }
      for (let i = 0; i < FLOOR_LAYERS; i++) {
        job.layer(h);
        job.draw(J.fill(...floor, i % 2 === 0, p.spacing), i ? c.speed_perimeter : c.speed_bridge, h, i ? 'Floor' : 'Bridge');
        // Changed after the bridge, so every feature of a band prints at its
        // own temperature and the hotend has the rest of the floor to settle.
        if (i === 0 && k + 1 < p.bands.length) {
          job.out.push(`${setTemperature(c, p.bands[k + 1].temp)} ; Temperature for band ${k + 2}`);
        }
      }
      if (c.temp_wait && k + 1 < p.bands.length) {
        // Over the brim, so what oozes during the wait does not land on the tower.
        job.park([p.min[0] + BRIM / 2, p.min[1] + BRIM / 2]);
        job.out.push(`${waitForTemperature(c, p.bands[k + 1].temp)} ; Wait for band ${k + 2}'s temperature`);
      }
    });
    return job.end();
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
      fields: ['temp_start', 'temp_end', 'temp_step', 'band_height', 'temp_wait'],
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
    J.GROUPS.printer,
    J.GROUPS.firstlayer,
    J.GROUPS.gcode,
  ];

  const FIELDS = {
    ...J.FIELDS,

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
        `${ANGLES.join('°, ')}° from vertical, a spike to snap off, and a bridge across the top. ` +
        'A taller band gives more wall to judge and a longer overhang, and takes longer to print.',
    },
    temp_wait: {
      label: 'Wait for each temperature',
      type: 'checkbox',
      help: (c) =>
        'The temperature is changed while the floor of a band prints. With this on, the nozzle then retracts, moves over the ' +
        'brim and waits until the hotend has reached the next band\'s temperature, so the whole band prints at it. ' +
        `Expect a small blob on the brim. The print time shown does not include the waits. Uses ${waitForTemperature(c, 200).split(' ')[0]}.`,
    },
    min_layer_time: J.minLayerTime((c) => wallSpeed(c, plan(c), 0)),
    speed_bridge: { label: 'Bridge speed', type: 'number', unit: 'mm/s', step: 1, help: 'For the bridge that closes each band.' },

    material: { ...J.FIELDS.material, help: 'Fills in a temperature range and the settings below that the maker publishes a number for. Goes into the file name.' },
    extruder_name: {
      ...J.FIELDS.extruder_name,
      help:
        'For printers with several toolheads. The config section name, such as extruder1. Case sensitive. ' +
        'Adds ACTIVATE_EXTRUDER, and sets band temperatures with SET_HEATER_TEMPERATURE for that heater.',
    },
    start_gcode: {
      ...J.FIELDS.start_gcode,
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

    J.checkTower(c, errors, MIN_BAND_LAYERS);
    if (c.speed_bridge === 0) error(['speed_bridge'], 'Bridge speed must be more than 0.');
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
    return [
      'TEMP',
      J.cleanName(c.material),
      J.cleanName(c.label),
      `${c.temp_start}-${c.temp_end}x${c.temp_step}C`,
      `${c.speed_perimeter}mms`,
      `fan${c.fan_speed}`,
      `n${c.nozzle_diameter}`,
      `lh${c.height_layer}`,
      c.band_height !== DEFAULTS.band_height ? `bh${c.band_height}` : '',
      c.temp_wait ? '' : 'nowait',
    ].filter(Boolean).join('_');
  }

  return {
    DEFAULTS, MATERIALS, GROUPS, FIELDS,
    fieldVisible, labelOf, validate, fileName, estimate: PS.estimate,
    generate, plan, temperatures, wallSpeed, spikePaths, startGCode, endGCodeDefault: J.endGCodeDefault,
  };
})(
  typeof PASettings !== 'undefined' ? PASettings : require('./settings.js'),
  typeof PrintJob !== 'undefined' ? PrintJob : require('./printjob.js')
);

if (typeof module !== 'undefined') {
  module.exports = TempTower;
}

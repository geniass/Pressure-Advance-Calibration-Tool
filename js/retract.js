/**
 * Retraction tower: its settings schema and its g-code.
 *
 * Two hollow posts with a wide gap between them. The nozzle crosses the gap
 * twice per layer, retracting each time, so stringing shows in the gap. The
 * tower is a stack of bands, each printed with a different value of one
 * retraction setting. A rib around both posts marks where each band starts.
 *
 * No DOM access, so it runs under Node for tests.
 */
const RetractTower = (function (PS, J) {
  'use strict';

  // Millimetres.
  const POST = 10;
  const MIN_GAP = 10;
  const BRIM = 3;
  /** Layers at the start of a band that carry the marker rib. */
  const RIB_LAYERS = 2;
  const MIN_BAND_LAYERS = 10;
  const MAX_BANDS = 20;

  /**
   * The settings that can be swept. `replaces` is the shared setting a band's
   * value stands in for; `sweep` is the start, end and step offered when the
   * setting is chosen.
   */
  const PARAMS = {
    distance: { label: 'Retraction distance', unit: 'mm', short: 'dist', replaces: 'retract_dist', sweep: [0.2, 1.2, 0.2], step: 0.1 },
    retract_speed: { label: 'Retract speed', unit: 'mm/s', short: 'rs', replaces: 'speed_retract', sweep: [20, 60, 10], step: 5 },
    unretract_speed: { label: 'Unretract speed', unit: 'mm/s', short: 'us', replaces: 'speed_unretract', sweep: [20, 60, 10], step: 5 },
    zhop: { label: 'Z hop height', unit: 'mm', short: 'hop', replaces: 'zhop_height', sweep: [0, 0.6, 0.2], step: 0.1 },
  };
  const param = (c) => PARAMS[c.ret_param] || PARAMS.distance;

  const DEFAULTS = Object.freeze({
    ...J.pick(PS.DEFAULTS, [...J.SHARED, 'hotend_temp']),
    ret_param: 'distance',
    ret_start: PARAMS.distance.sweep[0],
    ret_end: PARAMS.distance.sweep[1],
    ret_step: PARAMS.distance.sweep[2],
    band_height: 5,
    ret_gap: 30,
    // Off, so walls print at the profile's speed and the nozzle arrives at
    // each travel with the melt pressure of a normal print.
    min_layer_time: 0,
  });

  // ---- geometry --------------------------------------------------------------

  /** The swept value of each band, bottom first. */
  function bandValues(c) {
    const span = c.ret_end - c.ret_start;
    if (!(c.ret_step > 0) || !Number.isFinite(span)) return [c.ret_start];
    const count = Math.min(Math.round(Math.abs(span) / c.ret_step), 100) + 1;
    return Array.from({ length: count }, (_, i) => +(c.ret_start + Math.sign(span) * i * c.ret_step).toFixed(4));
  }

  /** Sizes and positions that follow from the settings, without generating g-code. */
  function plan(c) {
    const h = c.height_layer;
    const values = bandValues(c);
    const bandLayers = Math.round(c.band_height / h);
    const min = [-BRIM, -BRIM];
    const max = [2 * POST + c.ret_gap + BRIM, POST + BRIM];
    const baseTop = c.height_firstlayer + h;
    const bandHeight = bandLayers * h;
    return {
      spacing: J.lineSpacing(c),
      gap: c.ret_gap,
      values, bandLayers, min, max,
      width: max[0] - min[0],
      depth: max[1] - min[1],
      height: baseTop + values.length * bandHeight,
      offset: J.centreOnBed(c, min, max),
      baseTop,
      bands: values.map((value, k) => ({ value, from: baseTop + k * bandHeight, to: baseTop + (k + 1) * bandHeight })),
    };
  }

  /**
   * The paths of one layer, in print order: each post's inner wall, then its
   * outer wall, split so that the nozzle crosses the gap twice.
   * @param {boolean} rib add the marker rib around both posts
   */
  function layerPaths(p, rib) {
    const s = p.spacing;
    const right = POST + p.gap;
    const inner = (x) => J.rect(x + s, s, x + POST - s, POST - s);
    const outer = (x) => J.rect(x, 0, x + POST, POST);
    const ribOf = (x) => (rib ? [J.rect(x - s, -s, x + POST + s, POST + s)] : []);
    return [inner(0), inner(right), outer(right), ...ribOf(right), outer(0), ...ribOf(0)];
  }

  /** Wall speed in mm/s, after slowing to reach the minimum layer time. */
  const wallSpeed = (c, p) => J.slowedSpeed(c, layerPaths(p, false));

  // ---- g-code ----------------------------------------------------------------

  /**
   * The command that gives the firmware a band's value when it does the
   * retracting, or null when this firmware has no command for the setting.
   */
  function firmwareCommand(c, value) {
    const perMinute = Math.round(value * 60);
    const klipper = { distance: `RETRACT_LENGTH=${value}`, retract_speed: `RETRACT_SPEED=${value}`, unretract_speed: `UNRETRACT_SPEED=${value}` };
    // RepRapFirmware's F sets both speeds unless T follows it.
    const rrf = {
      distance: `S${value}`,
      retract_speed: `F${perMinute} T${Math.round(c.speed_unretract * 60)}`,
      unretract_speed: `T${perMinute}`,
    };
    const marlin = { distance: `S${value}`, retract_speed: `F${perMinute}` };
    if (c.firmware === 'klipper') return klipper[c.ret_param] ? `SET_RETRACTION ${klipper[c.ret_param]}` : null;
    const words = (c.firmware === 'rrf3' ? rrf : marlin)[c.ret_param];
    return words ? `M207 ${words}` : null;
  }

  /** Z hop is a move this file writes itself, so it needs no firmware command. */
  const sentToFirmware = (c) => c.fw_retract && c.ret_param !== 'zhop';

  const startGCode = (c, replace) => J.startGCode(c, c.hotend_temp, replace);

  /**
   * @param {object} c a complete settings object (see DEFAULTS)
   * @param {Date} now timestamp written to the header comment
   * @returns {string} the complete g-code file
   */
  function generate(c, now = new Date()) {
    const p = plan(c);
    const h = c.height_layer;
    const { label, unit } = param(c);
    const job = J.start(c, {
      hotend: c.hotend_temp,
      offset: p.offset,
      header: [
        '; ### Retraction tower ###',
        ';',
        `; Generated: ${now.toISOString()}`,
        ';',
        `; ${label} of each band, bottom first:`,
        ...p.bands.map((b, k) => `;  - band ${k + 1}: ${b.value} ${unit}, Z ${+b.from.toFixed(3)} to ${+b.to.toFixed(3)} mm`),
        ';',
        ...J.settingsHeader(c, DEFAULTS, c.hotend_temp),
        ';',
        '; Calculated:',
        `;  - print size = ${+p.width.toFixed(2)} x ${+p.depth.toFixed(2)} x ${+p.height.toFixed(2)} mm`,
      ],
    });
    const apply = {
      distance: (v) => (job.retraction.distance = v),
      retract_speed: (v) => (job.retraction.retractSpeed = v),
      unretract_speed: (v) => (job.retraction.unretractSpeed = v),
      zhop: (v) => (job.retraction.hop = v),
    }[c.ret_param];

    job.begin(p.min);
    job.base(p.min, p.max);

    const speed = wallSpeed(c, p);
    p.bands.forEach((band, k) => {
      job.out.push(`; Band ${k + 1}: ${label} ${band.value} ${unit}`);
      if (sentToFirmware(c)) job.out.push(`${firmwareCommand(c, band.value)} ; ${label} for band ${k + 1}`);
      else apply(band.value);
      for (let i = 0; i < p.bandLayers; i++) {
        job.layer(h);
        for (const path of layerPaths(p, k > 0 && i < RIB_LAYERS)) job.draw(path, speed, h, 'Wall');
      }
    });
    return job.end();
  }

  // ---- schema ----------------------------------------------------------------

  const MATERIALS = Object.fromEntries(
    Object.entries(PS.MATERIALS).map(([name, m]) => [name, { ...m, note: m.about || m.note }])
  );

  const GROUPS = [
    {
      id: 'retsweep',
      title: 'Values to test',
      open: true,
      fields: ['ret_param', 'ret_start', 'ret_end', 'ret_step', 'band_height', 'ret_gap'],
      summary: (c) => `${param(c).label} ${c.ret_start} to ${c.ret_end} ${param(c).unit}, step ${c.ret_step}, ${bandValues(c).length} bands`,
    },
    {
      id: 'retprofile',
      title: 'Match your slicer profile',
      intro:
        'How much a nozzle oozes depends on temperature and on how long a travel takes. ' +
        'Copy these from the profile you print with. The retraction settings that are not being tested are under Printer.',
      open: true,
      fields: [
        'material', 'label', 'hotend_temp', 'bed_temp', 'nozzle_diameter', 'speed_perimeter', 'min_layer_time',
        'acceleration_enable', 'acceleration', 'height_layer', 'line_ratio', 'fan_speed', 'ext_mult',
      ],
      summary: (c) => `${c.material || 'No material'}, ${c.hotend_temp} °C, travel ${c.speed_travel} mm/s, ${c.height_layer} mm layers`,
    },
    J.GROUPS.printer,
    J.GROUPS.firstlayer,
    J.GROUPS.gcode,
  ];

  const sweepField = (text, help) => ({
    label: (c) => `${text} (${param(c).unit})`,
    type: 'number',
    step: 0.1,
    help,
  });
  const notSwept = (key, also = () => true) => (c) => param(c).replaces !== key && also(c);

  const FIELDS = {
    ...J.FIELDS,

    ret_param: {
      label: 'Setting to test',
      type: 'select',
      options: Object.entries(PARAMS).map(([value, p]) => ({ value, label: p.label })),
      help:
        'One setting changes from band to band; the others stay at the values under Printer. ' +
        'Start with distance, which matters most. Choosing a setting fills in a starting range.',
    },
    ret_start: sweepField('Bottom band', 'Printed first.'),
    ret_end: sweepField('Top band'),
    ret_step: sweepField('Step', 'Each band changes the value by this much. Bottom and top must be a whole number of steps apart.'),
    band_height: {
      label: 'Band height',
      type: 'number',
      unit: 'mm',
      step: 1,
      help:
        `The tower is two ${POST} mm posts. The nozzle crosses the gap between them twice per layer. ` +
        'A rib around both posts marks the start of each band. A taller band shows more crossings and takes longer.',
    },
    ret_gap: {
      label: 'Gap between posts',
      type: 'number',
      unit: 'mm',
      step: 5,
      help: (c) =>
        'A longer travel gives the nozzle longer to ooze. Use a gap like the longest travels in the prints that string. ' +
        (c.ret_gap > 0 && c.speed_travel > 0 ? `This gap takes about ${+(c.ret_gap / c.speed_travel).toFixed(2)} s at your travel speed, before acceleration.` : ''),
    },
    min_layer_time: {
      ...J.minLayerTime((c) => wallSpeed(c, plan(c))),
      help: (c) => {
        const speed = wallSpeed(c, plan(c));
        return (
          'Off at 0, so walls print at your wall speed and the nozzle oozes as it does in a normal print. ' +
          'The posts are small and get little time to cool, so their walls may look rough; judge the strings. ' +
          `A value above 0 slows walls until a layer takes that long, never below ${J.MIN_SPEED} mm/s, which hides stringing.` +
          (Number.isFinite(speed) ? ` Walls now print at about ${Math.round(speed)} mm/s.` : '')
        );
      },
    },

    material: { ...PS.FIELDS.material, help: 'Fills in the settings below that the maker publishes a number for. Goes into the file name.' },
    hotend_temp: {
      ...PS.FIELDS.hotend_temp,
      help: 'The temperature you print this filament at. A hotter nozzle oozes more, so tune temperature first.',
    },
    speed_travel: { ...J.FIELDS.speed_travel, help: 'A slower travel gives the nozzle longer to ooze. Use your slicer\'s travel speed.' },
    fw_retract: {
      ...J.FIELDS.fw_retract,
      help:
        'Retracts with G10 and G11. Must be set up in your firmware. Each band\'s value is then sent to the firmware, ' +
        'which keeps the top band\'s value after the print.',
    },
    retract_dist: { ...J.FIELDS.retract_dist, show: notSwept('retract_dist', (c) => !c.fw_retract) },
    speed_retract: { ...J.FIELDS.speed_retract, show: notSwept('speed_retract', (c) => !c.fw_retract) },
    speed_unretract: {
      ...J.FIELDS.speed_unretract,
      show: notSwept('speed_unretract', (c) => !c.fw_retract || (c.firmware === 'rrf3' && c.ret_param === 'retract_speed')),
      help: (c) => (c.fw_retract ? 'Sent with each band\'s retract speed, because RepRapFirmware otherwise uses one speed for both.' : ''),
    },
    zhop_enable: { ...J.FIELDS.zhop_enable, show: notSwept('zhop_height') },
    zhop_height: { ...J.FIELDS.zhop_height, show: notSwept('zhop_height', (c) => c.zhop_enable) },
    extruder_name: {
      ...J.FIELDS.extruder_name,
      help: 'For printers with several toolheads. The config section name, such as extruder1. Case sensitive. Adds ACTIVATE_EXTRUDER.',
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

    const range = ['ret_start', 'ret_end', 'ret_step'];
    const { label } = param(c);
    const steps = Math.abs(c.ret_end - c.ret_start) / c.ret_step;
    if (c.ret_step <= 0) {
      error(['ret_step'], 'Step must be more than 0.');
    } else if (c.ret_start === c.ret_end) {
      error(['ret_start', 'ret_end'], 'Bottom and top are the same value. A tower needs at least two bands.');
    } else if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      const direction = Math.sign(c.ret_end - c.ret_start);
      const nearer = +(c.ret_start + direction * Math.floor(steps + 1e-6) * c.ret_step).toFixed(4);
      const further = +(nearer + direction * c.ret_step).toFixed(4);
      error(range, `Bottom and top are not a whole number of steps apart. Use ${nearer} or ${further} as the top.`);
    } else if (steps + 1 > MAX_BANDS) {
      error(range, `That is ${Math.round(steps) + 1} bands. Use at most ${MAX_BANDS}: a larger step or a narrower range.`);
    } else if (c.ret_param.endsWith('speed') && Math.min(c.ret_start, c.ret_end) === 0) {
      error(['ret_start', 'ret_end'], `${label} must be more than 0 in every band.`);
    }
    if (sentToFirmware(c) && !firmwareCommand(c, 1)) {
      error(['ret_param', 'fw_retract'], `${PS.FIRMWARES[c.firmware].label} has no command this tool knows for ${label.toLowerCase()} with firmware retraction. Turn firmware retraction off for this test.`);
    }

    J.checkTower(c, errors, MIN_BAND_LAYERS);
    if (c.ret_gap < MIN_GAP) error(['ret_gap'], `The gap must be at least ${MIN_GAP} mm for strings to show.`);
    if (errors.length) return { errors, warnings };

    const p = plan(c);
    if (!PS.fitsBed(c, p.width, p.depth)) {
      error(
        ['ret_gap', 'bed_x', ...(c.bed_shape === 'Round' ? [] : ['bed_y'])],
        `The tower's base (${Math.round(p.width)} × ${Math.round(p.depth)} mm) does not fit ${PS.bedName(c)}.`
      );
    }
    if (!c.fw_retract && c.ret_param !== 'distance' && c.retract_dist === 0) {
      warnings.push({ keys: ['retract_dist'], message: 'Retraction distance is 0, so no band retracts at all.' });
    }
    if (sentToFirmware(c)) {
      warnings.push({
        keys: ['fw_retract'],
        message: `The file changes the firmware's ${label.toLowerCase()} for each band and leaves the top band's value set. Restore yours after the print.`,
      });
    }
    return { errors, warnings };
  }

  /** File name built from the settings that change the result. */
  function fileName(c) {
    return [
      'RET',
      J.cleanName(c.material),
      J.cleanName(c.label),
      `${param(c).short}${c.ret_start}-${c.ret_end}x${c.ret_step}`,
      `${c.hotend_temp}C`,
      `w${c.speed_perimeter}mms`,
      `t${c.speed_travel}mms`,
      `n${c.nozzle_diameter}`,
      `lh${c.height_layer}`,
      c.fw_retract ? 'fw' : '',
      c.ret_gap !== DEFAULTS.ret_gap ? `gap${c.ret_gap}` : '',
      c.min_layer_time > 0 ? `mlt${c.min_layer_time}` : '',
    ].filter(Boolean).join('_');
  }

  return {
    DEFAULTS, MATERIALS, GROUPS, FIELDS, PARAMS,
    fieldVisible, labelOf, validate, fileName, estimate: PS.estimate,
    generate, plan, bandValues, wallSpeed, startGCode, endGCodeDefault: J.endGCodeDefault,
  };
})(
  typeof PASettings !== 'undefined' ? PASettings : require('./settings.js'),
  typeof PrintJob !== 'undefined' ? PrintJob : require('./printjob.js')
);

if (typeof module !== 'undefined') {
  module.exports = RetractTower;
}

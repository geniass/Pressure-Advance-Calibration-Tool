/**
 * What the form shows and checks: the setting groups, their help text,
 * material presets, validation, the derived file name and print estimates.
 * No DOM access, so it runs under Node for tests.
 */
const PASettings = (function (gen) {
  'use strict';

  const D = gen.DEFAULTS;
  const isMarlin = (c) => c.firmware.startsWith('marlin');
  const valueName = (c) => (isMarlin(c) ? 'K' : 'PA');

  const FIRMWARES = {
    klipper: { label: 'Klipper', command: 'SET_PRESSURE_ADVANCE ADVANCE=' },
    marlin1_1_9: { label: 'Marlin 1.1.9 or newer', command: 'M900 K' },
    marlin1_1_8: { label: 'Marlin 1.1.8 or older', command: 'M900 K' },
    rrf3: { label: 'RepRapFirmware 3 or newer', command: 'M572 S' },
  };

  /**
   * Starting sweeps. The direct drive and bowden numbers are the ones the
   * upstream tool prints above its stepping fields; the Marlin 1.1.8 sweep is
   * the range upstream switches to for that firmware.
   */
  function sweepPresets(firmware) {
    if (firmware === 'marlin1_1_8') {
      return [{ label: 'Marlin 1.1.8 scale', pa_start: 0, pa_end: 4, pa_step: 0.2 }];
    }
    return [
      { label: 'Direct drive', pa_start: 0, pa_end: 0.08, pa_step: 0.005 },
      { label: 'Bowden', pa_start: 0, pa_end: 1, pa_step: 0.05 },
    ];
  }

  const PRUSA = 'https://help.prusa3d.com/article/';
  const TPU_ABOUT =
    'Prusa gives 230 to 245 °C, cooling off and a typical speed of 20 mm/s. ' +
    'Other makers differ: Bambu lists 100% fan and a 30 to 35 °C bed for its TPU 95A. ' +
    'Check your spool.';
  /**
   * Each preset changes only the settings its source gives a number for.
   * Bed temperatures are the first-layer figure, because the file sets one
   * bed temperature for the whole print.
   */
  const MATERIALS = {
    PLA: {
      set: { hotend_temp: 210, bed_temp: 60 },
      source: PRUSA + 'pla_2062',
    },
    PETG: {
      set: { hotend_temp: 240, bed_temp: 85, fan_speed: 50 },
      note: 'Prusa runs the fan at half power after the first layers.',
      source: PRUSA + 'petg_2059',
    },
    ABS: {
      set: { hotend_temp: 255, bed_temp: 100 },
      source: PRUSA + 'abs_2058',
    },
    ASA: {
      set: { hotend_temp: 260, bed_temp: 105 },
      source: PRUSA + 'asa_1809',
    },
    TPU: {
      set: { hotend_temp: 235, bed_temp: 60, fan_speed: 0, speed_perimeter: 20 },
      note: TPU_ABOUT + ' At this speed corners differ less between patterns.',
      // The part of the note that is not about pressure advance, for other tools.
      about: TPU_ABOUT,
      source: PRUSA + 'flexible-materials_2057',
    },
    PC: {
      set: { hotend_temp: 275, bed_temp: 110 },
      source: PRUSA + 'polycarbonate-pc_165812',
    },
    PA: {
      label: 'PA (nylon)',
      set: { hotend_temp: 285, bed_temp: 110 },
      source: PRUSA + 'polyamide-nylon_167188',
    },
  };

  const GROUPS = [
    {
      id: 'sweep',
      title: 'Values to test',
      open: true,
      fields: ['firmware', 'pa_start', 'pa_end', 'pa_step', 'pa_smooth'],
      summary: (c) => `${valueName(c)} ${c.pa_start} to ${c.pa_end}, step ${c.pa_step}`,
    },
    {
      id: 'profile',
      title: 'Match your slicer profile',
      intro:
        'The pattern predicts your prints only if it is printed the way they are. ' +
        'Copy these from the profile you print with.',
      open: true,
      fields: [
        'material', 'label', 'hotend_temp', 'bed_temp', 'nozzle_diameter',
        'speed_perimeter', 'acceleration_enable', 'acceleration',
        'height_layer', 'num_layers', 'line_ratio', 'fan_speed', 'ext_mult',
      ],
      summary: (c) =>
        `${c.material || 'No material'}, ${c.hotend_temp} °C, ${c.speed_perimeter} mm/s, ` +
        `${c.height_layer} mm layers`,
    },
    {
      id: 'printer',
      title: 'Printer',
      fields: [
        'bed_shape', 'bed_x', 'bed_y', 'origin_center', 'speed_travel',
        'filament_diameter', 'fw_retract', 'retract_dist', 'speed_retract',
        'speed_unretract', 'zhop_enable', 'zhop_height', 'extruder_name', 'tool_index',
      ],
      summary: (c) =>
        (c.bed_shape === 'Round' ? `Round bed ${c.bed_x} mm` : `Bed ${c.bed_x} × ${c.bed_y} mm`) +
        `, ${c.fw_retract ? 'firmware retraction' : `${c.retract_dist} mm retraction`}` +
        `, travel ${c.speed_travel} mm/s`,
    },
    {
      id: 'firstlayer',
      title: 'First layer and anchor',
      fields: [
        'height_firstlayer', 'speed_firstlayer', 'fan_speed_firstlayer',
        'anchor_option', 'anchor_perimeters', 'anchor_layer_line_ratio',
      ],
      summary: (c) =>
        `${c.height_firstlayer} mm at ${c.speed_firstlayer} mm/s, ` +
        ANCHORS[c.anchor_option].label.toLowerCase(),
    },
    {
      id: 'pattern',
      title: 'Pattern geometry',
      fields: [
        'wall_count', 'wall_side_length', 'pattern_spacing', 'corner_angle',
        'print_dir', 'use_lineno', 'lineno_no_leading_zero', 'echo',
      ],
      summary: (c) =>
        `${c.wall_count} walls, ${c.wall_side_length} mm sides, ${c.corner_angle}° corner` +
        (Number(c.print_dir) ? `, rotated ${c.print_dir}°` : ''),
    },
    {
      id: 'gcode',
      title: 'Start and end g-code',
      intro:
        'Paste the start and end g-code from your slicer. Check the preview before printing: ' +
        'the file does exactly what it shows, then prints the pattern.',
      fields: ['start_gcode', 'start_gcode_no_homing', 'start_gcode_no_heating', 'end_gcode'],
      summary: (c) => (c.start_gcode || c.end_gcode ? 'Custom' : `${FIRMWARES[c.firmware].label} defaults`),
    },
  ];

  const ANCHORS = {
    anchor_frame: {
      label: 'Anchor frame',
      image: 'images/anchor_frame.png',
      help: 'Layer 1 is a frame of perimeters with the pattern printed inside it.',
    },
    anchor_layer: {
      label: 'Anchor layer',
      image: 'images/anchor_layer.png',
      help: 'Layer 1 is a solid sheet. The pattern starts on layer 2. Best hold on a difficult bed.',
    },
    no_anchor: {
      label: 'No anchor',
      image: 'images/no_anchor.png',
      help: 'The pattern prints straight onto the bed.',
    },
  };

  /** A height as a share of the nozzle diameter, for the help under a field. */
  const ofNozzle = (height, c) => {
    const share = (height / c.nozzle_diameter) * 100;
    return Number.isFinite(share) ? `Now ${Math.round(share)}% of the ${c.nozzle_diameter} mm nozzle diameter.` : '';
  };

  const options = (map) =>
    Object.entries(map).map(([value, o]) => ({ value, label: o.label || value }));

  /**
   * `show` hides a field that has no effect with the current settings.
   * `label` and `help` may be functions of the settings.
   */
  const FIELDS = {
    firmware: {
      label: 'Firmware',
      type: 'select',
      options: options(FIRMWARES),
      help: (c) =>
        `Each pattern is preceded by ${FIRMWARES[c.firmware].command}<value>. ` +
        (isMarlin(c) ? 'Linear advance must be enabled in your Marlin build. ' : '') +
        'Changing firmware resets unedited start and end g-code to that firmware\'s default.',
    },
    pa_start: { label: (c) => `Start ${valueName(c)}`, type: 'number', step: 0.005 },
    pa_end: { label: (c) => `End ${valueName(c)}`, type: 'number', step: 0.005 },
    pa_step: {
      label: 'Step',
      type: 'number',
      step: 0.001,
      help:
        'Each pattern raises the value by this much. Start and end must be a whole number of steps apart. ' +
        'After a first print, sweep a narrow range around the best pattern with a finer step.',
    },
    pa_smooth: {
      label: 'Sweep smooth time instead',
      type: 'checkbox',
      show: (c) => c.firmware === 'klipper',
      help:
        'Experimental. Steps Klipper\'s pressure advance smooth time (at most 0.2) and leaves the PA value alone. ' +
        'Run only after tuning PA, with your new PA value already active.',
    },

    material: {
      label: 'Material',
      type: 'select',
      options: [{ value: '', label: 'Other' }, ...options(MATERIALS)],
      help: 'Fills in the settings below that the maker publishes a number for. Goes into the file name.',
    },
    label: {
      label: 'Label',
      type: 'text',
      placeholder: 'brand, colour, printer',
      help: 'Optional. Added to the file name.',
    },
    hotend_temp: {
      label: 'Hotend temperature',
      type: 'number',
      unit: '°C',
      step: 1,
      help: 'The temperature you print this filament at. A large temperature change shifts the best value.',
    },
    bed_temp: { label: 'Bed temperature', type: 'number', unit: '°C', step: 1 },
    nozzle_diameter: {
      label: 'Nozzle diameter',
      type: 'number',
      unit: 'mm',
      step: 0.05,
      help: 'The best value differs between nozzle sizes, so tune each one.',
    },
    speed_perimeter: {
      label: 'Print speed',
      type: 'number',
      unit: 'mm/s',
      step: 1,
      help:
        'Your external perimeter speed, if that is reasonably fast (over 60 mm/s). ' +
        'If the patterns all look alike, try faster.',
    },
    acceleration_enable: {
      label: 'Set acceleration',
      type: 'checkbox',
      help:
        'Turn on if your slicer controls acceleration. When off, the printer uses its maximum, ' +
        'and a high maximum causes ringing that makes the corners hard to judge.',
    },
    acceleration: {
      label: 'Acceleration',
      type: 'number',
      unit: 'mm/s²',
      step: 100,
      show: (c) => c.acceleration_enable,
      help: 'Your external perimeter acceleration.',
    },
    height_layer: {
      label: 'Layer height',
      type: 'number',
      unit: 'mm',
      step: 0.01,
      help: (c) =>
        'The layer height you normally print at. Ellis\' guide does not recommend a value; ' +
        'this tool defaults to 0.2 mm. Klipper\'s own PA test suggests about 75% of the nozzle diameter. ' +
        ofNozzle(c.height_layer, c),
    },
    num_layers: {
      label: 'Layers',
      type: 'number',
      step: 1,
      min: 1,
      help:
        'Layer 1 prints at first-layer speed to stick the pattern down. Every later layer repeats the ' +
        'pattern at print speed, and those are the walls you judge. 2 is the fewest that tests anything. ' +
        'More layers give taller walls and a longer print; the estimate beside the preview shows the cost. ' +
        'The guide does not explain the default of 4.',
    },
    line_ratio: {
      label: 'Line width',
      type: 'number',
      unit: '% of nozzle',
      step: 0.5,
      help: 'Match the widest perimeter in your slicer profile.',
    },
    fan_speed: { label: 'Fan', type: 'number', unit: '%', step: 1, help: 'From layer 2 on.' },
    ext_mult: {
      label: 'Extrusion multiplier',
      type: 'number',
      step: 0.005,
      help:
        'A rough guess is fine if you have not tuned it. Slightly too much is better than too little. ' +
        'Flow is calculated as in PrusaSlicer, SuperSlicer and OrcaSlicer; Cura values may differ slightly.',
    },

    bed_shape: {
      label: 'Bed shape',
      type: 'select',
      options: [{ value: 'Rect', label: 'Rectangular' }, { value: 'Round', label: 'Round' }],
    },
    bed_x: {
      label: (c) => (c.bed_shape === 'Round' ? 'Bed diameter' : 'Bed size X'),
      type: 'number',
      unit: 'mm',
      step: 1,
      help: 'The pattern is centred on the bed.',
    },
    bed_y: { label: 'Bed size Y', type: 'number', unit: 'mm', step: 1, show: (c) => c.bed_shape !== 'Round' },
    origin_center: {
      label: 'Origin at bed centre',
      type: 'checkbox',
      show: (c) => c.bed_shape !== 'Round',
      help: 'X0 Y0 is the middle of the bed instead of a corner. Uncommon on rectangular beds; always the case on round ones.',
    },
    speed_travel: { label: 'Travel speed', type: 'number', unit: 'mm/s', step: 1 },
    filament_diameter: { label: 'Filament diameter', type: 'number', unit: 'mm', step: 0.005 },
    fw_retract: {
      label: 'Firmware retraction',
      type: 'checkbox',
      help: 'Retracts with G10 and G11. Must be set up in your firmware; the three retraction settings below are then unused.',
    },
    retract_dist: { label: 'Retraction distance', type: 'number', unit: 'mm', step: 0.05, show: (c) => !c.fw_retract },
    speed_retract: { label: 'Retract speed', type: 'number', unit: 'mm/s', step: 1, show: (c) => !c.fw_retract },
    speed_unretract: { label: 'Unretract speed', type: 'number', unit: 'mm/s', step: 1, show: (c) => !c.fw_retract },
    zhop_enable: { label: 'Z hop', type: 'checkbox', help: 'Lifts the nozzle on travel moves longer than 2 mm.' },
    zhop_height: { label: 'Z hop height', type: 'number', unit: 'mm', step: 0.05, show: (c) => c.zhop_enable },
    extruder_name: {
      label: 'Extruder name',
      type: 'text',
      placeholder: 'leave empty for one extruder',
      show: (c) => c.firmware === 'klipper',
      help:
        'For printers with several toolheads. The config section name, such as extruder1. Case sensitive. ' +
        'Adds ACTIVATE_EXTRUDER and EXTRUDER= to the pressure advance commands.',
    },
    tool_index: {
      label: 'Tool index',
      type: 'number',
      step: 1,
      show: (c) => c.firmware !== 'klipper',
      help: '0 for a single extruder. Any other number selects that tool with T<index>.',
    },

    height_firstlayer: {
      label: 'First layer height',
      type: 'number',
      unit: 'mm',
      step: 0.01,
      help: (c) => ofNozzle(c.height_firstlayer, c),
    },
    speed_firstlayer: {
      label: 'First layer speed',
      type: 'number',
      unit: 'mm/s',
      step: 1,
      help: 'Also used for the printed numbers.',
    },
    fan_speed_firstlayer: { label: 'First layer fan', type: 'number', unit: '%', step: 1 },
    anchor_option: {
      label: 'Anchor',
      type: 'choice',
      options: Object.entries(ANCHORS).map(([value, a]) => ({ value, ...a })),
    },
    anchor_perimeters: {
      label: 'Anchor frame perimeters',
      type: 'number',
      step: 1,
      show: (c) => c.anchor_option === 'anchor_frame',
    },
    anchor_layer_line_ratio: {
      label: 'Anchor line width',
      type: 'number',
      unit: '% of nozzle',
      step: 0.5,
      show: (c) => c.anchor_option !== 'no_anchor',
    },

    wall_count: {
      label: 'Walls per pattern',
      type: 'number',
      step: 1,
      min: 1,
      help: 'Perimeters in each chevron. More walls make the print wider.',
    },
    wall_side_length: { label: 'Side length', type: 'number', unit: 'mm', step: 1, help: 'Length of each arm of the chevron.' },
    pattern_spacing: { label: 'Spacing', type: 'number', unit: 'mm', step: 0.1, help: 'Gap between neighbouring patterns. At least 1 mm.' },
    corner_angle: { label: 'Corner angle', type: 'number', unit: '°', step: 1, help: 'The angle of the corner you judge. 90° matches most printed corners.' },
    print_dir: {
      label: 'Rotation',
      type: 'select',
      options: [0, 45, 90, 135, 180, 225, 270, 315].map((a) => ({ value: String(a), label: `${a}°` })),
      help: 'Rotates the whole print on the bed.',
    },
    use_lineno: { label: 'Print the values', type: 'checkbox', help: 'Adds a tab with the value of every second pattern printed on it.' },
    lineno_no_leading_zero: {
      label: 'Drop leading zeroes',
      type: 'checkbox',
      show: (c) => c.use_lineno,
      help: 'Prints .04 instead of 0.04, which makes the tab shorter.',
    },
    echo: { label: 'Show on LCD', type: 'checkbox', help: 'Sends the current value to the display with M117.' },

    start_gcode: {
      label: 'Start g-code',
      type: 'textarea',
      help:
        'Slicer temperature variables from PrusaSlicer, SuperSlicer, OrcaSlicer and Cura are replaced with the ' +
        'temperatures above, as are [HOTEND_TEMP], [BED_TEMP], [EXTRUDER_NAME] and [TOOL_INDEX]. ' +
        'Replace any other slicer variable with a real value.',
    },
    start_gcode_no_homing: {
      label: 'Do not add G28',
      type: 'checkbox',
      help: 'A homing command is added when the start g-code has none. Turn on if a start macro already homes.',
    },
    start_gcode_no_heating: {
      label: 'Do not add heating commands',
      type: 'checkbox',
      help:
        'M190 is added unless the start g-code contains [BED_TEMP], and M109 unless it contains [HOTEND_TEMP]. ' +
        'A slicer\'s own temperature variable does not count. Turn on if you pass temperatures to a macro yourself.',
    },
    end_gcode: { label: 'End g-code', type: 'textarea', help: 'Replace any slicer variable with a real value.' },
  };

  /** Settings that exist only in this form, on top of the generator's. */
  const DEFAULTS = Object.freeze({ ...D, material: '', label: '', filename: '' });

  const fieldVisible = (key, c) => !FIELDS[key].show || FIELDS[key].show(c);

  /**
   * @returns {{errors: {keys: string[], message: string}[], warnings: {keys: string[], message: string}[]}}
   * Errors block the download. Warnings do not.
   */
  const mm = (n) => `${+n.toFixed(3)} mm`;

  /**
   * Checks on the settings every tool shares. `fields` is the calling tool's
   * schema. Returns false when a number is unusable, in which case nothing
   * else can be checked.
   */
  function checkShared(c, fields, errors, warnings) {
    const error = (keys, message) => errors.push({ keys, message });
    const label = (key) => labelOf(key, c, fields);

    // Hidden fields are checked too: the generator still computes with them.
    const bad = Object.keys(fields).filter(
      (key) => fields[key].type === 'number' && !(Number.isFinite(c[key]) && c[key] >= 0)
    );
    if (bad.length) {
      error(bad, 'Enter a number of 0 or more in each highlighted field.');
      return false;
    }

    const positive = [
      'nozzle_diameter', 'filament_diameter', 'height_layer', 'height_firstlayer', 'line_ratio',
      'speed_perimeter', 'speed_firstlayer', 'speed_travel', 'bed_x',
      ...(c.acceleration_enable ? ['acceleration'] : []),
      ...(c.fw_retract ? [] : ['speed_retract', 'speed_unretract']),
    ];
    for (const key of positive) {
      if (c[key] === 0) error([key], `${label(key)} must be more than 0.`);
    }
    // The flow formula takes a line as a rectangle with round ends, which
    // needs the line to be wider than it is tall.
    const lineWidth = (c.nozzle_diameter * c.line_ratio) / 100;
    if (c.height_layer >= lineWidth) {
      error(['height_layer', 'line_ratio'], `Layer height (${mm(c.height_layer)}) must be less than the line width (${mm(lineWidth)}).`);
    }
    if (c.height_firstlayer < c.height_layer) {
      warnings.push({
        keys: ['height_firstlayer'],
        message: `The first layer (${mm(c.height_firstlayer)}) is thinner than the other layers (${mm(c.height_layer)}).`,
      });
    }
    for (const key of ['height_firstlayer', 'height_layer']) {
      if (c[key] > c.nozzle_diameter) {
        warnings.push({ keys: [key], message: `${label(key)} (${mm(c[key])}) is more than the nozzle diameter (${mm(c.nozzle_diameter)}).` });
      }
    }
    if (!Number.isInteger(c.tool_index)) error(['tool_index'], 'Tool index must be a whole number.');
    if (c.fan_speed > 100) error(['fan_speed'], 'Fan cannot exceed 100%.');
    if (c.fan_speed_firstlayer > 100) error(['fan_speed_firstlayer'], 'First layer fan cannot exceed 100%.');
    return true;
  }

  /** Whether a print of `width` × `height` mm fits the bed. Upstream keeps 5 mm of the bed free. */
  const fitsBed = (c, width, height) =>
    c.bed_shape === 'Round'
      ? Math.hypot(width, height) <= Math.trunc(c.bed_x) - 5
      : width <= Math.trunc(c.bed_x) - 5 && height <= Math.trunc(c.bed_y) - 5;

  const bedName = (c) => (c.bed_shape === 'Round' ? `a ${c.bed_x} mm round bed` : `the ${c.bed_x} × ${c.bed_y} mm bed`);

  function validate(c) {
    const errors = [];
    const warnings = [];
    const error = (keys, message) => errors.push({ keys, message });

    if (!checkShared(c, FIELDS, errors, warnings)) return { errors, warnings };

    const sweep = ['pa_start', 'pa_end', 'pa_step'];
    const steps = (c.pa_end - c.pa_start) / c.pa_step;
    if (c.pa_step <= 0) {
      error(['pa_step'], 'Step must be more than 0.');
    } else if (c.pa_end < c.pa_start) {
      error(['pa_start', 'pa_end'], 'End must not be lower than start.');
    } else if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      const lower = +(c.pa_start + Math.floor(steps + 1e-6) * c.pa_step).toFixed(4);
      const upper = +(lower + c.pa_step).toFixed(4);
      error(sweep, `Start and end are not a whole number of steps apart. Use ${lower} or ${upper} as the end.`);
    } else if (c.firmware === 'klipper' && c.pa_smooth && c.pa_end > 0.2) {
      error(['pa_end'], 'Smooth time cannot exceed 0.2.');
    }

    if (!Number.isInteger(c.num_layers) || c.num_layers < 1) {
      error(['num_layers'], 'Layers must be a whole number of 1 or more.');
    } else if (c.num_layers === 1 && c.anchor_option === 'anchor_layer') {
      error(['num_layers', 'anchor_option'], 'With an anchor layer the pattern starts on layer 2. Use at least 2 layers.');
    } else if (c.num_layers === 1) {
      warnings.push({ keys: ['num_layers'], message: 'With 1 layer the pattern prints only at first-layer speed. Use at least 2 layers.' });
    }
    if (!Number.isInteger(c.wall_count) || c.wall_count < 1) {
      error(['wall_count'], 'Walls per pattern must be a whole number of 1 or more.');
    }
    if (c.pattern_spacing < 1) error(['pattern_spacing'], 'Spacing must be at least 1 mm.');
    if (c.corner_angle <= 0 || c.corner_angle > 180) error(['corner_angle'], 'Corner angle must be more than 0° and at most 180°.');
    const lineWidth = (c.nozzle_diameter * c.line_ratio) / 100;
    const anchorWidth = (c.nozzle_diameter * c.anchor_layer_line_ratio) / 100;
    if (c.anchor_option !== 'anchor_layer' && c.height_firstlayer >= lineWidth) {
      error(['height_firstlayer', 'line_ratio'], `First layer height (${mm(c.height_firstlayer)}) must be less than the line width (${mm(lineWidth)}).`);
    }
    if (c.anchor_option !== 'no_anchor' && c.height_firstlayer >= anchorWidth) {
      error(['height_firstlayer', 'anchor_layer_line_ratio'], `First layer height (${mm(c.height_firstlayer)}) must be less than the anchor line width (${mm(anchorWidth)}).`);
    }
    if (!Number.isInteger(c.anchor_perimeters)) error(['anchor_perimeters'], 'Anchor frame perimeters must be a whole number.');
    if (errors.length) return { errors, warnings };

    const r = gen.resolve(c);
    const width = r.fitWidth();
    const height = r.fitHeight();
    if (!fitsBed(c, width, height)) {
      error(
        [...sweep, 'bed_x', ...(c.bed_shape === 'Round' ? [] : ['bed_y'])],
        `The print (${Math.round(width)} × ${Math.round(height)} mm) does not fit ${bedName(c)}. ` +
          'Test fewer values, or shorten the sides in Pattern geometry.'
      );
    }

    if (!c.acceleration_enable) {
      warnings.push({ keys: ['acceleration_enable'], message: 'Acceleration is not set, so the printer will use its maximum.' });
    }
    return { errors, warnings };
  }

  function labelOf(key, c, fields = FIELDS) {
    const label = fields[key].label;
    return typeof label === 'function' ? label(c) : label;
  }

  /**
   * File name built from the settings that change the result, so a folder of
   * saved runs can be told apart without opening them.
   */
  function fileName(c) {
    const clean = (text) => String(text).trim().replace(/[^A-Za-z0-9.+-]+/g, '-').replace(/^-+|-+$/g, '');
    const parts = [
      isMarlin(c) ? 'LA' : 'PA',
      clean(c.material),
      clean(c.label),
      `${c.pa_smooth && c.firmware === 'klipper' ? 'smooth' : ''}${c.pa_start}-${c.pa_end}x${c.pa_step}`,
      `${c.speed_perimeter}mms`,
      c.acceleration_enable ? `a${c.acceleration}` : 'amax',
      `${c.hotend_temp}C`,
      `n${c.nozzle_diameter}`,
      `lh${c.height_layer}`,
      c.line_ratio !== D.line_ratio ? `lw${c.line_ratio}` : '',
      c.num_layers !== D.num_layers ? `${c.num_layers}L` : '',
    ];
    return parts.filter(Boolean).join('_');
  }

  /**
   * Print time and filament from the generated g-code.
   *
   * With an acceleration, each move is timed as starting and ending at rest,
   * which is close for this pattern because nearly every move ends in a sharp
   * corner. Without one, moves are timed at their commanded speed, which is
   * a lower bound. Heating and homing are not included.
   *
   * @returns {{seconds: number, filament: number}} filament in mm
   */
  function estimate(gcode, acceleration) {
    const pos = { X: 0, Y: 0, Z: 0 };
    let feed = 0;
    let seconds = 0;
    let filament = 0;

    for (const raw of gcode.split('\n')) {
      const line = raw.split(';')[0];
      if (!/^G[01]\s/.test(line)) continue;
      const word = {};
      for (const [, letter, number] of line.matchAll(/([XYZEF])(-?\d*\.?\d+)/g)) {
        word[letter] = Number(number);
      }
      if (word.F !== undefined) feed = word.F / 60;

      const dx = (word.X ?? pos.X) - pos.X;
      const dy = (word.Y ?? pos.Y) - pos.Y;
      const dz = (word.Z ?? pos.Z) - pos.Z;
      Object.assign(pos, { X: word.X ?? pos.X, Y: word.Y ?? pos.Y, Z: word.Z ?? pos.Z });
      if (word.E > 0 && (dx || dy)) filament += word.E;

      const distance = Math.hypot(dx, dy, dz) || Math.abs(word.E || 0);
      if (!distance || !feed) continue;
      if (!acceleration) {
        seconds += distance / feed;
      } else if (distance >= (feed * feed) / acceleration) {
        seconds += distance / feed + feed / acceleration;
      } else {
        seconds += 2 * Math.sqrt(distance / acceleration);
      }
    }
    return { seconds, filament };
  }

  return {
    DEFAULTS, FIRMWARES, MATERIALS, ANCHORS, GROUPS, FIELDS,
    isMarlin, sweepPresets, fieldVisible, labelOf, validate, fileName, estimate,
    checkShared, fitsBed, bedName, ofNozzle,
  };
})(typeof PAGenerator !== 'undefined' ? PAGenerator : require('./generator.js'));

if (typeof module !== 'undefined') {
  module.exports = PASettings;
}

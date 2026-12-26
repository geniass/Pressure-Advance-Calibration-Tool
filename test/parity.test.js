'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generate, resolve } = require('../js/generator.js');
const { upstreamGcode } = require('./upstream/run.js');

// The header comment is deliberately different. Everything the printer
// executes comes after this marker and must not change.
const body = (gcode) => {
  const at = gcode.indexOf('; Prepare printing');
  assert.notEqual(at, -1, 'marker missing');
  return gcode.slice(at);
};

const cases = {
  'defaults (Klipper, anchor frame)': {},
  'Marlin, anchor layer, acceleration, rotated': {
    firmware: 'marlin1_1_9',
    anchor_option: 'anchor_layer',
    acceleration_enable: true,
    acceleration: 3000,
    print_dir: 45,
    lineno_no_leading_zero: true,
    hotend_temp: 240,
    bed_temp: 85,
  },
  'RepRapFirmware, no anchor, round bed, firmware retraction': {
    firmware: 'rrf3',
    anchor_option: 'no_anchor',
    bed_shape: 'Round',
    bed_x: 250,
    fw_retract: true,
    zhop_enable: false,
    use_lineno: false,
    echo: false,
  },
  'Klipper, named extruder, smooth time sweep, custom pattern': {
    extruder_name: 'extruder1',
    pa_smooth: true,
    pa_start: 0.02,
    pa_end: 0.06,
    pa_step: 0.002,
    wall_count: 2,
    corner_angle: 60,
    wall_side_length: 20,
    pattern_spacing: 3,
    num_layers: 2,
    line_ratio: 120,
    height_layer: 0.3,
    nozzle_diameter: 0.6,
    origin_center: true,
  },
  'custom start g-code with slicer variables': {
    start_gcode: 'PRINT_START BED=[first_layer_bed_temperature] EXTRUDER={first_layer_temperature[0]}',
    end_gcode: 'END_PRINT',
    start_gcode_no_homing: true,
  },
};

for (const [name, overrides] of Object.entries(cases)) {
  test(`printed moves match upstream: ${name}`, () => {
    assert.equal(body(generate(overrides)), body(upstreamGcode(overrides)));
  });
}

test('a non-zero tool index reaches the linear advance command', () => {
  const gcode = generate({ firmware: 'marlin1_1_9', tool_index: 1 });
  assert.match(gcode, /^M900 K0 T1 ;/m);
});

test('heating commands are added after a G28 on the last line of start g-code', () => {
  const gcode = generate({ firmware: 'marlin1_1_9', start_gcode: 'M140 S60\nG28' });
  assert.match(gcode, /^G28\nM190 S60 .*\nM109 S200 /m);
});

test('start g-code options apply without generating a file first', () => {
  const start = resolve({ start_gcode: 'M83', start_gcode_no_homing: true, start_gcode_no_heating: true }).startGCode(true);
  assert.equal(start, 'M83');
});

test('header records every setting used', () => {
  const gcode = generate({ speed_perimeter: 87, num_layers: 3 });
  assert.match(gcode, /^;  - speed_perimeter = 87$/m);
  assert.match(gcode, /^;  - num_layers = 3$/m);
});

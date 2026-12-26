'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generate } = require('../js/generator.js');
const S = require('../js/settings.js');

const settings = (overrides) => ({ ...S.DEFAULTS, ...overrides });
const errorKeys = (overrides) => S.validate(settings(overrides)).errors.flatMap((e) => e.keys);

test('every field in a group is defined, and every field belongs to one group', () => {
  const grouped = S.GROUPS.flatMap((g) => g.fields);
  assert.deepEqual([...grouped].sort(), Object.keys(S.FIELDS).sort());
});

test('every field maps to a setting with a default', () => {
  for (const key of Object.keys(S.FIELDS)) {
    assert.ok(key in S.DEFAULTS, key);
  }
});

test('material presets only set known settings', () => {
  for (const [name, material] of Object.entries(S.MATERIALS)) {
    for (const key of Object.keys(material.set)) {
      assert.equal(typeof S.DEFAULTS[key], 'number', `${name}.${key}`);
    }
  }
});

test('defaults are valid apart from the acceleration warning', () => {
  const { errors, warnings } = S.validate(settings());
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings.map((w) => w.keys), [['acceleration_enable']]);
});

test('file name carries the settings that change the result', () => {
  assert.equal(S.fileName(settings()), 'PA_0-0.08x0.005_100mms_amax_200C_n0.4_lh0.2');
  assert.equal(
    S.fileName(settings({
      material: 'PETG', label: 'eSun black / Voron', pa_start: 0.03, pa_end: 0.05, pa_step: 0.002,
      speed_perimeter: 120, acceleration_enable: true, acceleration: 3000, hotend_temp: 240,
      num_layers: 2, line_ratio: 105,
    })),
    'PA_PETG_eSun-black-Voron_0.03-0.05x0.002_120mms_a3000_240C_n0.4_lh0.2_lw105_2L'
  );
  assert.match(S.fileName(settings({ firmware: 'marlin1_1_9' })), /^LA_/);
  assert.match(S.fileName(settings({ pa_smooth: true })), /_smooth0-0\.08x/);
});

test('a sweep that is not a whole number of steps is rejected with usable ends', () => {
  const { errors } = S.validate(settings({ pa_end: 0.083 }));
  assert.deepEqual(errors[0].keys, ['pa_start', 'pa_end', 'pa_step']);
  assert.match(errors[0].message, /Use 0\.08 or 0\.085/);
});

test('a sweep with decimal steps that divide evenly is accepted', () => {
  assert.deepEqual(errorKeys({ pa_start: 0.03, pa_end: 0.05, pa_step: 0.002 }), []);
  assert.deepEqual(errorKeys({ pa_start: 0, pa_end: 1, pa_step: 0.05 }), []);
});

test('invalid values are reported on their fields', () => {
  assert.deepEqual(errorKeys({ pa_step: 0 }), ['pa_step']);
  assert.deepEqual(errorKeys({ pa_start: 0.1, pa_end: 0.05 }), ['pa_start', 'pa_end']);
  assert.deepEqual(errorKeys({ speed_perimeter: NaN }), ['speed_perimeter']);
  assert.deepEqual(errorKeys({ num_layers: 2.5 }), ['num_layers']);
  assert.deepEqual(errorKeys({ num_layers: 1, anchor_option: 'anchor_layer' }), ['num_layers', 'anchor_option']);
  assert.deepEqual(errorKeys({ pa_smooth: true, pa_end: 0.3, pa_step: 0.01 }), ['pa_end']);
});

test('an empty number is rejected even when its field is hidden', () => {
  // The generator computes with these whether or not the form shows them.
  assert.deepEqual(errorKeys({ anchor_option: 'no_anchor', anchor_layer_line_ratio: NaN }), ['anchor_layer_line_ratio']);
  assert.deepEqual(errorKeys({ anchor_option: 'anchor_layer', anchor_perimeters: NaN }), ['anchor_perimeters']);
});

test('values the firmware cannot act on are rejected', () => {
  assert.deepEqual(errorKeys({ acceleration_enable: true, acceleration: 0 }), ['acceleration']);
  assert.deepEqual(errorKeys({ acceleration_enable: false, acceleration: 0 }), []);
  assert.deepEqual(errorKeys({ tool_index: 1.5 }), ['tool_index']);
  assert.deepEqual(errorKeys({ speed_retract: 0 }), ['speed_retract']);
  assert.deepEqual(errorKeys({ fw_retract: true, speed_retract: 0 }), []);
  assert.deepEqual(errorKeys({ fan_speed: 101 }), ['fan_speed']);
});

test('layer heights are checked against line widths, the nozzle and each other', () => {
  const warned = (overrides) => S.validate(settings(overrides)).warnings.flatMap((w) => w.keys);
  // Defaults: 0.4 mm nozzle, 0.45 mm lines, 0.56 mm anchor lines, 0.25 mm first layer, 0.2 mm layers.
  assert.deepEqual(errorKeys({ height_layer: 0.45 }), ['height_layer', 'line_ratio']);
  assert.deepEqual(errorKeys({ height_firstlayer: 0.5 }), ['height_firstlayer', 'line_ratio']);
  assert.deepEqual(errorKeys({ height_firstlayer: 0.5, anchor_option: 'anchor_layer' }), []);
  assert.deepEqual(errorKeys({ height_firstlayer: 0.56, anchor_option: 'anchor_layer' }), ['height_firstlayer', 'anchor_layer_line_ratio']);

  assert.ok(!warned({}).includes('height_firstlayer'));
  assert.ok(warned({ height_firstlayer: 0.15 }).includes('height_firstlayer'));
  assert.ok(!warned({ height_firstlayer: 0.2 }).includes('height_firstlayer'));
  assert.ok(warned({ height_layer: 0.42 }).includes('height_layer'));
  assert.ok(!warned({ height_layer: 0.4 }).includes('height_layer'));
});

test('layer height help states the height as a share of the nozzle diameter', () => {
  const help = (key, overrides) => S.FIELDS[key].help(settings(overrides));
  assert.match(help('height_layer', {}), /Now 50% of the 0\.4 mm nozzle diameter\.$/);
  assert.equal(help('height_firstlayer', { nozzle_diameter: 0.6, height_firstlayer: 0.3 }), 'Now 50% of the 0.6 mm nozzle diameter.');
  assert.equal(help('height_firstlayer', { nozzle_diameter: NaN }), '');
});

test('settings that pass validation never put a non-number in a move', () => {
  const combos = [
    {},
    { anchor_option: 'no_anchor', use_lineno: false },
    { anchor_option: 'anchor_layer', num_layers: 2, wall_count: 1 },
    { bed_shape: 'Round', bed_x: 150, corner_angle: 180, print_dir: 135 },
    { pa_start: 0.5, pa_end: 0.5, pa_step: 0.05, retract_dist: 0, zhop_height: 0 },
    { firmware: 'marlin1_1_8', pa_end: 4, pa_step: 0.2, fan_speed: 0, ext_mult: 0 },
  ];
  for (const overrides of combos) {
    assert.deepEqual(errorKeys(overrides), [], JSON.stringify(overrides));
    const moves = generate(settings(overrides)).split('\n').map((line) => line.split(';')[0]);
    assert.ok(!moves.some((m) => /NaN|Infinity|undefined/.test(m)), JSON.stringify(overrides));
  }
});

test('a print wider than the bed is rejected', () => {
  // The default print is about 85 × 54 mm.
  assert.deepEqual(errorKeys({ bed_x: 100 }), []);
  assert.deepEqual(errorKeys({ bed_x: 85 }), ['pa_start', 'pa_end', 'pa_step', 'bed_x', 'bed_y']);
  assert.deepEqual(errorKeys({ bed_y: 55 }), ['pa_start', 'pa_end', 'pa_step', 'bed_x', 'bed_y']);
  assert.deepEqual(errorKeys({ bed_shape: 'Round', bed_x: 100 }), ['pa_start', 'pa_end', 'pa_step', 'bed_x']);
});

test('estimate times a move from rest to rest when acceleration is known', () => {
  const gcode = 'G1 X100 Y0 E5 F6000 ; print\nG0 X100 Y1 F6000 ; short move\nG1 E-0.5 F1200 ; retract\n';
  // 100 mm at 100 mm/s with 1000 mm/s²: 1 s cruising plus 0.1 s of ramps.
  // 1 mm never reaches full speed: 2 * sqrt(1 / 1000).
  // 0.5 mm retract at 20 mm/s: 0.5 / 20 + 20 / 1000.
  const expected = 1.1 + 2 * Math.sqrt(1 / 1000) + 0.045;
  const { seconds, filament } = S.estimate(gcode, 1000);
  assert.ok(Math.abs(seconds - expected) < 1e-9, `${seconds} vs ${expected}`);
  assert.equal(filament, 5);
});

test('estimate without acceleration uses commanded speed', () => {
  assert.equal(S.estimate('G1 X60 Y0 E1 F3600\n', 0).seconds, 1);
});

test('more layers take longer and use more filament', () => {
  const run = (num_layers) => S.estimate(generate({ num_layers }), 3000);
  const two = run(2);
  const four = run(4);
  assert.ok(four.seconds > two.seconds * 1.3, `${four.seconds} vs ${two.seconds}`);
  assert.ok(four.filament > two.filament * 1.3, `${four.filament} vs ${two.filament}`);
});

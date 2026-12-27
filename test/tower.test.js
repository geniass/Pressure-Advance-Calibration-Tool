const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../js/tower.js');

const D = T.DEFAULTS;

/** Every G0/G1 line as its words, with the Z it was issued at and whether the filament was retracted. */
function moves(gcode) {
  const list = [];
  let z = 0;
  let retracted = false;
  let at = { x: 0, y: 0 };
  for (const raw of gcode.split('\n')) {
    const [code, comment = ''] = raw.split(';').map((part) => part.trim());
    if (code === 'G10') retracted = true;
    if (code === 'G11') retracted = false;
    if (!/^G[01]\s/.test(code)) continue;
    const word = {};
    for (const [, letter, number] of code.matchAll(/([XYZEF])(\S+)/g)) word[letter] = Number(number);
    if (word.Z !== undefined) z = word.Z;
    const xy = word.X !== undefined;
    if (!xy && word.E < 0) retracted = true;
    if (!xy && word.E > 0) retracted = false;
    const to = { x: word.X ?? at.x, y: word.Y ?? at.y };
    list.push({ ...word, z, comment, retracted, extruding: xy && word.E !== undefined, length: Math.hypot(to.x - at.x, to.y - at.y) });
    at = to;
  }
  return list;
}

const temperatureCommands = (gcode) =>
  gcode.split('\n').filter((line) => /^(M104 S[1-9]|SET_HEATER_TEMPERATURE)/.test(line));

test('band temperatures run from bottom to top in either direction', () => {
  assert.deepEqual(T.temperatures(D), [225, 220, 215, 210, 205, 200, 195]);
  assert.deepEqual(T.temperatures({ ...D, temp_start: 190, temp_end: 210, temp_step: 10 }), [190, 200, 210]);
});

test('every field in a group is defined and has a default', () => {
  const grouped = T.GROUPS.flatMap((g) => g.fields);
  assert.deepEqual([...grouped].sort(), Object.keys(T.FIELDS).sort());
  for (const key of grouped) assert.ok(key in D, key);
});

test('material presets set a range around the listed temperature and only known settings', () => {
  assert.deepEqual(
    { start: T.MATERIALS.PETG.set.temp_start, end: T.MATERIALS.PETG.set.temp_end },
    { start: 255, end: 225 }
  );
  for (const [name, material] of Object.entries(T.MATERIALS)) {
    for (const key of Object.keys(material.set)) assert.ok(key in T.FIELDS, `${name}: ${key}`);
    assert.deepEqual(T.validate({ ...D, ...material.set }).errors, [], name);
  }
});

test('defaults are valid', () => {
  assert.deepEqual(T.validate(D), { errors: [], warnings: [] });
});

test('the file heats to the bottom band, then sets each later band once, in order', () => {
  const gcode = T.generate(D);
  assert.match(gcode, /^M109 S225 /m);
  assert.deepEqual(temperatureCommands(gcode).map((line) => line.split(' ;')[0]), [
    'M104 S220', 'M104 S215', 'M104 S210', 'M104 S205', 'M104 S200', 'M104 S195',
  ]);
});

test('a band changes temperature after its bridge and before the next band\'s walls', () => {
  const lines = T.generate(D).split('\n');
  const change = lines.findIndex((line) => line.startsWith('M104 S220'));
  const before = lines.slice(0, change);
  const after = lines.slice(change);
  const nextBand = after.findIndex((line) => line.startsWith('; Band 2'));
  assert.ok(before.some((line) => line.endsWith('; Bridge')));
  assert.ok(!before.some((line) => line.startsWith('; Band 2')));
  assert.ok(!after.slice(0, nextBand).some((line) => line.endsWith('; Bridge')));
  assert.ok(after.findIndex((line) => line.endsWith('; Floor')) < nextBand);
});

test('after each band but the last, the nozzle parks retracted over the brim and waits before any printing', () => {
  const lines = T.generate({ ...D, firmware: 'marlin1_1_9', zhop_enable: false }).split('\n');
  const waits = lines.flatMap((line, i) => (line.startsWith('M109 R') ? [i] : []));
  assert.deepEqual(waits.map((i) => lines[i].split(' ;')[0]), ['M109 R220', 'M109 R215', 'M109 R210', 'M109 R205', 'M109 R200', 'M109 R195']);
  const p = T.plan(D);
  for (const i of waits) {
    assert.match(lines[i - 3], /; Floor$/);
    assert.match(lines[i - 2], /; Retract$/);
    const [, x, y] = /^G0 X([-\d.]+) Y([-\d.]+) .*; Park$/.exec(lines[i - 1]).map(Number);
    assert.ok(x - p.offset[0] < -p.maxReach - 1 && y - p.offset[1] < -1, lines[i - 1]);
    assert.match(lines[i + 1], /^; Band \d/);
    // The first wall of the next band is reached by a travel and primed.
    assert.match(lines[i + 3], /; Travel$/);
    assert.match(lines[i + 4], /; Unretract$/);
  }
});

test('the wait command is the one that waits for cooling on each firmware, and can be turned off', () => {
  const wait = (c) => T.generate({ ...D, temp_end: 220, ...c }).split('\n').filter((l) => l.includes('; Wait for band')).map((l) => l.split(' ;')[0]);
  assert.deepEqual(wait({ firmware: 'klipper' }), ['TEMPERATURE_WAIT SENSOR=extruder MINIMUM=218 MAXIMUM=222']);
  assert.deepEqual(wait({ firmware: 'klipper', extruder_name: 'extruder1' }), ['TEMPERATURE_WAIT SENSOR=extruder1 MINIMUM=218 MAXIMUM=222']);
  assert.deepEqual(wait({ firmware: 'marlin1_1_9', tool_index: 1 }), ['M109 R220 T1']);
  assert.deepEqual(wait({ firmware: 'rrf3' }), ['M116']);
  assert.deepEqual(wait({ temp_wait: false }), []);
  assert.ok(!T.generate({ ...D, temp_wait: false }).includes('; Park'));
});

test('the wing leans out by the tangent of 30, 45 and 60 degrees, a third of a band each', () => {
  const { reach, wallLayers } = T.plan(D);
  assert.equal(wallLayers, 27);
  const step = (i) => reach[i + 1] - reach[i];
  const tan = (degrees) => 0.2 * Math.tan((degrees * Math.PI) / 180);
  for (const [i, degrees] of [[0, 30], [8, 30], [9, 45], [17, 45], [18, 60], [25, 60]]) {
    assert.ok(Math.abs(step(i) - tan(degrees)) < 1e-9, `layer ${i}`);
  }
});

test('the spike tapers to two lines wide and stops below the bridge', () => {
  const p = T.plan(D);
  const outerSide = (i) => {
    const xs = T.spikePaths(p, i).at(-1).map(([x]) => x);
    return Math.max(...xs) - Math.min(...xs) + p.spacing;
  };
  assert.ok(Math.abs(outerSide(0) - 4) < 1e-9);
  assert.ok(Math.abs(outerSide(p.spikeLayers - 1) - 2 * p.spacing) < 1e-9);
  for (let i = 1; i < p.spikeLayers; i++) assert.ok(outerSide(i) < outerSide(i - 1));
  assert.deepEqual(T.spikePaths(p, p.spikeLayers), []);
});

test('the spike is solid: loops at most a line apart, down to one line across', () => {
  for (const c of [D, { ...D, nozzle_diameter: 0.8, height_layer: 0.3 }]) {
    const p = T.plan(c);
    for (let i = 0; i < p.spikeLayers; i++) {
      const sides = T.spikePaths(p, i).map((loop) => loop[1][0] - loop[0][0]);
      assert.ok(sides[0] <= 1.5 * p.spacing + 1e-9, `layer ${i}`);
      sides.slice(1).forEach((side, j) => assert.ok(side - sides[j] <= 2 * p.spacing * 1.25, `layer ${i}`));
    }
  }
});

test('the spike stands at the outer edge of the floor over the wing, clear of the wing beside it', () => {
  const short = { ...D, band_height: 3 };
  const sizes = [[0.25, 0.1], [0.4, 0.1], [0.4, 0.3], [0.6, 0.15], [0.8, 0.1], [0.8, 0.2], [0.8, 0.3]];
  const thin = sizes.flatMap(([nozzle_diameter, height_layer]) =>
    [3, 6, 12].map((band_height) => ({ ...D, nozzle_diameter, height_layer, height_firstlayer: height_layer, band_height }))
  );
  const usable = [D, short, ...thin].filter((c) => T.validate(c).errors.length === 0);
  assert.ok(usable.length >= 15, String(usable.length));
  for (const c of usable) {
    const p = T.plan(c);
    const name = (i) => `nozzle ${c.nozzle_diameter}, layer ${c.height_layer}, band ${c.band_height}, wall layer ${i}`;
    assert.ok(p.spikeLayers >= 1 && p.spikeLayers <= p.wallLayers - 6, name('-'));
    for (let i = 0; i < p.spikeLayers; i++) {
      const xs = T.spikePaths(p, i).flat().map(([x]) => x);
      assert.ok(Math.abs(Math.min(...xs) + p.maxReach) < 1e-9, name(i));
      // Line centres one line width apart would touch.
      assert.ok(-p.reach[i] - Math.max(...xs) > p.spacing + 0.4, name(i));
    }
  }
  assert.deepEqual(T.validate(short).errors, []);
});

test('the file prints the spike left of the wing, and nothing there for the last wall layers', () => {
  const p = T.plan(D);
  const x0 = p.offset[0];
  const walls = moves(T.generate(D)).filter((m) => m.comment === 'Wall');
  const zOf = (i) => +(p.bands[1].from + (i + 1) * 0.2).toFixed(3);
  const beside = (i) => walls.filter((m) => m.z === zOf(i) && m.X - x0 < -p.reach[i] - 1);
  assert.ok(beside(0).length >= 16, String(beside(0).length));
  assert.ok(beside(p.spikeLayers - 1).length >= 4);
  assert.equal(beside(p.spikeLayers).length, 0);
});

test('a tool index reaches the RepRapFirmware temperature command', () => {
  assert.match(temperatureCommands(T.generate({ ...D, firmware: 'rrf3', tool_index: 1 }))[0], /^M104 S220 T1 /);
});

test('a named Klipper extruder and a Marlin tool index reach the temperature command', () => {
  assert.match(temperatureCommands(T.generate({ ...D, extruder_name: 'extruder1' }))[0], /^SET_HEATER_TEMPERATURE HEATER=extruder1 TARGET=220 /);
  assert.match(temperatureCommands(T.generate({ ...D, firmware: 'marlin1_1_9', tool_index: 1 }))[0], /^M104 S220 T1 /);
});

test('the tower is as tall as planned and each band ends where the plan says', () => {
  const p = T.plan(D);
  const printed = moves(T.generate(D)).filter((m) => m.extruding);
  assert.equal(printed.at(-1).z, +p.height.toFixed(3));
  assert.ok(Math.abs(p.height - (D.height_firstlayer + 0.2 + 7 * 6)) < 1e-9);
  const lines = T.generate(D).split('\n');
  const z = (index) => moves(lines.slice(0, index).join('\n')).at(-1).z;
  assert.equal(z(lines.findIndex((line) => line.startsWith('; Band 3'))), +p.bands[2].from.toFixed(3));
});

test('printed lines stay inside the planned footprint, which is centred on the bed', () => {
  for (const extra of [{}, { origin_center: true }, { bed_shape: 'Round' }, { band_height: 10 }]) {
    const c = { ...D, ...extra };
    const p = T.plan(c);
    const printed = moves(T.generate(c)).filter((m) => m.extruding);
    const xs = printed.map((m) => m.X);
    const ys = printed.map((m) => m.Y);
    const centred = extra.origin_center || extra.bed_shape === 'Round';
    const near = (a, b) => assert.ok(Math.abs(a - b) < 0.002, `${a} vs ${b}`);
    near(Math.min(...xs) + Math.max(...xs), centred ? 0 : c.bed_x);
    near(Math.min(...ys) + Math.max(...ys), centred ? 0 : c.bed_y);
    near(Math.max(...xs) - Math.min(...xs), p.width);
    near(Math.max(...ys) - Math.min(...ys), p.depth);
  }
});

test('a wall line extrudes its cross-section in filament', () => {
  const all = moves(T.generate(D));
  const wall = all.find((m) => m.comment === 'Wall');
  // 0.45 × 0.2 mm line with round ends, through 1.75 mm filament.
  const expected = (((0.45 - 0.2) * 0.2 + Math.PI * 0.1 ** 2) / (Math.PI * 0.875 ** 2)) * D.ext_mult;
  assert.ok(Math.abs(wall.E / wall.length - expected) < 1e-4, `${wall.E / wall.length} vs ${expected}`);
});

test('nothing is extruded while retracted, with every retraction style', () => {
  for (const extra of [{}, { fw_retract: true }, { zhop_enable: true }]) {
    const all = moves(T.generate({ ...D, ...extra }));
    assert.ok(all.some((m) => m.retracted));
    assert.deepEqual(all.filter((m) => m.extruding && m.retracted), []);
  }
});

test('a retraction distance of 0 writes no retraction moves', () => {
  assert.doesNotMatch(T.generate({ ...D, retract_dist: 0 }), /^(G1 E|G10|G11)/m);
});

test('the travel across the gap is retracted on every wall layer', () => {
  const all = moves(T.generate(D));
  const crossings = all.filter((m) => m.comment === 'Travel' && m.length >= 10);
  const p = T.plan(D);
  assert.ok(crossings.length >= p.wallLayers * p.bands.length, String(crossings.length));
  assert.deepEqual(crossings.filter((m) => !m.retracted), []);
});

test('walls are slowed to the minimum layer time, but never below 10 mm/s', () => {
  const feeds = (c) => new Set(moves(T.generate(c)).filter((m) => m.comment === 'Wall').map((m) => m.F));
  const slowed = Math.max(...feeds(D));
  assert.ok(slowed < D.speed_perimeter * 60, String(slowed));
  assert.ok(Math.min(...feeds(D)) >= 10 * 60);
  assert.deepEqual([...feeds({ ...D, min_layer_time: 0 })], [D.speed_perimeter * 60]);
  assert.deepEqual([...feeds({ ...D, min_layer_time: 1000 })], [600]);

  const p = T.plan(D);
  const wallTime = moves(T.generate(D))
    .filter((m) => m.comment === 'Wall' && m.z === +(p.baseTop + 0.2).toFixed(3))
    .reduce((sum, m) => sum + m.length / (m.F / 60), 0);
  assert.ok(Math.abs(wallTime - D.min_layer_time) < 0.05, String(wallTime));
});

test('settings that pass validation never put a non-number in the file', () => {
  const cases = [
    {},
    { firmware: 'marlin1_1_9', tool_index: 2, acceleration_enable: true },
    { firmware: 'rrf3', fw_retract: true, zhop_enable: true },
    { nozzle_diameter: 0.6, height_layer: 0.3, band_height: 9, temp_start: 200, temp_end: 240, temp_step: 10 },
  ];
  for (const extra of cases) {
    const c = { ...D, ...extra };
    assert.deepEqual(T.validate(c).errors, []);
    assert.doesNotMatch(T.generate(c), /NaN|undefined|Infinity/);
  }
});

test('the header lists every band with its temperature and height', () => {
  const gcode = T.generate(D, new Date('2026-01-02T03:04:05Z'));
  assert.match(gcode, /^; Generated: 2026-01-02T03:04:05.000Z$/m);
  assert.match(gcode, /^;  - band 1: 225 C, Z 0.45 to 6.45 mm$/m);
  assert.match(gcode, /^;  - band 7: 195 C, Z 36.45 to 42.45 mm$/m);
  assert.match(gcode, /^;  - fan_speed = 100$/m);
});

test('a range that is not a whole number of steps is rejected with usable tops', () => {
  const down = T.validate({ ...D, temp_start: 225, temp_end: 198 });
  assert.match(down.errors[0].message, /Use 200 or 195 as the top/);
  const up = T.validate({ ...D, temp_start: 190, temp_end: 213, temp_step: 10 });
  assert.match(up.errors[0].message, /Use 210 or 220 as the top/);
});

test('unusable towers are rejected on the fields that cause them', () => {
  const keys = (extra) => T.validate({ ...D, ...extra }).errors.flatMap((e) => e.keys);
  assert.deepEqual(keys({ temp_end: 225 }), ['temp_start', 'temp_end']);
  assert.deepEqual(keys({ temp_step: 0 }), ['temp_step']);
  assert.deepEqual(keys({ temp_step: 1, temp_end: 150 }), ['temp_start', 'temp_end', 'temp_step']);
  assert.deepEqual(keys({ band_height: 2 }), ['band_height', 'height_layer']);
  assert.deepEqual(keys({ bed_x: 40 }), ['band_height', 'bed_x', 'bed_y']);
  assert.deepEqual(keys({ speed_bridge: 0 }), ['speed_bridge']);
  assert.deepEqual(keys({ height_firstlayer: 0.5 }), ['height_firstlayer', 'line_ratio']);
  assert.deepEqual(keys({ min_layer_time: NaN }), ['min_layer_time']);
});

test('a band below the cold extrusion limit is a warning', () => {
  const { errors, warnings } = T.validate({ ...D, temp_start: 190, temp_end: 160 });
  assert.deepEqual(errors, []);
  assert.match(warnings[0].message, /coldest band is 160 °C/);
});

test('file name carries the range and the settings that change the result', () => {
  assert.equal(T.fileName(D), 'TEMP_225-195x5C_100mms_fan100_n0.4_lh0.2');
  assert.equal(
    T.fileName({ ...D, material: 'PETG', label: 'Prusament orange', band_height: 8, fan_speed: 50 }),
    'TEMP_PETG_Prusament-orange_225-195x5C_100mms_fan50_n0.4_lh0.2_bh8'
  );
});

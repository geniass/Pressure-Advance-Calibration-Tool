const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/retract.js');

const D = R.DEFAULTS;
const lines = (c) => R.generate({ ...D, ...c }).split('\n');
const code = (line) => line.split(' ;')[0];

/** The lines of one band, from its marker comment to the next band's. */
function band(all, n) {
  const from = all.findIndex((line) => line.startsWith(`; Band ${n}:`));
  const to = all.findIndex((line, i) => i > from && (line.startsWith('; Band ') || line.startsWith('M104 S0')));
  return all.slice(from, to);
}

test('every field in a group is defined and has a default', () => {
  const grouped = R.GROUPS.flatMap((g) => g.fields);
  assert.deepEqual([...grouped].sort(), Object.keys(R.FIELDS).sort());
  for (const key of grouped) assert.ok(key in D, key);
});

test('defaults are valid and material presets only set known settings', () => {
  assert.deepEqual(R.validate(D), { errors: [], warnings: [] });
  for (const [name, material] of Object.entries(R.MATERIALS)) {
    for (const key of Object.keys(material.set)) assert.ok(key in R.FIELDS, `${name}: ${key}`);
  }
});

test('band values run from bottom to top without rounding drift', () => {
  assert.deepEqual(R.bandValues(D), [0.2, 0.4, 0.6, 0.8, 1, 1.2]);
  assert.deepEqual(R.bandValues({ ...D, ret_start: 6, ret_end: 2, ret_step: 2 }), [6, 4, 2]);
});

test('each band retracts and unretracts by its own distance', () => {
  const all = lines({});
  // The top band is left out: it ends with the retraction before the end g-code.
  for (const [n, distance] of [[1, 0.2], [3, 0.6], [5, 1]]) {
    const own = band(all, n).filter((line) => /^G1 E/.test(line)).map(code);
    assert.ok(own.length > 50, `band ${n}`);
    assert.deepEqual([...new Set(own)], [`G1 E-${distance} F2100`, `G1 E${distance} F2100`], `band ${n}`);
    // Every retraction is undone inside its own band.
    assert.equal(own.filter((m) => m.startsWith('G1 E-')).length * 2, own.length, `band ${n}`);
  }
});

test('nothing is printed while retracted', () => {
  let retracted = false;
  for (const line of lines({})) {
    if (/^G1 E-/.test(line)) retracted = true;
    else if (/^G1 E/.test(line)) retracted = false;
    else if (/^G1 X/.test(line)) assert.equal(retracted, false, line);
  }
});

test('the nozzle crosses the gap twice per layer, retracted', () => {
  const first = band(lines({ zhop_enable: false }), 1);
  const layers = first.filter((line) => line.includes('; Layer at')).length;
  const x = (line) => Number(/X([-\d.]+)/.exec(line)?.[1]);
  let last = NaN;
  let crossings = 0;
  first.forEach((line, i) => {
    if (Number.isNaN(x(line))) return;
    if (Math.abs(x(line) - last) >= 30) {
      crossings += 1;
      assert.ok(line.endsWith('; Travel') && first[i - 1].endsWith('; Retract'), line);
    }
    last = x(line);
  });
  assert.equal(layers, 25);
  assert.equal(crossings, 2 * layers);
});

test('walls print at the wall speed unless a minimum layer time is set', () => {
  const feeds = (c) => new Set(band(lines(c), 2).filter((line) => line.endsWith('; Wall')).map((line) => /F(\d+)/.exec(line)[1]));
  assert.deepEqual([...feeds({})], [String(D.speed_perimeter * 60)]);
  assert.deepEqual([...feeds({ min_layer_time: 1000 })], ['600']);
});

test('the gap setting moves the right post and the base with it', () => {
  // The span of the walls is two posts and the gap, less a line at each side.
  const span = (c) => {
    const xs = lines(c).filter((line) => line.endsWith('; Wall')).map((line) => Number(/X([-\d.]+)/.exec(line)[1]));
    return Math.max(...xs) - Math.min(...xs);
  };
  assert.ok(Math.abs(span({ ret_gap: 50 }) - span({}) - 20) < 1e-6);
  assert.equal(R.plan({ ...D, ret_gap: 50 }).width - R.plan(D).width, 20);
  assert.deepEqual(R.validate({ ...D, ret_gap: 5 }).errors.map((e) => e.keys), [['ret_gap']]);
  assert.deepEqual(R.validate({ ...D, ret_gap: 400 }).errors.map((e) => e.keys[0]), ['ret_gap']);
});

test('a speed sweep changes only the feed rate of the chosen move', () => {
  const retract = band(lines({ ret_param: 'retract_speed', ret_start: 20, ret_end: 40, ret_step: 20 }), 2).map(code);
  assert.ok(retract.includes('G1 E-0.5 F2400'));
  assert.ok(retract.includes('G1 E0.5 F2100'));
  const unretract = band(lines({ ret_param: 'unretract_speed', ret_start: 20, ret_end: 40, ret_step: 20 }), 2).map(code);
  assert.ok(unretract.includes('G1 E-0.5 F2100'));
  assert.ok(unretract.includes('G1 E0.5 F2400'));
});

test('a z hop sweep hops by the band\'s height, and not at all at 0', () => {
  const all = lines({ ret_param: 'zhop', ret_start: 0, ret_end: 0.4, ret_step: 0.4, zhop_enable: true, zhop_height: 9 });
  assert.ok(!band(all, 1).some((line) => line.endsWith('; Z hop')));
  const hops = band(all, 2).filter((line) => line.endsWith('; Z hop') || line.includes('; Layer at'));
  const at = hops.findIndex((line) => line.endsWith('; Z hop'));
  const z = (line) => Number(/Z([\d.]+)/.exec(line)[1]);
  assert.ok(Math.abs(z(hops[at]) - z(hops[at - 1]) - 0.4) < 1e-9);
});

test('with firmware retraction each band sends its value to the firmware', () => {
  const sent = (c) => lines({ fw_retract: true, ...c }).filter((line) => /^(SET_RETRACTION|M207)/.test(line)).map(code);
  assert.deepEqual(sent({}).slice(0, 2), ['SET_RETRACTION RETRACT_LENGTH=0.2', 'SET_RETRACTION RETRACT_LENGTH=0.4']);
  assert.equal(sent({}).length, 6);
  assert.deepEqual(sent({ firmware: 'marlin1_1_9' })[0], 'M207 S0.2');
  const speed = { ret_param: 'retract_speed', ret_start: 20, ret_end: 40, ret_step: 20 };
  assert.deepEqual(sent(speed), ['SET_RETRACTION RETRACT_SPEED=20', 'SET_RETRACTION RETRACT_SPEED=40']);
  assert.deepEqual(sent({ ...speed, firmware: 'marlin1_1_9' }), ['M207 F1200', 'M207 F2400']);
  // RepRapFirmware's F alone would change the unretract speed too.
  assert.deepEqual(sent({ ...speed, firmware: 'rrf3', speed_unretract: 30 }), ['M207 F1200 T1800', 'M207 F2400 T1800']);
  assert.deepEqual(sent({ ...speed, ret_param: 'unretract_speed', firmware: 'rrf3' }), ['M207 T1200', 'M207 T2400']);
  assert.ok(!lines({ fw_retract: true }).some((line) => /^G1 E-/.test(line)));
});

test('a firmware with no command for the setting is an error, and firmware retraction warns', () => {
  const speed = { ret_param: 'unretract_speed', ret_start: 20, ret_end: 40, ret_step: 10, fw_retract: true };
  assert.deepEqual(R.validate({ ...D, ...speed, firmware: 'marlin1_1_9' }).errors.flatMap((e) => e.keys), ['ret_param', 'fw_retract']);
  const ok = R.validate({ ...D, ...speed });
  assert.deepEqual(ok.errors, []);
  assert.match(ok.warnings[0].message, /leaves the top band's value set/);
  assert.deepEqual(R.validate({ ...D, fw_retract: true, ret_param: 'zhop', ret_start: 0, ret_end: 0.4, ret_step: 0.2 }), { errors: [], warnings: [] });
});

test('ribs mark the start of every band but the first', () => {
  const p = R.plan(D);
  const widest = (rows) => {
    const xs = rows.filter((line) => line.endsWith('; Wall')).map((line) => Number(/X([-\d.]+)/.exec(line)[1]));
    return Math.max(...xs) - Math.min(...xs);
  };
  const layersOf = (rows) => {
    const starts = rows.flatMap((line, i) => (line.includes('; Layer at') ? [i] : []));
    return starts.map((from, i) => rows.slice(from, starts[i + 1]));
  };
  const all = lines({});
  const plain = 2 * 10 + 30;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.002, `${a} vs ${b}`);
  near(widest(layersOf(band(all, 1))[0]), plain);
  near(widest(layersOf(band(all, 2))[0]), plain + 2 * p.spacing);
  near(widest(layersOf(band(all, 2))[1]), plain + 2 * p.spacing);
  near(widest(layersOf(band(all, 2))[2]), plain);
});

test('the tower is as tall as planned and nothing but numbers reaches the file', () => {
  const cases = [{}, { firmware: 'rrf3', fw_retract: true }, { ret_param: 'zhop', ret_start: 0, ret_end: 0.6, ret_step: 0.2 }, { firmware: 'marlin1_1_9', tool_index: 1 }];
  for (const extra of cases) {
    const c = { ...D, ...extra };
    assert.deepEqual(R.validate(c).errors, []);
    const gcode = R.generate(c);
    assert.doesNotMatch(gcode, /NaN|undefined|Infinity|null/);
    const zs = gcode.split('\n').filter((line) => line.includes('; Layer at')).map((line) => Number(/Z([\d.]+)/.exec(line)[1]));
    assert.equal(zs.at(-1), +R.plan(c).height.toFixed(3));
  }
  assert.ok(Math.abs(R.plan(D).height - (D.height_firstlayer + 0.2 + 6 * 5)) < 1e-9);
});

test('unusable sweeps are rejected on the fields that cause them', () => {
  const keys = (extra) => R.validate({ ...D, ...extra }).errors.flatMap((e) => e.keys);
  assert.deepEqual(keys({ ret_end: 0.2 }), ['ret_start', 'ret_end']);
  assert.deepEqual(keys({ ret_step: 0 }), ['ret_step']);
  assert.deepEqual(keys({ ret_end: 1.3 }), ['ret_start', 'ret_end', 'ret_step']);
  assert.deepEqual(keys({ ret_param: 'retract_speed', ret_start: 0, ret_end: 40, ret_step: 10 }), ['ret_start', 'ret_end']);
  assert.deepEqual(keys({ band_height: 1 }), ['band_height', 'height_layer']);
  assert.deepEqual(keys({ bed_x: 50 }), ['ret_gap', 'bed_x', 'bed_y']);
  assert.match(R.validate({ ...D, ret_end: 1.3 }).errors[0].message, /Use 1.2 or 1.4 as the top/);
});

test('the fixed retraction settings are hidden while their own setting is swept', () => {
  const visible = (key, extra) => R.fieldVisible(key, { ...D, ...extra });
  assert.equal(visible('retract_dist', {}), false);
  assert.equal(visible('speed_retract', {}), true);
  assert.equal(visible('retract_dist', { ret_param: 'retract_speed' }), true);
  assert.equal(visible('speed_retract', { ret_param: 'retract_speed' }), false);
  assert.equal(visible('zhop_enable', { ret_param: 'zhop' }), false);
  assert.equal(visible('speed_retract', { fw_retract: true }), false);
});

test('file name carries the swept setting and what changes the result', () => {
  assert.equal(R.fileName(D), 'RET_dist0.2-1.2x0.2_200C_w100mms_t120mms_n0.4_lh0.2');
  assert.equal(
    R.fileName({ ...D, material: 'PETG', ret_param: 'retract_speed', ret_start: 20, ret_end: 60, ret_step: 10, fw_retract: true }),
    'RET_PETG_rs20-60x10_200C_w100mms_t120mms_n0.4_lh0.2_fw'
  );
  assert.equal(R.fileName({ ...D, ret_gap: 50, min_layer_time: 5 }), 'RET_dist0.2-1.2x0.2_200C_w100mms_t120mms_n0.4_lh0.2_gap50_mlt5');
});

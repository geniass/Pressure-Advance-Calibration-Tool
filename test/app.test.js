const test = require('node:test');
const assert = require('node:assert/strict');
const { initialValues } = require('../js/app.js');
const PA = require('../js/settings.js');
const Tower = require('../js/tower.js');

const pa = { id: 'pa', settings: PA, presetOwn: ['hotend_temp'] };
const tower = { id: 'temp', settings: Tower, own: ['filename', 'band_height'], presetOwn: ['temp_start', 'temp_end', 'temp_step'] };
const ret = { id: 'ret', settings: require('../js/retract.js'), own: ['filename', 'band_height', 'min_layer_time'], presetOwn: ['hotend_temp'], presetGroup: 'pa' };

test('a minimum layer time set for the temperature tower does not slow the retraction tower', () => {
  const saved = { values: { min_layer_time: 10 } };
  assert.equal(initialValues(saved, tower).min_layer_time, 10);
  assert.equal(initialValues(saved, ret).min_layer_time, 0);
});

test('the retraction page keeps a temperature tuned on the pages it shares presets with', () => {
  const saved = { values: { material: 'PLA', hotend_temp: 205 }, applied: { pa: 'PLA', temp: 'PLA' } };
  assert.equal(initialValues(saved, ret).hotend_temp, 205);
  const fromTower = { values: { material: 'PETG', hotend_temp: 200 }, applied: { pa: '', temp: 'PETG' } };
  assert.equal(initialValues(fromTower, ret).hotend_temp, 240);
});

test('each tower keeps its own band height', () => {
  const saved = { values: { temp_band_height: 8, ret_band_height: 4, band_height: 99 } };
  assert.equal(initialValues(saved, tower).band_height, 8);
  assert.equal(initialValues(saved, ret).band_height, 4);
});

test('an empty store gives the defaults', () => {
  assert.deepEqual(initialValues({}, pa), { ...PA.DEFAULTS });
  assert.deepEqual(initialValues({}, tower), { ...Tower.DEFAULTS });
});

test('reloading a page keeps edits made after choosing a material', () => {
  const saved = {
    values: { material: 'PETG', hotend_temp: 233, fan_speed: 30, temp_start: 250, temp_end: 230 },
    applied: { pa: 'PETG', temp: 'PETG' },
  };
  assert.deepEqual(
    (({ hotend_temp, fan_speed }) => ({ hotend_temp, fan_speed }))(initialValues(saved, pa)),
    { hotend_temp: 233, fan_speed: 30 }
  );
  assert.deepEqual(
    (({ temp_start, temp_end, fan_speed }) => ({ temp_start, temp_end, fan_speed }))(initialValues(saved, tower)),
    { temp_start: 250, temp_end: 230, fan_speed: 30 }
  );
});

test('a store written before the tower existed keeps its edited temperature', () => {
  const values = initialValues({ values: { material: 'PETG', hotend_temp: 233 } }, pa);
  assert.equal(values.hotend_temp, 233);
});

test('a material chosen on the other page sets only what that page could not', () => {
  const saved = { values: { material: 'PETG', bed_temp: 85, fan_speed: 30 }, applied: { pa: 'PETG' } };
  const values = initialValues(saved, tower);
  assert.deepEqual(
    { start: values.temp_start, end: values.temp_end, fan: values.fan_speed, bed: values.bed_temp },
    { start: 255, end: 225, fan: 30, bed: 85 }
  );
});

test('a material changed on the other page replaces this page\'s old range', () => {
  const saved = { values: { material: 'PLA', temp_start: 255, temp_end: 225 }, applied: { pa: 'PLA', temp: 'PETG' } };
  const values = initialValues(saved, tower);
  assert.deepEqual([values.temp_start, values.temp_end], [225, 195]);
});

test('a temperature handed over from the tower page survives the load', () => {
  const saved = { values: { material: 'PLA', hotend_temp: 205 }, applied: { pa: 'PLA', temp: 'PLA' } };
  assert.equal(initialValues(saved, pa).hotend_temp, 205);
});

test('each page keeps its own file name and ignores stored values it cannot use', () => {
  const saved = { values: { filename: 'pa run', temp_filename: 'tower run', firmware: 'nonsense', bed_x: 'wide' } };
  assert.equal(initialValues(saved, pa).filename, 'pa run');
  const values = initialValues(saved, tower);
  assert.deepEqual([values.filename, values.firmware, values.bed_x], ['tower run', 'klipper', Tower.DEFAULTS.bed_x]);
});

test('the settings each page calls its own are the ones the other page\'s presets lack', () => {
  for (const name of Object.keys(PA.MATERIALS)) {
    const paKeys = Object.keys(PA.MATERIALS[name].set);
    const towerKeys = Object.keys(Tower.MATERIALS[name].set);
    assert.deepEqual(paKeys.filter((k) => !towerKeys.includes(k)), pa.presetOwn, name);
    assert.deepEqual(towerKeys.filter((k) => !paKeys.includes(k)), tower.presetOwn, name);
  }
});

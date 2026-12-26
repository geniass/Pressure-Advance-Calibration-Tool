/**
 * Pressure Advance Calibration Pattern
 * Copyright (C) 2019 Sineos [https://github.com/Sineos]
 * Copyright (C) 2022 AndrewEllis93 [https://github.com/AndrewEllis93]
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * Modified 2026: the g-code generation code from upstream
 * `pressure_linear_advance.js`, with the form handling removed. Every setting
 * always applies (upstream ignored some unless "Advanced Mode" was ticked).
 * `test/parity.test.js` checks the printed moves against the upstream script.
 */
const PAGenerator = (function () {
'use strict';

const PA_round = -4;
const Z_round = -3;
const XY_round = -4;
const EXT_round = -5;

const GLYPH_PADDING_HORIZONTAL = 1;
const GLYPH_PADDING_VERTICAL = 1;

const ENCROACHMENT = 1/3;

const State = {
  cur_x: 0.0,
  cur_y: 0.0,
  cur_z: 0.0,
  retracted: false,
  hopped: false,
  pa_script: "",
};

const START_GCODES = {
  klipper: `
    PRINT_START ; Start macro
    ; START_PRINT ; Start macro (alternate / official start macro name)
  `,
  rrf3: `
    G28                 ; Home all axes
    G90                 ; Absolute XYZ
    G1 Z5 F100          ; Z raise
    M190 S[BED_TEMP]    ; Set & wait for bed temp.
    M109 S[HOTEND_TEMP] ; Set & wait for hotend temp.
    G32                 ; Run bed.g macro
    G28 Z               ; Home Z
  `,
  marlin1_1_9: `
    G28                 ; Home all axes
    G90                 ; Absolute XYZ
    G1 Z5 F100          ; Z raise
    M190 S[BED_TEMP]    ; Set & wait for bed temp
    M109 S[HOTEND_TEMP] ; Set & wait for hotend temp
    ;G29                ; Auto bed leveling
  `,
  marlin1_1_8: `
    G28                 ; Home all axes
    G90                 ; Absolute XYZ
    G1 Z5 F100          ; Z raise
    M190 S[BED_TEMP]    ; Set & wait for bed temp
    M109 S[HOTEND_TEMP] ; Set & wait for hotend temp
    ;G29                ; Auto bed leveling
  `,
};

const END_GCODES = {
  klipper: `PRINT_END ; End macro. Change name to match yours`,
  rrf3: `M0 ; Stop`,
  marlin1_1_9: `M501 ; Load settings from EEPROM (to restore previous values)`,
  marlin1_1_8: `M501 ; Load settings from EEPROM (to restore previous values)`,
};

const Settings = {
  acceleration: 750,
  acceleration_enable: false,
  anchor_layer_line_ratio: 140,
  anchor_option: "anchor_frame",
  anchor_perimeters: 4,
  bed_shape: "Rect",
  bed_temp: 60,
  bed_x: 200,
  bed_y: 200,
  corner_angle: 90,
  echo: true,
  end_gcode: "",
  ext_mult: 0.98,
  extruder_name: "",
  fan_speed: 100,
  fan_speed_firstlayer: 0,
  filament_diameter: 1.75,
  firmware: "klipper",
  fw_retract: false,
  height_firstlayer: 0.25,
  height_layer: 0.2,
  hotend_temp: 200,
  line_ratio: 112.5,
  lineno_no_leading_zero: false,
  nozzle_diameter: 0.4,
  num_layers: 4,
  origin_center: false,
  pa_end: 0.08,
  pa_smooth: false,
  pa_start: 0,
  pa_step: 0.005,
  pattern_spacing: 2,
  print_dir: 0,
  retract_dist: 0.5,
  speed_firstlayer: 30,
  speed_perimeter: 100,
  speed_retract: 35,
  speed_travel: 120,
  speed_unretract: 35,
  start_gcode: "",
  start_gcode_no_heating: false,
  start_gcode_no_homing: false,
  tool_index: 0,
  use_lineno: true,
  wall_count: 3,
  wall_side_length: 30.0,
  zhop_enable: true,
  zhop_height: 0.1,


  startGCode(replace = false) {
    let gcode = this.start_gcode
      ? this.start_gcode
      : START_GCODES[this.firmware];

    // Dedent text block if needed
    gcode = gcode.replace(/^\n/, "");
    let match = gcode.match(/^\s+/);
    if (match) {
      gcode = gcode.replace(new RegExp("^" + match[0], "gm"), "");
    }

    // The heating commands below are inserted after a G28 line by matching its
    // line break, so a G28 on the last line needs one. Upstream omits this.
    if (!gcode.endsWith("\n")) {
      gcode += "\n";
    }

    // Return early if placeholders don't need to be replaced
    if (!replace) {
      return gcode;
    }

    // Remove 0 temps
    gcode = gcode.replace(/M104 S0.*?\n/g, "");
    gcode = gcode.replace(/M140 S0.*?\n/g, "");
    gcode = gcode.replace(/M109 S0.*?\n/g, "");
    gcode = gcode.replace(/M190 S0.*?\n/g, "");

    // Add M109 / M190 if user didn't add & didn't opt out
    if (!this.start_gcode_no_heating) {
      if (!gcode.match(/\[HOTEND_TEMP\]/g)) {
        if (!gcode.match(/G28(?! Z)/gm)) {
          // If user does not have a G28
          gcode = `M109 S[HOTEND_TEMP] ; Set & wait for hotend temp\n${gcode}`; // Prepend. Variable will get replaced below
        } else {
          gcode = gcode.replace(
            /G28(?! Z).*?\n/gm,
            `$&M109 S[HOTEND_TEMP] ; Set & wait for hotend temp\n`
          ); // Insert below user's G28 instead. Variable will get replaced below
        }
      }
      if (!gcode.match(/\[BED_TEMP\]/g)) {
        if (!gcode.match(/G28(?! Z)/gm)) {
          // If user does not have a G28
          gcode = `M190 S[BED_TEMP] ; Set & wait for bed temp\n${gcode}`; // Prepend. Variable will get replaced below
        } else {
          gcode = gcode.replace(
            /G28(?! Z).*?\n/gm,
            `$&M190 S[BED_TEMP] ; Set & wait for bed temp\n`
          ); // Insert below user's G28 instead. Variable will get replaced below
        }
      }
    }

    // Prepend G28 if user didn't add & didn't opt out
    if (!this.start_gcode_no_homing) {
      if (!gcode.match(/G28(?! Z)/gm)) {
        gcode = `G28 ; Home all axes\n${gcode}`;
      }
    }

    // Replace user variables/placeholders with real values
    return (
      gcode
        .replace(/\[HOTEND_TEMP\]/g, this.hotend_temp)
        .replace(/\[BED_TEMP\]/g, this.bed_temp)
        .replace(/\[EXTRUDER_NAME\]/g, this.extruder_name)
        .replace(/\[TOOL_INDEX\]/g, this.tool_index)

        // PS / SS native variables
        .replace(/{first_layer_temperature.*?}/g, this.hotend_temp)
        .replace(/\[first_layer_temperature.*?\]+/g, this.hotend_temp) // will also match nested variables like "[first_layer_temperature[initial_extruder]]"
        .replace(/{first_layer_bed_temperature.*?}/g, this.bed_temp)
        .replace(/\[first_layer_bed_temperature.*?\]+/g, this.bed_temp)
        .replace(/{chamber_temperature.*?}/g, 0)
        .replace(/\[chamber_temperature.*?\]+/g, 0)

        // OrcaSlicer native variables
        .replace(/{nozzle_temperature_initial_layer.*?}/g, this.hotend_temp)
        .replace(/\[nozzle_temperature_initial_layer.*?\]+/g, this.hotend_temp)
        .replace(/{bed_temperature_initial_layer_single.*?}/g, this.bed_temp)
        .replace(/\[bed_temperature_initial_layer_single.*?\]+/g, this.bed_temp)
        //.replace(/{chamber_temperature.*?}/g, 0) // same as PS/SS, no need to replace again
        //.replace(/\[chamber_temperature.*?\]+/g, 0) // same as PS/SS, no need to replace again

        // Cura native variables
        .replace(/{material_print_temperature.*?}/g, this.hotend_temp)
        .replace(/{material_bed_temperature.*?}/g, this.bed_temp)
        .replace(/{build_volume_temperature.*?}/g, 0)

        .trim()
    );
  },

  endGCode() {
    let gcode = this.end_gcode ? this.end_gcode : END_GCODES[this.firmware];

    return gcode.trim();
  },

  /**
   * Getters for calculated properties
   */

  /**
   * Helper to determine handle Marlin specific macros
   * @returns string
   */

  bedX() {
    return this.bed_x;
  },

  bedY() {
    if (this.bed_shape === "Round") {
      return this.bedX();
    }

    return this.bed_y;
  },

  originCenter() {
    if (this.bed_shape === "Round") {
      return true;
    }

    return this.origin_center;
  },

  numLayers() {

    return this.num_layers;
  },

  wallCount() {

    return this.wall_count;
  },

  wallSideLength() {

    return this.wall_side_length;
  },

  patternSpacing() {

    return this.pattern_spacing;
  },

  cornerAngle() {

    return this.corner_angle;
  },

  printDir() {

    return this.print_dir;
  },

  // Upstream returns `extruder_name_enable` here, so a non-zero tool index
  // never reached the M900 / M572 / M106 lines. This returns the index.
  toolIndex() {
    return this.tool_index;
  },

  lineRatio() {

    return this.line_ratio;
  },

  lineRatioAnchor() {

    return this.anchor_layer_line_ratio;
  },
  anchorPerimeters() {

    return this.anchor_perimeters;
  },
  fwRetract() {

    return this.fw_retract;
  },
  useLineNo() {

    return this.use_lineno;
  },
  lineNoNoLeadingZero() {

    return this.lineno_no_leading_zero;
  },
  showLcd() {

    return this.echo;
  },
  paSmooth() {

    return this.pa_smooth;
  },

  // Speed settings
  speedFirstLayer() {
    return this.speed_firstlayer * 60;
  },
  speedPerimeter() {
    return this.speed_perimeter * 60;
  },
  speedTravel() {
    return this.speed_travel * 60;
  },
  speedRetract() {
    return this.speed_retract * 60;
  },
  speedUnretract() {
    return this.speed_unretract * 60;
  },
  extruderName() {
    return this.extruder_name.trim();
  },

  numPatterns() {
    return Math.round((this.pa_end - this.pa_start) / this.pa_step + 1);
  },
  // Line widths
  lineWidth() {
    return (this.nozzle_diameter * this.lineRatio()) / 100;
  },
  lineWidthAnchor() {
    return (this.nozzle_diameter * this.lineRatioAnchor()) / 100;
  },
  // Line spacings
  lineSpacing() {
    // from slic3r documentation: spacing = extrusion_width - layer_height * (1 - PI/4)
    return this.lineWidth() - this.height_layer * (1 - Math.PI / 4);
  },
  lineSpacingAnchor() {
    // from slic3r documentation: spacing = extrusion_width - layer_height * (1 - PI/4)
    return this.lineWidthAnchor() - this.height_firstlayer * (1 - Math.PI / 4);
  },
  lineSpacingAngle() {
    return this.lineSpacing() / Math.sin(toRadians(this.cornerAngle()) / 2);
  },

  // Dimensions
  centerX() {
    return this.originCenter() ? 0 : this.bedX() / 2;
  },
  centerY() {
    return this.originCenter() ? 0 : this.bedY() / 2;
  },
  objectSizeX() {
    let size = Math.round10(
      this.numPatterns() * ((this.wallCount() - 1) * this.lineSpacingAngle()) +
        (this.numPatterns() - 1) * (this.patternSpacing() + this.lineWidth()) +
        Math.cos(toRadians(this.cornerAngle()) / 2) * this.wallSideLength(),
      XY_round
    );

    // frame is grown to the right with anchor frame enabled,
    // to prevent last pattern from running over it
    if (this.anchor_option === "anchor_frame") {
      size += this.lineSpacingAnchor() * this.anchorPerimeters();
    }

    return size; // TODO: Needs be put back somewhere in the gcode generation + this.patternShift();
  },
  objectSizeY() {
    // hypotenuse of given angle
    let size = Math.round10(
      2 * (Math.sin(toRadians(this.cornerAngle()) / 2) * this.wallSideLength()),
      XY_round
    );
    size +=
      getMaxNumberingHeight(this.lineNoNoLeadingZero()) +
      GLYPH_PADDING_VERTICAL * 2 +
      this.lineWidthAnchor();

    return size;
  },
  frameSizeY() {
    return (
      Math.sin(toRadians(this.cornerAngle() / 2)) * this.wallSideLength() * 2
    );
  },
  patternStartX() {
    return this.centerX() - (this.objectSizeX() + this.patternShift()) / 2;
  },
  patternStartY() {
    return this.centerY() - this.objectSizeY() / 2;
  },
  patternShift() {
    if (!this.useLineNo()) {
      return 0;
    }

    let shift =
      this.centerX() -
      this.objectSizeX() / 2 -
      this.glyphStartX() +
      GLYPH_PADDING_HORIZONTAL;
    if (shift > 0) {
      return shift + this.lineWidthAnchor() / 2;
    }
    return 0;
  },

  printSizeX() {
    return this.objectSizeX() + this.patternShift();
  },
  printSizeY() {
    return this.objectSizeY();
  },
  // Calculated properties used for line numbers
  // TODO: Might need conditional returns
  glyphStartX() {
    if (!this.useLineNo()) {
      return 0.0;
    }
    return (
      this.centerX() -
      this.objectSizeX() / 2 +
      (((this.wallCount() - 1) / 2) * this.lineSpacingAngle() - 2)
    );
  },
  glyphEndX() {
    return (
      this.centerX() -
      this.objectSizeX() / 2 +
      (this.numPatterns() - 1) * (this.patternSpacing() + this.lineWidth()) +
      (this.numPatterns() - 1) *
        ((this.wallCount() - 1) * this.lineSpacingAngle()) +
      4
    );
  },
  glyphTabMaxX() {
    return (
      this.glyphEndX() + GLYPH_PADDING_HORIZONTAL + this.lineWidthAnchor() / 2
    );
  },

  // real world print size, accounting for rotation and line widths.
  // this is just used to ensure it will fit on the print bed during input validation
  // actual gcode rotation is done during gcode generation
  fitWidth() {
    // actual size is technically + one line width in each direction,
    // as it squishes outwards
    // this is probably overkill
    let width = this.printSizeX() + this.lineWidth();
    return (
      Math.abs(this.printSizeX() * Math.cos(toRadians(this.printDir()))) +
      Math.abs(this.printSizeY() * Math.sin(toRadians(this.printDir())))
    ); // rotate by PRINT_DIR
  },
  fitHeight() {
    let height = this.printSizeY() + this.lineWidth();
    return (
      Math.abs(this.printSizeX() * Math.sin(toRadians(this.printDir()))) +
      Math.abs(this.printSizeY() * Math.cos(toRadians(this.printDir())))
    );
  },
};

let config = Object.create(Settings);
let state = Object.create(State)

/**
 * Settings with every derived-geometry method available, for callers that
 * need print size or pattern count without generating g-code.
 */
function resolve(values) {
  return Object.assign(Object.create(Settings), values);
}

/**
 * @param {object} values overrides for the defaults in `Settings`
 * @param {Date} now timestamp written to the header comment
 * @returns {string} the complete g-code file
 */
function generate(values, now = new Date()) {
  config = resolve(values);
  state = Object.create(State)

  let basicSettings = {
    'anchorLineWidth': config.lineWidthAnchor(),
    'anchorPerimeters': config.anchorPerimeters(),
    'centerX': config.centerX(),
    'centerY': config.centerY(),
    'encroachment': ENCROACHMENT,
    'extMult': config.ext_mult,
    'extruderName': config.extruderName(),
    'filamentDiameter': config.filament_diameter,
    'firstLayerHeight': config.height_firstlayer,
    'firstLayerSpeed': config.speedFirstLayer(),
    'fwRetract': config.fwRetract(),
    'layerHeight': config.height_layer,
    'lineWidth': config.lineWidth(),
    'moveSpeed': config.speedTravel(),
    'numPatterns': config.numPatterns(),
    'paEnd': config.pa_end,
    'paStart': config.pa_start,
    'paStep': config.pa_step,
    'paSmooth': config.paSmooth(),
    'perimSpeed': config.speedPerimeter(),
    'printDir': config.printDir(),
    'retractDist': config.retract_dist,
    'retractSpeed': config.speedRetract(),
    'unretractSpeed': config.speedUnretract(),
    'zhopEnable': config.zhop_enable,
    'zhopHeight': config.zhop_height,
  };


  state.pa_script = buildHeader(config, now);


state.pa_script += `\
;
; Prepare printing
;
${(config.firmware == 'klipper' && config.extruderName() !== '' ? `ACTIVATE_EXTRUDER EXTRUDER=${config.extruderName()} ; Activate extruder\n`: '')}\
${(config.firmware != 'klipper' && config.tool_index != 0 ? `T${config.tool_index} ; Activate extruder\n`: '')}\
${config.startGCode(true)}
G21 ; Millimeter units
G90 ; Absolute XYZ
M83 ; Relative E
G92 E0 ; Reset extruder distance
;
;  Begin printing
;
M106 S${Math.round(config.fan_speed_firstlayer * 2.55)} ${(config.firmware.includes('marlin') && config.tool_index != 0 ? ` P${config.tool_index} ` : '')}; Set fan speed
`;

if (config.acceleration_enable){
  if (config.firmware === 'klipper') {
    state.pa_script += `SET_VELOCITY_LIMIT ACCEL=${config.acceleration} ; Set printing acceleration\n`
  } else {
    state.pa_script += `M204 P${config.acceleration} ; Set printing acceleration\n`
  }
}

  // Move to layer height
  state.pa_script += retract('-', basicSettings, {hop: false}) +
                    moveToZ(5, basicSettings, {comment: 'Z raise'}) +
                    moveTo(config.patternStartX(), config.patternStartY(), basicSettings, {retract:false, hop:false, comment: 'Move to start position'}) +
                    moveToZ(config.height_firstlayer, basicSettings, {comment: 'Move to start layer height'}) +
                    retract('+', basicSettings, {hop: false})

  // Set initial PA             
  if (config.firmware == 'klipper'){
    state.pa_script += `SET_PRESSURE_ADVANCE ${(config.paSmooth() ? `SMOOTH_TIME=` : `ADVANCE=`)}${Math.round10(config.pa_start, PA_round)} ${(config.extruderName() != '' ? `EXTRUDER=${config.extruderName()} ` : '')}; Set pressure advance to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
  }
  else if (config.firmware == 'marlin1_1_8' || config.firmware == 'marlin1_1_9'){
    state.pa_script += `M900 K${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `T${config.toolIndex()} ` : '')}; Set linear advance k factor to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 LA ${Math.round10(config.pa_start, PA_round)}\n`}
  }
  else if (config.firmware == 'rrf3'){
    state.pa_script += `M572 S${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `D${config.toolIndex()} ` : '')}; Set pressure advance to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
  }

  // create anchor + line numbering frame if selected
  if (config.anchor_option == 'anchor_frame'){
    state.pa_script += drawBox(config.patternStartX(), config.patternStartY(), config.printSizeX(), config.frameSizeY(), basicSettings);

    if (config.useLineNo()){ // create tab for numbers                                        // Set to <1 for extra overlap
      state.pa_script += drawBox(config.patternStartX(), (config.patternStartY() + config.frameSizeY() + (config.lineSpacingAnchor() * 1)), config.glyphTabMaxX() - config.patternStartX(), getMaxNumberingHeight(config.lineNoNoLeadingZero()) + config.lineSpacingAnchor() + GLYPH_PADDING_VERTICAL * 2, basicSettings, {fill: true, num_perims: config.anchorPerimeters()});
    }
  }
  else if (config.anchor_option == 'anchor_layer'){
    state.pa_script += drawBox(config.patternStartX(), config.patternStartY(), config.printSizeX(), config.frameSizeY(), basicSettings, {fill: true, num_perims: config.anchorPerimeters()});

    if (config.useLineNo()){ // create tab for numbers                                        // Set to <1 for extra overlap
      state.pa_script += drawBox(config.patternStartX(), (config.patternStartY() + config.frameSizeY() + (config.lineSpacingAnchor() * 1)), config.glyphTabMaxX() - config.patternStartX(), getMaxNumberingHeight(config.lineNoNoLeadingZero()) + config.lineSpacingAnchor() + GLYPH_PADDING_VERTICAL * 2, basicSettings, {fill: true});
    }
  }

  // draw PA pattern
  for (let i = (config.anchor_option == 'anchor_layer' ? 1 : 0); i < config.numLayers() ; i++){ // skip first layer if using full anchor layer

    if (i == 1){ // set new fan speed after first layer
      state.pa_script += `M106 S${Math.round(config.fan_speed * 2.55)} ${(config.firmware.includes('marlin') && config.toolIndex() != 0 ? ` P${config.toolIndex()} ` : '')}; Set fan speed\n`
    }

    state.pa_script += moveToZ((i * config.height_layer) + config.height_firstlayer, basicSettings, {comment: 'Move to layer height'});

    // line numbering, if selected
    if (config.useLineNo()){
      if ((config.anchor_option != 'no_anchor' && i == 1) || (config.anchor_option == 'no_anchor' && i == 0)){
                 
        if (config.firmware == 'klipper'){
          state.pa_script += `SET_PRESSURE_ADVANCE ${(config.paSmooth() ? `SMOOTH_TIME=` : `ADVANCE=`)}${Math.round10(config.pa_start, PA_round)} ${(config.extruderName() != '' ? `EXTRUDER=${config.extruderName()} ` : '')}; Set pressure advance to start value for numbering\n`;
          if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
        }
        else if (config.firmware == 'marlin1_1_8' || config.firmware == 'marlin1_1_9'){
          state.pa_script += `M900 K${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `T${config.toolIndex()} ` : '')}; Set linear advance k factor to start value for numbering\n`;
          if (config.showLcd()){state.pa_script += `M117 LA ${Math.round10(config.pa_start, PA_round)}\n`}
        }
        else if (config.firmware == 'rrf3'){
          state.pa_script += `M572 S${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `D${config.toolIndex()} ` : '')}; Set pressure advance to start value for numbering\n`;
          if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
        }

        for (let j = 0; j < config.numPatterns(); j++){
          if (j % 2 == 0){ // glyph on every other line
            let THIS_GLYPH_START_X = config.patternStartX() +
                (j * (config.patternSpacing() + config.lineWidth())) +
                (j * ((config.wallCount() - 1) * config.lineSpacingAngle())); // this aligns glyph starts with first pattern perim
            THIS_GLYPH_START_X += (((config.wallCount() - 1) / 2) * config.lineSpacingAngle()) -2; // shift glyph center to middle of pattern walls. 2 = half of glyph
            THIS_GLYPH_START_X += config.patternShift() // adjust for pattern shift

            state.pa_script += drawNumber(THIS_GLYPH_START_X, (config.patternStartY() + config.frameSizeY() + GLYPH_PADDING_VERTICAL + config.lineWidth()), basicSettings, Math.round10((config.pa_start + (j * config.pa_step)), PA_round), config.lineNoNoLeadingZero());
          }
        }
      }
    }

    let TO_X = config.patternStartX() + config.patternShift(),
        TO_Y = config.patternStartY(),
        SIDE_LENGTH = config.wallSideLength();

    if (i == 0 && config.anchor_option == 'anchor_frame'){ // if printing first layer with a frame, shrink to fit inside frame
      let SHRINK = (config.lineSpacingAnchor() * (config.anchorPerimeters() - 1) + (config.lineWidthAnchor() * (1 - ENCROACHMENT))) / Math.sin(toRadians(config.cornerAngle()) / 2);
      SIDE_LENGTH = config.wallSideLength() - SHRINK;
      TO_X += SHRINK * Math.sin(toRadians(90) - toRadians(config.cornerAngle()) / 2);
      TO_Y += config.lineSpacingAnchor() * (config.anchorPerimeters() - 1) + (config.lineWidthAnchor() * (1 - ENCROACHMENT));
    }

    let INITIAL_X = TO_X,
        INITIAL_Y = TO_Y;

    // move to start xy
    state.pa_script += moveTo(TO_X, TO_Y, basicSettings, {comment: 'Move to pattern start\n'})

    for (let j = 0; j < config.numPatterns(); j++){
      // increment pressure advance
      if (config.firmware == 'klipper'){
        state.pa_script += `SET_PRESSURE_ADVANCE ${(config.paSmooth() ? `SMOOTH_TIME=` : `ADVANCE=`)}${Math.round10(config.pa_start + (j * config.pa_step), PA_round)} ${(config.extruderName() != '' ? `EXTRUDER=${config.extruderName()} ` : '')}; Set pressure advance\n`;
        if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start + (j * config.pa_step), PA_round)}\n`}
      }
      else if (config.firmware == 'marlin1_1_8' || config.firmware == 'marlin1_1_9'){
        state.pa_script += `M900 K${Math.round10(config.pa_start + (j * config.pa_step), PA_round)} ${(config.toolIndex() != 0 ? `T${config.toolIndex()} ` : '')}; Set linear advance k factor\n`;
        if (config.showLcd()){state.pa_script += `M117 LA ${Math.round10(config.pa_start + (j * config.pa_step), PA_round)}\n`}
      }
      else if (config.firmware == 'rrf3'){
        state.pa_script += `M572 S${Math.round10(config.pa_start + (j * config.pa_step), PA_round)} ${(config.toolIndex() != 0 ? `D${config.toolIndex()} ` : '')}; Set pressure advance\n`;
        if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start + (j * config.pa_step), PA_round)}\n`}
      }

      for (let k = 0; k < config.wallCount() ; k++){
        TO_X += (Math.cos(toRadians(config.cornerAngle()) / 2) * SIDE_LENGTH);
        TO_Y += (Math.sin(toRadians(config.cornerAngle()) / 2) * SIDE_LENGTH);
        state.pa_script += drawLine(TO_X, TO_Y, basicSettings, {'height': (i == 0 ? config.height_firstlayer : config.height_layer), 'speed': (i == 0 ? config.speedFirstLayer() : config.speedPerimeter()), comment: 'Print pattern wall'});

        TO_X -= Math.cos(toRadians(config.cornerAngle()) / 2) * SIDE_LENGTH;
        TO_Y += Math.sin(toRadians(config.cornerAngle()) / 2) * SIDE_LENGTH;
        state.pa_script += drawLine(TO_X, TO_Y, basicSettings, {'height': (i == 0 ? config.height_firstlayer : config.height_layer), 'speed': (i == 0 ? config.speedFirstLayer() : config.speedPerimeter()), comment: 'Print pattern wall'});

        TO_Y = INITIAL_Y;
        switch (true){
          case k != config.wallCount() - 1:  // perims not done yet. move to next perim
            TO_X += config.lineSpacingAngle();
            state.pa_script += moveTo(TO_X, TO_Y, basicSettings, {comment: 'Move to start next pattern wall'});
            break;
          case j != config.numPatterns() - 1: // patterns not done yet. move to next pattern
            TO_X += (config.patternSpacing() + config.lineWidth());
            state.pa_script += moveTo(TO_X, TO_Y, basicSettings, {comment: 'Move to next pattern'});
            break;
          case i != config.numLayers() - 1: // layers not done yet. move back to start
            TO_X = INITIAL_X;
            state.pa_script += moveTo(TO_X, TO_Y, basicSettings, {comment: 'Move back to start position'});
            break;
          default:  // everything done. break
            break;
        }
      }
    }
  }

  if (config.firmware == 'klipper'){
    state.pa_script += `SET_PRESSURE_ADVANCE ${(config.paSmooth() ? `SMOOTH_TIME=` : `ADVANCE=`)}${Math.round10(config.pa_start, PA_round)} ${(config.extruderName() != '' ? `EXTRUDER=${config.extruderName()} ` : '')}; Set pressure advance back to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
  }
  else if (config.firmware == 'marlin1_1_8' || config.firmware == 'marlin1_1_9'){
    state.pa_script += `M900 K${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `T${config.toolIndex()} ` : '')}; Set linear advance k factor back to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 LA ${Math.round10(config.pa_start, PA_round)}\n`}
  }
  else if (config.firmware == 'rrf3'){
    state.pa_script += `M572 S${Math.round10(config.pa_start, PA_round)} ${(config.toolIndex() != 0 ? `D${config.toolIndex()} ` : '')}; Set pressure advance back to start value\n`;
    if (config.showLcd()){state.pa_script += `M117 PA ${Math.round10(config.pa_start, PA_round)}\n`}
  }
  state.pa_script += retract('-', basicSettings) +
               moveToZ(state.cur_z + 5, basicSettings, {comment: 'Z raise'}) +`\
M104 S0 ; Turn off hotend
M140 S0 ; Turn off bed
M107    ; Turn off fan
;
; End G-code
;
${config.endGCode()}
;
; FINISH
;
`;

  return state.pa_script;
}

function getMaxNumberingHeight(removeLeadingZeroes = false){
  let sNumber = '',
      maxHeight = 0,
      curHeight = 0;

  for (let i = 0; i < config.numPatterns() ; i++){
    if (i % 2 == 0){
      curHeight = 0
      sNumber = (Math.round10((config.pa_start + (i * config.pa_step)), PA_round)).toString()
      if (removeLeadingZeroes){sNumber = sNumber.replace(/^0+\./, '.')}
      for (let j = 0; j < sNumber.length; j ++){
        if (!(sNumber.charAt(j) === '1' || sNumber.charAt(j) === '.')) {
          curHeight += 3 // glyph spacing
        }
      }
      if (curHeight > maxHeight){maxHeight = curHeight}
    }
  }
  return maxHeight;
}

// create digits for line numbering
function drawNumber(startX, startY, basicSettings, value, removeLeadingZeroes = false) {
  let glyphSegLength = 2,
      glyphDotSize = 0.75,
      glyphSpacing = 3.0,
      totalSpacing = 0,
      glyphString = '',
      sNumber = value.toString(),
      glyphSeg = {
        '1': ['bl','right','right'],
        '2': ['bl','up','right','down','right','up'],
        '3': ['bl','up','right','down','mup','right','down'],
        '4': ['ul','right','right','mleft','down','left'],
        '5': ['ul','down','right','up','right','down'],
        '6': ['ul','down','right','right','up','left','down'],
        '7': ['bl','up','right','right'],
        '8': ['bl','right','right','up','left','left','down','mright','up'],
        '9': ['br','up','left','left','down','right','up'],
        '0': ['bl','right','right','up','left','left','down'],
        '.': ['br','dot']
      };

  if (removeLeadingZeroes){sNumber = sNumber.replace(/^0+\./, '.')}

  for (let i = 0, len = sNumber.length; i < len; i += 1) { // loop through string chars
    for (let key in glyphSeg[sNumber.charAt(i)]) { // loop through segments corresponding to current char
      if(glyphSeg[sNumber.charAt(i)].hasOwnProperty(key)) {
        switch (true){
          case glyphSeg[sNumber.charAt(i)][key] === 'bl' :
            glyphString += moveTo(startX, startY + totalSpacing, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'br' :
            glyphString += moveTo(startX + glyphSegLength * 2, startY + totalSpacing, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'ul' :
            glyphString += moveTo(startX, startY + totalSpacing + glyphSegLength, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'ur' :
            glyphString += moveTo(startX + glyphSegLength * 2, startY + totalSpacing + glyphSegLength, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'up' :
            glyphString += drawLine(state.cur_x, state.cur_y + glyphSegLength, basicSettings, {'speed': basicSettings['firstLayerSpeed'], 'comment': 'Glyph: ' + sNumber.charAt(i)});
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'down' :
            glyphString += drawLine(state.cur_x, state.cur_y - glyphSegLength, basicSettings, {'speed': basicSettings['firstLayerSpeed'], 'comment': 'Glyph: ' + sNumber.charAt(i)});
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'right' :
            glyphString += drawLine(state.cur_x + glyphSegLength, state.cur_y,  basicSettings, {'speed': basicSettings['firstLayerSpeed'], 'comment': 'Glyph: ' + sNumber.charAt(i)});
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'left' :
            glyphString += drawLine(state.cur_x - glyphSegLength, state.cur_y, basicSettings, {'speed': basicSettings['firstLayerSpeed'], 'comment': 'Glyph: ' + sNumber.charAt(i)});
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'mup' :
            glyphString += moveTo(state.cur_x, state.cur_y + glyphSegLength, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'mdown' :
            glyphString += moveTo(state.cur_x, state.cur_y - glyphSegLength, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'mright' :
            glyphString += moveTo(state.cur_x + glyphSegLength, state.cur_y, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'mleft' :
            glyphString += moveTo(state.cur_x - glyphSegLength, state.cur_y, basicSettings);
            break;
          case glyphSeg[sNumber.charAt(i)][key] === 'dot' :
            glyphString += drawLine(state.cur_x - glyphDotSize, state.cur_y, basicSettings, {speed: basicSettings['firstLayerSpeed'], extMult: basicSettings['extMult'],comment: 'Glyph: .'});
        }
      }
    }
    if (sNumber.charAt(i) === '1' || sNumber.charAt(i) === '.') {
      totalSpacing += 1
    } else {
      totalSpacing += glyphSpacing
    }
  }
  return glyphString;
}

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/round
(function() {

  /**
   * Decimal adjustment of a number.
   *
   * @param {String}  type  The type of adjustment.
   * @param {Number}  value The number.
   * @param {Integer} exp   The exponent (the 10 logarithm of the adjustment base).
   * @returns {Number} The adjusted value.
   */

  function decimalAdjust(type, value, exp) {
    // If the exp is undefined or zero...
    if (typeof exp === 'undefined' || Number(exp) === 0) {
      return Math[type](value);
    }
    value = Number(value);
    exp = Number(exp);
    // If the value is not a number or the exp is not an integer...
    if (value === null || isNaN(value) || !(typeof exp === 'number' && exp % 1 === 0)) {
      return NaN;
    }
    // If the value is negative...
    if (value < 0) {
      return -decimalAdjust(type, -value, exp);
    }
    // Shift
    value = value.toString().split('e');
    value = Math[type](Number(value[0] + 'e' + (value[1] ? (Number(value[1]) - exp) : -exp)));
    // Shift back
    value = value.toString().split('e');
    return Number(value[0] + 'e' + (value[1] ? (Number(value[1]) + exp) : exp));
  }

  // Decimal round
  if (!Math.round10) {
    Math.round10 = function(value, exp) {
      return decimalAdjust('round', value, exp);
    };
  }
  // Decimal floor
  if (!Math.floor10) {
    Math.floor10 = function(value, exp) {
      return decimalAdjust('floor', value, exp);
    };
  }
  // Decimal ceil
  if (!Math.ceil10) {
    Math.ceil10 = function(value, exp) {
      return decimalAdjust('ceil', value, exp);
    };
  }
}());

// get the number of decimal places of a float
function getDecimals(num) {
  let match = (String(num)).match(/(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
  if (!match) {
    return num;
  }
  let decimalPlaces = Math.max(0, (match[1] ? match[1].length : 0) - (match[2] ? Number(match[2]) : 0));
  return decimalPlaces;
}

// convert degrees to radians
function toRadians(degrees){
  return degrees * (Math.PI / 180);
}

// return distance between two points
function getDistance(cur_x, cur_y, to_x, to_y){
  return Math.hypot((to_x - cur_x), (to_y - cur_y));
}

// print a line between current position and target
function drawLine(to_x, to_y, basicSettings, optional) {
  let ext = 0,
      length = 0,
      gcode = '';

  //handle optional function arguments passed as object
  let defaults = {
    extMult: basicSettings['extMult'],
    height: basicSettings['layerHeight'],
    lineWidth: basicSettings['lineWidth'],
    speed: basicSettings['perimSpeed'],
    comment: 'Print line'
  };
  let optArgs = Object.assign({}, defaults, optional);

  length = getDistance(state.cur_x, state.cur_y, to_x, to_y);

  let extArea = ((optArgs['lineWidth'] - optArgs['height']) * optArgs['height']) + (Math.PI * Math.pow((optArgs['height'] / 2), 2)) // cross sectional area of extrusion
  let vol = length * extArea // total volume of extrusion
  let filArea = Math.PI * Math.pow((basicSettings['filamentDiameter'] / 2), 2) // cross sectional area of filament
  ext = Math.round10((vol / filArea) * optArgs['extMult'], EXT_round) // volume to filament length

  gcode += `G1 X${Math.round10(rotateX(to_x, basicSettings['centerX'], to_y, basicSettings['centerY'], basicSettings['printDir']), XY_round)} Y${Math.round10(rotateY(to_x, basicSettings['centerX'], to_y, basicSettings['centerY'], basicSettings['printDir']), XY_round)} E${ext} F${optArgs['speed']} ; ${optArgs['comment']}\n`

  state.cur_x = to_x, // update global position vars
  state.cur_y = to_y;

  return gcode;
}

// move print head to coordinates
function moveTo(to_x, to_y, basicSettings, optional) {
  let gcode = '',
    distance = getDistance(state.cur_x, state.cur_y, to_x, to_y);

  let defaults = {
    comment: 'Move',
    hop: basicSettings['zhopEnable'],
    retract: true
  };
  let optArgs = Object.assign({}, defaults, optional);

  if (to_x != state.cur_x || to_y != state.cur_y){ // don't do anything if we're already there

    if(distance > 2 && optArgs['retract']){ // don't retract for travels under 2mm
      gcode += retract('-', basicSettings, {hop: optArgs['hop']}); //retract
    }
    gcode += `G0 X${Math.round10(rotateX(to_x, basicSettings['centerX'], to_y, basicSettings['centerY'], basicSettings['printDir']), XY_round)} Y${Math.round10(rotateY(to_x, basicSettings['centerX'], to_y, basicSettings['centerY'], basicSettings['printDir']), XY_round)} F${basicSettings['moveSpeed']} ; ${optArgs['comment']}\n`

    state.cur_x = to_x, // update global position vars
    state.cur_y = to_y;

    if(distance > 2 && optArgs['retract']){
      gcode += retract('+', basicSettings, {hop: optArgs['hop']});  //unretract
    }
  }

  return gcode;
}

function moveToZ(to_z, basicSettings, optional){
  let gcode = '';

  let defaults = {
    comment: 'Move to Z'
  };
  let optArgs = Object.assign({}, defaults, optional);

  gcode += `G0 Z${Math.round10(to_z, Z_round)} F${basicSettings['moveSpeed']} ; ${optArgs['comment']}\n`
  state.cur_z = to_z; // update global position var
  return gcode;
}

// create retract / un-retract gcode + zhop
function retract(dir, basicSettings, optional) {
  let gcode = '';

  let defaults = {
    hop: basicSettings['zhopEnable']
  };
  let optArgs = Object.assign({}, defaults, optional);

  if (dir === '-'){
    if (!state.retracted){
      if (basicSettings['fwRetract']){
        gcode += `G10 ; Retract\n`;
      } else {
        gcode += `G1 E-${Math.round10(basicSettings['retractDist'], EXT_round)} F${basicSettings['retractSpeed']} ; Retract\n`;
      }
      state.retracted = true
    }
    if (optArgs['hop'] && !state.hopped){
      gcode += `G1 Z${Math.round10((state.cur_z + basicSettings['zhopHeight']), Z_round)} F${basicSettings['moveSpeed']} ; Z hop\n`
      state.hopped = true
    }
  } else if (dir === '+') {
    if (state.hopped){ // always return hop on unretract
      gcode += `G1 Z${Math.round10(state.cur_z, Z_round)} F${basicSettings['moveSpeed']} ; Z hop return\n`
      state.hopped = false
    }
    if (state.retracted){
      if (basicSettings['fwRetract']){
        gcode += `G11 ; Un-retract\n`
      } else {
        gcode += `G1 E${Math.round10(basicSettings['retractDist'], EXT_round)} F${basicSettings['unretractSpeed']} ; Un-retract\n`
      }
      state.retracted = false
    }
  }

  return gcode;
}

// draw perimeter, move inwards, repeat
function drawBox(min_x, min_y, size_x, size_y, basicSettings, optional){
  let gcode = '',
      x = min_x,
      y = min_y,
      max_x = min_x + size_x,
      max_y = min_y + size_y;

  //handle optional function arguments passed as object
  let defaults = {
    fill: false,
    num_perims: basicSettings['anchorPerimeters'],
    height: basicSettings['firstLayerHeight'],
    lineWidth: basicSettings['anchorLineWidth'],
    speed: basicSettings['firstLayerSpeed'],
  };

  let optArgs = Object.assign({}, defaults, optional);

  let spacing = optArgs['lineWidth'] - optArgs['height'] * (1 - Math.PI / 4);

  // if number of perims exceeds size of box, reduce it to max
  let maxPerims = Math.min(
    // this is the equivalent of number of perims for concentric fill
    Math.floor(
      (size_x * Math.sin(toRadians(45))) / (spacing / Math.sin(toRadians(45)))
    ),
    Math.floor(
      (size_y * Math.sin(toRadians(45))) / (spacing / Math.sin(toRadians(45)))
    )
  );
  optArgs["num_perims"] = Math.min(optArgs["num_perims"], maxPerims);

  gcode += moveTo(min_x, min_y, basicSettings, {comment: 'Move to box start'});
  for (let i = 0; i < optArgs['num_perims'] ; i++){
    if (i != 0){ // after first perimeter, step inwards to start next perimeter
      x += spacing;
      y += spacing;
      gcode += moveTo(x, y, basicSettings, {comment: 'Step inwards to print next perimeter'})
    }
    // draw line up
    y += size_y - (i * spacing) * 2;
    gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Draw perimeter (up)'});
    // draw line right
    x += size_x - (i * spacing) * 2;
    gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Draw perimeter (right)'});
    // draw line down
    y -= size_y - (i * spacing) * 2;
    gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Draw perimeter (down)'});
    // draw line left
    x -= size_x - (i * spacing) * 2;
    gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Draw perimeter (left)'});
  }

  if (optArgs['fill']){
    const spacing_45 = spacing / Math.sin(toRadians(45)),
          xMinBound = min_x + ((spacing * (optArgs['num_perims'] - 1)) + (optArgs['lineWidth'] * (1 - basicSettings['encroachment']))),
          xMaxBound = max_x - ((spacing * (optArgs['num_perims'] - 1)) + (optArgs['lineWidth'] * (1 - basicSettings['encroachment']))),
          yMinBound = min_y + ((spacing * (optArgs['num_perims'] - 1)) + (optArgs['lineWidth'] * (1 - basicSettings['encroachment']))),
          yMaxBound = max_y - ((spacing * (optArgs['num_perims'] - 1)) + (optArgs['lineWidth'] * (1 - basicSettings['encroachment']))),
          xCount = Math.floor((xMaxBound - xMinBound) / spacing_45),
          yCount = Math.floor((yMaxBound - yMinBound) / spacing_45);

    let xRemainder = (xMaxBound - xMinBound) % spacing_45,
        yRemainder = (yMaxBound - yMinBound) % spacing_45;

    x = xMinBound
    y = yMinBound
    gcode += moveTo(x, y, basicSettings, {comment: 'Move to fill start'}) // move to start

    for (let i = 0; i < yCount + xCount + (xRemainder + yRemainder >= spacing_45 ? 1 : 0); i++){ // this isn't the most robust way, but less expensive than finding line intersections
      if (i < Math.min(yCount, xCount)){
        if (i % 2 == 0){
          x += spacing_45
          y = yMinBound
          gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step right
          y += (x - xMinBound)
          x = xMinBound
          gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print up/left
        } else {
          y += spacing_45
          x = xMinBound
          gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step up
          x += (y - yMinBound)
          y = yMinBound
          gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print down/right
        }
      } else if (i < Math.max(xCount,yCount)){
        if (xCount > yCount){ // if box is wider than tall
          if (i % 2 == 0){
            x += spacing_45
            y = yMinBound
            gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step right
            x -= yMaxBound - yMinBound
            y = yMaxBound
            gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print up/left
          } else {
            if (i == yCount){
              x += (spacing_45 - yRemainder)
              yRemainder = 0
            } else {
              x += spacing_45
            }
            y = yMaxBound
            gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step right
            x += yMaxBound - yMinBound
            y = yMinBound
            gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print down/right
          }
        } else { // if box is taller than wide
          if (i % 2 == 0){
            x = xMaxBound;
            if (i == xCount){
              y += (spacing_45 - xRemainder)
              xRemainder = 0
            } else {
              y += spacing_45
            }
            gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step up
            x = xMinBound
            y += xMaxBound - xMinBound
            gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print up/left
          } else {
            x = xMinBound
            y += spacing_45
            gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step up
            x = xMaxBound
            y -= xMaxBound - xMinBound
            gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print down/right
          }
        }
      } else {
        if (i % 2 == 0){
          x = xMaxBound;
          if (i == xCount){
            y += (spacing_45 - xRemainder)
          } else {
            y += spacing_45
          }
          gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step up
          x -= (yMaxBound - y)
          y = yMaxBound
          gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print up/left
        } else {
          if (i == yCount){
            x += (spacing_45 - yRemainder)
          } else {
            x += spacing_45
          }
          y = yMaxBound;
          gcode += moveTo(x, y, basicSettings, {speed: optArgs['speed']}) // step right
          y -= (xMaxBound - x)
          x = xMaxBound
          gcode += drawLine(x, y, basicSettings, {height: optArgs['height'], lineWidth: optArgs['lineWidth'], speed: optArgs['speed'], comment: 'Fill'}) // print down/right
        }
      }
    }
  }
  return gcode;
}

// rotate x around a defined center xm, ym
function rotateX(x, xm, y, ym, a) {
  a = toRadians(a); // Convert to radians
  let cos = Math.cos(a),
      sin = Math.sin(a);

  // Subtract midpoints, so that midpoint is translated to origin
  // and add it in the end again
  //let xr = (x - xm) * cos - (y - ym) * sin + xm; //CCW
  let xr = (cos * (x - xm)) + (sin * (y - ym)) + xm; //CW
  return xr;
}


// rotate y around a defined center xm, ym
function rotateY(x, xm, y, ym, a) {
  a = toRadians(a); // Convert to radians
  let cos = Math.cos(a),
      sin = Math.sin(a);

  // Subtract midpoints, so that midpoint is translated to origin
  // and add it in the end again
  //let yr = (x - xm) * sin + (y - ym) * cos + ym; //CCW
  let yr = (cos * (y - ym)) - (sin * (x - xm)) + ym; //CW
  return yr;
}

const DEFAULTS = Object.freeze(
  Object.fromEntries(
    Object.entries(Settings).filter(([, v]) => typeof v !== 'function')
  )
);

/** The pressure advance value of each pattern, in print order. */
function paValues(cfg) {
  const values = [];
  for (let i = 0; i < cfg.numPatterns(); i++) {
    values.push(Math.round10(cfg.pa_start + i * cfg.pa_step, PA_round));
  }
  return values;
}

/**
 * Header comment recording every setting as `key = value`, so a saved file
 * documents the run that produced it.
 */
function buildHeader(cfg, now) {
  const commented = (text) => text.replace(/^/gm, ';     ');
  const settings = Object.keys(DEFAULTS)
    .filter((key) => key !== 'start_gcode' && key !== 'end_gcode')
    .map((key) => `;  - ${key} = ${cfg[key]}`)
    .join('\n');

  return `\
; ### Pressure Advance / Linear Advance calibration pattern ###
;
; Pattern generator by Andrew Ellis [https://github.com/AndrewEllis93],
; based on the Marlin K-factor tool by Sineos [https://github.com/Sineos].
;
; Generated: ${now.toISOString()}
;
; Settings:
${settings}
;
; Start g-code:
${commented(cfg.startGCode(true))}
;
; End g-code:
${commented(cfg.endGCode())}
;
; Calculated:
;  - print size X = ${Math.round10(cfg.fitWidth(), -2)} mm
;  - print size Y = ${Math.round10(cfg.fitHeight(), -2)} mm
;  - patterns = ${cfg.numPatterns()}
;  - values = ${paValues(cfg).join(', ')}
`;
}

return { DEFAULTS, START_GCODES, END_GCODES, generate, resolve, paValues };
})();

if (typeof module !== 'undefined') {
  module.exports = PAGenerator;
}

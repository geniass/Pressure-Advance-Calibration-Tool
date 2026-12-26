# Pressure advance pattern

A rebuilt front end for [Ellis' Pressure Advance / Linear Advance Calibration Tool](https://ellis3dp.com/Pressure_Linear_Advance_Tool/).
The pattern and the g-code that prints it are unchanged. The form is reorganised and documented in place.

Open `index.html` in a browser. There is no build step and no server.

## What differs from the original

- Every setting has its explanation next to it. The guide's steps for reading the print and saving the value are on the page.
- Settings are grouped, and groups you rarely touch are collapsed with a one-line summary of what they hold.
- There is no "Advanced Mode". Every setting always applies. Upstream silently used defaults for some settings unless that box was ticked.
- Each setting changed from its default is marked and can be reset on its own.
- A material preset fills in the values its maker publishes. Sources are linked in the form and listed in `js/settings.js`.
- The file name is built from the settings that change the result, for example `PA_PETG_0-0.08x0.005_100mms_a3000_240C_n0.4_lh0.2.gcode`.
- The header comment of the file lists every setting as `key = value`.
- Print time and filament are estimated from the generated g-code, with the cost of one more layer.
- Settings save to the browser as you type.
- `toolIndex()` returns the tool index. Upstream returned a checkbox state, so a non-zero tool index never reached the `M900` / `M572` commands.
- Heating commands are added after a `G28` on the last line of custom start g-code. Upstream needs a line break after it.
- The check that the sweep is a whole number of steps works. Upstream's rounded the range to an integer first, so it passed any small range.

## Layout

- `js/generator.js`: the g-code generator, taken from upstream with the form handling removed.
- `js/settings.js`: setting groups, help text, material presets, validation, file name, print estimate.
- `js/app.js`: the page.
- `vendor/gcode-viewer.js`: the 3D preview, [aligator/gcode-viewer](https://github.com/aligator/gcode-viewer), as shipped by upstream.
- `test/upstream/pressure_linear_advance.js`: the unmodified upstream script, used as the reference in tests.

## Tests

`npm test` needs Node only. `test/parity.test.js` runs the unmodified upstream script in a sandbox and checks that the printed moves are identical for several setting combinations.

## Licence

GPL-3.0, as upstream. Copyright (C) 2019 Sineos, (C) 2022 Andrew Ellis.

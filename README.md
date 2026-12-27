# Pressure Advance Calibration Tool

A rebuilt front end for [Ellis' Pressure Advance / Linear Advance Calibration Tool](https://ellis3dp.com/Pressure_Linear_Advance_Tool/).
The printed pattern is the same. The form explains every setting in place, offers material presets, marks what you changed, and names the file after the settings used.

A second page generates a temperature tower: one band per nozzle temperature, each with a stringing gap, an overhang and a bridge. A third generates a retraction tower: two posts with a gap, in bands that step retraction distance, speed or Z hop. Both generators are this project's own, prompted by [Teaching Tech's calibration site](https://teachingtechyt.github.io/calibration.html#temp).

Use it at https://geniass.github.io/Pressure-Advance-Calibration-Tool/ or open `index.html` locally. There is no build step.

`npm test` checks the generated moves against the original script. It needs Node only.

## Licence

GPL-3.0-or-later, as the original. Copyright (C) 2019 Sineos, (C) 2022 Andrew Ellis.
The 3D preview is [aligator/gcode-viewer](https://github.com/aligator/gcode-viewer).

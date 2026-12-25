# Comparison Report

## Per-View Summary

| View | Size | MAE (RGB) | RMSE (RGB) | Void IoU |
|---|---|---:|---:|---:|
| W | 1920x1494 | 22.01 | 31.13 | 0.4557 |
| D | 1852x1441 | 31.86 | 40.97 | 0.0772 |
| P | 1852x1441 | 39.94 | 58.15 | 0.7918 |

## Landmark Reprojection

| View | Count | Median (px) | Max (px) |
|---|---:|---:|---:|
| W | 23 | 2.04 | 5.79 |
| D | 11 | 3.57 | 9.61 |
| P | 14 | 11.11 | 23.01 |

## Measured Colour Patches (§7)

| Patch | Target RGB | Render RGB | dRGB | Target B | Render B | dB | Status |
|---|---|---|---|---:|---:|---:|---|
| W void | [0, 0, 0] | [0, 0, 0] | [0, 0, 0] | 0 | 0 | +0 | PASS |
| W lower-left boards | [129, 102, 79] | [139, 104, 77] | [10, 2, -2] | 106 | 109 | +3 | PASS |
| W mid-floor | [70, 53, 34] | [76, 49, 30] | [6, -4, -4] | 55 | 54 | -1 | PASS |
| W rear runner | [55, 26, 19] | [53, 22, 12] | [-2, -4, -7] | 32 | 28 | -4 | PASS |
| W rear books | [35, 25, 18] | [35, 24, 13] | [0, -1, -5] | 27 | 25 | -2 | PASS |
| W stair | [18, 13, 8] | [15, 4, 1] | [-3, -9, -7] | 14 | 6 | -8 | PASS |
| W lower shade | [208, 157, 57] | [210, 146, 74] | [2, -11, 17] | 161 | 154 | -7 | PASS |
| W hot glass | [237, 65, 57] | [228, 78, 59] | [-9, 13, 2] | 104 | 109 | +5 | PASS |
| D seat leather | [71, 42, 19] | [75, 44, 23] | [4, 2, 4] | 46 | 49 | +3 | PASS |
| D upper sofa roll | [98, 60, 35] | [102, 62, 34] | [4, 2, -1] | 66 | 69 | +3 | PASS |
| D green shade | [4, 27, 1] | [5, 23, 4] | [1, -4, 3] | 20 | 18 | -2 | PASS |
| D open spread | [100, 93, 79] | [106, 85, 64] | [6, -8, -15] | 93 | 88 | -5 | PASS |
| P manuscript | [108, 87, 56] | [110, 87, 65] | [2, 0, 9] | 89 | 90 | +1 | PASS |
| P plaster | [42, 32, 20] | [46, 32, 22] | [4, 0, 2] | 33 | 34 | +1 | PASS |

## Failed Checks

- None

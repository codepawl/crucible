# Third-party notices

The camera solve in `src/camera-solve/` is a JavaScript port written for this package. These files follow the algorithms and the step order of OpenCV code:

- `sift.mjs` follows `modules/features2d/src/sift.simd.cpp`.
- `two-view.mjs` follows the essential-matrix RANSAC and pose-recovery code in `modules/calib3d` (`findEssentialMat`, `recoverPose`). `five-point.mjs` is written from the paper (Stewenius, Engels and Nister 2006, the 10 x 10 action-matrix solver), not from OpenCV's code.

OpenCV: Copyright (C) the OpenCV contributors (Intel Corporation, OpenCV Foundation, OpenCV Team and others). Licensed under the Apache License, Version 2.0 (OpenCV 4.5 and later). Source: https://github.com/opencv/opencv

```
Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

The full text of the Apache License, Version 2.0 is at https://www.apache.org/licenses/LICENSE-2.0.txt. The rest of this package is MIT licensed (see `package.json`).

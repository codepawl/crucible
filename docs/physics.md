# Recorded rigid-body physics

This optional addon uses Rapier 3D to bake collisions and joint motion into a timeline.
Scene playback can seek forward or backward without changing the simulation.
The main renderer does not need Rapier for playback.
Available from version `0.4.0`.
The library build exports it through `crucible/addons/physics` when using the npm alias.
Rapier is an optional peer dependency and remains outside the core and library archive.

```sh
npm install @dimforge/rapier3d-compat@0.21.0
```

Use a package-aware development server such as Vite to resolve the solver import.

```js
import { createPhysicsScene, planPhysicsScene } from 'crucible/addons/physics';

const definition = {
  gravity: [0, -9.81, 0],
  bodies: [
    { name: 'floor', type: 'fixed', translation: [0, -0.5, 0] },
    { name: 'box', type: 'dynamic', translation: [0, 3, 0] },
  ],
  colliders: [
    { name: 'floor', body: 'floor', shape: 'cuboid', halfExtents: [5, 0.5, 5] },
    { name: 'box', body: 'box', shape: 'cuboid', halfExtents: [0.5, 0.5, 0.5], mass: 1 },
  ],
  events: [{ tick: 120, body: 'box', impulse: [2, 4, 0] }],
};
const options = { frameCount: 601, timestep: 1 / 60, maxMemoryBytes: 64 * 1024 * 1024 };
const plan = planPhysicsScene(definition, options);
const physics = await createPhysicsScene(definition, options);
const bindings = physics.bindParts([{ body: 'box', part: boxPart }]);
const updatedParts = [boxPart];

function applyAnimation(time) {
  bindings.apply(time);
  renderer.updateParts(updatedParts);
}

applyAnimation(5);
applyAnimation(1); // A backward seek produces the same recorded pose.
physics.dispose();
```

`boxPart` is an existing Crucible part with a retained `Float32Array(16)` matrix.
The binding replaces its world translation and rotation while keeping its scale and matrix identity.
The physics body origin must match the visual part origin.
Multiple visual parts can bind to one body when they share that origin.
Visual offsets need separate parts or body definitions.

## Definition

Names must be nonempty and unique within each body, collider, or joint list.
References use body names.
Arrays follow their declared creation order.
Unknown properties fail validation instead of changing the simulation silently.
Inputs are copied before asynchronous initialization.

Bodies use `dynamic`, `fixed`, or `kinematic` types.
The default type is `dynamic`.
Each body accepts `translation` and `rotation` in world space.
Rotation uses a unit quaternion `[x, y, z, w]`.
Dynamic bodies also accept `linearVelocity`, `angularVelocity`, `linearDamping`, `angularDamping`, and boolean `ccd`.
Every dynamic body needs at least one collider.

## Damping and axis locks

A body can lose speed over time and can be held to chosen axes.
Both are dynamic-body options, in code and in a recipe `physics` body.

| Field | Meaning |
| --- | --- |
| `linearDamping`, `angularDamping` | 0 to 1000, in 1/s, default 0. Each step the speed is divided by `1 + damping * step`, so after `t` seconds it is about `exp(-damping * t)` of the start. A damping of 2 leaves about 14 percent after 1 s. |
| `lockTranslation: [x, y, z]` | Three booleans in the world frame. A `true` axis cannot move: gravity, pushes and a starting `linearVelocity` on it do nothing. |
| `lockRotation: [x, y, z]` | Three booleans about the world axes. A `true` axis cannot turn, and a starting `angularVelocity` on it is dropped. |

Locks work in the recorded bake and the live Rapier runtime.
The live Jolt adapter does not build them yet and refuses them with a message; use a prismatic or revolute joint to a fixed body there.
A lock of any other length, or with anything but booleans, fails with the value and an example.

## Gravity scale, sleep, margin and substeps

A body can feel more or less gravity, be kept awake, and the solver can step finer.
These options are in code only (the `physics` definition passed to `createPhysicsScene`, `prepareLivePhysics` and `createPhysicsSystem`).
A recipe `physics` section sent over MCP does not take them, because its tool schema lists the body fields and `scene_capabilities` does not name them.
Leave them out and a scene bakes the same bytes as before.

| Field | Meaning |
| --- | --- |
| `gravityScale` (body) | A number from -10 to 10, default 1, dynamic bodies only. The body feels the world `gravity` times this number: 0 floats, 2 falls twice as fast, a negative number rises. |
| `canSleep` (body) | Boolean, default `true`, dynamic bodies only. A body at rest goes to sleep and stops costing solver time; `false` keeps it awake. A sleeping body wakes when something touches it. |
| `margin` (collider) | Meters from 0 to 1, default 0. A contact skin: the collider stops that far from what it touches, so a ball with a 0.05 margin on the floor rests 0.05 above it. Rapier only. |
| `substeps` (definition) | Integer from 1 to 16, default 1. Each frame is solved as that many steps of `1 / substeps` of the time, which keeps a stiff stack or a fast body steadier. A bake with `substeps: 2` matches a bake at twice the frame rate. |

Gravity scale and sleep work in the recorded bake, the live Rapier runtime and the live Jolt adapter.
The Jolt adapter refuses `margin` and a `substeps` above 1 with a message that says to use Rapier or leave them out.
With substeps, a kinematic pose event reaches its target within the first sub-step of the frame, so a kinematic body pushes harder on that sub-step than at one step.
A value out of range fails with the value and an example.

```js
{ name: 'cart', lockTranslation: [false, true, true], lockRotation: [true, true, true], linearDamping: 0.5 }
```

A recipe `physics` body takes the same four fields through `createAgentScene`.
The MCP tool schema for `physics.bodies` and `physics.joints` is strict and does not list them yet, so an MCP call with them is refused until that schema names them.

Colliders attach to a named body through `body`.
Their `translation` and `rotation` are relative to that body.
Multiple colliders form a compound body.
Collider scales come from their dimensions, independently of visual part scales.

| Shape | Required dimensions |
| --- | --- |
| `ball` | Positive `radius`. |
| `cuboid` | Three positive `halfExtents`. |
| `capsule` | Positive `radius` and `halfHeight` for its cylindrical segment along local Y. |
| `cylinder` | Positive `radius` and `halfHeight` along local Y. |
| `cone` | Positive `radius` and `halfHeight` along local Y, apex at `+halfHeight`. |

Each collider accepts either positive `mass` or positive `density`.
The default density is `1`.
Rapier computes the center of mass and angular inertia from these collider properties.
The default `friction` is `0.5` and the default `restitution` is `0`.
Restitution must stay between zero and one.

Joints connect `bodyA` and `bodyB` at local `anchorA` and `anchorB` points.
The default anchors are `[0, 0, 0]`.
Connected bodies do not collide unless `contactsEnabled` is `true`.

| Joint type | Additional fields |
| --- | --- |
| `spherical` | The joint permits relative rotation. Optional `axis` of `[1, 0, 0]`, `[0, 1, 0]` or `[0, 0, 1]` (a principal axis of body A) with a `motor` that drives rotation about that axis. |
| `revolute` | Required unit `axis` expressed in both bodies' local frames. Optional `limits` and `motor`. |
| `prismatic` | Required unit `axis` expressed in both bodies' local frames. Optional `limits` and `motor`. |
| `fixed` | Optional unit `frameA` and `frameB` quaternions, both default to identity, and optional `breakImpulse` (see Fracture and breakable glue). |
| `generic` | Required unit `axis`, the joint X axis in both bodies' local frames, and `free`: up to 6 different names from `linX`, `linY`, `linZ`, `angX`, `angY`, `angZ`. Every axis not listed is locked. The joint Y axis follows the shortest turn from X onto `axis`. Optional `axisControls` sets limits, motors and springs per free axis (see Per-axis controls on a generic joint). |
| `piston` | Required unit `axis`. Body B slides along the axis and turns about it; the other two translations and two rotations are locked. Optional `linearLimits` and `angularLimits` as `[lower, upper]`, and `linearMotor` and `angularMotor` as the motor of a generic axis (see below). Library only (see Piston joint). |
| `spring` | `restLength` (default `0`), positive `stiffness` and nonnegative `damping` (default `0`). |

An articulated ragdoll is a graph of dynamic bodies, colliders, and joints.
This example connects two capsule bodies named `upperArm` and `forearm`.
Their initial translations and rotations must place these anchors together.

```js
definition.joints = [{
  name: 'elbow', type: 'revolute',
  bodyA: 'upperArm', bodyB: 'forearm',
  anchorA: [0, -0.5, 0], anchorB: [0, 0.5, 0],
  axis: [0, 0, 1], contactsEnabled: false,
}];
```

## Joint limits and motors

Revolute and prismatic joints stop at their `limits` (radians or distance) and spring to a `motor` target; the sections below give the fields.
A ball (`spherical`) joint also takes a cone and a twist limit, in the live Jolt adapter only: `axis` names the body A axis it twists about, `twistMin` and `twistMax` (radians, -pi to pi, `twistMin` below `twistMax`) bound the twist, and `coneAngle` (radians, above 0 up to pi) bounds each of the other two rotations as its own angle, a box-shaped cone close to a true cone for small angles.
The Rapier bake cannot limit a ball joint and refuses it with a message; use a revolute joint with `limits`.
A ball joint takes limits or a motor, not both.


Revolute joints permit one relative rotation, and prismatic joints permit one relative translation along their axis.
Their optional `limits: [minimum, maximum]` restrict that coordinate.
Revolute coordinates use radians. Prismatic coordinates use scene distance units.
Both endpoints must remain strictly increasing after Float32 rounding.

Position motor targets must stay inside the rounded limits. Velocity targets can push against a limit, which the solver enforces.

The prismatic coordinate is the signed distance between the world anchors, projected onto the first body's world axis.
Its initial anchors must align along that axis, and its body orientations must match.
Controlled revolute joints require initially coincident anchors and matching world axes.
Their initial relative twist angle must fit the limits.
Initial coordinate membership uses the Float32-rounded coordinate, matching the solver's numeric precision.
Uncontrolled revolute joints retain their existing initialization behavior.

At an exact half-turn, `+Math.PI` and `-Math.PI` describe the same orientation.
Limit validation uses whichever endpoint the range permits, while nearby excluded angles still fail.
Exact half-turn quaternion antipodes use a canonical sign before baking so their solver trajectories agree.

```js
definition.joints = [{
  name: 'slider', type: 'prismatic',
  bodyA: 'base', bodyB: 'carriage', axis: [1, 0, 0],
  limits: [-1, 1],
  motor: { mode: 'position', target: 0.5, stiffness: 40, damping: 8, maxForce: 10 },
}];
```

Motors use complete serializable snapshots with the fields below.
The addon fixes their Rapier model to `ForceBased` and requires a positive force cap.
An active motor needs at least one directly attached dynamic body.

| Mode | Required fields | Behavior |
| --- | --- | --- |
| `position` | `target`, positive `stiffness`, nonnegative `damping`, positive `maxForce` | Drives toward the relative coordinate with zero target velocity. |
| `velocity` | `target`, positive `damping`, positive `maxForce` | Drives toward the relative speed without a position target. `stiffness` is unsupported. |

A `position` motor is the spring drive of a revolute or prismatic joint: `stiffness` pulls toward `target` and `damping` resists speed, capped by `maxForce`. For a spring between two anchor points with no axis, use the `spring` joint type.

For revolute motors, `target` uses radians or radians per second, and `maxForce` caps torque.
For prismatic motors, `target` uses distance or distance per second, and `maxForce` caps force.
Motor response depends on mass, inertia, contacts and the force cap. Targets are not prescribed poses.

`motor: null` disables actuation by zeroing the gains and force cap.
It retains momentum and joint constraints instead of holding the current pose.
Disabling an already disabled motor is a valid no-op.

Fixed and generic joints reject `limits` and `motor`, including `motor: null`; a generic joint takes `axisControls` instead. Spherical joints reject `limits`; their `motor` drives the rotation about `axis` only, with `target` in radians or radians per second and `maxForce` capping torque, and it needs that `axis`.
A spherical motor has no initial-coordinate check: its other two rotations stay free.

### Piston joint

A `piston` joint lets a rod slide along its axis and turn about the same axis, and nothing else. The bake stays on the axis (it drifted under 1e-3 m sideways in the tests), keeps a spin about the axis and stops at the limits you set.

```js
import { createPhysicsScene } from 'crucible/addons/physics';

definition.joints = [{
  name: 'piston', type: 'piston', bodyA: 'cylinder', bodyB: 'rod', axis: [0, 1, 0],
  linearLimits: [-0.2, 0.4],
  angularLimits: [-0.5, 1],
  linearMotor: { mode: 'velocity', target: 0.5, damping: 50, maxForce: 100 },
}];
```

`piston` is a generic joint with `free: ['linX', 'angX']` and the controls below, so a piston bakes the same bytes as that generic joint. It takes `linearLimits` (meters) and `angularLimits` (radians) as `[lower, upper]` with lower below upper, and `linearMotor` and `angularMotor` with the same fields as an axis `motor` below. It takes no `breakImpulse`, because only a fixed joint breaks. The axis must be a unit vector. Reach it by passing `type: 'piston'` to `createPhysicsScene`; the Jolt adapter refuses controls on it as it does for a generic joint. The MCP `physics.joints` schema is strict and lists no `piston`, so an MCP call with it is refused, and `scene_capabilities` does not list it.

### Per-axis controls on a generic joint

A generic joint can stop, drive or spring each axis it leaves free, so one joint can be a hinge with a stop, a slider with a spring or a piston: `free: ['linX', 'angX']` slides and turns about the same axis. Put the controls in `axisControls`, keyed by an axis from `free`:

```js
definition.joints = [{
  name: 'piston', type: 'generic', bodyA: 'cylinder', bodyB: 'rod', axis: [1, 0, 0], free: ['linX', 'angX'],
  axisControls: {
    linX: { limits: [-0.2, 0.4] },
    angX: { spring: { rest: 0, stiffness: 40, damping: 5 } },
  },
}];
```

| Field (per axis) | Range | Default |
| --- | --- | --- |
| `limits` `[min, max]` | min below max; radians within -pi to pi on `ang*`, meters within 1e6 on `lin*` | none |
| `motor` `{ mode, target, stiffness, damping, maxForce }` | `mode` is `"velocity"` or `"position"`; target speed within 1e4, or a position inside the axis range; `stiffness` above 0 up to 1e6 (position only); `damping` up to 1e6 (above 0 for velocity); `maxForce` above 0 up to 1e8 | none |
| `spring` `{ rest, stiffness, damping }` | `rest` inside the axis range; `stiffness` above 0 up to 1e6; `damping` 0 to 1e6 | `rest` 0, `damping` 0 |

An axis takes a motor or a spring, not both: a spring is a position motor whose force is capped only at the engine ceiling of 1e8. A motor or spring on an axis needs at least one dynamic body on the joint, like any active motor. The check that refuses a `motor` too strong for the bodies it drives does not add up the forces of `axisControls`, so size these forces yourself. A control on an axis the joint locks is refused. Without `axisControls` a bake is byte for byte the same as before.
Limits are not checked against the starting pose: a body that starts outside its limit is pushed back to it.
The Jolt adapter refuses `axisControls` and says to use Rapier. `jointMotor` events do not retarget these motors.
Rapier has no piston joint of its own, so a piston is this generic joint; the `piston` type above is a shorter way to write it.
These fields are code only: the MCP `physics.joints` schema is strict and does not list `axisControls`, and `scene_capabilities` does not list them yet.

### Motor force preflight

`preflightPhysicsMotors(definition, options)` tells you, before a bake, whether each joint motor is strong enough to hold its load against gravity. It runs no simulation and gives the same report for the same definition. A motor whose limit is below the load will stall, so you learn that from a list instead of from a bake that goes nowhere.

```js
import { preflightPhysicsMotors } from 'crucible/addons/physics';

const { motors } = await preflightPhysicsMotors(definition);
for (const motor of motors) {
  if (motor.verdict === 'stalls') console.log(`${motor.joint} ${motor.axis}: needs ${motor.load} ${motor.unit}, has ${motor.maxForce}`);
}
```

It covers the motors of revolute, prismatic and spherical joints, the `motor` and `spring` of each `axisControls` axis on a generic joint, and the `linearMotor` and `angularMotor` of a piston. Each entry holds `joint`, `type`, `axis` (`"axis"` or `linX` to `angZ`), `kind` (`linear` or `angular`), `drive` (`motor` or `spring`), `unit` (`N` or `N m`), `mode`, `maxForce` (the motor's own `maxForce`, null for a spring), `load`, `ratio` (`maxForce / load`, null when the load is 0), `verdict`, `zeroTarget`, `movingBodies`, `closedLoop` and `approximateMass`.

| Verdict | Meaning |
| --- | --- |
| `ok` | The ratio is at least the marginal factor, or the load is 0 |
| `marginal` | The ratio is from 1 up to the factor (default 1.5; pass `marginalFactor`, above 1 up to 100) |
| `stalls` | The ratio is below 1 |
| `unlimited` | A spring: its force is capped only at the engine ceiling of 1e8, so there is no limit to compare |
| `immovable` | Body B is fixed, kinematic or disabled, so the motor has nothing to move |

`zeroTarget` is true for a velocity motor aimed at 0: it only brakes, so check whether you meant it to drive.

How the load is worked out, at the starting pose and at rest:

- Body B of the joint is the moving side. Its load is body B plus every dynamic body reachable from it through other joints. Fixed, kinematic and disabled bodies end the chain.
- A linear motor must overcome the gravity force of those bodies projected on the axis, `|g . axis| * mass` summed with each body's `gravityScale`. An angular motor must overcome the gravity torque about the axis through the joint anchor, `|axis . sum(r x m g)|`, with `r` from the anchor to each body's mass centre. The axis is turned by body A's starting rotation.
- Only gravity counts. Inertia, damping, contacts, force fields and buoyancy are ignored, so a `stalls` is a firm answer and an `ok` is a floor, not a promise.
- The `Y` and `Z` axes of a generic joint use the frame the solver builds around the joint axis: the shortest turn from X to the axis.
- A closed loop of joints is cut at body A: body A is never counted or crossed, each body counts once, and the entry carries `closedLoop: true`. Other joints in the loop may carry part of the weight, so treat that load as an upper bound.
- A cone weighs from a quarter of its height above its base, as the solver does. A convex hull weighs from the middle of its bounding box, which is exact for a symmetric hull and a close estimate otherwise, so every entry that moves a hull carries `approximateMass: true`; with density instead of mass the hull mass also comes from its bounding box.
- `jointMotor` and `spawn` events are ignored: the check reads the starting pose and the motors the definition starts with.
- An axis within three Float32 steps of -X gets the same half turn frame the solver builds, so its Y and Z loads match the solver there.

The definition is checked like a bake, with the same caps (`maxBodies`, `maxJoints`) as options, so a bad definition fails with the scene's own error, and a bad `marginalFactor` names what to pass. A motor between two fixed bodies is refused by those checks. The code loads on first use, so a scene that never asks costs nothing, and it is a library call only: no MCP tool or `scene_capabilities` entry exposes it.

## Tick events

Events run before their tick's integration step.
Frame zero records the initial pose.
Tick zero events affect frame one.
The final valid tick is `frameCount - 2`.
Events run in ascending tick order, preserving declaration order within each tick.

An `impulse` event targets a dynamic body.
The default event type is `impulse`.
Its `impulse` and `torqueImpulse` vectors use world space.
An optional world `point` applies the linear impulse away from the center of mass.
At least one impulse vector is required.

```js
definition.events = [
  { tick: 0, body: 'forearm', torqueImpulse: [0, 0, 0.2] },
  { tick: 60, body: 'upperArm', impulse: [1, 2, 0], point: [0, 1, 0] },
];
```

A `kinematicPose` event targets a position-based kinematic body.
Its optional `translation` and `rotation` define the next world pose.
At least one field is required.
Rapier computes velocity from this target, so a moving kinematic collider can push dynamic bodies.
An unchanged target holds its previous position.

```js
definition.events = [
  { tick: 0, type: 'kinematicPose', body: 'platform', translation: [0, 1, 0] },
];
```

A `jointMotor` event replaces the complete motor snapshot of a named revolute, prismatic or spherical joint (a spherical one needs its `axis`).
Its fields are `tick`, `type`, `joint` and `motor`. Body impulse and pose fields are unsupported.
The replacement persists until another motor event, and both attached bodies wake when the event runs.
Same-tick snapshots preserve declaration order, so the final snapshot controls that tick's integration.

```js
definition.events = [
  { tick: 60, type: 'jointMotor', joint: 'slider', motor: { mode: 'position', target: -0.5, stiffness: 40, damping: 8, maxForce: 10 } },
  { tick: 120, type: 'jointMotor', joint: 'slider', motor: null },
];
```

A `spawn` event enables a body at its tick (also accepted as `enable`).
The body stays disabled and non-colliding until that tick, then starts at its definition `translation`, `rotation`, `linearVelocity` and `angularVelocity`.
Declare `enabled: false` on the body when it should enter the simulation late.

```js
definition.bodies = [
  { name: 'crate', type: 'dynamic', enabled: false, translation: [0, 2, 0] },
];
definition.events = [{ tick: 30, type: 'spawn', body: 'crate' }];
```

Motor, pose and spawn events obey the same tick range and before-integration timing as impulses.
Initial motors, limits and nested event snapshots are copied before awaiting WASM initialization.
Recorded sampling never changes motor state or reruns the solver.

## Sampling and bindings

`physics.sample(time, out)` returns packed poses in `physics.bodyNames` order.
Each body occupies seven Float32 values `[x, y, z, qx, qy, qz, qw]`.
`physics.bodyIndex(name)` returns that body's index.
The output must have exactly `bodyNames.length * 7` values.
Omitting `out` allocates a new array.
Supplying a retained output avoids allocations during playback.

```js
const pose = new Float32Array(physics.bodyNames.length * 7);
physics.sample(1.25, pose);
const boxOffset = physics.bodyIndex('box') * 7;
const boxHeight = pose[boxOffset + 1];
```

Sampling clamps finite times to `[0, physics.duration]`.
Translations use linear interpolation.
Quaternions use normalized interpolation along the shortest arc.
Times at recorded ticks return their stored poses.
Interpolated poses do not run collision detection and can show small penetrations between frames.
A smaller timestep reduces these interpolation artifacts.

Bindings retain their sample buffer and transformation scratch matrices.
Their `apply(time)` method allocates no arrays during playback.
Bindings validate every target before updating any matrix.
Replacing a target matrix fails before any target changes.
Distinct matrix views must also occupy nonoverlapping byte ranges in their shared buffer.

Affine matrices with independent nonzero scales are supported.
Shear and perspective matrices fail validation.
Reflections use a negative X scale with the same handedness as the original matrix.

## Limits and disposal

`frameCount` defaults to `601` and includes frame zero.
`timestep` defaults to `1 / 60` seconds, rounded to Float32.
The maximum timestep is one second.
`solverIterations` defaults to `8` and accepts integers from `1` through `128`.
`duration` equals `(frameCount - 1) * timestep`.
Long timelines require larger frame limits and memory budgets.

| Option | Default | Maximum configurable value |
| --- | --- | --- |
| `maxBodies` | `256` | `4096` |
| `maxColliders` | `1024` | `8192` |
| `maxJoints` | `512` | `8192` |
| `maxEvents` | `10000` | `100000` |
| `maxFrames` | `3601` | `1000000` |
| `maxMemoryBytes` | `134217728` | `2147483647` |

`planPhysicsScene` validates the full definition without loading Rapier or allocating its world.
Its frozen result contains exact `timelineBytes` and an estimated `solverReserveBytes`.
The reservation accounts for body, collider, joint, and potential contact counts.
`estimatedPeakBytes` must fit `maxMemoryBytes` before WASM initialization and timeline allocation.
The reservation is not a hard measurement or cap on Rapier's WASM heap.
Shared WASM initialization, JavaScript metadata, caller outputs, and visual bindings are outside this estimate.

Numbers must remain finite in Float32.
Positive dimensions, mass, density, and timestep must remain positive after rounding.
Collider volume and inertia scales must also remain finite and positive.

Effective collider masses and conservative minimum inertia estimates must remain normal Float32 values, at least `2 ** -126`.
Their reciprocals and the timestep reciprocal must remain finite and positive.
This restriction prevents Rapier from treating very small masses or inertias as zero.
The minimum inertia estimate uses `0.1 * mass * smallestExtent ** 2` for each collider.
Compound bodies add these lower bounds.

Gravity, initial velocities, and impulse vectors must have finite Float32 squared norms.
Preflight also bounds accumulated velocity from gravity and declared impulses.
Angular bounds include torque impulses and off-center impulses divided by the minimum inertia estimate.
Lever-arm estimates include initial positions, collider offsets, and conservative travel over the whole recording.
These estimates ignore damping and contact resistance, so they can reject otherwise usable configurations.

Joint controls also have explicit public bounds after Float32 rounding.
Revolute limits and position targets stay within `[-Math.fround(Math.PI), Math.fround(Math.PI)]`.
Prismatic limits and position targets stay within `[-1e6, 1e6]`.
Motor speed targets stay within `[-1e4, 1e4]`, gains cannot exceed `1e6`, and force caps cannot exceed `1e8`.
Nonzero targets and damping must not round to zero.

Preflight checks motor force and step-impulse squared norms, gain products with the timestep, and nonzero target-driven impulse estimates.
Positive squared estimates must remain normal Float32 values, so extremely weak controls can fail validation.
It aggregates peak force caps across connected joint components for the complete recording duration.
Every dynamic body in such a component receives conservative linear and angular acceleration bounds from those forces and torques.
Anchor lengths and collider offsets bound motor torque and the corresponding linear motion.
The resulting acceleration, speed and position estimates must remain within their validated Float32 ranges.

These bounds deliberately ignore motor disable intervals, joint limits, damping and contact resistance.
They can reject long recordings or unusual mass and inertia ratios that can otherwise simulate successfully.
They preserve the existing mass and inertia checks and include motor-induced motion instead of checking authored targets alone.

Kinematic translation changes divided by the timestep must have finite Float32 squared norms.
Kinematic rotation targets require a finite squared bound of `(Math.PI / timestep) ** 2`.
Same-tick translation targets use the previous integrated translation for these checks.
These checks cover declared motion, without guaranteeing bounds on every force from contact or constraint solving.

Rapier's internal motion limits can also change finite extreme velocities.
The preflight checks prevent known overflow cases.
They do not promise preservation of arbitrarily large authored speeds.

Large translations can lose small movements through Float32 rounding.
For example, `16777217` becomes `16777216`.
Nonfinite solver outputs fail the bake and release the world.
The bake also validates actual linear and angular velocity squared norms at every recorded frame.

Every completed or failed bake frees the Rapier world and its contained solver resources.
`physics.dispose()` releases the recorded timeline reference and is safe to call repeatedly.
Sampling, binding creation, body lookup, and existing bindings fail after disposal.
Caller-owned arrays and part matrices remain available.
The shared Rapier module and its reusable WASM memory remain initialized.

JavaScript and WASM allocators can retain freed capacity for reuse.

## Design and boundaries

Two API shapes were considered.
One exposed a mutable solver world with delta-time callbacks.
The selected shape accepts a serializable body graph and explicit tick events, then records a bounded timeline.
This shape makes film seeks independent of playback order and keeps solver state out of render callbacks.

Two motor control shapes were considered.
A live `scene.joint(name).setMotor(...)` API exposes mutable solver state and callbacks during playback.
The selected shape adds complete joint motor snapshots to the existing serializable definitions and tick events.
This preserves pre-async validation, deterministic bake order and arbitrary recorded seeks after the solver world is freed.

The addon supports rigid-body contacts, compound colliders, impulses, kinematics, articulated graphs, and single-coordinate joint limits and motors.
It does not implement spherical multi-axis controls, or live solver editing.
It does not bind physics directly to skeletal bones or generate a humanoid skeleton.
Those features need additional public contracts.
Creating a scene bakes synchronously after asynchronous WASM initialization and can block the main thread.
A worker integration can move that bake off the render thread.

## Mesh colliders, sensors and masks

A collider takes `shape: 'convexHull'` with `points` (flat xyz, at most `maxHullPoints`, default 2048) or `shape: 'trimesh'` with `vertices` and `indices` (at most `maxColliderTriangles` triangles across the scene, default 20000).
Counts are checked before any typed array is allocated, and indices must point at a vertex.
A trimesh needs a `fixed` or `kinematic` body, because it encloses no volume to take a mass from.
Use a convex hull for a dynamic body; its true mass comes from the hull, and the bounding box only sizes the safety checks.

`sensor: true` makes a collider report overlaps without pushing anything.
`groups` and `mask` are 16-bit integers. Two colliders touch only when each one's `groups` shares a bit with the other's `mask`.
Both default to `0xffff`.

The recorded scene lists what happened:

- `contactEvents`: `{ frame, kind: 'contact' | 'sensor', started, colliderA, colliderB }` in step order, with indices into `colliderNames`. `contactEventsTruncated` is true past `maxContactEvents` (default 4096).
- `restFrames`: per body, the frame from which it stays under 0.02 m/s and 0.05 rad/s until the end, or `-1` while it still moves.

`bakePhysicsScene` is the synchronous twin of `createPhysicsScene`. Await `loadPhysicsEngine()` once, then bake without awaiting.
`setPhysicsModuleLoader` replaces how Rapier is imported, for a host that serves it from a URL, as the MCP preview does.

## Recipe physics

A scene recipe takes a `physics` section, and `set-physics` edits it (`null` clears it):

```json
"physics": {
  "duration": 3,
  "gravity": [0, -9.81, 0],
  "bodies": [
    { "node": "tray", "type": "fixed", "shape": "trimesh" },
    { "node": "ball-1", "shape": "ball", "restitution": 0.3, "layer": 1, "collidesWith": [0] }
  ],
  "joints": [{ "type": "revolute", "bodyA": "door", "bodyB": "frame", "axis": [0, 1, 0], "limits": [0, 1.5] }]
}
```

Each body is a root node with a geometry. Its collider is fitted to that geometry at the node scale: `box`, `ball`, `capsule`, `cylinder` and `cone` from the bounds, `convex` from at most 2048 distinct vertices, `trimesh` from every triangle, or `compound` with a `shapes` list of up to 16 sub-colliders (`box`, `ball`, `capsule`, `cylinder`, `cone` with optional `translation` and `rotation`).
Recipe joints also accept `name` (what `jointMotor` events refer to; fracture-node writes `glue-a-b`), `breakImpulse` (fixed joints only), `spring` (`restLength`, `stiffness`, `damping`), `motor` (`{ mode: "position" | "velocity", target, stiffness?, damping, maxForce }`) and `contactsEnabled`. Recipe bodies accept `enabled: false` to keep them out of the simulation until a `spawn` or `enable` event. Recipe `physics.events` schedules up to 128 `impulse`, `kinematicPose`, `jointMotor` and `spawn`/`enable` events by `time` in seconds (or `tick`), and `physics.fields` applies up to 8 force fields (`wind`, `turbulence`, `vortex`, `drag`, `magnet`) to dynamic bodies at every step.
Defaults are `box` for dynamic bodies and sensors, `trimesh` for fixed ones.

The live game runtime (`game.physics`, Jolt) takes the same shapes except `trimesh`: `box`, `ball`, `capsule`, `cylinder`, `cone`, `convex` and `compound` (up to 16 sub-colliders). A recipe with a `trimesh` body is refused with a message that lists these shapes and names `box` as the replacement. It has no `spawn` events either, so a body with `enabled: false` is refused: leave `enabled` out and the body starts active. In a compound, events and ray hits report the first sub-collider.
`layer` (0 to 15) and `collidesWith` replace raw bit masks.
A node cannot have both a physics body and a motion `translation` or `rotation` track.
Limits: 128 bodies, 512 joints, 10 seconds, 60 steps a second, so at most 601 frames.

The bake runs once, when the scene is created or the section changes, and is reused while the section and the geometry stay the same.
After that the scene treats physics like motion: `sampleMotion(time)` and the MCP `motionTime` read the recording, so a seek back gives the same matrices. A time past `duration` holds the last pose, and `null` restores the authored pose.
Rapier is loaded on demand, an optional peer dependency. The MCP runtime serves it from `node_modules` to the preview page, like Manifold, so the server bundle does not carry it.

`scene_inspect` returns a `physics` report: per body the `finalPosition`, `finalSpeed` and `restsAtTime` (null while moving), the `contacts` between bodies with `firstTime`, `count` and `touchingAtEnd`, and the sensor `enter` and `leave` events with times.
An agent can check that a ball came to rest on a mesh from these numbers, without a picture.

### Floating on the ocean

A crate or a boat can float on the sea that the `ocean` mesh edit draws. Give the section a sea and mark the bodies that float:

```json
"physics": {
  "duration": 8,
  "ocean": { "geometry": "sea", "waterDensity": 1000 },
  "bodies": [
    { "node": "crate", "density": 500, "float": { "drag": 2, "angularDrag": 2 } },
    { "node": "boat", "shape": "convex", "density": 300, "float": { "points": [[-1.5, 0, -0.6], [1.5, 0, -0.6], [-1.5, 0, 0.6], [1.5, 0, 0.6]] } }
  ]
}
```

`ocean.geometry` names a mesh geometry whose stack has an `ocean` node with axis `y`. The body floats on that node's waves (`windSpeed`, `direction`, `choppiness`, `size`, `seed`, `resolution`), read through the same function that moves the drawn vertices, so what the body rides is what the camera sees. The sea clock at physics time 0 is the node's `time`; drive an `oceanTime` track at one second per second to keep the drawn sea in step. `level` is the world height of the calm sea. Leave it out: it then follows the sea as drawn (the node's translation plus its y scale times the mean height of the sheet, so a sheet cut from the top of a unit box drawn at y 2 floats bodies at 2.5). A `level` that differs from the drawn sea by more than 0.05 m is used as given, and `scene_inspect` returns a `warnings` entry in the physics report that names both heights. `waterDensity` is in kg/m3.

Each `float` body carries sample points in body space, 16 at most. Without `points` it gets four, in a 2 x 2 grid across the collider bounds at mid height. Every point owns an equal share of the body's volume as a column as tall as the body. Where the surface stands above the point, the column is submerged by a fraction and the water pushes up at that point with `waterDensity x gravity x volume / points x fraction`. A body lighter than water bobs and rolls; a box of density 500 sinks to half its height. Spread the points over the hull, wide for roll and long for pitch, so the body rights itself when a wave tips it. `drag` and `angularDrag` (1/s, 0 to 100, default 2) damp the linear and angular velocity in proportion to the mean submerged fraction. Each point also damps its own vertical speed relative to the water, at half the critical damping of the heave spring its column makes with the surface, so a hull slammed by a steep wave settles instead of ringing and tumbling; a body riding a wave pays nothing for it. Only dynamic bodies float, and a float body needs a volume, so trimesh does not work.

The definition form of the same thing is `ocean` on the definition and `float` on a body (`src/physics-buoyancy.js`); the live runtime applies it on every step with the same code, and the bake is identical across runs. The cost is waves x points x frames, capped at 100 million wave evaluations, so a long bake with 16 points and `resolution` 16 is rejected with a message that names the limits.

### Boats and wakes

![A fishing boat turning through waves, with a wake of foam behind it](https://raw.githubusercontent.com/codepawl/crucible/main/docs/boat-wake-still.jpg)

A floating hull becomes a boat with `float.boat`: throttle pushes the stern along the bow and the rudder pushes it sideways, so the hull still pitches and rolls on the waves. It turns like a real boat: faster water past the rudder turns it harder, and the keel stops it sliding sideways.

```json
{ "node": "hull", "density": 300, "float": { "drag": 1.5, "angularDrag": 3, "boat": {
  "thrust": 4, "rudder": 1, "keelDrag": 4, "forward": "-z",
  "controls": [{ "time": 0, "throttle": 1 }, { "time": 2, "throttle": 1, "rudder": 0.8 }],
  "wake": { "width": 1.2, "height": 0.06, "lifetime": 3 }
} } }
```

- `thrust` is the push at full throttle in m/s2 (0 to 100, default 4); `rudder` is the sideways push at the stern at full helm and 3 m/s (default 1); `keelDrag` is the sideways slip removed per second (default 4). Both pushes act at `stern` ([x, y, z] in body space; default the end of the hull opposite `forward`, at mid height) and grow with how much of the hull is in the water, full at a quarter submerged, so a hull thrown into the air does not drive.
- `forward` is the bow in body space: `-z` (default, the way the player controllers face), `+z`, `+x` or `-x`. A positive rudder turns the bow to the right.
- `controls` are up to 256 keyframes `{ time, throttle, rudder }` with both values from -1 to 1, linear between them and held after the last. A bake reads them, so a film steers the boat with keyframes and the result is identical across runs. A live system ignores them once `setBoatControls` has been called.
- A live system takes the controls from `physics.setBoatControls(bodyName, { throttle, rudder })`. The `boat` controller of [the player kit](player.md#boat-controller) does that from the input axes every step.

`wake` is off unless you give it. It draws a bounded trail behind the stern into the sea: the last `lifetime` seconds (0.5 to 60, default 5) of the stern path as at most 62 points (plus two for the hull, so the sea shows white water where the hull meets it) that fade with age and widen as they spread (`width` 1.2 m at the stern, `strength` 1, `height` 0.06 m of choppy displacement). Where a point reaches the sea it raises the `foam` group the water shader already draws and adds a small choppy displacement along the track (two crossing swells about 5 m long, so the surface leans smoothly and the foam lace runs along the trail instead of zigzagging), so the churned water is rough and white and never flattened. A slow hull leaves no wake. Foam and bow spray can also answer the hull, and are off unless you give `slamSpeed` (m/s, 0.1 to 20) or `bowSpray`, so a recipe without them looks as before. With `slamSpeed`, when the bow closes on the sea surface under it (the hull falling, the swell rising, or the hull driving into a slope) the bow and the middle of the hull burst white and wide, in proportion to the closing speed above 0.5 m/s (below that is ripple) up to `slamSpeed` for full foam, and in proportion to the forward speed above 0.3 m/s up to `slamForward` (m/s, 0.1 to 50, default 3), so a hull at rest or riding the swell makes none. The burst fades by e every `slamDecay` seconds (default 0.7, 0.05 to 10) and is gone after four, or when it is under 2 percent. It only reshapes the two hull points of the wake, so foam stays within a few metres of the hull and never appears on the open sea.

`slamSpeed` also enables deterministic camera-facing bow spray sprites (`bowSpray`) unless `bowSpray: false` is set, and `bowSpray: true` or `{ seed, count, size, lifetime, speed, opacity, color }` enables them directly (defaulting `slamSpeed` to 1.5 when omitted). Each slam emits soft blended droplets at the bow waterline that arc outward and upward under gravity and air drag, scaled in count, size and opacity by the same closing speed and forward speed pulse, and fade out over `slamDecay` (or `bowSpray.lifetime`, 0.05 to 5 s). Calm flat water or a hull at rest emits zero sprites, and every seek to `t` produces identical sprite geometry without replaying the simulation. Bounds: `seed` (whole 0 to 4294967295, default 1), `count` (whole 1 to 512, default 160), `size` (0.02 to 2 m, default 0.24), `speed` (0 to 30 m/s, default 2.8), `opacity` (0.01 to 1, default 0.72) and `color` (`[r, g, b]` 0 to 1, default `[0.92, 0.96, 1]`).

A hull that starts with a `velocity` is taken to have been under way on a straight line before time 0, so its wake is there from the first frame. The sea geometry needs an `oceanTime` track so it is rebuilt each frame; the wake is a pure function of the bake, so frames render in any order. The same field is on the `ocean` mesh edit: `wake: { points: [[x, z, strength, width]], height }` draws a trail you place yourself, in the sea geometry's own space. Each point needs four finite numbers, `strength` from 0 to 1 and `width` above 0 and at most 1000 metres; an error names the field that failed.

The boat code is part of the buoyancy chunk, so a scene without floating bodies never loads it.

### Spray from the sea

`coverage` (-1 to 1) is the foam strength knob, and `foamMemory` is 0 (off) by default: it is opt-in and costs 8 extra wave evaluations per vertex.

An `ocean` edit with `spray: true` writes the vertex group `spray` and the vector `spray` (the velocity of the surface, m/s). A particle system takes its droplets from the crests that are rising and sends them off with that velocity:

```jsonc
{ "format": "crucible.scene", "schemaVersion": 1,
  "materials": [{ "id": "water", "color": [0.1, 0.3, 0.5] }, { "id": "foam", "color": [0.9, 0.95, 1] }],
  "geometries": [
    { "id": "sea", "type": "mesh", "base": { "type": "box", "bevel": 0 },
      "edits": [{ "op": "subdivide", "levels": 4 }, { "op": "ocean", "windSpeed": 12, "coverage": 1, "foamMemory": 2, "choppiness": 2, "size": 2, "resolution": 4, "time": 1.5, "seed": 3, "spray": true }] },
    { "id": "speck", "type": "box", "bevel": 0 }],
  "nodes": [
    { "id": "surface", "geometry": "sea", "material": "water" },
    { "id": "droplet", "geometry": "speck", "material": "foam" }],
  "particles": { "systems": [{ "node": "droplet", "count": 400, "speed": [0, 1], "lifetime": [0.6, 1.4], "size": 0.05, "scale": "shrink",
    "emitter": { "shape": "mesh", "mesh": "surface", "from": "vertices", "group": "spray", "groupThreshold": 0.3, "velocityFrom": "spray", "velocityScale": 2 } }] } }
```

`mesh` names the node that carries the sea (`surface`), not its geometry. The droplets read the mesh after its `edits`, so the `ocean` op with `spray` sits in `edits`. Floating bodies are different: `physics.ocean.geometry` needs the `ocean` op in the geometry `stack`, so a sea that carries boats has it there.

`region` (`{ "center": [x, y, z], "halfExtents": [x, y, z] }`, an axis-aligned box in world space, half sizes above 0) limits every `from` mode to the part of the mesh inside the box, and the whole `count` is born there: put it around one hull so the droplets land where the camera looks and not across the whole sea. `vertices` uses the vertices inside the box, `edges` the part of each edge inside it, `surface` the triangles that reach the box (a point drawn outside it is drawn again, and after 24 tries moved onto the box edge), `volume` the part of the closed mesh inside it. A box that holds no part of the mesh is refused with the box and what to change. Without `region` nothing changes. The mesh is filtered once when the source is built (once per ocean time on a sea an `oceanTime` track moves), not per particle.

`velocityFrom` (the name of a vector on the emitter mesh; `from` "surface" or "vertices") adds that velocity, times `velocityScale` (1, -1000 to 1000) and in world space, to every particle. A name the mesh lacks is an error that lists the vectors it has. `groupThreshold` (0 to 1, default 0, needs `group`) keeps the emitter off weakly painted water: only points where the group weighs at least that much emit, so spray comes from the crests and not from the whole foamy triangle around them. The foam must fold for there to be spray, so a sea with `choppiness` 0 sprays nowhere. Which points spray depends on the edit's `time`, `size`, `resolution`, `windSpeed` and `choppiness`: a sea can have no spray at one `time` and plenty at another, and then the scene is refused with "no weight in vertex group spray" on the emitter mesh. Raise `windSpeed` or `choppiness`, lower `groupThreshold`, or change `time` (the example uses `resolution` 4, `time` 1.5 and `seed` 3). A sea animated by a `motion` track `{ "kind": "geometry", "id": "sea", "property": "oceanTime" }` is followed: each droplet leaves the crests of the sea at the ocean time of its birth (sampled every 1/24 s of ocean time for a sea of up to about 25,000 vertices; a bigger sea is built at every 2nd, 3rd or later step, such as every 4th for 75,000 vertices, so the bake of a 5 s clip stays near 10 s instead of passing the 30 s preview limit), and a birth at a moment with no spray takes the nearest moment that has some; only when the sea has none anywhere near is the scene refused, with an error that names `ocean.time` and the track. For bow spray driven by hull slams, set `slamSpeed` or `bowSpray` on `float.boat.wake` (see [Boats and wakes](#boats-and-wakes)). The same seed gives the same droplets.

## Fracture and breakable glue

`crucible/addons/fracture` splits a closed convex part (a box, cylinder, sphere or any convex mesh of at most 2048 triangles) into Voronoi fragments and describes the glue that holds them together. A concave part is rejected with a message to split it into convex parts first.

```js
import { fractureMesh, fragmentPhysics } from 'crucible/addons/fracture';
const fracture = fractureMesh(wallGeometry, { seed: 7, cells: 24, impact: [1.2, 0.5, 0], impactRadius: 0.6 });
const parts = fragmentPhysics(fracture, { translation: [0, 2, 0], strength: 20, density: 100 });
// parts.bodies, parts.colliders and parts.joints go into a physics definition next to a ball and a floor.
```

| Field | Meaning |
| --- | --- |
| `seed` | Integer from 0 (default 1). The same seed, cell count and impact give the same fragments byte for byte. |
| `cells` | 2 to 64 fragments. |
| `impact`, `impactRadius` | Optional point in the part's local space. Half the cells are placed within `impactRadius` of it (default 0.3 of the part's diagonal), so smaller pieces sit where the hit lands. |

`fractureMesh` returns `fragments`, `glue` and `volume`. Each fragment has `positions`, `normals`, `indices`, `volume` and `center` in the part's local space, and `groups`: the outside faces are material slot 0 and the new inside faces slot 1, each as a `{ slot, start, count }` range of `indices`. Fragment volumes sum to the part volume. `glue` lists each neighbouring pair `{ a, b, anchor, area }`.

`fragmentPhysics` refuses a `density` at or below 0, a negative or NaN `friction` and a `translation` or `rotation` that is not finite, and `fractureMesh` names a NaN position or a stray index. `fragmentPhysics` turns that into bodies, convex hull colliders and one fixed joint per neighbouring pair, each with `breakImpulse: strength`. A fixed joint takes `breakImpulse` (N s, above 0): in the bake the joint is removed on the first step in which either of its bodies takes a contact impulse (contact force times the timestep) at or above it. A body resting under its own weight takes about `mass * 9.81 / 60`, so a strength above that holds a structure up and a ball or a falling slab below it breaks the glue. All the joints of a hit fragment that are weaker than the hit break together; the rest of the structure stays glued. `recording.jointBreaks` lists `{ frame, joint, impulse }`. Recipes take `breakImpulse` on a fixed `physics.joints` entry, and `scene_inspect` reports `jointBreaks`.

### Fracture from a recipe or the MCP tool

`scene_apply` (and `apply` on a scene) takes a `fracture-node` operation, so an agent breaks a part without code:

```json
[
  { "type": "set-physics", "physics": { "duration": 2, "bodies": [
    { "node": "floor", "type": "fixed", "shape": "box" },
    { "node": "ball", "shape": "ball", "density": 400, "velocity": [0, 0.5, -14] } ] } },
  { "type": "fracture-node", "node": "wall", "seed": 7, "cells": 24, "strength": 5, "impact": [0, 0, 0.2], "impactRadius": 0.5 }
]
```

| Field | Meaning |
| --- | --- |
| `node` | A root mesh node with a convex geometry (a box, cylinder, sphere or convex mesh of at most 2048 triangles), no children and no motion track. |
| `cells` | 2 to 64 pieces. |
| `strength` | Glue strength in N s, above 0: a piece hit harder than this in one 1/60 s step loses its glue (see `breakImpulse`). |
| `seed`, `impact`, `impactRadius` | As for `fractureMesh`; `impact` is in the node's geometry space, before the node scale. |
| `density`, `friction` | Optional, passed to every piece body (density default 1). |

The operation replaces the node by `cells` nodes named `<node>-frag-<i>` with the same transform and material, adds one `fragment` geometry per piece, one dynamic `convex` body per piece to `physics`, and one fixed joint `<node>-glue-<a>-<b>` per neighbouring pair with `breakImpulse: strength`. Without a physics section it creates one of 3 seconds. Set the ball, floor and duration first in a `set-physics` in the same batch (it replaces the section, so a later `set-physics` drops the pieces). 128 bodies and 512 joints are the limits; a part that needs more glue joints is rejected with a message to use fewer cells.

A `fragment` geometry is `{ id, type: "fragment", source, index, cells, seed, impact?, impactRadius? }`: piece `index` of the fracture of the geometry `source`, in its local space. The same recipe gives the same bytes, and the cache key includes the source geometry, so editing the source regenerates every piece. Fragments are not nested: `source` must not be a fragment.
`scene_inspect` lists the broken glue as `physics.jointBreaks` with the time of each break. The inside faces are material slot 1 of the geometry (`fractureMesh` returns the group ranges); recipe nodes carry one material, so pieces show it on both sides.

Not yet: clusters that break as one, and breaking in the live runtime (glue joints there never break).

## Recipe ragdoll

Part of issue #96. A ragdoll binds one physics body to every bone of a rig and writes the simulated result back as the local pose of each bone node, so skinning, export and seeking work as for any other pose.

```json
{ "physics": { "duration": 4, "bodies": [{ "node": "floor", "type": "fixed" }], "ragdoll": { "armature": "rig" } } }
```

For a recipe armature, `ragdoll.armature` names it. The optional `density`, `friction`, `restitution` and `layer` (default 1) apply to every bone. An imported asset takes `physics: { duration, floor, gravity, ragdoll }` in its own recipe (`set-physics` edits it); every joint of the asset becomes a bone, `floor` is a world height (default 0) and the character falls from the pose its clip and overrides give at the start.

- Each bone is one capsule from its head to its tail, joined to its parent bone by a spherical joint. Bones never touch each other, so the capsules at a joint do not push apart. The lightest bone weighs a quarter of the longest, because a joint between a very light and a very heavy body blows up the solver.
- The bake is a table of poses by time, recorded at 60 frames a second for at most 10 seconds and 48 bones. A seek to the same time gives the same bytes, and an unchanged section on an unchanged rig reuses the last bake.
- Joints have no swing limits, and Rapier has none for a spherical joint. Linear blend skinning inverts where neighbouring joints turn about 180 degrees apart, and the engine refuses such a pose, so a posed bone stays within 120 degrees of its rest pose. In a deep fold the drawn bone can therefore differ from its collider, and a joint can sit below the floor by a fraction of a bone length. The report is read from the colliders.
- Rigs need uniform scale above the bones (a scale of 100 on an armature node is fine). A bone with no length, more than 48 bones, a bone with a translation or rotation track in the same recipe, or a missing floor body in a scene recipe is refused or falls forever.
- On an asset, physics wins over motion tracks and `ik` on joints.
- `scene_inspect` returns `physics.ragdoll`: `bones`, `lowestY`, `highestY`, `fastestFinalSpeed` and `restsAtTime` (null while still moving). Read those instead of a picture.
- A fall exports as a glTF clip: `bake-motion` over every bone and the fixed bodies, with a tolerance, replaces the recording with LINEAR keys, and `exportGlb` writes them as one animation. `tests/motion-bake.test.js` bakes and simplifies a ragdoll fall, re-imports the GLB with `GLTFLoader` and plays it with an `AnimationMixer`; every bone stays within 0.05 m and 0.05 in the rotation matrix of the live simulation, sampled every 0.1 s over the first 2.9 s.
- Rapier stays an optional peer. A recipe without `physics` loads none of this code.

## Recipe cloth

A recipe `cloth` section records deformable sheets with a position-based solver (`src/cloth.js`, `src/agent-cloth.js`). It needs no peer dependency and loads on demand with the `cloth` module, so a scene without cloth pays nothing.

```json
{ "geometries": [{ "id": "flag", "type": "grid", "segments": 20 }, { "id": "ball", "type": "sphere" }],
  "nodes": [{ "id": "flag", "geometry": "flag", "material": "cloth", "translation": [0, 2.5, 0], "scale": [2, 1.2, 1] },
            { "id": "ball", "geometry": "ball", "material": "stone", "translation": [0.2, 1.4, 0.35], "scale": [0.3, 0.3, 0.3] }],
  "cloth": { "duration": 3, "wind": [4, 0, 2],
             "sheets": [{ "node": "flag", "pin": ["left"] }],
             "colliders": [{ "node": "ball", "shape": "ball" }] } }
```

- A sheet is a root node with any triangle mesh. The `grid` geometry (`segments` 1 to 64) is a flat unit sheet in XY facing +Z, sized by the node scale. Vertices at one position share a particle, so a seam does not tear.
- `pin` holds edges of the local bounds in place: `top`, `bottom`, `left`, `right` or a corner such as `topLeft`.
- Sheet fields: `stiffness` (0.01 to 1, default 0.9), `bend` (0 to 1, default 0.1), `density` in kg/m2 (default 0.2), `damping` in 1/s (default 0.3), `friction` (default 0.3) and `thickness` in metres (default 0.01). `gravity` and a steady `wind` in m/s sit on the section.
- Colliders are fixed root nodes fitted to their geometry bounds as a `ball` or an oriented `box` (default). A thin box is a floor.
- A sheet or fixed collider cannot have a motion translation or rotation track or a physics body. No cloth-to-cloth collision between two sheets.
- Moving colliders and pins follow any node or bone, including a walking character, and are read at every solver substep, so a seek still equals playing to that time:
  - `{ "attach": "leftHand", "shape": "ball", "radius": 0.08, "offset": [0, 0, 0] }` is a ball on a node. `{ "attach": "upperArm", "shape": "capsule", "to": "lowerArm", "radius": 0.05 }` runs a capsule from one node (plus `offset`) to another (plus `toOffset`). Radius 0.001 to 10 m.
  - `{ "armature": "rig", "radiusFraction": 0.2, "exclude": ["head"] }` adds one capsule per bone, head to tail, the radius a fraction (0.02 to 0.5, default 0.2) of the bone length as the ragdoll fits it. A bone with no length is skipped.
  - A sheet's `stiffnessGroup: "sleeve"` names a vertex group whose weights scale stretch and bend stiffness per vertex; a constraint is as stiff as the softer of its two ends, and a weight under 0.05 counts as 0.05 so the vertex does not drift off.
  - `selfCollision: true` makes the sheet's own particles push each other apart, so cloth folded over itself stays in layers instead of passing through. The contact radius is 0.9 of half the shortest edge, or the sheet's `thickness` when the sheet sets one (never above half the shortest edge), so a thin cloth on a coarse grid stacks its layers 2 x thickness apart instead of about 4 cm. This changes existing scenes that set both `selfCollision: true` and `thickness`: they used to ignore the thickness and now stack layers 2 x thickness apart, so their baked frames differ. The recipe takes only `true` or `false` there (an object fails with `expected boolean`); a fixed radius in metres is `selfCollision: { radius }` in the library call `createCloth` (`src/cloth.js`), not in a recipe. A scene that sets no thickness keeps the old radius (`tests/cloth-self-collision-thickness.test.js`). a spatial hash keeps it near linear (the candidate pairs are listed once per substep, so the iterations only test distances; about 3 times faster than testing every neighbour cell each iteration, with the same frames), two particles joined by an edge are skipped, and a sheet over 5000 particles fails with the count and the fix. A mesh with two vertices at one point (a zero-length edge) fails with those two vertex numbers; weld them first. `bend` and `stiffness` outside 0 to 1 fail naming the field. It is per particle, so a layer can still slip between particles on a mesh much coarser than the fold. The fold test (`tests/soft-body.test.js`) keeps every unjoined pair at least 0.8 of the contact distance apart; without it the same fold interpenetrates.
  - `softBody: { "shape": 0.2, "pressure": 1 }` turns the sheet node into a jelly: `shape` (0 to 1) pulls every particle toward the best rigid fit of the rest shape (shape matching, rotation extracted with a warm-started iteration), and `pressure` (0 to 3) is a volume constraint that holds that multiple of the rest volume. Use 1 for a jelly that keeps its volume and squashes on impact; below 1 the body deflates to that volume before it lands (0.85 is a body 15 percent smaller from the first frame), above 1 it inflates. Pressure needs a closed mesh (every edge in two triangles) and fails naming the open edge otherwise; set `pressure: 0` to keep only shape matching. A box or sphere geometry is closed. It rests on the colliders like cloth and bakes to the same frames every run.
  - `softBody.bounce` (0 to 1, default 0) sets how much of its landing speed the jelly keeps when it turns around: the body remembers the speed its centre arrived with, and when the centre stops moving into the collider it adds `bounce` times that speed to every free particle along the contact normal. It never slows a body that already leaves faster, and approach speeds under 0.5 m/s are ignored so a resting jelly does not buzz. Leaving it out bakes the same frames as before. How soft the jelly is needs no new field: lower `softBody.shape` for a looser body and lower the sheet's `stiffness` for a body that squashes further (the table below). `damping` is air drag on every particle, so a high `damping` also takes height off the bounce (with `damping: 0` and `bounce: 1` the cube returns to 1.85 m of its 1.95 m drop).
  - A sheet on a mesh geometry can hold chosen vertices with `pinGroup: "hem"`, the name of a vertex group made by a `vertex_group` mesh edit; vertices of weight 0.5 or more are pinned, on their own or together with `pin`. An unknown name fails and lists the groups the mesh has.
  - A sheet's `pinTo: { "node": "chest", "weight": 1 }` makes the pinned edges (`pin`) ride that node, keeping their rest offset in its space. Weight 1 holds them on the node; 0.01 to under 1 pulls them toward it by that fraction on every pass, so they sag and lag.
  - Up to 64 moving balls and capsules, counting every bone. The node poses come from the recipe's motion tracks and IK; a physics ragdoll or body is not followed. Points are pushed out of the capsules, not whole triangles, so a coarse sheet can still cut a corner of a thin limb: use a finer grid than the limb is wide. A cape on the reference walker (24 by 24 grid, 5 s, about 2.5 s to bake on the dev machine) stays outside every limb capsule in `tests/cloth-moving.test.js`.
- The bake runs when the scene is created: 60 frames a second, 4 substeps and 8 constraint passes a frame, constraints solved in a fixed order with no random numbers. `sample(time)` blends the two nearest frames, so the same time always gives the same positions and a seek backwards repeats them. Time zero is the authored sheet and a time past `duration` holds the last frame.
- `bendModel: 'dihedral'` replaces the distance bend (`bendModel` default `'distance'`) with a bend that holds the angle between neighbouring triangles (position based dynamics, one Newton step per edge, solved on every second iteration). The distance bend gives one hard crease or a smooth tent; the dihedral bend gives many soft folds on a fine grid. `bend` 0.15 suits a 64 by 64 cloth; a higher value flattens the layer, a lower one raises spikes. It tears with its edge like the distance bend. Default scenes are unchanged byte for byte.
- `bendYield` (radians, 0 to pi, only with `bendModel: 'dihedral'`, off by default) and `bendSet` (0 to 1, default 0.1) make a fold keep its crease. The dihedral bend pulls every fold back toward the flat rest angle, so a cloth that crumples in the air slowly smooths out again on the floor. With `bendYield`, a bend further than that angle from its rest angle moves the rest angle `bendSet` of the excess toward the current angle each substep, so the cloth stops pulling that fold flat. The rest angle only moves to angles the sheet has had, the update is deterministic, and a scene without `bendYield` bakes the same bytes as before. `bendYield` 0.3 with `bendSet` 0.2 suits a 64 by 64 cloth; a lower yield sets creases sooner, a higher one keeps the cloth springier. `friction` alone only slows a slide: it removes that share of the sideways travel of each contact, so a layer still creeps. `staticFriction` (0 to 1, default 0, off) adds Coulomb static friction: a contact whose sideways travel in a substep is no more than `staticFriction` times the depth it was pushed out by is held completely, so a sheet rests on a slope below its friction angle (`staticFriction: 1` is 45 degrees: a sheet on a 25 degree slope moves 0 m in 2 s, and 0.33 m without it, `tests/cloth-friction.test.js`). It acts on the floor and colliders, not between layers of the sheet. `pinTo.releaseAt` (seconds, default never) lets the pinned edges go at that time, and they fall with the rest, so a cloth carried to the floor by a pole is left lying without a corner held up in the air.
- Limits: 8 sheets, 16 fixed colliders, 64 moving ones, 10 seconds, 5000 particles a sheet, 3 million recorded particle positions and 500 million solver operations a bake (about 20 seconds; the old 150 million was measured at 18 ns an operation, the 64 by 64 flag measures about 50 ns). Larger input is rejected with the limit in the message. A 32 by 32 grid for 4 seconds bakes in about 1.4 s.
- A seek replaces the sheet's part, so the renderer sees a topology change (`topologyRevision`); the MCP preview uses `replaceParts` and `scene_look` with `motionTime` repeats the same PNG bytes (`npm run smoke:agent-cloth`).
- `scene_inspect` returns a `cloth` report: particles, triangles, pinned count and the final bounds of each sheet.

Soft body films (`scripts/soft-body-film.mjs`, `tests/soft-body-film.test.js`): a jelly cube landing and a flag lowered into folds on itself, each one recipe that the test bakes twice and the preview script renders.

- Jelly cube: a rounded box 0.5 m across (384 particles) dropped from 1.95 m, `softBody { shape: 0.15, pressure: 1 }`. It first rests on the floor at frame 48 (0.8 s) and is dented 0.0503 m (10 percent of its height) at frame 49, one step later, while its width grows from 0.5 m to 0.547 m; the frame before contact has no dent.
- Fine flag (`foldingFlagRecipe({ fine: true })`, `node scripts/render-soft-body-film.mjs <directory> --fine`): the same whip of the pole on a 64 by 64 grid (4096 particles) for 4 s with `bendModel: 'dihedral'`, `bend: 0.15`, `bendYield: 0.3`, `bendSet: 0.2`, `damping: 3`, `friction: 0.6` and `staticFriction: 1`. The pole lets go as it lands (`pinTo.releaseAt: 0.8`), so no corner stays held up like a tent and nothing drags the cloth flat; the cloth is left as a heap of 1.6 m2 of sheet in a footprint of about 1.2 by 0.4 m, and it keeps that shape. Without `bendYield` the folds were pulled flat again (normal spread 0.65 at step 90, 0.44 at rest). Measured in `tests/soft-body-film.test.js` and the preview JSON: first touch at step 41, normal spread 0.433 mid fall, 0.634 at settling (step 82) and 0.638 at rest (step 239), highest point at rest 0.102 m, median 0.012 m, 90th percentile 0.035 m, and a line across the middle of the grid crosses 20 folds (row) and 29 (column) at settling and 22 and 29 at rest (height turns of more than 0.5 mm). Closest pair of particles not joined by an edge: 3.5 mm at the final step with self collision (0.3 mm without it), at least 1.5 mm in the sampled frames, the lowest being the first frame at the floor (the contact distance is the 2 mm thickness). Bake 11 to 16 s for 240 steps on the loaded dev machine. The look awaits the owner's review.
- Flag: a 38 by 38 grid (1444 particles, the most that fits the cloth work limit for a 3 s film), 1 m tall and 1.6 m wide, held by its two top corners (`pin: ['topLeft', 'topRight']`, `pinTo` a pole) so the free edge sags and billows instead of falling as a flat card. The pole whips 0.5 m from side to side and 0.4 m front to back while it drops 2 m in 0.8 s, so the sheet ripples in the air, then zig-zags 0.3 m from side to side while it moves 2 m across the floor, which pulls the cloth into a thin crumpled layer. The sheet sets `bend: 0.0002`, `stiffness: 0.6`, `damping: 1.5`, `friction: 0.4` and `thickness: 0.002`, so its self collision layers stack 4 mm apart (earlier rounds: 3.7 cm from the mesh-based radius and a 0.547 m block, then a flat card with a smooth sheet at rest, then one smooth ridge). Measured in the test: first touch at step 39; normal spread (0 flat, toward 1 scattered) is 0 at the start, 0.480 mid fall (step 27, the test fails below 0.25) and 0.674 at rest (fails below 0.5), the sheet bends 0.81 m out of its plane mid fall, and at the final step (179) the highest vertex is 0.0855 m above the floor (a small fold; the test fails above 0.1 m), half of the cloth lies under 0.0042 m and nine tenths of it under 0.0308 m (the test fails above 0.05 m). With `selfCollision: true` the closest pair of particles not joined by an edge is never under 1.8 mm apart in any sampled frame after touch (0.0021 m); the same film without it comes down to 0.2 mm. Those numbers come from the same bake the preview renders, and the film JSON (`soft-body-film.json`) records the highest, median and 90th percentile height at rest. The bake takes 7 to 17 s on the loaded dev machine (about 30 to 40 ms a step with self collision); the self collision limit is now 5000 particles and a 4 s film at 38 by 38 fits the work limit. The default bake takes about 3.5 s (19 ms a step with self collision) on a quiet machine: the self collision rewrite made it 3 times faster. The look is a red and cream striped cloth (a `graph` pattern, so every fold bends the stripes) on a mid grey floor under a low grazing key light (`environment.lightDirection`, fill and ambient lowered), framed from 5.4 m so the cloth fills about a fifth of the picture width.
- Both films bake to the same bytes in every frame across two runs; the test compares every frame's vertex buffer.
- Frame time, in milliseconds per solver step (the bake is one call, so this is its total over the steps, on a machine shared with other sessions, so read it as a range): jelly 6 to 9 ms a step over 120 steps, flag 30 to 40 ms a step over 180 steps (29 ms a step without self collision). Sampling a recorded frame for playback costs about 1.5 to 2 ms.
- `node scripts/render-soft-body-film.mjs <folder> [--flag-only]` (run it through gpu-lock) writes a 960 by 540, 60 fps preview MP4 of each film (one video frame per simulation step, so frame N is step N), stills at contact and at the deepest dent for the jelly and at start, mid fall, first touch, settling and final rest for the flag (`--flag-only` skips the jelly cube), `jelly-cube-compare.png` (both side by side with the measured width and height drawn on it) and `soft-body-film.json` with every number, its unit and its step. It needs `npm run build:lib` first. No default changes.

Jelly feel (`tests/soft-body-bounce.test.js`, measured): the 0.5 m rounded cube of `tests/support/jelly-cube.mjs`, dropped from 1.95 m onto the floor, `damping: 2`, `bend: 0`, `stiffness: 0.9` unless listed, `pressure: 1`. It lands at step 48. Dent is the rest height minus the shortest height (rest height 0.5 m); rebound is how far the lowest vertex rises above the floor before the cube falls back.

| `shape` | `stiffness` | Dent | Rebound at `bounce` 0 | at 0.5 | at 1 |
| --- | --- | --- | --- | --- | --- |
| 1 | 0.9 | 0.026 m | 0.102 m | 0.192 m | 0.516 m |
| 0.15 (default) | 0.9 | 0.050 m | 0.072 m | 0.149 m | 0.469 m |
| 0.02 | 0.9 | 0.065 m | 0.000 m | 0.093 m | 0.441 m |
| 0.02 | 0.1 | 0.099 m | 0.000 m | 0.100 m | 0.447 m |

Before `bounce` existed, `shape` and `damping` were the only knobs that changed the rebound, and none gave a controlled one. Lowering `shape` or `stiffness` deepens the dent (0.026 to 0.099 m), so softness needed no new field. A very low `shape` has a price: with `shape` 0.02 and `stiffness` 0.1, 132 of the cube's 588 triangles turn inside out in the worst frame. That is a real surface fold, and `selfCollision`, `bend`, more solver iterations and a gentler volume step do not remove it (measured). A separate cause made a clean dent look ragged: the film's box has a 0.12 bevel, so each flat side is a single quad between two rim rows, the bulge can only sit on the rims, and at the dent the top rim juts past the sunken top face (a ledge and a stepped outline, with no fold and no inverted triangle). A box with a 0.3 bevel has rows of vertices up the sides, and the bulge becomes a belly.

Three presets that step clearly, drawn on a box with `bevel` 0.3 and `subdivisions` 4 (`JELLY_PRESETS` and `JELLY_LOOK` in `tests/support/jelly-cube.mjs`, previewed by `scripts/render-jelly-bounce.mjs` and labelled by `scripts/label-jelly-bounce.py`; the preview is 960 by 540 at 60 fps, 4 seconds, from a long lens so the cubes carry no perspective skew, and each cube has a name label and its own colour):

| Preset (cube colour in the preview) | `shape` | `stiffness` | `bounce` | Dent | Sideways bulge | Rebound | Stops moving at step |
| --- | --- | --- | --- | --- | --- | --- | --- |
| firm (blue) | 1 | 0.9 | 0 | 0.029 m | 0.022 m | 0.147 m | 110 |
| medium (orange) | 0.2 | 0.05 | 0.5 | 0.054 m | 0.068 m | 0.223 m | 156 |
| soft (pink) | 0.06 | 0.02 | 0.9 | 0.085 m | 0.106 m | 0.349 m | 210 |

The dent steps 1.9 and 1.6 times and the rebound 1.5 and 1.6 times, so each step shows in the dent and in the air under the cube. Every triangle keeps facing out (0 inverted in the bake, 0 folded at the dent), the top face is level within 0.03 degrees at the deepest dent and at the end, and the widest row of the soft cube at its dent sits at 5 percent of its height (a belly low on the body), not at the top rim. In flight the soft cube is 43.3 to 53.1 cm tall and 48.3 to 58.1 cm wide (the firm one 48.3 to 50.6 cm tall), so it stretches and wobbles while it is airborne.

With `damping: 0` and the default shape, `bounce` 1 sends the cube back to 1.85 m of its 1.95 m drop.

Blender comparison (`scripts/blender-cloth.py`, Blender 5.2.2, default stiffness, mass set from the same kg/m2; `tests/cloth-blender.test.js`):

| Case | Result |
| --- | --- |
| 2 x 1.5 m sheet pinned along its top, 2 s | Mean vertex distance 0.08 percent of the height, free edge 1.2485 m against 1.25 m. Both hang straight, so this is a weak test. |
| 1.6 m sheet dropped on a 0.4 m ball, drag matched | Falls and lands alike: mean vertex distance 5.6 percent of the sheet size at 0.25 s and 4.9 percent at 0.5 s. Blender then drapes more slowly (17 percent at 1 s, 35 percent at 2 s). No parity is claimed for draping. |

Why the first drape comparison said 63 percent (found while comparing pictures, measured):

- The comparison paired vertices in the wrong order. `scripts/blender-cloth.py` built the flat grid with row 0 on the near edge, while the Crucible grid turned flat has row 0 on the far edge, so every vertex was compared with its mirror across the sheet. A flat sheet falling straight scores about 50 percent that way. Pairing the rows correctly takes the mean distance at 2 s from 53 to 7.5 percent for the same two bakes.
- The drag was 180 times apart. Blender's air damping of 1 on a particle of 0.003 kg is a drag of about 54 per second: a falling sheet reaches a terminal speed of 0.18 m/s (measured in free fall, 1 to 2 s and 2 to 8 s both 0.17 to 0.18 m/s). Crucible defaults to 0.3 per second, so one sheet landed in 0.4 s and the other took over 2 s. The earlier note tried damping 3 and 8; the matching value is about 54, so `damping` now accepts up to 100. Blender air damping 0.1 (5.4 per second) lands like Crucible within 5 percent.
- With air damping 0 Blender's sheet falls through the ball at 2 s (centre vertex at -1.1 m), so a lower drag in Blender is not free either.
- What remains is a model difference, not a defect: matched, the mean distance is 17 percent at 1 s and 35 percent at 2 s, because Blender's sheet drapes slowly as a wrinkled bell (friction 5 on collision, tension 15, bending 0.5) and this one hangs smooth flat panels over the ball (pictures in `bench/reference/images/cloth-drape-*.jpg`). Nothing was tuned to close that gap.

Earlier drape measurements (old pairing, Blender air damping 1, Crucible defaults; same 13 x 13 grid, 1.6 m sheet at 1 m, ball radius 0.4 m, mass 0.2 kg/m2, Blender 5.2.2 default stiffness, quality 8). Only the stretch rows still say something:

| | Crucible | Blender |
| --- | --- | --- |
| Longest edge over rest length, at 2 s | 1.021 | 1.048 |
| Mean edge over rest length, at 2 s | 1.001 | 1.007 |
| Sheet area over rest area, at 2 s | 1.003 | 1.013 |
| Frames simulated | 481 (8 s, 4 substeps each) | 481 (8 s) |
| Nearest vertex to the ball centre when resting on it | 0.410 (radius + 0.01 thickness) | 0.427 (radius + 0.01 ball distance + 0.01 cloth distance, plus the 48-segment sphere) |
| Mean vertex motion in the last 2 s | 0.025 m, nearly settled | 0.30 m, still sliding off the ball |

- Stretch is far inside 10 percent in both solvers, so stiffness or iteration count does not explain the gap; `tests/cloth-blender.test.js` pins the Crucible drape to 10 percent per edge and 5 percent in area.
- The setups match except collision margins, which differ by 17 mm and are too small to matter.

Picture comparison (`npm run reference -- --cloth`, scores in `bench/reference/cloth.json`, method and table in `bench/reference/README.md`): the banner scores at the EEVEE yardstick (FLIP 0.043 and 0.044 against Cycles, EEVEE 0.042) and the drape at about twice it (0.080 to 0.093 against 0.039 to 0.043). By eye, Blender's cloth wrinkles and bells over the ball, and this solver gives smooth flat panels. The solvers differ in kind, so these scores say how alike the motion is, not that one is right. Soft bodies are not built; see the ledger.

Repeat recordings require identical inputs, creation order, timestep, solver options, and Rapier version.
Rapier documents cross-platform determinism for its WASM solver under identical initial conditions.
Input calculations such as `Math.sin` can differ across platforms and invalidate that guarantee.
This addon does not promise identical trajectories across different Rapier versions.
The implementation uses `@dimforge/rapier3d-compat` version `0.21.0`, licensed under Apache 2.0.

Sources: [Rapier JavaScript setup](https://rapier.rs/docs/user_guides/javascript/getting_started_js/), [Rapier joints](https://rapier.rs/docs/user_guides/javascript/joints/) and [Rapier determinism](https://rapier.rs/docs/user_guides/javascript/determinism/).

## Live cloth

A game steps cloth one frame at a time, with pins that move and change while it runs. `createCloth(positions, triangles, options)` is the solver `bakeCloth` records from (`bakeCloth` is now a loop over it), so a live run and a baked recording of the same input give the same numbers, frame for frame. It lives in `src/cloth.js`; the recipe `cloth` section above still bakes ahead of time.

```js
import { createCloth } from '@codepawlhq/crucible/addons/cloth';

// A 1 m square sheet, 33 x 33 particles, with two grippers holding two corners.
const cloth = createCloth(positions, triangles, { density: 0.2, bend: 0.1 });
const leftCorner = 0;
const rightCorner = 32;
cloth.pin(leftCorner, leftGripper.position);
cloth.pin(rightCorner, rightGripper.position);

function frame(deltaSeconds) {
  // Move the grippers first, then hand the targets to the sheet. Each step carries the pins there in even strides.
  cloth.pin(leftCorner, leftGripper.position);
  cloth.pin(rightCorner, rightGripper.position);
  cloth.step(deltaSeconds, { wind: [0, 0, 1] });
  const pull = cloth.pinForce(leftCorner);
  if (Math.hypot(...pull) > gripStrength) cloth.unpin(leftCorner); // the grip slips and the sheet falls on that side
  sheetGeometryPositions.set(cloth.positions);
}
```

- `step(deltaSeconds, { wind, colliders })` runs 4 substeps of 8 constraint passes. `wind` (m/s) and `colliders` replace the ones in the options for this step only; the other options are fixed at creation. `cloth.positions` is one `Float32Array`, 3 numbers a particle, rewritten in place by every step.
- `pin(index, position)` holds a particle at `position`, or where it is now when none is given. Calling it again moves the target, so a gripper that follows a hand calls it every frame. `unpin(index)` lets go; the particle keeps its velocity. `isPinned(index)` reads the state.
- `pinForce(index, out)` writes the force the cloth pulls the pinned particle with, in newtons, averaged over the last step: `out = [x, y, z]`, so its length is the load. It is an estimate taken from the corrections the solver made, not a measurement: a sheet hanging still from its top row loads the pins with roughly its weight (`cloth.particleMass * particleCount * 9.81`).
- `setExtraMass(index, kilograms)` hangs mass on a particle on top of `cloth.particleMass` (density times area, shared evenly). A heavy particle moves less when the constraints pull, so the sheet sags around it.
- Tearing: `tearStretch` (a stretch constraint breaks when its length passes this multiple of its rest length) and `tearForce` (it breaks when it carries more than this many newtons) are options; both default to never. The bend constraint across a broken edge breaks with it. `cloth.broken` lists them in order as `{ constraint, first, second, kind }`, where `first` and `second` are particle indices and `kind` is `'stretch'` or `'bend'`; `breakConstraint(edge)` tears one by hand. A broken constraint never heals, and the triangles are not removed: hide a triangle whose edge is in the list to show the tear.
- A particle index is a welded particle (`weldVertices` maps mesh vertices to them), as in `bakeCloth`.
- `step(deltaSeconds)` takes 0 to 1 second; 0 changes nothing, and a negative, NaN or longer step throws a `RangeError`. `bakeCloth` needs a whole `frameCount` of at least 1 and `framesPerSecond` of at least 1.

### Mesh colliders, sewing, pressure and pin weights

A live or baked sheet can now drape over any static triangle mesh, pull seams shut, inflate and hold on a pin with a strength. These are options of `createCloth` and `bakeCloth` (library only, not in the recipe `cloth` section). A sheet that sets none of them bakes the same bytes as before (`tests/cloth-options.test.js` pins a hash).

```js
import { createCloth, createMeshCollider } from '@codepawlhq/crucible/addons/cloth';

const body = createMeshCollider(bodyPositions, bodyTriangles, { margin: 0.005 });
const cloth = createCloth(positions, triangles, {
  colliders: [body],
  thickness: 0.01,
  sewing: { pairs: [[leftSeam0, rightSeam0], [leftSeam1, rightSeam1]], steps: 60, stiffness: 0.5 },
  pinWeights, // one 0 to 1 number per particle, used for the particles you pin
  pinned: [collarLeft, collarRight],
});
```

- Mesh collider: `createMeshCollider(positions, triangles, { margin })` keeps every particle outside a static mesh (counterclockwise faces seen from outside). A particle is pushed to the closest point of the surface plus the sheet `thickness` plus `margin`. It uses a uniform grid, takes up to 20000 triangles and fails with the count when there are more. The path each particle takes in a substep is tested against the triangles it crosses, so a fast drop onto a 2 cm slab stays on top. A particle that starts inside the mesh is not found, so start the sheet outside it. Only points are pushed, not whole triangles: use a sheet grid finer than the detail you want to keep. It can go in `colliders` of a single `step(deltaSeconds, { colliders })` too.
- Sewing: `sewing: { pairs, steps, stiffness }` joins up to 5000 pairs of particle numbers with springs. Each pair starts at its current distance and the rest length shrinks to 0 over `steps` calls of `step` (or frames of `bakeCloth`), so a seam closes smoothly. `stiffness` is above 0 and at most 1 (default 0.5). Edge groups are not a separate input: list the pairs.
- Pressure: this already exists as `softBody: { pressure }` (see the recipe section). A closed sheet holds that multiple of its rest volume, so 1.5 inflates a cube cloth to about half again its volume; it needs a closed mesh and fails naming the open edge otherwise.
- Pin weights: `pinWeights` gives each particle a number from 0 to 1. A pinned particle of weight 1 is the hard pin it always was. A lower weight keeps the particle simulated and blends its position toward the pin target by that weight every substep, so 0.5 hangs between a free particle and a pinned one and 0 is free. `pinForce` measures hard pins only.

### Shrink, pressure and presets

A sheet can pull tight or hang loose, inflate like a balloon, and start from the values of a named material. These are library options of `createCloth` and `bakeCloth`. The recipe `cloth` section does not take them and `scene_capabilities` does not list them yet: the MCP tool schemas are unchanged, so an agent cannot pass them. A sheet that sets none of them bakes the same bytes as before (`tests/cloth-shrink-pressure-preset.test.js` pins two hashes taken on the earlier code).

```js
import { createCloth } from '@codepawlhq/crucible/addons/cloth';

const towel = createCloth(positions, triangles, { preset: 'cotton', pinned, shrink: 0.05 });
const balloon = createCloth(spherePositions, sphereTriangles, { preset: 'rubber', stiffness: 0.5, pressure: 60 });
```

- `shrink` (-0.5 to 0.5, default 0) makes every rest length `1 - shrink` times what the mesh measures, stretch and bend links alike. 0.1 pulls the sheet tight: a strip hanging from a pinned row settles at 0.897 of its unshrunk length in the test. A negative value lets it hang loose. Rest angles of the dihedral bend model, sewing lengths and the rest volume of `softBody.pressure` keep their measured values.
- `pressure` (pascals, -100 to 100, default 0) pushes every triangle along its normal with that pressure times its area, shared by its three corners. A closed mesh wound outward (counterclockwise seen from outside) inflates under a positive pressure and is squeezed by a negative one. The stretch links push back, so the sheet settles: a 12 by 8 sphere of radius 0.5 with `stiffness: 0.5` grows its mean radius by 3.5 percent at 100 and shrinks it by 5.9 percent at -100; a lower `stiffness` inflates further. This is a force, not a volume rule. A sheet that must hold a multiple of its rest volume uses `softBody.pressure` above (the constant-volume term, closed mesh only); the two can be combined.
- `preset` fills `stiffness`, `bend`, `damping` and `density` (kg/m2, the cloth mass) for every one you leave out, and an option you pass wins. An unknown name fails and lists the names.

| preset | stiffness | bend | damping (1/s) | density (kg/m2) |
| --- | --- | --- | --- | --- |
| silk | 0.6 | 0.02 | 0.2 | 0.06 |
| cotton | 0.8 | 0.1 | 0.3 | 0.15 |
| denim | 0.95 | 0.3 | 0.5 | 0.4 |
| leather | 0.98 | 0.5 | 0.8 | 0.9 |
| rubber | 0.99 | 0.35 | 1.5 | 1.2 |

`CLOTH_PRESETS` from the same import holds these numbers.

Two limits of `pressure`: an open sheet is not refused, it is simply pushed along its normals like a sail in a steady wind. And a soft closed mesh under a strong negative pressure crumples instead of shrinking evenly (the sphere above at `stiffness: 0.2` and -100 does), so keep `stiffness` near 0.5 or above when you squeeze.

## Spring mesh soft body

A mesh can also be a net of springs: every edge pulls its two ends toward their rest distance, so the body stretches under load, springs back, and can keep a stretch for good. This is a library function, not a recipe field: `createCloth`'s `softBody` (shape matching and pressure, above) is unchanged, and the MCP `cloth` section does not take any of these options, so `scene_capabilities` does not list them.

```js
import { loadSpringSoftBody } from '@codepawlhq/crucible/addons/cloth';

const { createSpringSoftBody } = await loadSpringSoftBody();
// A 4 link chain hanging from vertex 0, one degenerate triangle per link (a triangle (a, b, b) is only the edge a-b).
const chain = createSpringSoftBody(positions, [0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4], { stiffness: 500, damping: 20, pinned: [0] });
for (let frame = 0; frame < 600; frame++) chain.step(1 / 60);
// chain.positions[13] is the last vertex's y: -2.1962 m, the 2 m rest length plus 9.81 * 10 / 500 (ten masses of 1 kg load the links).
```

`createSpringSoftBody(positions, triangles, options)` copies its inputs and returns `{ positions, step(deltaSeconds, { colliders, goalTargets }), pin(vertex, position), unpin(vertex), restLengths(), energy(), vertexCount, springCount, bendSpringCount }`. `positions` is a `Float32Array` that every `step` updates.

- Springs: one per mesh edge (`stiffness` in N/m, default 1000, `damping` in N s/m, default 10). `bendStiffness` above 0 adds a spring between the two vertices opposite every edge that two triangles share, which resists folding.
- Mass: `mass` kilograms per vertex (default 1) or `masses`, one per vertex. `pinned` lists vertices that never move; `pin(vertex, position)` and `unpin(vertex)` do it while it runs.
- Goal: `goal` (0 to 1, default 0) pulls every vertex toward its target with `goalStiffness` N/m (default 2000) times `goal` times the vertex's entry in `goalWeights` (one 0 to 1 per vertex, such as a vertex group read into an array), damped by `goalDamping`. The target is the rest position, or the `goalTargets` array (3 numbers per vertex) you pass to `step`, so an animated skin can drag the body. The goal is a spring toward the target, not a lock: `goal: 1` at `goalStiffness` 1e4 still sits about 0.002 m off under gravity, and a higher `goalStiffness` gets closer. To hold a vertex exactly, list it in `pinned` or call `pin(vertex, position)`. `goal: 0` is free fall (`g * t * t / 2`).
- Plasticity: `plasticity` (0 to 1, default 0) lets a spring keep part of its stretch. A spring longer or shorter than its rest length by more than `yield` (a fraction of the rest length, default 0.1) moves its rest length by `plasticity` times the excess each step. The rest length stays between 0.05 and `maxStretch` (default 3, 1 to 100) times the first length, so a body that sags under load stops creeping at that ceiling. How far a spring drifts before that depends on `yield` and the load: with `yield` 0 and `plasticity` 1 a loaded chain keeps lengthening until it hits the ceiling, and a higher `yield` stops sooner. With 0 it springs back to the exact rest length; with 1 it keeps the stretch down to the yield band. A 1 m spring held at 1.5 m and let go springs back to 1.000 m at plasticity 0 and stays near 1.4 m at plasticity 1 (`tests/soft-body-springs.test.js`).
- Collisions: `colliders` take the kinds `createCloth` takes (`ball`, `capsule`, `box`, `mesh`), with `friction` (default 0.3) and `thickness` (default 0.01 m), by the same code. Pass `colliders` to `step` to move them.
- Stiffness: extended position based dynamics with `substeps` (1 to 64, default 16) small steps of 1 iteration each (`iterations`, 1 to 32, default 1) per call of `step`. A hanging chain settles at the extension mass times gravity over stiffness gives, to within 1 percent at 1 / 60 s for 20 links at `stiffness` 5000, and halving the step changes that by under 1 percent. Stiffer or longer chains need more `substeps`: 20 links at `stiffness` 100000 read 1.39 times that extension at 1 / 30 s, 1.10 at 1 / 60 s and 1.03 at 1 / 120 s with the defaults, and 1.03 at 1 / 30 s with `substeps: 64`. So at 1 / 30 s a stiff chain hangs about a third too long unless you raise `substeps`. Small steps converge better than more iterations at the same cost.
- Stability: the solver is implicit, so a stiff body does not blow up at 1 / 60 s; energy does not grow with no input (`energy()` returns the kinetic, gravity, spring and goal energy). It has no random numbers, so the same input gives the same bytes.
- Bounds: at most 5000 vertices, 60000 springs and 100000 steps, a step of 0 to 1 s, `goal` and `goalWeights` 0 to 1; anything else throws an error that says the limit and what to pass. 2000 vertices for 120 steps take about 1.5 s on a laptop. A collider is checked field by field (a box needs `center`, `axes` and `halfExtents`), and the error names its index in `colliders`.

## Deforming a drawn part in place

`updatePartVertices(renderer, part, positions, normals)` writes new vertex positions, and normals when given, into the buffers a rigid part already uses, with `bufferSubData`. It needs no `replaceParts`, no new geometry object and no new draw batch. It comes from `@codepawlhq/crucible/addons/update-part-vertices`, takes the renderer as its first argument and imports nothing from the renderer, so a scene that never deforms a mesh does not carry it.

```js
import { updatePartVertices } from '@codepawlhq/crucible/addons/update-part-vertices';

updatePartVertices(renderer, sheetPart, sheetPositions, sheetNormals);
renderer.render(frame);
```

- The vertex count cannot change, and the arrays are `Float32Array`s of 3 numbers a vertex. The values are copied into the part's geometry, so the geometry stays the truth, and every part that uses the same geometry deforms with it.
- It refuses skinned, morphed, crowd and level-of-detail parts. A textured part works, since only positions and normals move.
- The culling bounds and the shadow map follow the new positions.
- Per vertex a cloth steps on welded particles, so copy each vertex from its particle (`weldVertices(...).particleOfVertex`) and recompute normals (`recomputeNormals`) before the call.

## Settling props

`@codepawlhq/crucible/addons/settle` drops props as rigid bodies onto colliders, runs Rapier at 60 Hz for a bounded time and returns the resting transforms, so rubble, crates and pebbles lie against each other instead of hovering where they were placed. The caller keeps the result as static parts. Same seed and inputs give the same transforms byte for byte (they are rounded to 1e-5).

```js
import { loadPhysicsEngine } from '@codepawlhq/crucible/addons/physics';
import { settleInstances } from '@codepawlhq/crucible/addons/settle';

await loadPhysicsEngine();
const { instances, report } = settleInstances({
  colliders: [
    { shape: 'box', translation: [0, -0.1, 0], halfExtents: [4, 0.1, 4] },
    { shape: 'box', translation: [0, 1, -2], halfExtents: [4, 1, 0.2] },
  ],
  area: { min: [-2, -1.7], max: [2, -0.5] }, count: 80, size: [0.1, 0.25], seed: 5,
});
// instances: [{ translation, rotation (quaternion), size }]; report: { requested, placed, skipped, fellOff, unsettled, duration }
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `colliders` | required | Up to 512 `box` ({ translation, rotation, halfExtents }) or `ball` ({ translation, radius }) shapes to land on. List earlier settled props here to stack on them. |
| `shape` | `box` | Prop shape, `box` or `ball`. |
| `area`, `count` or `density` | required | Where to scatter, and how many (256 at most) or how many per square metre. |
| `instances` | none | Instead of `area`, `count`, `density` and `size`: your own start poses `[{ translation, rotation, size }]` (size is three edge lengths for a box, a diameter for a ball). |
| `size` | `[0.1, 0.25]` | Smallest and largest edge (box) or diameter (ball), in metres. |
| `aspect` | 0.3 | Per-axis edge variation of a box, 0 to 1. |
| `rotation` | 1 | Start tumble, 0 (yaw only) to 1 (any orientation). |
| `spacing` | 0.01 | Minimum gap between props and colliders at the start, so no prop starts overlapping. |
| `maxSlope` | 60 | Props are not placed where the ground below is steeper than this, in degrees. |
| `duration` | 3 | Seconds simulated, 0.5 to 6. |
| `friction`, `restitution` | 0.6, 0.1 | Contact material of props and colliders. |

A prop that falls off the world is left out (`report.fellOff`); one still moving at the end is kept (`report.unsettled`; raise `duration`). `report.skipped` counts rejected placement attempts, not props. Props use continuous collision detection, so thin ones do not tunnel through a floor.

In a recipe the same step is the `settle` operation of `scene_apply` (see [Recipe settle](#recipe-settle)). Clutter tiles (`addons/clutter`) are streamed meshes, not instance lists, so to settle stones list the poses you want as `instances`.

### Recipe settle

```json
{ "type": "settle", "settle": {
  "id": "rubble", "geometry": "block", "material": ["stone", "rust"],
  "colliders": ["floor", "wall"],
  "area": { "min": [-2, -1.7], "max": [2, -0.5] }, "count": 80, "size": [0.1, 0.25], "seed": 5
} }
```

`colliders` are node IDs. A node needs a `box` or `sphere` geometry (a sphere must have equal scale on all axes); a group node stands for its mesh children. `geometry` is a recipe `box` or `sphere` geometry and decides the prop shape; `material` is an ID or a list of up to 8 that props pick from by seed. The operation adds a group node `rubble` and one static child per resting prop, `rubble-0`, `rubble-1` and so on, with no physics section. List `rubble` in a later settle's `colliders` to stack on it. Settling needs the Rapier peer loaded like recipe physics does, and `scene_capabilities` topic `settle` has the field list. Remove the group and its children before settling again under the same ID.

## Force fields

One list of up to 8 fields, `fields` on the `particles` section and on the `cloth` section, accelerates every particle, hair strand and cloth particle through the same evaluation (`src/force-fields.js`, `evaluateForceFields`). Each field has a `type`:

| type | acceleration | keys |
| --- | --- | --- |
| `wind` | `strength` m/s2 along `direction` (default +x) | `direction` |
| `drag` | `-strength` times the velocity, in 1/s | |
| `vortex` | `strength` m/s2 around `axis` (default +y) through `position`, along axis cross offset | `axis` |
| `magnet` | `strength` m/s2 toward `position`; a negative strength pushes away | |
| `turbulence` | smooth seeded value noise, each component within `strength` | `seed`, `scale` (cycles per metre, 1), `rate` (cycles per second, 0.5) |

Every field also takes `strength` (default 1, -1000 to 1000), `position` (default the origin), `falloff` (exponent of 1 / (1 + distance from `position`), 0 means none) and `radius` (cutoff distance, 0 means none). Unknown keys are rejected with the list of known ones.

### Spring, charge, repel-and-attract, curve and pattern fields

Five more types shape motion without hand animation: a spring that settles things toward a point, charged points that attract or repel, a point that pushes away up close and pulls in from further out, a curve that carries things along it, and a noise pattern that pushes things around. They sit in the same `fields` list and take the same `strength`, `position`, `falloff` and `radius`, so particles, hair, cloth and bodies all read them. A new type name in a recipe needs no other change.

| type | acceleration | keys |
| --- | --- | --- |
| `harmonic` | `strength` times `-stiffness * (p - position) - damping * velocity`: a damped spring. With `restLength` above 0 it springs to a shell of that radius around `position`, pushing out from inside it | `stiffness` (1), `damping` (0), `restLength` (0 to 100 m); `strength` must be 0 or more |
| `charge` | `strength` m3/s2 times `offset / (distance2 + softening2)^1.5`: inverse square, toward `position` when positive, away when negative | `softening` (metres, 0.1; 0.001 to 100) |
| `lennardJones` | `strength` times `2 x^13 - x^7` with `x = size / distance`, along the line from `position`: pushes away inside `size * 1.12`, is zero there, and pulls in beyond it (weakly, fading with distance). A negative `strength` flips both | `size` (metres, 0.5; 0.001 to 100) |
| `guide` | pulls toward the nearest point of a curve with `strength`, pushes along its tangent with `along` and swirls around it with `swirl` (all m/s2; `along` and `swirl` start at 0); `radius` and `falloff` count the distance to the curve, not to `position` | `curve` (2 to 128 points `[x,y,z]`), `closed` (false), `softening` (0.05) |
| `texture` | `mode: "gradient"` flows downhill of seeded value noise, `"curl"` swirls along its curl and never piles things up; `strength` m/s2 per noise cell | `mode` (`gradient`), `scale` (cycles per metre, 1), `rate` (scroll in cycles per second, 0), `seed` |

```json
{ "particles": { "fields": [
  { "type": "guide", "curve": [[-2, 0, 0], [0, 1, 1], [2, 0, 0]], "strength": 6, "along": 2, "radius": 1.5 },
  { "type": "drag", "strength": 3 }
] } }
```

Sparks within 1.5 m of that curve settle onto it and slide along it; farther ones are left alone. The other types read the same way: `{ "type": "harmonic", "position": [0, 2, 0], "stiffness": 20, "damping": 2 }` bobs things around a point, `{ "type": "charge", "strength": -4, "position": [0, 1, 0] }` pushes them away from it, and `{ "type": "texture", "mode": "curl", "strength": 3, "rate": 0.5 }` gives drifting eddies.

- A spring is stable when the sum of `strength * stiffness` over every `harmonic` field of the list is at most `1 / step^2` and the sum of `strength * damping` is at most `1 / step` (springs add, and in the worst case they all overlap). The error names the summed value, the limit for that step and how many spring fields contributed. Each solver checks its own step: particles and hair step at 1/120 s (14400 and 120), cloth substeps at 1/240 s (57600 and 240), bodies at the scene `timestep` (3600 and 60 at 1/60 s; the library `createPhysicsScene` checks against its real `timestep`). A negative `strength` and a `restLength` above 100 m are refused. Nothing clamps a valid spring; only a non-finite acceleration component becomes 0. Code that knows its step passes `{ stepSeconds }` to `normalizeForceFields`; `stableSpringLimits(step)` gives the limits.
- `charge` is the pull of one source on each particle. Charge between particles is not modelled. The softening length keeps the pull finite at the source (the strongest pull is near `0.38 * strength / softening2`).
- `guide` finds the nearest point on the polyline through your points (at most 128 segments; `closed` adds the last one back to the first), so give it enough points for the bend you want. The pull and swirl fade to zero within `softening` of the curve so a particle settles instead of jittering.
- `texture` reads the same seeded value noise as `turbulence`, so the same seed gives the same frames. Image textures are not read; only this procedural noise.
- `lennardJones` keeps particles about `size * 1.12` from `position`. The distance is held at `0.8 * size` for the push, so the strongest push is about 31.6 times `strength` and a particle at the centre gets no push. It acts on each particle against the field's own centre; particles do not repel each other. `scene_capabilities` does not list it yet, but `fields` is an open record, so `{ "type": "lennardJones", "size": 0.6, "strength": 0.02 }` is accepted.
- Not built: image `texture` fields (only procedural noise), flock (`boid`) fields and fluid flow fields. They need an image, a flock state and a fluid solve, which a function of position and velocity cannot give.
- Hair rebuilds each frame only for `turbulence` and a `texture` with `rate` above 0. The Studio field panel still lists the five older types.
- `tests/force-fields-shaped.test.js` checks each against its closed form, the spring period and decay, the stability limit, the charge ratio and softening, the guide pull and carry, curl divergence, every error message and a repeat run.

### How each solver uses fields

- Particles under fields have no closed form, so each one is integrated from its own birth at a fixed 1/120 s (semi-implicit Euler, gravity, drag toward the wind, then the fields) every time it is asked. It is still a pure function of time: a seek back repeats exactly, and the same seed gives the same frames. The floor stops a particle where it lands. Cost grows with age, about the age times 120 steps for each live particle.
- Cloth adds the fields to the velocity of every particle at each of the four substeps, with the substep time as the turbulence time, so the recording stays deterministic.
- Hair leans: the strand tip moves by 0.02 m for each m/s2 of field acceleration at the strand root (no velocity, so drag does nothing), clamped to the strand length. A strand without turbulence builds once.
- `tests/force-fields.test.js` checks each type against a known particle path (wind against constant acceleration, drag against the exponential, magnet against free fall toward a point, vortex against the swirl direction), falloff, seeds and seeks.

## Recipe particles and hair

A recipe `particles` section holds up to 4 systems (`src/particles.js`, `src/hair.js`, `src/agent-particles.js`). It needs no peer dependency and loads on demand with the `particles` module, so a scene without particles pays nothing. Blender's particle system has the same two kinds, Emitter and Hair.

```json
{ "geometries": [{ "id": "speck", "type": "box", "bevel": 0 }],
  "nodes": [{ "id": "sparks", "geometry": "speck", "material": "glow" }],
  "particles": { "systems": [{ "node": "sparks", "seed": 11, "count": 300, "rate": 150, "lifetime": [0.8, 1.6],
                               "speed": [2, 4], "spread": 35, "size": 0.035, "drag": 0.3, "floor": 0, "scale": "shrink",
                               "emitter": { "shape": "disc", "position": [-0.8, 0, 0], "radius": 0.15 } }] } }
```

- An emitter system draws its root node's own geometry once per particle, so keep the shape low-poly. The node's transform does not move or scale particles; to carry them on a moving node, give `emitter.follow` (below). `count` is at most 2000 a system and 4000 in total, and at most 100000 vertices are drawn in total (a box with `bevel: 0` is 24 per particle, but a default `box` has a bevel and is 1176, so give particle shapes `bevel: 0`; a default sphere is too heavy; the error names the vertices per particle of the node).
- Fields and defaults are in `scene_capabilities` under `particles`: `seed`, `count`, `rate` (omit for one burst at time 0), `start` (seconds before the first birth, 0; `delay` is the same field) and `stop` (an absolute time in seconds, not a duration after `start`, and above `start`: nothing is born at or after it, so a system with a `rate` emits only inside the window; particles already born finish their life), `lifetime`, `speed` and `size` (a number or `[min, max]`), `direction`, `spread` (cone half angle, degrees), `emitter` (`point`, `box`, `sphere`, `disc` or `mesh`), `instances` and `orient` (see the next two bullets), `scale` (`constant`, `shrink`, `grow`), `drag` and `floor`. `gravity` and a steady `wind` sit on the section; wind pulls the velocity only where `drag` is above zero.
- A particle is a closed-form function of its own seeded launch values and the time (drag, wind and gravity have an exact solution), checked against a 1e-5 s integration in `tests/particles.test.js`. There is no stepping, so the state at time t never depends on earlier seeks: the same time gives the same particles, a seek backwards repeats them, the same seed gives identical bytes, and raising `count` keeps the particles already there. The landing time on a `floor` is found once per particle from its launch values.
- A hair system (`type: "hair"`) grows `count` strands from area-weighted seeded points of a `surface` node into its own `node` (the surface is only read, so several systems can share one). A strand is a triangular tube of 1 to 8 segments tapering to 15 percent, leaning off the surface normal by `lean`, bending with `droop`, and swaying by `sway` metres along the horizontal wind at `swayRate` hertz. Without `sway` the mesh is built once.
- Both kinds replace their node's part at each sampled time, so the renderer sees a topology change. `npm run smoke:agent-particles` seeks sparks and hair through the MCP preview, repeats the PNG bytes after a seek back and checks that a second session renders the same bytes.
- `scene_inspect` returns a `particles` report: per emitter the particle count, vertices per particle, `maxAlive` and `endsAt`; per hair system the strands, segments and vertices per strand.
- Collision (#614): `colliders` lists up to 8 static root nodes (4096 triangles in total, read only); particles bounce off their triangles and the floor plane with `bounce` (0 to 1; 0 sticks where it lands; 0.3 with colliders, 0 on a floor alone) and `friction` (0 to 1, 0.5): Coulomb friction removes friction times the normal impulse from the speed along the surface, so a slider slows and stops, and spin is damped by each contact. A particle on a collider, a force field or a bounce is stepped at 1/120 s from its birth with the path tested against the triangles, so a fast particle cannot tunnel through a thin mesh. A bounce slower than 0.4 m/s is zeroed (no micro-bounces), so the particle slides, and a slow slider settles. `spin` (deg/s, a number or [min, max]) turns each particle about a seeded axis until it settles. `color` ([r,g,b] at birth, [r,g,b] at death) and `alpha` (a number or [birth, death]) become vertex colours; the renderer has no per-vertex alpha, so alpha multiplies the colour: a particle fades toward black, which reads as a fade on a dark background but does not become see-through. Whole steps are remembered per particle, so playback costs one frame of steps and a seek back replays from birth, with the same bytes. Measured with 2000 particles of 60 s bouncing on a box: a seek to the end took about 0.5 s and playback about 3.5 ms a frame; most particles settle early, a particle under a field that never settles costs its whole age at every seek back.
- A mesh emitter (`emitter: { "shape": "mesh", "mesh": "wall", "from": "surface" }`; `velocityFrom` adds a vector of the mesh such as the ocean's spray, see [Spray from the sea](#spray-from-the-sea)) takes the points from another root node's mesh in its world position, so debris can come off a wall or petals off a tree. `from` is `surface` (a point on a triangle, weighted by area), `vertices` (one of the mesh vertices), `edges` (a point along an edge, weighted by edge length; `sharpAngle` in degrees keeps only the edges that are open or whose two faces bend more than that, so sparks come off a rim, and the normal is the mean of the two face normals) or `volume` (a point inside a closed mesh, found by testing random points in its bounds; an open mesh is rejected). `group` names a vertex group of the mesh (made with a `vertex_group` mesh edit) and weights the points by it: `surface` weighs each triangle by its area times the mean weight of its corners, `vertices` picks by weight, `edges` weighs each edge by its length times the lighter weight of its two ends (an edge is in the group only when both ends are painted), so sparks come off a painted edge or rim; a missing group is an error listing the groups the mesh has, and `volume` takes no group; `sharpAngle` is only for `edges`. `normalSpeed` adds a speed along the surface normal on top of `direction`, `spread` and `speed` (set `speed` to 0 for a pure push along the normal). The mesh is read once at its transform when the scene is built, so a moving source is not followed; it may have at most 8192 triangles (a `vertices` emitter has no triangle limit, only the geometry's own vertex limit). `emitter.position` offsets the points. The same seed gives the same points, and raising `count` keeps the earlier ones.
- `emitter.follow: "<node id>"` (#2829) carries the emitter on another node, for bow spray on a sailing ship or sparks on a moving part. Each particle reads that node's world matrix at its own birth time from its animation track, constraints, parents or physics body (a `float.boat` hull included), so the same `motionTime` gives the same bytes after any seek. `emitter.position`, the point inside a `point`, `box`, `sphere` or `disc` shape and the launch `direction` are all in the frame of that node: the node's rotation turns the direction (a bow emitter at `[0, 0, -1.9]` with `direction` `[0, 1, -1]` throws spray up and ahead), its scale scales the offsets, not the speed. After birth a particle moves in world space under `speed`, gravity, drag and fields; it does not ride the node, and it does not inherit the node's velocity (add speed along `direction` for that). `follow` must name another node than the system node (a system node's own transform never moves its particles, so keep it at rest) and is refused on a `mesh` emitter; an unknown id fails with the node IDs. The cost is one pose sample per particle at build, inside the usual count and vertex caps. Without `follow` nothing changes.
- `instances` is a list of up to 8 root node IDs whose geometry a particle takes, one drawn at random for each particle (leaves picked from three meshes). Leave it out to repeat the system node. `orient` is `none` (the default; only `spin` turns a particle), `random` (a random starting rotation) `normal` (the instance's +Y axis turned onto the surface normal; needs a mesh emitter with `from` of `surface` or `vertices`) or `billboard` (#2830: the instance's +Z axis, the face of a `plane` card, turned to the camera eye at the frame's `motionTime`, with the camera's up kept upward, so the card is never edge-on; `spin` rolls the card around that axis). A billboard is worked out when the frame is sampled from that frame's camera, so it follows a camera that moves with a `motion` track, in render jobs and in `scene_look`, and the same time and camera give the same cards. It costs no extra vertices. `fade` is `darken` (the default: `alpha` multiplies the colour, so the particle goes toward black) or `opacity` (needs `alpha` and a system node whose material has `alphaMode: "blend"`: the colour keeps its brightness and `alpha` becomes a per-vertex opacity, so the particle goes see-through; it does not apply to the path tracer, which still draws the plain colour). Instances share the one material of the system node, and the vertex limit is counted with the largest instance for every particle.
- Spark streaks (#1758): `type: "sparks"` is a third kind of system for the bright streaks an explosion throws (`src/particle-sparks.js`). Each spark is launched like an emitter particle (seed, `speed`, `spread`, `lifetime`, `drag`, the section's `gravity` and `wind`, `floor`, `bounce`) and drawn as an octahedron stretched along its velocity: its tail is where the spark was `shutter` seconds earlier (never before its birth), so the streak is as long as the spark travels while the shutter is open. `shutter` is in seconds, 1/48 by default (half a frame at 24 frames per second); give it the `effects.motionBlur.shutter` of the film so the streaks match the blur. A spark cools linearly from `temperature[0]` to `temperature[1]` kelvin (`[2500, 800]`), and its colour is the physical blackbody of that temperature, the same table the grid fireball uses (#1751): Stefan-Boltzmann radiance sigma T^4 / pi times the luminance 1 hue, times `intensity` (12), tapered to zero over the last 15 percent of its life. At 2500 K that is a yellow orange, at 1650 K a deep orange and at 1055 K a dark red, and the brightness falls 2500 to 800 K by a factor of about 95 before the taper. The colour is written as the vertex colour (linear radiance, above 1), so the node's material must be `"tag": "unlit"` with colour `[1, 1, 1]`; bloom then makes the hot head glow. `count` is at most 4096 in total (800 by default with the preset), `speed` at most 300 m/s, `lifetime` 0.05 to 5 s, `size` (the streak radius, metres) 0.0005 to 1, `temperature` 300 to 6000 K and falling, `intensity` 0 to 1000; anything else fails and names the range. The preset `"preset": "explosion"` fills a blast: 800 sparks, `speed` [6, 24], `spread` 180 (every direction), `lifetime` [0.5, 2], `size` [0.006, 0.014], `drag` 0.9, a 0.2 m sphere emitter; `position` is the blast point and any field you give wins over the preset. `delay` (seconds, 0 to 3600) holds the birth of every spark back, as for an emitter (`add-explosion` sets it to the blast's `start`). Sparks are a pure function of the seed and the time like every other system, 6 vertices each, and `scene_inspect` reports them with their temperature and shutter.

```json
{ "geometries": [{ "id": "speck", "type": "box" }],
  "materials": [{ "id": "spark", "tag": "unlit", "color": [1, 1, 1], "emission": 0 }],
  "nodes": [{ "id": "sparks", "geometry": "speck", "material": "spark" }],
  "particles": { "systems": [{ "type": "sparks", "preset": "explosion", "node": "sparks", "position": [0, 0.5, 0], "seed": 1758, "floor": 0 }] } }
```

  `scripts/cycles-volume-reference.py` takes an optional `sparks` block (written by `scripts/make-spark-spec.mjs` from the same launch values) that draws the same streaks in Cycles, camera-visible only, for a side-by-side with the rasterizer. See the pull request for the early, peak and late stills of the #1735 explosion and the frame cost at 1080p.
- Hair shaping (#3723, `src/hair-groom.js`), all optional and in the surface node's space: `guides` (up to 64 polylines of 2 to 9 points, root first; a strand takes the blended root-relative shape of its 3 nearest guides by root distance, so a strand rooted on a guide copies it), `clump` `{ count, amount, taper, seed }` (each strand is pulled toward the strand of its nearest of `count` seeded centres, more toward the tip as `taper` rises, root fixed) and `groom` (up to 256 strokes applied in order, which bounds the work of reshaping every strand per stroke: `{ type, center, radius, strength, falloff, direction }` with `comb` toward `direction`, `puff` along the root normal, `smooth` toward the straight root-to-tip line, `pinch` toward `center`, `cut` and `length` scaling strands whose tip is inside the sphere, `add` `{ count 1-64 (8), seed }` growing `count` new strands at random spots of the skin under the brush, thinned by the falloff, at most 4096 added strands in all, and shaped only by the strokes after it, and `slide` toward `direction` moving each root up to half the radius along the skin per stroke (so a drag across the brush moves roots about one radius) and carrying the whole strand with it, refused while `skinned` is true; each slide stroke tests every strand, so slide strokes times strands, added strands included, may not pass 1000000, and a recipe over that is refused with the numbers). Add and slide read the surface through one bounding box tree built per hair build, so their cost follows the strands they touch, not the triangle count. An add stroke draws its spots by walking down the tree by area (a brush that covers a whole region costs one step, not one per triangle), so the strands are spread evenly over the brushed skin; the limits are 4096 added strands in all, 1000000 slide strand moves, and 250000 tree boxes looked at by all add strokes together, and a recipe over either is refused with the numbers and what to reduce. Inside the inner half of a slide brush a root follows the drag one to one, and only the rim fades, so a drag of two radii moves the roots under it about one radius. Strokes turn segments and keep their lengths. Three more strokes work on every strand and have no `center`; each moves a strand's points by an amount that is zero at the root and full at the tip, so the root stays on the surface (lengths are in the surface node's space, `seed` 0 to 4294967295, default 1, same seed same hair): `curl` `{ radius, turns, phase }` winds each strand in a helix around its own line (radius 0.0001 to 100, default 0.01; turns 0.25 to 16, default 3; phase 0 to 1, default 0, how far each strand's start angle is randomised), `frizz` `{ amount, fraction }` gives each point a random push up to `amount` (0.0001 to 100, default 0.02) on a `fraction` of the strands (0 to 1, default 1), and `noise` `{ amount, scale }` pushes points up to `amount` along a smooth field with features about `scale` long (0.001 to 100, default 0.1), so neighbouring strands wave together. Four more strokes (#3752, `src/hair-groom-shape.js`) reshape every strand along its own length, the root fixed and the number of points kept (set by `segments`), in this table:

  | Stroke | Fields | What it does |
  | --- | --- | --- |
  | `trim` | exactly one of `length` (metres in the surface node's space, 0.0001 to 10000) or `fraction` (0.01 to 1 of each strand) | Cuts the strand to that length and spreads its points evenly along what is left. A strand already shorter is untouched. |
  | `resample` | none | Spreads the points evenly by distance along the strand, the root and the tip kept, so uneven spacing from earlier strokes is evened out. |
  | `straighten` | `amount` (0 to 1, default 1) | Moves each point toward the straight line from root to tip, keeping its share of the length. 1 gives collinear points, 0 changes nothing. The tip stays, so a curved strand ends up shorter. |
  | `roll` | `axis` (needed, not zero), `angle` (radians, -100 to 100, needed), `fraction` (0.01 to 1, default 0.3) | Winds the last `fraction` of the strand about `axis`: segments turn by more of `angle` the nearer the tip, none at the start of the roll. Segment lengths stay and the part before the roll is not moved. |

  `scene_capabilities` does not list these four strokes yet. An unknown stroke `type` error names every type, and a wrong field error names the fields of that stroke.

  `resample` cannot change how many points a strand has: set `segments` for that. Braid and shrinkwrap are not here. Without these strokes the bytes are unchanged.
- Children, density and skin (#3881, `src/hair-children.js`, `src/hair-skin.js`), all optional; a scene without them builds the same bytes as before. In the words below a guide is a strand of the system (`count` of them), and the shaping above runs on guides first.
  - `children` `{ count, radius, clump, roughness, lengthVariation, seed }` grows `count` children (1 to 32, default 4) from each guide. A child is the guide shifted sideways in the tangent plane at the guide's root by a seeded distance up to `radius` (metres in the world, 0.0001 to 100, default 0.01), so every child root is within `radius` of its guide root. The shift is flat, so on a curved surface a child root sits a little off it: on a sphere of radius 0.1 m, a child 0.05 m from its guide starts about 12 mm off the surface. Keep `radius` small against the surface curvature. Children are placed around their guide and are not tested against `density` again, so they can extend up to `radius` into an area where the map is 0. `clump` (0 to 1, default 0.5) pulls the shift back toward the guide along the length: 1 puts the tip on the guide's tip. `roughness` (metres, default 0) adds a seeded push that is zero at the root and full at the tip. `lengthVariation` (0 to 1, default 0) shortens a child by a seeded share up to that much, about its root. Output order is guide 0, its children, guide 1, its children and so on, and each child draws from the `seed` (default 1), its guide's index and its own number, so raising `count` only appends strands and never changes an earlier one. Guides plus children may not pass 8192 strands: the error gives the total and the largest `count` that fits. The vertex limit for the whole section counts children too.
  - `density` `{ attribute }` names a vertex group of the surface mesh (made with a `vertex_group` mesh edit). Each of the `count` roots is drawn as before, then kept with a probability equal to the group's weight there, blended across the triangle: 0 grows nothing, 1 keeps every root, so a map of all ones builds the same bytes as no map, and the strand count is about `count` times the area-weighted mean weight. The draw is seeded per root, so the same seed keeps the same roots, and a strand's own shape does not change when the map does. A name the mesh lacks fails and lists the groups it has; a map that keeps no root fails too.
  - `skinned: true` keeps each guide's root as a triangle and barycentric position on the surface. At every time the surface node's skin is evaluated and each strand is carried from the rest triangle's frame (unit edge, face normal, their cross product) to the same triangle posed, children with their guide, so roots stay on the posed surface and strands turn with the face. At the rest pose the result matches the unskinned build to float precision. The surface node needs `skin`; without it the error says so. Strands rotate with the face and do not re-droop under gravity. On a zero-area triangle a skinned strand stays at its rest position.
- Hair cards (#3881, `src/hair-cards.js`), optional. `cards` turns every strand, guides and children alike, into one flat strip with UVs instead of a triangular tube, so a hair texture with alpha can be mapped on it. A strip has 2 vertices per point and 2 triangles per segment, so 4 segments cost 10 vertices and 8 triangles where a tube costs 15 and 24. `cards` is `{ width, taper, segments, twist, atlas, seed }`:
  - `width` (metres, 0.0001 to 10, default the system's `width`) is the strip width at the root; `taper` (0 to 1, default 0) narrows it toward the tip, 1 ending in a point; `segments` (1 to 8, default the system's `segments`) resamples the strand; `twist` (radians, -100 to 100, default 0) turns the strip about the strand, none at the root and the full angle at the tip.
  - The strip faces a direction taken from the strand's root surface normal and its tangent, never from a camera: the width axis starts across the tangent and the normal, then is carried along the strand so it does not flip on a curved strand. Where a strand stands straight along the normal (`lean` 0) a fixed world axis picks the width axis. Skinned hair carries the root normal with its face, so cards follow the pose.
  - UVs: `u` runs 0 on the left edge to 1 on the right, `v` runs 0 at the root to 1 at the tip. `atlas` `{ columns, rows }` (each 1 to 16, at most 64 cells, default 1 by 1) gives each strand one cell, picked from `seed` (0 to 4294967295, default 1) and the strand's number, and keeps its UVs inside that cell, with row 0 at `v` 0. The same seed picks the same cells.
  - The strips are single-sided surfaces: set `doubleSided` on the material, or the back of a strip is culled. Alpha texture generation is not part of this.
  - Cards count against the same budget as tubes: 100,000 vertices for the whole `particles` section, so at most 5,555 strands of 8 segments (18 vertices each), and the 8,192-strand cap still applies. The check runs before any strand is built and names the numbers.
  - Without `cards` the bytes are the same as before. Reach: the library recipe and the MCP `particles` section (it is an open record, `scene_capabilities` topic `particles` lists the fields); no tool schema field changed.
- Strand dynamics (#3881, `src/hair-dynamics.js`), library only, loaded with `loadStrandDynamics()` from `src/mesh.js`; no recipe field or tool schema changed. Limp hair drapes over a head and hangs off it, stiff hair keeps its groom, and a head that moves leaves the hair swinging behind it before it settles:

```js
const { simulateStrands, stepStrands, readStrands } = await loadStrandDynamics();
const hair = simulateStrands(groomedStrands, {            // polylines, root first, each point [x, y, z]
  colliders: [{ kind: 'ball', center: [0, 0, 0], radius: 0.5 }],
  stiffness: 0.1,                                          // 0 is a rope, 1 keeps the groomed shape
  rootMotion: time => ({ position: [Math.sin(time * 4) * 0.1, 0, 0] }),
  fields: [{ type: 'wind', direction: [1, 0, 0], strength: 4 }],
});
stepStrands(hair, 1 / 60);
const strands = readStrands(hair);                         // the same polylines, moved
```

  - Each strand is a chain of points with the root pinned to its root transform. Segments keep their groomed length (a test checks every step of a hard swing stays within 1 percent). `stiffness` pulls the points toward the groomed shape carried by the root, and `damping` (1/s, 2), `gravity` ([0, -9.81, 0]) and any force field in `fields` (wind included) move the rest. `rootMotion(time)` returns `{ position, rotation }` (a quaternion about `rootPivot`, optional) and moves every root and the shape.
  - Colliders take the cloth forms: `ball` (`sphere` is the same), `capsule` and a mesh from `createMeshCollider`; a box is not accepted. Points are pushed out along the surface normal to `strandRadius` (0.002 m) from it, and `friction` (0 to 1, one scalar) removes that share of the sideways travel of a touching point. The roots are pinned and never collided.
  - Colliders are fixed. Hair on a turning or moving head passes through it unless you pass the collider at the head's new pose with every step: `stepStrands(hair, dt, { colliders })` replaces the state's colliders first, and later calls without the argument keep them.

    ```js
    for (const pose of headPoses) {
      stepStrands(hair, 1 / 60, { colliders: [{ kind: 'ball', center: pose.center, radius: 0.5 }] });
    }
    ```
  - Fewer than 2 `substeps` or 2 `iterations` can let a strand pass through a thin mesh, since a point then travels further than the mesh is thick between pushes; keep the defaults (4 and 6) for thin walls.
  - `substeps` (4) of `iterations` (6) constraint passes, fixed point order and no random numbers: the same inputs give the same bytes, and a bake equals the same steps taken by hand. `stepStrands(state, dt)` takes `dt` above 0 and up to 0.1 s.
  - `bakeStrands(strands, options, { frameCount, framesPerSecond })` returns one Float64Array of points per frame, frame 0 the input shape (a `seconds` option is ignored, so a bake never pre-rolls). Up to 16,384 strands of 2 to 64 points, and strands times points times frames may not pass 2,000,000; the error names the `frameCount` that fits.
  - Measured on the dev machine: 10,000 strands of 8 points take about 46 to 58 ms for one 1/60 s step (range over runs) (4 substeps, 6 iterations, one ball, one wind field).
  - Not included: strand to strand collision, moving colliders, a recipe field that turns it on in `particles`, and a bake into the scene's frames.
- Child strands that follow simulated guides (#3881, `src/strand-children.js`), library only, loaded with `loadStrandChildren()` from `src/mesh.js`; no recipe field or tool schema changed. Simulating every hair is slow, so simulate a few guides and let many children follow them without solving the children:

```js
const { growChildStrands, followGuideStrands, bakeStrandGroom, readBakedFrame } = await loadStrandChildren();
const grown = growChildStrands(guides, { count: 5000, radius: 0.03, clump: 0.6, roughness: 0.004, lengthVariation: 0.2, seed: 4 });
const hair = simulateStrands(guides, { stiffness: 0.15 });
stepStrands(hair, 1 / 60);
const childPoints = followGuideStrands(grown.binding, hair);  // Float32Array, no solving
const bake = bakeStrandGroom(guides, { count: 5000, radius: 0.03 }, { stiffness: 0.15 }, { frameCount: 90, framesPerSecond: 30 });
const frame = readBakedFrame(bake, 12.5);                        // guides then children, frame 12 and 13 blended
```

  - `growChildStrands(guides, options)` takes guide polylines (root first, 1 to 1,024 guides, all with the same 2 to 64 points) and `count` children (1 to 50,000) scattered by `seed` within `radius` metres of guide roots in the plane across the guide, or explicit `roots`. Each child blends its nearest `k` guides (1 to 8, default 3) by inverse square distance, so a child rooted on a guide is that guide. `clump` (0 to 1, default 0.5) pulls the child onto its nearest guide, nothing at the root and `clump` at the tip, shaped by `clumpPower` (0.1 to 8, default 1); `roughness` adds seeded jitter in metres that is zero at the root; `lengthVariation` (0 to 1) shortens a child about its root. Every draw comes from the seed and the child number, so the same input gives the same bytes and a larger `count` only appends children.
  - `followGuideStrands(binding, guideState, out)` moves the children to a new guide state with one weighted sum per point plus the offset each child was grown with: no solving. `guideState` is a `simulateStrands` state, its `positions`, a flat array or the polylines `readStrands` returns. The offsets are fixed in world space, so a child does not turn if the guides rotate, and its length can change a little as guides move apart; it stays within its grown distance plus the spread of its guides. Measured on the dev machine: 100 guides of 8 points and 10,000 children take about 1 ms a follow (median of 20, range 0.8 to 2.2 ms); growing the 10,000 children takes about 130 ms once.
  - `bakeStrandGroom(guides, childOptions, dynamicsOptions, { frameCount, framesPerSecond })` simulates the guides, follows the children at every frame and returns one Float32Array of frames x strands x points x 3 (guides first, then children; frame 0 is the input shape). The total may not pass 8,000,000 numbers (32 MB) and the error names the largest `frameCount` that fits. `readBakedFrame(bake, frame)` returns a view for a whole frame and a linear blend of the two frames around a fractional one. A bake equals the live simulation at its stored frames (to float32) and replays the same bytes.
  - Groom brush in Studio (#3881, `src/studio-groom-brush.js`): select an object that grows hair, open the Physics & Rig tab, press "Groom hair with a brush" on its Particles card, pick `comb`, `cut`, `length`, `puff`, `smooth`, `pinch`, `add` (grows strands on the skin; the preview swaps the hair part while you drag) or `slide` (moves roots along the skin), set the radius and strength, and drag on the hair. The strands change while you drag, and letting go adds the drag as ordered `groom` strokes in one edit, so one undo takes the whole drag. A dab lands every half radius, on the strand point nearest the eye within the radius or else on the scalp; `comb` turns the strands toward the way you drag. A hair system keeps at most 256 strokes in all, so a long drag is thinned evenly to the room left, and a full list says so and adds nothing.
  - Not included: a recipe field for snake hook and density (library only, see below), children that collide, and a bake into the scene frames.
- Strand fur that follows a moving surface (#4226, #4230, `src/hair-fur.js`, `src/hair-ribbons.js`, `src/hair-shader.js`, `src/hair-gpu.js`, `src/hair-gpu-solver.js`), library only, loaded with `loadFur()`; no recipe field or tool schema changed, so an agent cannot reach it yet. The fur is stored on the triangles of the surface, so it stays rooted when the surface moves, turns or is skinned. A few guide strands are simulated and the rest follow them, and the strands are drawn as thin ribbons that face the camera with a hair shading model:

```js
import { loadFur } from 'crucible/addons/mesh';
const { growFur, createFurSimulation, stepFur, readFur, smoothStrands, buildStrandRibbons } = await loadFur();   // before the renderer is created
const fur = growFur(body, { guides: 900, children: 44, points: 9, length: [0.04, 0.06], comb: [0, -0.6, -1], clump: 0.3, frizz: 0.06, seed: 11 });
const simulation = createFurSimulation(fur, body, { stiffness: 0.14, damping: 3 });
const look = { eye, rootColor: [0.03, 0.012, 0.006], tipColor: [0.36, 0.17, 0.07] };
let strands, smooth, geometry;

// Every frame: step the guides, read every strand, round the corners and rebuild the ribbons into the same arrays.
stepFur(simulation, 1 / 60, { positions: posedBody, fields: [{ type: 'wind', direction: [1, 0, 0], strength: 8 }], colliders });
strands = readFur(simulation, strands);
smooth = smoothStrands(strands, fur.strandCount, fur.pointsPerStrand, 2, smooth?.points);
geometry = buildStrandRibbons(smooth.points, fur.strandCount, smooth.pointsPerStrand, look, geometry);
renderer.replaceParts([...parts, { geometry, material: { tag: 'hair', color: [1, 1, 1], roughness: 0.85, doubleSided: true } }]);
```

  For a coat that moves in real time, the GPU builds the ribbons and steps the guides. The part goes to the renderer once:

```js
const { createFurRibbons, createFurSolver } = await loadFur();
const ribbons = createFurRibbons(simulation, look);
const part = { geometry: ribbons.geometry, material: { tag: 'hair', color: [1, 1, 1], roughness: 0.85, doubleSided: true } };
renderer.replaceParts([...parts, part]);
const solver = createFurSolver(simulation);

// Every frame: step the guides on the GPU, then rebuild the ribbons from them in place.
solver.step(renderer, 1 / 60, { positions: posedBody, fields: [{ type: 'wind', direction: [1, 0, 0], strength: 8 }], colliders });
ribbons.update(renderer, part, { eye, solver });
```

  - `growFur(surface, options)` takes `{ positions, normals, indices }` in world space (at most 500,000 vertices) and returns the fur: `guideCount`, `strandCount`, `pointsPerStrand` and the strands themselves. The style choices are options, none is fixed in the code:

    | Option | Default | Range | What it does |
    | --- | --- | --- | --- |
    | `guides` | 200 | 1 to 1,024 | Strands that are simulated. A guide whose root lands on bare skin is dropped, so `guideCount` can be lower. |
    | `children` | 16 | 0 to 64 | Strands that follow each guide without solving. |
    | `points` | 8 | 3 to 32 | Points on a strand. |
    | `length` | `[0.06, 0.09]` | 0.001 to 2 m | One length, or `[shortest, longest]`. |
    | `lengthVariation` | 0.25 | 0 to 1 | How much shorter a child can be than its guide. |
    | `spread` | 0.15 | 0 to 1 | Random lean of each strand. |
    | `comb` | `[0, -1, 0]` | 3 finite numbers | The direction the coat lies toward. |
    | `combAmount` | 0.35 | 0 to 1 | How far a strand bends over along `comb` on its way up: 0 stays straight, 1 lies flat. |
    | `combRoot` | 0.5 | 0 to 1 | How far the root already leans along `comb`: 0 leaves the skin straight out, 1 leaves it along the skin. |
    | `curl`, `curlTurns` | 0, 2 | 0 to 0.5, 0 to 16 | Radius of the curl as a share of the strand length, and its turns. |
    | `frizz` | 0 | 0 to 0.5 | Random kinks, as a share of the strand length. |
    | `clump` | 0.4 | 0 to 1 | How far the tips of the children pull onto their guide. |
    | `seed` | 1 | 0 to 4,294,967,295 | The same surface, options and seed give the same bytes. |
    | `density` | none | one number from 0 to 1 for each vertex | Painted map: 0 leaves the skin bare, such as round the eyes. |
    | `lengthMap` | none | one number from 0 to 1 for each vertex | Painted map that scales the length, such as short fur on a face. A strand never gets shorter than 1 mm. |
    | `combMap` | none | one `[x, y, z]` for each vertex, each number from -10 to 10 | Painted flow: the direction the fur lies toward there in place of `comb`, such as away from the nose on a face. Its length scales `combAmount`, up to lying flat, and a zero direction keeps `comb`. |
    | `skinClearance` | 0.0005 | 0 to 0.05 m, or `null` | Keeps every strand that far above the skin near its own root, so wind and gravity cannot push fur into the body it grows on. `null` turns it off for long hair that hangs past the surface, which needs `colliders`. |

  - A value out of its range throws an error that names the option, the range and the value it found. An example: `Fur combRoot (0 leaves the skin straight out to 1 leaving it along comb) must be from 0 to 1; found 2.` A coat can hold at most 50,000 strands, and that error names the number of children that fits. A map of the wrong length names the number of vertices it needs. A surface without matching `normals` or whole triangles says which array is wrong.
  - `combRoot` changes how wind reads. Fur that stands straight out (0) is the fluffiest ball, but its lee side already points down the wind, so only the windward side moves. At 0.5 the coat keeps most of the fluff and both sides move. Near 1 the coat is sleek.
  - `createFurSimulation(fur, surface, dynamics)` takes the options of `simulateStrands` above (gravity, damping, stiffness, fields, colliders) except `rootMotion`: the surface moves the roots. `stepFur(simulation, dt, { positions, colliders, fields })` carries the roots and the groomed shape onto the surface as it is posed now (the same vertices and triangles, after any move, turn or skin deformation) and steps the guides, which keep their segment lengths. `dt` is above 0 and at most 0.1 s. A gust is a wind field whose strength changes from step to step, and `colliders` are for other things the fur touches, such as a hand. `poseFur(simulation, positions)` carries the fur onto a posed surface without stepping.
  - The fur stays out of the skin with no collider. After each step every guide point that sank into the skin is lifted out of it and loses the speed that carried it in. The skin near a root is read as a ball from the vertex normals of its triangle (a plane where the skin is flat or hollow), so the surface needs normals that match its shape. Lifting a point stretches its segment and restoring the length can sink it again, so the solver repeats both up to 12 times and stops when nothing was lifted.
  - `readFur(simulation, out)` returns the points of every strand in one Float32Array, guides first. A child is rooted on its own triangle and copies how its three nearest guides bend. Each bend is turned from its guide's skin normal onto the child's, so the shape follows the curve of the skin. The child is lifted out of the skin the same way. Pass the last array as `out` to write into it.
  - `smoothStrands(points, strandCount, pointsPerStrand, subdivisions, out)` rounds the corners for drawing (1 to 8 pieces a segment, default 2) and returns `{ points, pointsPerStrand }`. `buildStrandRibbons(points, strandCount, pointsPerStrand, { eye, rootWidth, tipWidth, rootColor, tipColor, colorVariation, rootShade }, reuse)` returns the geometry of a part: two vertices for each point, spread across the view from `eye`, tapering from `rootWidth` to `tipWidth` (metres), coloured from root to tip with a different brightness for each strand. `eye` is required and colours are 3 numbers from 0 to 1. The geometry can hold at most 4,000,000 vertices. Pass the last geometry as `reuse` to write into the same arrays, then hand the parts to `renderer.replaceParts`. Both work without a renderer. This is the CPU path: the fallback, and the reference the GPU path is checked against.
  - `createFurRibbons(simulation, { eye, subdivisions, rootWidth, tipWidth, rootColor, tipColor, colorVariation, rootShade })` builds the same ribbons on the GPU for a coat that moves every frame. It returns `{ geometry, strandCount, update, dispose }`. Put `geometry` in a part and hand the part to the renderer once. Then call `update(renderer, part, { eye, keep, widen, leastWidthAngle, solver })` after every step. An update uploads only the guide points and the posed surface vertices. One WebGL2 transform feedback pass then places every child strand, lifts it off the skin, rounds its corners and spreads it into a ribbon that faces `eye`. The pass writes into the vertex buffers the renderer already draws, and puts back the GL state it used. `dispose()` frees the GPU objects. It needs a WebGL2 renderer that already holds the part, and the error says so otherwise.
  - `keep` (above 0 to 1, default 1) draws only that share of the strands: the guides first, then an even sample of the children. `widen` (default `strandCount / kept`) makes the strands left that much wider, so the coat covers the same area. `furShareAtDistance(distance, fullDistance, { falloff, least })` gives a share for fur far from the camera: 1 up to `fullDistance`, then `fullDistance / distance` to the power `falloff`, down to `least` (default 0.1). At the default `falloff` of 1 a widened ribbon stays as wide on screen as it was at `fullDistance`. A higher `falloff` (at most 4) thins faster and starts to show as stringy locks. `leastWidthAngle` (0 to 0.1 radians, default 0) keeps a ribbon from getting narrower than that angle as seen from `eye`, such as the angle of half a pixel, so thin tips do not flicker.
  - `createFurSolver(simulation)` steps the guides on the GPU in place of `stepFur`. It returns `{ simulation, step, read, textures, dispose }`. `step(renderer, dt, { positions, fields, colliders })` takes what `stepFur` takes and does the same sums in 32-bit floats. One draw into a float texture solves every guide: each texel runs all the substeps, the length and collider passes and the same 12 rounds of lifting off the skin. A step uploads only the posed surface vertices. The guides start from where the simulation is at the first step, so a coat can settle with `stepFur` first. Pass the solver to the ribbons as `update(renderer, part, { eye, solver })` and they read the guides where they are, with nothing to upload.
  - The guides in the simulation itself stand still while the solver steps. `read(renderer)` copies the guides and their speeds back into it, for `readFur`, a check or a save. It waits for the GPU, so keep it out of a frame. A `stepFur` after that does not reach the solver: make a new solver to go back to the GPU. The solver runs the `wind`, `turbulence`, `vortex`, `drag` and `magnet` fields and ball and capsule colliders. For a shaped field or a mesh collider the error names `stepFur`. It needs WebGL2 and `EXT_color_buffer_float`, and the error says so otherwise: catch it and step with `stepFur`.
  - The material tag `hair` shades the ribbons: the vertex normal carries the direction of the strand. It is Kajiya-Kay diffuse with two shifted highlights, one white and sharp and one tinted and broad (after Scheuermann, standing in for the R and TRT lobes of Marschner), and a glow when the light is behind the strand (standing in for TT). It is an approximation for real time, not the Marschner model, and it does not conserve energy. `roughness` sets how wide the highlights are along the strand. The white one is a lobe `roughness` squared radians wide (never under 0.04). It carries the 4.6% of the light that a strand of index 1.55 reflects. Smooth hair (0.3) has a sharp white streak, 0.55 a soft sheen, and a matt coat (0.85) a broad dim one that never whitens a patch of fur the wind has laid flat. The sun (with its shadow map), the two studio fills, point lights and the ambient light reach it.
  - Importing the module adds the tag and its shading to the renderer, as the impostor card does, and a renderer that never loads it carries none of the code. Call `loadFur()` before you create the renderer: a shader compiled earlier has no hair shading and draws the strands as an ordinary surface. For fur to shade itself on a small subject, give the renderer tight `shadowBounds`.
  - The GPU path, measured on the dev machine (RTX 3060, i7-14700KF, Chrome with ANGLE on Direct3D 11) on a coat of 39,312 strands of 9 points, 887 of them simulated guides. The coat is on a ball-shaped animal 0.24 m across, in a strong wind (a breeze, a gust, three turbulence fields and the skin), drawn as 2.5 million triangles at 1080 by 1080 with 4x MSAA. Each stage is timed over 115 frames with the GPU made to finish its work. One 1/30 s step of the guides with `createFurSolver` takes 0.77 to 0.84 ms. Building every ribbon takes 1.7 to 1.8 ms and the draw 4.7 to 4.9 ms. A whole frame takes 7.3 to 7.7 ms by the clock over four runs. With another job holding the GPU near 100% the same frame took 26.8 and 30.1 ms. The first step also compiles the solver shader, which takes 0.24 to 0.30 s. A coat of 900 guides of 32 points with all 8 field and 16 collider slots full steps in 24 to 29 ms (347 to 378 ms with `stepFur`), and its shader compiles in about 0.7 s.
  - The GPU solver follows `stepFur` step by step without matching it bit for bit. One step from the same guides on both, 12 times over (3 times for the 900 guides), leaves the furthest guide point this far apart:

    | Case | RTX 3060 (Direct3D 11) | Apple M5 (Metal) |
    | --- | --- | --- |
    | The wind of the demo, strong | 0.88 µm | 0.91 µm |
    | The wind of the demo, light | 0.24 µm | not run |
    | A vortex, drag, a magnet and a wind with a falloff and a radius | 0.26 µm | 0.22 µm |
    | Flat skin | 0.84 µm | 0.97 µm |
    | No `skinClearance` | 0.06 µm | 0.05 µm |
    | Stiffness 1 on skin that moves | 0.03 µm | 0.03 µm |
    | 900 guides of 32 points, every field slot and 16 collider slots full, no friction | 0.27 µm | 0.28 µm |
    | A ball and a capsule that push the coat 30 mm aside, no friction | 1.53 µm (0.25 µm in the light wind) | 1.34 µm |
    | The same ball and capsule with friction 0.3 | 27 µm (49 µm in the light wind) | 154 µm |

  - So a step agrees within 1 µm where no collider touches the fur, and on the 900 guides with their 16 colliders. Against the ball and the capsule without friction, one coordinate of 287,388 was over 1 µm, on a strand the colliders moved. With friction, 28 coordinates were over 1 µm, all on strands the colliders moved, and the worst seen on either GPU is 0.154 mm. A point that rests on a collider is tested against its surface in every pass. Where 32-bit and 64-bit floats fall on different sides of that test, one of them takes the friction of the contact once more. The GPU ribbons sit within 0.15 µm of the CPU ribbons built from the same guides.
  - Over 150 frames in the strong wind and 60 frames in the light wind, the GPU guides swing as the CPU guides do: 12.5 to 43.0 mm and 3.9 to 5.3 mm from the groomed shape. No number is not finite, no segment changes length by more than 4 parts in a million and no guide point is inside the body. On the Apple M5 (MacBook Air, Chrome with ANGLE on Metal) the same bench ran with no GL error and the same guide health. A frame took 27 ms there, from a remote shell at low priority, so that time says little about the machine.
  - The CPU path, measured on the same machine, coat and picture size. One 1/30 s `stepFur` (4 substeps, 6 iterations, a breeze, a gust, three turbulence fields and the skin) takes 13.3 to 13.7 ms. A frame then takes 52 ms in `readFur`, 5.9 ms in `smoothStrands`, 28 ms in `buildStrandRibbons`, 29 ms to upload the ribbons and 37 to 57 ms to draw: 165 to 184 ms a frame by the clock, so this path suits stills and offline clips. Over 150 frames in a strong wind (stiffness 0.06) the guide tips swing 12.5 to 43.0 mm from the groomed shape and move 3.5 to 9.6 mm a frame. Over 60 frames in a light wind (stiffness 0.14) they swing 3.9 to 5.3 mm. In both runs no number is not finite, no segment changes length by more than one part in 10^14 and no guide point is inside the body.
  - Not included on the GPU path: a shaped field, a texture field and a mesh collider, which need `stepFur`. The solver keeps a strand where it was for a step in which its posed triangle has no area, and the ribbons give the children of such a triangle no frame (the CPU path falls back to the rest frame). The solver solves the whole strand again for each of its points, so the cost of a step grows with the square of `points`. The arrays of `geometry` stay at the rest pose, because the moving vertices live only in the GPU buffers: an export or a path tracer sees the rest pose. Thinning is one share for the whole coat, not a share for each strand by its own distance. It ran on two GPUs (RTX 3060 on Direct3D 11, Apple M5 on Metal) and on no phone.
  - Not included at all: a recipe field, a scene tool and a Studio control, a bake into render jobs and GLB export. Children are not solved: their lengths can change a little and they touch only the skin near their own root, not the colliders. The skin near a root is one ball or plane, so a strand long enough to reach past a fold, a limb or another part of the body can still enter it. Strands do not collide with each other, and the roots move once a step and not once a substep. Point lights are not shadowed on hair, and spot and area lights do not reach it. The path tracers have no hair shading.
- Boids and keyed particles (#3752, `src/particle-boids.js`), library only, loaded with `loadParticleBoids()`; no recipe field, no scene tool field and no schema changed, so an agent cannot reach them yet and `scene_capabilities` does not list them. A flock keeps together, lines up and steers round things, and a cloud of points morphs from one shape to the next:

```js
import { loadParticleBoids } from 'crucible/addons/mesh';

const { createBoids, stepBoids, boidsToInstances, keyedParticlePath } = await loadParticleBoids();
const bounds = { min: [-8, 0, -8], max: [8, 6, 8] };
let flock = createBoids({ count: 400, seed: 5, bounds, speed: 1 });
for (let frame = 0; frame < 120; frame++) {
  flock = stepBoids(flock, 1 / 30, { goal: [0, 3, 0], avoid: [{ point: [2, 3, 0], radius: 1.5 }], bounds, maxSpeed: 3 });
}
const matrices = boidsToInstances(flock, { forward: 'z' });          // Float32Array, 16 numbers a boid, facing the velocity

const keys = [{ time: 0, points: sphereCloud }, { time: 2, points: cubeCloud }, { time: 4, points: ringCloud }];
const morphed = keyedParticlePath(keys, 1.3);                        // Float64Array, x y z for every particle
```

  - `createBoids({ count, seed, bounds, speed })` scatters 1 to 20,000 boids by `seed` in the box `bounds` with random headings up to `speed` (default 1). It returns `{ count, positions, velocities, time }` (Float64Arrays of count x 3). `stepBoids(state, dt, rules)` returns a new state and leaves the old one alone; `dt` is above 0 and up to 0.5 s.
  - Rules, all optional: `separation`, `alignment` and `cohesion` as `{ weight, radius }` (defaults 1.5 and 1, 1 and 2, 1 and 2; weight 0 turns one off), `maxSpeed` (4), `maxForce` (8), `maxNeighbors` (32), `goal` as a point or `{ point, weight }`, `avoid` as up to 64 points or `{ point, radius }` spheres (radius 1 by default), and `bounds` with `containment: { margin, weight }`. The box is soft: a boid within `margin` of a wall is pushed back in, in proportion to how deep it is, and a fast flock can still overshoot it. Speed is clamped to `maxSpeed` after every step, and the steering sum to `maxForce`.
  - Separation and avoid push away from 0 at the radius to `maxForce` at the point, alignment steers the velocity towards the neighbours' mean, cohesion steers the position towards their centre, and a goal steers towards the desired speed `maxSpeed`.
  - Neighbours come from a uniform grid with cells as wide as the largest radius in use. Each boid reacts to at most `maxNeighbors` others (a whole number from 1 to 256, default 32): the lowest-numbered boids within that largest radius. In a dense crowd a boid therefore reacts to the lowest-numbered neighbours in range, not the nearest ones. The grid reads its cell lists in index order and stops at `maxNeighbors`, so a step stays near linear even when every boid sits in one spot. Measured on the dev machine (one run each, second step): 20,000 boids spread over a 100 box take 25 ms a step, 20,000 in a 10 box take 210 ms, and 20,000 boids at one point take 46 ms (the same step took 10 s before the cap). Every sum runs in ascending boid order, so the grid gives exactly the bytes of the brute force search (`search: 'brute'`, kept for tests). The same seed and steps give the same bytes. Two boids at one point are pushed apart in exactly opposite directions, and a state with a NaN or infinite position or velocity is refused with the index.
  - `boidsToInstances(state, { orient, forward, scale })` returns column major 4 x 4 matrices (count x 16, Float32Array) with `forward` ('x', 'y' or 'z', default 'z') of the instance along the velocity and +Y as up; `orient: 'none'` keeps instances upright. A boid at rest keeps the `forward` axis along its own axis.
  - `keyedParticlePath(keys, time, { loop, interpolation, target })` takes 2 to 16 keys `{ time, points }` with rising times and the same count (1 to 20,000) of x y z points in each. Particle i travels from its point in one key to its point in the next. `interpolation` is `'spline'` (default, Catmull-Rom through every key, straight at both ends, so two keys are a straight line) or `'linear'`. Spline ignores the spacing of key times inside a segment, so unequal gaps change speed but not the route. Before the first key and after the last it holds; with `loop: true` the path goes on from the last key to the first over the average gap between keys. `target` is a Float64Array to fill instead of a new one; it may not be one of the keys' own `points` arrays (that is refused, because it would overwrite the key).
  - Not included: a recipe field or Studio panel for either, boids that collide with meshes, boids in 2 groups that react to each other, a bake to frames, and a texture that steers the flock.
- Whole-strand groom ops (#3752, `src/hair-groom-ops.js`), library only, loaded with `loadHairGroomOps()` from `src/mesh.js`. Use the recipe strokes (`trim`, `resample`, `straighten`, `roll`) inside a scene, and these library functions when you need to change the point count, coil, braid or wrap hair around a mesh. `straighten` stays the recipe stroke and the stroke `roll` bends the tip by an angle, so neither has a copy here; `resampleStrands` is here because it changes the number of points, which the stroke never does. These ops take plain polylines (root first, 2 to 256 points, at most 16,384 strands and 1,000,000 points), return new arrays and never change the input. No recipe field or tool schema changed, so an agent cannot pass them today and `scene_capabilities` does not list them; the recipe still has only `trim`, `resample`, `straighten` and `roll` strokes (no braid, no shrinkwrap, no coil).

```js
import { loadHairGroomOps } from 'crucible/addons/mesh';

const { resampleStrands, coilStrands, braidStrands, shrinkwrapStrands } = await loadHairGroomOps();
const even = resampleStrands(strands, { count: 24 });                     // or { segmentLength: 0.01 }
const plaited = braidStrands(even, { width: 0.012, frequency: 4, taper: 0.5 });
const curled = coilStrands(even, { radius: 0.02, turns: 1.5, start: 0.6, onShort: 'clamp' });
const clear = shrinkwrapStrands(even, { positions: headPositions, triangles: headTriangles }, { distance: 0.004 });
```

  - `resampleStrands(strands, { count | segmentLength })` puts every strand on `count` points or on points `segmentLength` metres apart, evenly along its length. The root and the tip are copied exactly; with `segmentLength` the last segment is the remainder.
  - `coilStrands(strands, { radius, turns, start, axis, onShort })` leaves the strand at `start` (0 to 0.99, default 0.7) of its length and winds the rest `turns` times (-64 to 64) round a circle of `radius` metres, a circle of the size you name where the stroke `roll` turns the tip by an angle. The circle lies in the plane of the strand's direction there, perpendicular to `axis` (default [0, 0, 1], its part along the strand dropped); the length the coil does not use becomes drift along `axis`. A strand with less length than the turns need follows `onShort`: `'clamp'` (default) winds as many turns as it has length for, `'skip'` leaves it as it was and `'error'` refuses the whole set with the numbers. The points sit on the coil, so resample to about 12 points a turn first.
  - `braidStrands(strands, { width, frequency, taper })` weaves groups of three. Grouping is fixed by the input: the first unused strand takes the two unused strands with the nearest roots, ties to the lower index, and one or two left over stay as they were. All strands need the same point count. Each group winds round the mean of its three strands over `frequency` weaves (0 to 64, default 3), never further than `width` metres from it; the roots do not move, the strands settle into the weave over the first 15 percent of the length, and `taper` (0 to 1) narrows it toward the tip. The three change order every 60 degrees of the weave. A plait is longer than its input. Only the sample points are kept apart, not the lines between them: once the weave has settled two strands are at least 0.87 x `width` apart at a point, and a segment between two points can pass nearer, so pick `width` and the point count for the thickness you draw. Grouping uses a grid on the roots; 16,384 strands group in about 0.1 s on the dev machine.
  - `shrinkwrapStrands(strands, mesh, { distance })` pushes points out of a triangle mesh (`{ positions, triangles }` in world space, up to 20,000 triangles, or a collider from `createMeshCollider`) until none is nearer than `distance` (0 to 1 metres, default 0.002). Roots never move. Walking from the root, a point that crossed the surface is put back on the side the strand came from. Pushed points are not rescaled, so a pushed segment changes length. A root inside the mesh stays where it is and so do the points after it that are also inside, because nothing crosses the surface; hair that starts inside a mesh is not pulled out. A mesh over 20,000 triangles is refused with its count and the limit.
- Frizz, noise and plane trim (#3752, `src/hair-groom-texture-ops.js`), library only, loaded with `loadHairTextureOps()` from `src/mesh.js`. `frizzStrands` roughens each strand on its own, `noiseStrands` moves strands that lie close together by almost the same amount, and `trimStrandsToPlane` cuts hair where it reaches a plane. They take plain polylines like the ops above (root first, 2 to 256 points, at most 16,384 strands), return `{ strands, report }` with new arrays and never change the input. The recipe `curl`, `frizz` and `noise` strokes are not changed and no tool schema changed, so an agent cannot pass these today and `scene_capabilities` does not list them. `noiseStrands` reads the same smooth noise as the recipe `noise` stroke.

```js
import { loadHairTextureOps } from 'crucible/addons/mesh';

const { frizzStrands, noiseStrands, trimStrandsToPlane } = await loadHairTextureOps();
const rough = frizzStrands(strands, { amplitude: 0.01, profile: 2, frequency: 10, seed: 3, preserveLength: true }).strands;
const waved = noiseStrands(rough, { amplitude: 0.02, scale: 0.15, seed: 3 }).strands;
const { strands: cut, report } = trimStrandsToPlane(waved, { point: [0, 1.2, 0], normal: [0, 1, 0] });  // report.removed counts strands rooted above the plane
```

  - `frizzStrands(strands, { amplitude, profile, frequency, seed, factor, preserveLength })` adds a random sideways offset (perpendicular to the strand's direction at that point) that is zero at the root and reaches at most `amplitude` metres (0 to 100) at the tip. `profile` (0.1 to 8, default 1) is the power of the length share that sets the growth, so 2 keeps the roots calm; `frequency` (0.25 to 64, default 8) is how many times the random offset changes from root to tip; `seed` is 0 to 4294967295 (default 1) and each strand has its own stream; `factor` is one number from 0 to 1 per strand. An `amplitude` of 0 returns the same bytes. Each segment changes by at most `2 x amplitude` and the strand by at most `2 x amplitude x (points - 1)`; `report.maxLengthChange` is the measured change. `preserveLength` rebuilds each segment at its original length from the root, so the total length is kept to float precision and points may end further than `amplitude` from where they were.
  - `noiseStrands(strands, { amplitude, scale, seed, profile, mask })` moves every point by a vector read from one 3D noise field at the point's own position, at most `amplitude` metres at the tip and zero at the root. `scale` (metres, default 0.1) is about the size of a feature, so two strands 0.0001 m apart move by almost the same vector and two strands several scales apart do not. `profile` and `seed` mean the same as for frizz; `mask` is one number from 0 to 1 per strand.
  - `trimStrandsToPlane(strands, { point, normal, rootBeyond, resample })` cuts every strand at its first crossing to the side `normal` points to, keeping the root side, and ends it with a new point on the plane. A strand that never crosses is copied unchanged. A strand whose root is on that far side, or on the plane and leaving it, has nothing left: `rootBeyond: 'remove'` (default) leaves it out and counts it in `report.rootBeyond` and `report.removed`, `'keep'` returns it as it was. Cut strands end with fewer points; `resample: true` puts each back on its original count, evenly along what is left, for ops such as `braidStrands` that need equal counts. `report.keptIndexes` names the input strand behind every output strand.
- Snake hook and density brushes (#3752, #4200, `src/hair-groom-brushes.js`, `src/hair-groom.js`), available in the library (`loadHairGroomBrushes()` from `src/mesh.js`), in recipe `groom` strokes (`type: 'snakeHook'` with `drag`, `type: 'density'` with `spacing`, `mode`, `seed` and `maxAdded`), and on the Studio hair groom card (`src/studio-groom-brush.js`, `src/studio-groom-controls.js`). `snakeHookStrands` drags the tips of strands along a stroke and `adjustStrandDensity` thins the strands under a brush or fills the gaps between them. When called directly from the library they take plain polylines (root first, 2 to 256 points, at most 16,384 strands), return new arrays and never change the input.

```js
import { loadHairGroomBrushes } from 'crucible/addons/mesh';

const { snakeHookStrands, adjustStrandDensity } = await loadHairGroomBrushes();
const hooked = snakeHookStrands(strands, { center: [0, 1.6, 0.1], radius: 0.08, drag: [0.05, 0, 0], falloff: 'smooth' });
const { strands: evened } = adjustStrandDensity(hooked, { center: [0, 1.6, 0.1], radius: 0.1, spacing: 0.01, seed: 7, surface: { positions: headPositions, triangles: headTriangles } });
```

  - `snakeHookStrands(strands, { center, radius, drag, strength, falloff })`: a strand whose tip is inside the brush sphere is hooked. Each hooked point is asked to move by `drag` (metres, [x, y, z]) times the brush weight there times its share of the strand length from the root, so the tip moves most and the root never moves. Segments do not stretch: every point swings about the point before it toward its target, so each segment keeps its length (to 1e-6 relative or better) and a long drag turns the tip round its parent instead of carrying it the whole way. Example: a strand of two points, root at the origin and tip at [0, 1, 0], with the brush centred on the tip, strength 1, a constant falloff and a drag of [1, 0, 0], ends with its tip at [0.7071, 0.7071, 0]. Points that are outside the radius, or before the run of points near the tip, stay exactly where they were; a strand with its tip outside the brush is copied unchanged. `strength` defaults to 1 and `falloff` to `'smooth'`.
  - `adjustStrandDensity(strands, { center, radius, spacing, mode, seed, maxAdded, surface })` aims at roots about `spacing` metres apart inside the brush. `mode` is `'both'` (default), `'remove'` or `'add'`. Remove visits the strands under the brush in an order the `seed` sets and drops one when a kept root is closer than `spacing`, so afterwards no two roots inside the brush are closer than `spacing` and strands outside the brush are never dropped. Add tries up to `maxAdded` strands (0 to 4096, default 256; 8 seeded spots for each) and keeps a spot when its root, the blend of the 3 nearest roots, is inside the brush and at least `spacing` from every other root. A new strand has the point count of its nearest neighbour and its points are that blend of the neighbours' shapes, so it looks like the hair around it; give `surface` ({ positions, triangles }) and each new root moves to the nearest point of that surface. Add does not reach a perfect packing: on a test square of four strands a full try added 10 to 15 strands where the spacing would allow about 29, so run it again with another seed to fill more. The same seed gives the same bytes. It returns `{ strands, keptIndexes, addedCount, removedCount }` with the kept strands in input order, then the added ones. An add that would pass 16,384 strands, or that needs more than 20,000,000 candidate checks (`maxAdded` x 8 x the strands near the brush), is refused before any work with the largest `maxAdded` that fits.
- Emitter children and field influence (#3752, #3881, `src/particle-children.js`, `src/agent-particles.js`), reachable both on recipe emitter systems and in the library (`loadParticleChildren()` from `src/mesh.js`, package path `addons/mesh`). Both work on a plain particle set `{ count, position, velocity?, size?, color?, age?, path? }` (flat arrays, 3 numbers per particle; `path` is `{ points, positions }` for strands, root first), never change their input and give the same bytes for the same seed:
  - In a recipe emitter system (`particles.systems[]`), `children` (`{ mode, count, radius, roundness, neighbors, clump, clumpShape, roughness, seed }`) grows `count` children (`1` to `64`, required) around each alive parent (`simple` scatters in a sphere/disc of `radius` default `0.1` and `roundness` `0` to `1` default `1`; `interpolated` blends `neighbors` `2` to `4` default `3` nearest alive parents, falling back to `simple` when fewer than 2 parents are alive; `clump` `0` to `1` default `0`, `clumpShape` `0.1` to `10` default `1`, `roughness` `0` to `100` default `0`), enforcing `(count + count * children.count) <= 4000` in both validation and baking, and `influence` (`{ density, size, velocity, seed }`) takes scalar field expressions evaluated per alive parent using stable parent IDs so density thinning never pops neighbours. `scene_capabilities` topic `particles` lists these fields.
  - Operator `bake-sim-keys` (`{ type: "operator", name: "bake-sim-keys", node, start?, end?, framesPerSecond?, tolerance?, angleTolerance? }`, `src/agent-bake-sim-keys.js`, `docs/agent-scene.md`) bakes a recipe cloth sheet (converting primitive sheets into `mesh` geometries with `bakedMorphs` + `morph` `weight` tracks) or an emitter particle system (into `<node>-p<i>` nodes with `translation`, `rotation`, `scale` and `STEP` `visible` tracks within the 128-track scene limit) and removes the live cloth sheet or emitter system.

```js
import { loadParticleChildren } from '@codepawlhq/crucible/addons/mesh';

const { particleChildren, applyParticleInfluence } = await loadParticleChildren();
const parents = { count: 2, position: new Float64Array([0, 0, 0, 10, 0, 0]), size: new Float64Array([1, 3]) };
const near = particleChildren(parents, { count: 6, mode: 'simple', radius: 0.5, seed: 4 });         // 12 children within 0.5 m of their parent
const between = particleChildren(parents, { count: 6, mode: 'interpolated', seed: 4 });             // 12 children on the segment, size 1 to 3
const thinned = applyParticleInfluence(near, { density: { texture: { type: 'fractal', scale: 2 } }, seed: 4 });
const shrunk = applyParticleInfluence(near, { size: position => (position[0] > 5 ? 0.5 : 1) });
```

  - `particleChildren(parents, { count, mode, radius, roundness, seed, neighbors, clump, clumpShape, roughness })`: `count` children per parent (1 to 64); the total may not pass 4000 points (the particle limit) or 8192 strands (the hair limit), checked before anything is built, and the error gives the numbers and the `count` that fits. `simple` scatters children inside a ball of `radius` (default 0.1 m) around the parent, flattened in height by `roundness` (1 a ball, 0 a flat disc). `interpolated` needs 2 or more parents and puts each child between its parent and the nearest `neighbors` minus 1 others (2 to 4, default 3) with random barycentric weights, so two parents give children on the segment between them. Children inherit `velocity`, `size`, `color` and `age` as the weighted mean of those parents. The result lists each child's `parent`, and in interpolated mode its `sources` and `weights`. A child is keyed by seed, parent and its own number, so raising `count` keeps the earlier children. In interpolated mode the nearest parents of each parent are found once per parent with a uniform grid (4000 parents with 1 child each take about 6 ms; ties in distance go to the lower parent number), not once per child.
  - Strand parents (a `path`): each child follows the weights-blended parent path and keeps its root offset times `1 - clump x t^clumpShape` along the length `t` (0 root, 1 tip), so `clump` 1 ends exactly on the tip and 0 keeps the offset the whole way; `roughness` adds a seeded offset that grows from the root. `clump` and `roughness` mean the same as in the hair `children` options (the pull toward the parent tip and the shake that grows along the strand), with different defaults and ranges: here `clump` defaults to 0 and `radius` to 0.1 m (0 to 1000), while hair `children` defaults `clump` to 0.5 and `radius` to 0.01 m (0.0001 to 100); `clump` is 0 to 1 and `roughness` 0 to 100 (default 0) in both, and only this function has `clumpShape` (0.1 to 10, default 1, where hair always pulls in a straight line). Strands with guides, density maps and baked frames already exist in `loadStrandChildren` and the hair `children` field; this one is for particles you hold in code.
  - `applyParticleInfluence(particles, { density, size, velocity, length, seed })`: each is a field expression (any expression of the field evaluator, so `texture` works, read at the particle position) or a function `(position, index) => number`. `density` keeps a particle when a seeded hash of its key is below the value (0 to 1), so 0 keeps none, 1 keeps all and a higher value keeps a superset; `size` and `velocity` multiply by the value, `length` scales a strand from its root, none below 0. The key is the particle's `id` when the set carries an `id` array (one whole number from 0 to 4294967295 per particle, kept in the result), otherwise its number in the set you give, so without ids the keep rule is by position in the input: `source` of the result maps each kept particle back to that number, and applying density again to the result keys by the new numbers and thins a second time. Give the set `id`s to thin by identity. Every value a field expression or function returns must be finite: one that is not (NaN or infinity) fails naming the influence, the particle number and what to pass (the field evaluator already turns a division by zero into 0 and refuses `log` of 0, so this only fires for a function).
- Not included: collision between particles, collision with a moving node, particles that follow a moving node, hair collision in a recipe, an interactive brush, adding or sliding strands, an image texture as a density map, children that borrow their neighbours' shapes, UVs on tube hair, alpha texture generation and fur shading.
- Measured on the dev machine: creating a scene with 4000 box particles (96000 vertices) takes about 57 ms, and each seek takes 8 to 15 ms; the test bounds a seek at 150 ms.

No Blender parity is claimed for either kind: Blender's particle physics, force fields, children and hair dynamics are not reproduced, and no comparison against a Blender render was run.

### Decision: smoke, fire and liquid in the browser

Smoke and fire: one baked solver ships, behind `add-explosion` only. `src/gas-sim.js` (Stable Fluids advection and pressure projection, buoyancy, vorticity confinement, a fuel to flame burn) bakes one ground blast at 32 cubed for 72 frames, keyed by fuel and seed and cached on disk, and the grid volume's box scales it to the asked `size` (`src/explosion-grids.js`, `docs/agent-scene.md`). A grid volume (`shape: "grid"`, `docs/volumetric.md`) also draws density, temperature and flame grids baked by EmberGen, Houdini or Blender. There is no general smoke or fire tool with free emitters, colliders or wind. The solver stays one fixed, cached bake rather than a simulation per call because the solver is the cost, not the volume look. A naive CPU step (semi-Lagrangian advection of density plus 20 pressure passes, unoptimised JavaScript, measured on the dev machine) takes about 0.09 s on a 32 cubed grid, 0.14 s on 48 cubed, 0.46 s on 64 cubed and 1.3 s on 96 cubed. A 10 second clip at 60 frames is 600 steps: about 4.6 minutes of baking at 64 cubed, and 157 MB of density frames at 4 bytes a cell, before velocity and temperature. That does not fit an agent's tool call or the package budget. A recipe can already use the depth-clipped volumetric fog, and emitter particles with `scale: "grow"` for puffs. A longer or larger smoke or fire is baked outside the browser, as Spume does for liquid, and played back as a grid volume sequence.

Liquid: keep `addons/spume` playback and do not add a browser solver. Spume plays a baked liquid as parts in 8793 bytes gzip (the `entry:spume` baseline from `npm run size`), and the bake runs offline in another project. A browser FLIP or SPH solver would add its own code, a bounded step budget and a surface reconstruction, and it would face the same step times as the grid above. No browser liquid solver was written or measured, so no speed claim is made about one. Revisit only when an agent task needs a liquid that Spume cannot play back.

### Flipbooks, curves, presets, beams and trails

All of these are closed-form in the time asked, so a seek or a frame-range render repeats exactly and the same seed gives the same positions.

- `flipbook: { rows, columns, frames, fps, loop }` on an emitter system shows one cell of the material `map` per particle (cell 0 top left, left to right then down). Without `fps` the sheet plays once across each particle's life. The system node needs UVs, so use a plane; a plane with `segments: 1` is the cheapest card.
- `sizeOverLife`, `alpha` and `color` take a number, `[start, end]` or up to 8 `[time, value]` stops (`[time, [r, g, b]]` for colour), time 0 to 1 over the life. `gravityScale` and `acceleration` shape one system's fall or rise.
- `preset: "smoke" | "fire" | "sparkles"` fills the fields the system leaves out. Smoke wants an `alphaMode: "blend"` material (it fades by opacity), fire and sparkles an `alphaMode: "add"` one, all on a plane with a soft round map. Rain is a separate feature. A plane or grid node with no `segments` is drawn as one quad by a preset, so the preset counts fit the vertex budget; a `segments` you give wins.
- `type: "beam"`: `{ node, from, to, width, segments, curve, scroll, repeat, color, alpha, fade }`. `from` and `to` are node IDs or `{ node, offset }`; the strip follows their animated poses and turns around its axis to face the camera. `curve` lifts the middle of a bow, `scroll` moves the texture along it in `u` per second.
- `type: "trail"`: `{ node, follow, offset, lifetime, segments, width, alpha, color, repeat, fade }`. Ring `i` reads the pose of `follow` at `time - lifetime * i / segments`, so frame N never depends on earlier frames; ages before time 0 are hidden.

Limits: beams 64 segments, trails 128, trail lifetime 0.05 to 10 s, at most 4 systems and the existing vertex budget.

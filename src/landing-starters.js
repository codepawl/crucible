// Starter prompts for the home composer. Each one is a scene Crucible Studio builds well, written the way a person
// would ask for it. The page shows a few at random on each visit, so a returning visitor sees new ideas.
export const STARTER_PROMPTS = [
  { label: 'Forest cabin at sunrise', prompt: 'A small timber cabin in a pine forest at sunrise, soft fog between the trees, slow push-in' },
  { label: 'Product turntable', prompt: 'A matte ceramic coffee dripper on a turntable with soft rim light, one slow 360 degree orbit' },
  { label: 'Neon street in the rain', prompt: 'A rainy city street at night, neon shop signs reflecting in the puddles, camera gliding along the curb' },
  { label: 'Exploded wristwatch', prompt: 'An exploded view of a mechanical wristwatch, the parts float apart and settle back together' },
  { label: 'Floating island', prompt: 'A floating island with a waterfall at golden hour, slow orbit with clouds drifting below' },
  { label: 'App launch hero', prompt: 'A phone floating over a soft gradient backdrop, screen glowing, gentle tilt for an app launch video' },
  { label: 'Lighthouse in a storm', prompt: 'A lighthouse on a rocky coast in a storm, the beam sweeping through heavy rain' },
  { label: 'Retro scooter', prompt: 'A retro scooter in a clean studio with blue and orange rim lights, slow dolly around it' },
  { label: 'Street corner diorama', prompt: 'A miniature street corner diorama with a cafe and a bus stop, tilt-shift depth of field' },
  { label: 'Sneaker reveal', prompt: 'A sneaker spinning above a pedestal, dramatic top light and dust in the air' },
  { label: 'Station over a planet', prompt: 'A space station orbiting a planet at dawn, the sun flaring over the horizon' },
];

/** Picks `count` different starters, using `random` (Math.random by default) so tests can pass a fixed sequence. */
export function pickStarters(count, random = Math.random) {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`pickStarters needs a whole count of 0 or more, got ${count}.`);
  }
  const pool = [...STARTER_PROMPTS];
  const picked = [];
  while (picked.length < count && pool.length > 0) {
    const index = Math.floor(random() * pool.length);
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}

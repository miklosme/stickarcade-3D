# Rendering: the 3D Cast layer, the light system, shadows and `game:shot`

Read this before touching `src/game/render.ts`, `src/game/cast.ts`, `src/game/cast-load.ts`,
`src/game/cast-bounds.ts`, `src/game/cast-crate.ts`, `src/game/cast-props.ts`,
`src/game/cast-bean-ink.ts`, `src/game/cast-contour.ts`, `src/game/light.ts`,
`src/game/light-render.ts`, `src/game/shadow.ts`, `src/game/mud.ts`, `src/game/smoke.ts`,
`src/shot.ts` or `scripts/game-shot.ts`.
`DESIGN.md` defines the target look; this file describes how the game renders it and how
`bun run game:shot` verifies it.

## Frame pipeline (`src/game/render.ts`)

`Scene`'s `useFrame` loop (`src/App.tsx`) advances the simulation, audio, music director and menu
sync on every display refresh, but skips `GameRenderer.render` when `renderFrameKey` matches the
last drawn frame (a canvas that is not drawn to keeps showing its previous picture). A frame is
redrawn whenever any of the following changes: `game.tickCount`, non-tick game state that affects
the picture (`mode`, `started`, `paused`, `pauseOpaque` while the pause overlay fades in, `width`,
`viewX`, `guiVisible`, `needsName`, `scoreName`, `board.latest`, `nextId`, and
`player.{visible,alive,sx,sprite,frame,action}`), the renderer's own inputs (`hideUI`, `promptOpen`,
`sprites`, `tutorialVariant`, and `revision`), the drawing buffer or R3F canvas size/DPR, the first
frame, a restored WebGL context (`webglcontextrestored`), the page becoming visible again, or while
`shot.current` is active (`bun run game:shot` always draws). Anything new that changes what the
renderer draws without a game tick (such as a 3D model, texture page or shader arriving
asynchronously) must increment `GameRenderer.revision`.

`GameRenderer.render` draws one frame into an off-screen `worldTarget`, then blits it to the
screen with the death-fade grayscale shader (`g.grayscale`) and draws `uiBatch` on top.

1. **`drawGround`** fills `groundBatch` with the painted `ground` layer (`STAGE.md`) and, in 3D
   mode, the trees' shade on it ("The light system").
2. **`drawUI`** fills `uiBatch`: when `GameRenderer.sprites` is `true` (or before `cast` loads),
   `s_bean_mud` is drawn first from the Original's atlas; in normal 3D mode (`skipMud = true`),
   `MudSplashRenderer` draws it onto the grass inside `worldTarget` instead. Then `drawHud`, menus,
   buttons, prompts, scoreboard panels, high-score bitmap fonts and score digits draw the remade 2D
   UI sprites and fonts from `src/game/ui.json` (`uiBatch.useUI = true`, `ART.md`), leaving only the
   single-colour fade/glow gradients on the Original's atlas. When `GameRenderer.sprites` is `true`,
   `uiBatch.original = true` draws the Original's UI sprites and bitmap fonts everywhere.
3. **World pass:**
   - When `GameRenderer.sprites` is `false` and the `CastLibrary` has loaded, `planWorld` walks the
     painted Stage back layers (`drawStageBack`) and all visible actors sorted by `depth`
     descending then `id` ascending. The Stickman's draw carries his aura (`playerAura`,
     "Auras" below) while he is Immortal or the bonus lasts. The Original's bonus ghost (a red,
     jittering copy of the player) is drawn only when the player's sprite has no model.
   - The first `stage` step draws through the Trees. `LightRenderer.render` screens the flare
     and light shafts over these layers at the existing material change before the hero highlight.
     The near bushes and all actors stay in front, keeping their silhouettes clear across a shaft.
   - Actors whose `sprite` is in `library.bySprite` (the five rigged characters, the crate, and the
     four rigid 3D power-ups) flush the preceding 2D batch segment (after drawing `s_powerup_glow`
     behind floating pick-ups) and emit a `cast` step for `CastRenderer.renderActor`. Smoke
     actors (`s_smoke`, `s_smoke_bordered`) flush the preceding 2D batch segment and queue into a
     contiguous `smoke` step drawn by `SmokeRenderer`. All other world actors stay in `worldBatch`
     (drawing new-style 2D sprites from `src/game/art.json` when available, or the Original's
     atlas). 3D models, smoke particles and 2D sprites thus interleave in exact GameMaker depth
     order.
   - `groundScene` draws the painted `ground` layer over the Cast so the grass blades stand in front
     of their feet.
   - `ShadowRenderer.render` draws soft contact shadows over the grass strip.
   - `MudSplashRenderer.render` draws the Bean's grass-masked ink splash (`s_bean_mud`) over the
     painted grass blades and hanging grass tufts (receiving the world death-fade grayscale shader
     and staying behind all HUD elements).
   - When `GameRenderer.sprites` is `true` (or before `cast` finishes loading), `drawWorld` and
     `drawGround` draw everything through the 2D batch (`Batch.original = this.sprites`), skipping
     `CastRenderer`, `SmokeRenderer`, `ShadowRenderer`, `MudSplashRenderer` and the whole light
     system.

### World resolution

The world normally uses the full drawing buffer. `WorldResolution.fit` in `render.ts` watches
the interval between actual draws. After sustained slow draws (ten intervals above 55 ms, with
two removed for each normal interval), it reduces the offscreen world's width and height by
up to 20%. A long pause or inactive tab does not count. The smaller target stays until a resize
to avoid repeated allocations. It never shrinks below one pixel per game pixel. The screen pass
still draws the HUD, buttons and lettering at full resolution. Reference sprites and staged
photographs always use the full buffer.

## Loading models (`src/game/cast-load.ts`)

`src/game/cast.ts` is plain-Bun safe (no Vite `import.meta.glob` or `?url`). Browser loading lives
in `src/game/cast-load.ts`:

- `loadCastLibrary()` discovers every GLB under `blender/models/*/*.glb` via Vite's
  `import.meta.glob` (`?url`, eager) so production builds bundle them.
- For each model registered in `src/anim/index.ts`, it composes the base (`body`) with gear parts
  on `socket_<part>` empties, calls `prepareModel(template, spec)` once (`ANIMATION.md`), calls
  `applyCrateSurface(template)` for `models/crate`, and bakes every animation clip once in `'flat'`
  depth mode.
- For each rigid prop registered in `src/game/cast-props.ts` (`models/powerup-{hp,shield,bonus,wheel}`),
  it loads the GLB straight without a rig solver or baked clips and maps its sprite name in
  `bySprite` with `anim: null`.
- `GameRenderer.ready` resolves when `loadCastLibrary()` finishes and the library is attached.

## Shader warm-up (`src/game/render.ts`, `src/game/cast.ts`)

After the first frame draws and `loadCastLibrary()` attaches the Cast, `GameRenderer.startWarmup`
precompiles every WebGL shader program used in play via `WebGLRenderer.compileAsync`
(`KHR_parallel_shader_compile`), spread across one small step per animation frame so it neither
delays the title screen nor depends on `GameRenderer.render` being called every frame. Each step
binds the exact render target, scene lights, environment map and `localClippingEnabled` state of
the real draw (restoring the renderer's state afterwards) and skips hidden template nodes (such as
the bean's hidden ink spheres) so no unused programs are linked:

- **Cast (`CastRenderer.warmupSteps`):** the stage PMREM environment map and `castTarget`, the
  HDR-to-sRGB composite pass, `BeanInkRenderer` (both sides of the double-sided transparent ink
  shader), `CastAura` (gather, blur and aura passes), and one pre-cloned instance of every loaded
  model (kept in the `free` pool so its compiled programs stay referenced and ready for reuse;
  contour models pre-clone on their own step so `contourNormals` does not share a frame with shader
  compilation).
- **World and screen passes:** `worldBatch` (base, art and lit materials), `ShadowRenderer`,
  `SmokeRenderer`, `LightRenderer` (shafts, flare and composite), `MudSplashRenderer` (`bandTarget`
  field, stain and wet-highlight passes), `displayMaterial` (death-fade grayscale blit) and
  `uiBatch` (base and art materials, without the unused lit material).

A restored WebGL context (`webglcontextrestored`) has lost every program, so the warm-up starts
again behind the next drawn frame, which has rebuilt the Cast's environment.

Any new material, shader pass, render-target format or material variant (for example, a new model
feature flag, clipping state or overlay shader) must be added to the warm-up; otherwise it will
link mid-play on first use.

## The Cast layer (`src/game/cast.ts`)

- **Per-actor render, scissor rectangle, and composite (`src/game/cast-bounds.ts`).**
  `CastRenderer.renderActor` renders each actor alone into an MSAA half-float HDR
  `WebGLRenderTarget` with a depth buffer, then composites it onto `worldTarget` with Three.js's
  `NeutralToneMapping` and linear-to-sRGB conversion after un-premultiplying alpha. This gives exact
  self-occlusion, zero 3D interpenetration between actors, and clean silhouette edges with no dark
  halo.
  - Every stage of an actor's pass — clearing `castTarget`, drawing the actor, Three.js's WebGL 2
    MSAA resolve (`blitFramebuffer` respects `SCISSOR_TEST`), and compositing onto `worldTarget` —
    is restricted via `target.scissor` /
    `target.scissorTest` (in render-target pixels, bottom-left origin) to a conservative rectangle
    around the actor, then restored so later passes are unaffected. Because only the rectangle is
    cleared in `castTarget`, the rest of the target holds stale pixels from earlier actors: any pass
    that samples `castTarget` must stay strictly inside its cleared rectangle (leaving at least a
    1 px cleared guard ring around the composite/body sample bounds for linear filtering).
  - **What the rectangle must contain:** the posed model's cached per-keyframe 3D bounds (including
    socketed gear such as the Skeleton's sword/shield and the Octopus's skinned tentacle, computed
    lazily on first use and cached per stepped clip time), or the rigid prop's cached 3D bounds
    transformed by its `pitch`/`yaw`/`angle`, or the Bean death ink's prepared `uRect`; runtime
    deformations applied after posing (the Stickman's face gaze/marks via `FACE_SLACK`, the falling
    Crate's 3D tumble rotated around its pivot); mirroring and scaling (`sx`, `sy`, `zScale`); the
    view-space silhouette contour (`CONTOUR_PX`); and a `RASTER_MARGIN_PX` (2 px) MSAA/rounding
    margin.
  - **The actor that carries an aura is the exception.** The aura's blurs read the whole
    `castTarget` and reach far beyond the body, so for that one actor (the Stickman while Immortal
    or in the bonus) the clear, the draw and the resolve stay full-screen, as do the aura's passes.
  - **Rule for new effects:** any new vertex extrusion, screen-space halo, blur, offset sample, or
    procedural draw added to `CastRenderer` that can paint beyond the model's body must widen the
    actor's scissor rectangle (and the cleared domain of every intermediate target it reads) to
    contain it, or its edges will clip or pick up stale pixels from earlier actors.
- **Coordinates, mirroring and clipping.** Game `(x, y)` (+Y down) maps to 3D `(x, -y, 0)` (+Y up,
  +Z toward the orthographic camera). Facing left (`sx = -1`) mirrors the wrapper directly, matching
  the sprite flip. Models with `groundClip` (the octopus) carry a per-instance `THREE.Plane` moved
  with the actor (`gl.localClippingEnabled = true`).
- **Instance pooling.** `CastRenderer` pools `ModelInstance` clones per actor across frames
  (`beginFrame` / `endFrame`) and tracks each actor's animation loop count (`loopOf`) for
  `alternate` half-cycle clips.
- **Rigid props (`src/game/cast-props.ts`).** The four power-ups (`s_powerup_hp`, `s_powerup_shield`,
  `s_powerup_bonus`, `s_powerup_wheel`) are rigid models without skeletons or rig clips. `CastRenderer`
  applies a deterministic render-only `YXZ` Euler orientation (`pitch`, `yaw`, and the engine's Z
  `angle`) computed purely from game state: floating pick-ups gently rock about Y and X on
  `g.tickCount` alone (6° per tick; not the actor's `pulse`, which restarts when a collected pick-up
  becomes its `fade` actor and would snap the model) so their 3D volume reads inside each Original
  sprite's outline, while the saw wheel stays parallel to the camera (`yaw = 0`, `pitch = 0`) and
  spins purely around its Z axle from `actor.angle`. Freezing the game freezes the motion.
- **Stepped poses (`steppedClipTime`) and falling-Crate tumble.** In the game, `CastRenderer` samples
  each clip at `steppedClipTime(anim, pos, loop)` (`src/anim/clip.ts`), holding the reviewed pose of
  `floor(frame)` rather than blending between frames. Blending between frames lets limbs run ahead
  of or deviate from the 2D sprite's stride and silhouette between whole frames. While a Crate drops
  from the sky (`vy > 0`, `y < GROUND`, holding frame 0), `CastRenderer` adds a deterministic 3D
  yaw/pitch tumble derived from altitude and actor id (kept small: at most about 11° of yaw and
  6° of pitch) that eases smoothly to 0 before impact. The
  viewer and animation widget still offer blending via `clipTime`.
- **Lights, environment and rim.**
  - `CastRenderer`'s constructor sets up one warm directional sun key up and to the right and a
    sky/ground-bounce `HemisphereLight` (no second directional light, so glossy jelly keeps a single
    round highlight).
  - `createStageEnvironment()` builds a PMREM environment map: a sky-to-ground gradient sphere with
    concentric warm sun discs aligned with the key light.
  - `prepareCastMaterial()` tunes per-material properties (colour, roughness, metalness,
    `envMapIntensity`) by material name and model id, and attaches a world-oriented sun/sky Fresnel
    rim shader via `onBeforeCompile`. World normals keep the rim facing the sun even when a
    character turns around. The rim's sun direction, its strength in the trees' shade and
    the coloured rim of a glow light are set per actor by the light system ("The light system",
    `castLight`). For `steel`, `steelPanel`, and `steelDark` on `models/skeleton`
    and `models/powerup-wheel`, it also attaches a stylized cartoon metal shader
    (`|stylized-metal-v2`) combining a neutral cool-steel banded studio-reflection gradient (bright
    sky dome, cool charcoal-steel horizon band, warm Stage ground bounce) on a smooth subtly brushed
    base, crisp hard-edged world-aligned diagonal glint streaks plus a clean darker contrast band
    across broad flat faces, and X-balanced bevel specular glints so mirrored (facing-left)
    Skeletons read identically to facing-right without turning dark or blowing out. The streaks
    slide over the metal as the actor moves (`uCastGlint`, "The light system"). It chains after any existing `onBeforeCompile` /
    `customProgramCacheKey` (such as the crate's wood shader) so it never replaces a material's own
    shader.
- **Silhouette contour (`src/game/cast-contour.ts`).** The Skeleton and the Sheep
  (`CONTOUR_MODELS`) carry a thin line around their outer silhouette, `CONTOUR_PX` = 0.7 game px,
  drawn the way the smoke draws its contour. `cloneInstance` gives every mesh a shell: the same
  geometry, pushed out in view space along normals averaged over vertices at the same position (so
  hard edges and UV seams don't split it), in a darker, greyer shade of the mesh's own colour
  (`contourColor`: same hue, 40% saturation, and 40% lightness on the Skeleton, 28% on the
  near-white fleece of the Sheep). The shells write no depth and draw
  before every fill (`renderOrder = -1`), so fills cover them wherever the model is and only the
  outer edge keeps a line, with no lines where parts overlap. The Cast camera's view units are
  game px, so the width does not change with the actor's scale; mirroring is handled by the normal
  matrix. `applyAppearance` tints them like the fills for a coloured actor. The animation widget previews it (`bun run anim:widget <model> --contour`).
- **Bean death ink shader (`src/game/cast-bean-ink.ts`).** For `s_bean_die`, `CastRenderer` draws the
  deterministic blob field from `beanDeathField(frame, flightDistance)` (`src/anim/bean.ts`) through
  `BeanInkRenderer`, a raymarched 3D smooth-union (`smin`) metaball field composited through the
  same HDR tone-mapping pass. The upper and lower ink spheres merge on impact, pull apart with a
  concave liquid neck, and disintegrate into round charcoal-black drops. The raymarch only finds the
  surface (it discards misses, sets the edge alpha and the normal): it runs inside a
  `MeshStandardMaterial` that `prepareCastMaterial(mat, 'models/bean')` prepares exactly like the
  living bean's rubber, so the ink gets the same sun, hemisphere fill, stage environment reflection
  and warm Fresnel rim, and the bean does not lose its shine when it bursts. The Cast's
  flat-puddle treatment (`vCastFlat`) is decided per pixel for the ink, so puddles low on the grass
  stay dark instead of catching the grazing sky reflection.
  When a Bean dies to the stickman's melee hit, the upper ink mass (and its trailing daughters,
  wake drops, impact bounce drops, and contact shadow) flies away from the stickman by
  `flightDistance = clamp(185 - |bean.x - player.x|, 75, 185)` game px — further the closer the
  stickman was — with a proportional upward arc loft. The distance is latched at the kill:
  `latchBeanMeleeDeaths` (called on the `Game` in `App.tsx`; render-only, `engine.ts` is untouched)
  wraps that instance's `hit`, and each `s_bean_die` actor the call creates gets its distance from the
  player's position at that moment, so it never shifts mid-flight; `beanDeathFlightOf` reads it.
  Other deaths (saw wheel, rolling crate, sheepball, staged stills) keep
  `DEFAULT_BEAN_UPPER_FLIGHT` (~63.4 px).
  The quad it shades is fitted to the frame's ink, and the default field of each whole frame is
  computed once. The ink spheres in the bean's GLB play the death in the viewer and the animation
  preview only: `loadCastLibrary()` hides them in the game's template.
- **Appearance states (`applyAppearance`).**
  - **Normal Stickman (`color === 0`):** uses the model's authored materials untouched (the frozen
    engine tints the white Stickman sprite black).
  - **Shield state (Stickman, `color === 0xffffff`):** switches body and face to a white look
    (`SHIELD_BODY_COLOR`, `SHIELD_FACE_COLOR`, `SHIELD_EMISSIVE`) while keeping the dark eyes
    (the parts with the `eye` material) readable. The Immortal aura ("Auras") then turns it into a light.
  - **Other actors:** `color === 0xffffff` keeps base colours; any other hex tint multiplies
    `baseColor`. Actor `alpha` is applied during the composite pass.

## Auras (`src/game/cast-aura.ts`)

The Stickman gives off light while he is Immortal and burns red while the bonus lasts. Both auras
grow out of his own silhouette, and both are rendering only: `playerAura` (`light.ts`) reads how
strong each is from `g.shield` and `g.bonus`, each going out over the last `SHIELD_OUT` ticks, and
the tick that moves them.

- **Where the silhouette comes from.** `CastRenderer` draws every actor alone into the Cast's
  target before laying it on the world. When the draw carries an `aura`, `CastAura` takes that
  target's coverage at a quarter of its size, blurs it twice (narrow, then wide on top), and draws
  the aura onto the world from the two blurs, behind the Stickman, before he is composited over it.
  The grass is drawn after the Cast, so it stands in front of the aura's foot as of his.
- **Immortal (`AURA.immortal`).** A white light that hugs the body (the narrow blur) and a wide
  cool blue halo (the wide blur), added to what is behind; it breathes slowly. His body is lit as a
  light too (`uCastBodyGlow` in the Cast's rim shader): a white-hot core that keeps a little of its
  shading, going to the halo's blue at the edges, past white so the tone mapping rolls it off. The
  eyes take none of it (they have no rim).
- **Bonus (`AURA.bonus`).** A translucent red envelope around him: a thin bright edge that licks
  upward in tongues, a fill that thickens toward his body, and streaks of energy rising through it.
  The wide blur is read a little below each pixel through a noise that scrolls up, and cut at a low
  level, so the envelope reaches higher above him than beside him. It runs hot orange close to the
  body, and is laid over what is behind like paint, so it stays red on the bright sky. His edges
  catch the red (`uCastAuraRim`). It takes the place of the Original's bonus ghost in 3D.
- `bun run game:shot light-aura` shows both, and both together, at two ticks each.

## The stickman's face (`src/game/face.ts`, `src/game/cast-face.ts`)

The stickman changes his expression and follows things with his eyes. It is rendering only: the
`FaceDirector` reads the `Game` state once a frame (`GameRenderer.render`) and changes nothing in
it. He is a grumpy man who wants the monsters to leave him alone. The face has two eyes and nothing
else; the expressions are those of
`concept-art/renders/06-charsheets/charsheet-stickman-faces.webp`.

- **A `FacePose`** is the two eyes (`near` is toward the camera and behind him on screen, `far` is
  ahead of him), the turn of the face ball inside the shell (`yaw` toward where he faces, `pitch`
  up, in degrees) and how far the pupils slide along the lids (`slide`). An `Eye` is its lid
  (`tilt`, `dy`, `len`, `thick`), its pupil (`pupil` is its size, `sink` pushes it behind the lid)
  and a `mark` that stands in for both: `cross`, `chevron`, `spiral` or `wide` (a raised
  brow over a whole pupil). `EXPRESSIONS` holds the ten expressions as pairs of eyes.
- **Which expression.** The first that applies, in this order:

  | Expression    | When                                                                  |
  | ------------- | --------------------------------------------------------------------- |
  | `wince`       | 8 ticks from a hit (`Game.damage` sets `shake` to 8)                  |
  | `dizzy`       | the 24 ticks after that                                               |
  | `alarmed`     | 14 ticks from the first time each kind of enemy is on screen in a run |
  | `strain`      | frames 4 to 6 of the kick                                             |
  | `furious`     | the bonus power-up is running, or the combo is 4 or more              |
  | `angry`       | during a punch or a kick, and 18 ticks after one that hit something   |
  | `annoyed`     | 30 ticks from the end of a punch or a kick that hit nothing           |
  | `unimpressed` | the shield is up                                                      |
  | `deadpan`     | otherwise, and outside a run                                          |

  The death animation (`s_stickman_die`) does not ask the director: `deathFace` gives `wince` on
  its first three frames and `dead` (crosses) after them.

- **A miss.** The game does not say whether a punch or a kick landed, so the director watches
  the enemies, crates, saw wheels and sheepballs from the attack's first frame to its end. One
  that dies, is kicked or starts or stops moving from 30 game pixels behind him to 130 ahead is a hit;
  what changes further off or behind him, such as a rolling saw's kill, is not. Nothing changed is a miss. A queued
  attack starts on the tick the one before it ends; the player's frame falling back marks it.
- **The gaze.** He looks at the nearest enemy on screen, and keeps to it until another is 40 game
  pixels nearer. A crate falling within 130 game pixels of him takes his eyes off it and up. The
  face ball turns toward the thing, up to 11 degrees ahead and 22 behind (the face already shows a
  little ahead of the camera; further and the far eye leaves the shell's opening), and the pupils
  slide up to 2.6 game pixels the same way. It is worked out from where he faces, so the mirror
  image of a left-facing stickman needs nothing more. During a punch the face keeps still: the
  solver moves the head there.
- **Easing and the blink.** The lids and pupils go half the way to a new expression each tick,
  the gaze a quarter. A mark appears and goes at once. Every 50 to 140 ticks the pupils are hidden
  for 3 ticks; the gaps are a fixed sequence. A paused game holds the face.
- **On the model** (`cast-face.ts`). The eye parts are children of `face` with their origin on the
  centre of the ball (`MODELS.md`, Stickman). `applyFace` turns `face` for the gaze and each lid
  and pupil over the ball, scales them, and brings the marks of the expression to full size;
  `releaseFace` gives `face` its turn back after the draw, because the animation mixer owns it.
  `CastDraw.face` carries the pose; every stickman drawn in a frame wears the same one.
- **Staged stills.** `StagedScene.faces` names the face of a stickman by its actor's `id`
  (`staged` in `face.ts`); `bun run game:shot faces` shows every expression, the gaze and the
  blink that way.

## Crate wood shader (`src/game/cast-crate.ts`)

The Crate Model (`blender/models/crate/crate-body.glb`) is one mesh of 43 disconnected bevelled
pieces (12 non-overlapping 45°-mitered frame beams, 1 inner core, and per face: 3 recessed upright
boards, 1 rear diagonal brace, 1 front diagonal brace) with vertex colours and no UVs or image
texture. Its painted wood surface is added by a shader at load time:

- `applyCrateSurface(template, options?)` runs once in `loadCastLibrary()`. It finds the connected
  components in object space, classifies each piece (`CratePartKind`: `Core`, `InnerBoard`,
  `RearBrace`, `FrontBrace`, `Frame`, distinguishing front vs rear braces by radial depth per face),
  writes object-space `aCrateGrain` and `aCrateFace` vertex attributes, and replaces the material
  with `CrateWoodMaterial`.
- `CrateWoodMaterial` subclasses `THREE.MeshStandardMaterial` so Three.js's `clone()` keeps the
  shader, `palette` (`CrateWoodPalette`), `wear` (`CrateSurfaceWear`), `grainSeed` and live
  `woodUniforms` intact when `CastRenderer` clones per-actor instances. Its fragment hook adds broad
  painted wood grain (wrapping seamlessly across each frame beam's rounded outer corner bevel),
  sparse broad wood knots, optional weathered bevel scuffing, 45° miter groove and recessed
  inner-wall AO, plank seams and analytical contact crevices in object space, so the surface turns
  and tumbles cleanly with the 3D Crate.
- **Five deterministic plain-wood variants (`CRATE_VARIANTS`).** Every Crate shares the same single
  mesh and compiled WebGL shader program (`customProgramCacheKey`), and switches wood shade and
  grain wear in place via `woodUniforms` (zero shader recompiles, pooling-safe). None of the
  variants carry painted cargo markings or stencils:
  - **`honey`:** warm honey-caramel pine (`CRATE_WOOD_PALETTE`).
  - **`cedar`:** rich reddish cedar.
  - **`walnut`:** deep chocolate walnut with worn bevel edges.
  - **`driftwood`:** sun-bleached weathered taupe timber with stronger plank-to-plank tone drift,
    deeper aged grain and worn bevel edges.
  - **`birch`:** pale blonde birch with lighter grain contrast.
- **Deterministic per-actor selection (`crateVariantForActor`) and matching plank debris
  (`PlankVariantTracker`).** `CastRenderer.renderActor` selects a Crate's variant and per-crate
  `grainSeed` purely from the frozen actor's stable `id` (a block-shuffled 32-bit integer hash so
  long-run distribution is uniform and neighbouring crates almost always differ), keeping the same
  look across falling, landing and rolling (`s_box1..3`, `s_box_roll1..2`) without touching
  `engine.ts` or using `Math.random()`. Each `ModelInstance` tracks `appliedCrateId` and calls
  `CrateWoodMaterial.setVariantForActor(id)` when bound to a different crate actor. On the 2D batch
  side, `GameRenderer` runs `PlankVariantTracker.observe(g)` so when a crate breaks, its newly
  spawned `s_plank` debris actors are matched deterministically to the broken crate's variant and
  drawn with the corresponding palette-matched plank sprite (`s_plank` for honey,
  `s_plank_{cedar,walnut,driftwood,birch}` for the other four, `ART.md`).

## Contact shadows (`src/game/shadow.ts`)

- `ShadowRenderer` draws one multiplicative quad over the grass blade band (`BAND_TOP` to
  `BAND_BOTTOM`), masked by the painted `ground` layer's alpha so only painted grass pixels darken
  (never bushes, sky, Cast legs in gaps, or the bright grass lip below).
- `collectShadows` reads the solved pose of the whole frame that `CastRenderer` draws
  (`anim.poses[Math.floor(Math.max(0, e.frame)) % anim.count]`), so a shadow moves on the same
  frame as its model. It always reads the first loop. On the second loop of an `alternate`
  animation (the half-cycle runs) `CastRenderer` draws the near and far limbs swapped, which puts
  the feet in the same places on the ground.
- Covers the five rigged characters, crates, sheepballs and the saw wheel (`s_powerup_wheel`). Skips
  floating pick-ups, particles, HUD skulls, mud and hidden/sunk parts
  (`VISIBLE_SCALE`).
- Overlapping shadows combine with `max` (never crushing to black), multiply by the cool-olive
  `SHADOW_TINT`, lean slightly left (`SUN_LEAN_X`) away from the upper-right sun, and fade and
  shrink with height (`airborneScale`).
- Skipped when `GameRenderer.sprites = true`.

## Smoke particles (`src/game/smoke.ts`)

- `SmokeRenderer` replaces static 2D smoke frames (`s_smoke`, `s_smoke_bordered`) with a stylized
  cartoon particle system for both crate breaks and the rolling saw wheel's trail.
- **Pure and deterministic (`emitSmokeActor`).** Each smoke actor emits 15 particles (back shadow
  billows, chunky hero billows, sunlit crown lobes and detached satellite pufflets/wisps) whose
  positions, radii, rotations, shapes and shade biases are a pure function of the frozen actor's
  `id`, `sprite`, position, `angle`, `frame`, scale, `alpha` and `color` (hashed via 32-bit
  integer mixing, never wall-clock time or `Math.random()`). Pausing freezes the smoke, and
  replaying to a tick (`live(tick)`) produces identical frames.
- **Coalesced depth batches and cartoon contour.** Adjacent smoke actors at the same depth (such as
  the 8 actors from `breakBox` at depth 145) merge into one `smoke` step drawn in two passes inside
  one indexed draw call: first an expanded cool-slate cartoon contour pass (`DESIGN.md` "The line",
  1.2–1.85 game px on full billows, tapering on tiny wisps and slightly heavier on the underside)
  behind all fills, then all shaded fills sorted back-to-front by particle layer. Because all
  outlines precede all fills, the line wraps around the outer boundary of each merged cloud cluster
  with no interior overlap rings. Puffs stay opaque for their whole life and leave by shrinking to
  nothing, as the Original's smoke does: a see-through puff would show its neighbours' contours
  through its fill. Both `s_smoke` and `s_smoke_bordered` receive the
  contour so crate bursts and saw-wheel trails read consistently against the bright sky and sun.
- **Cartoon puff shader.** Each quad evaluates a 5-lobe smooth-union silhouette in rotated local
  space (an expanded silhouette for the outline pass, and a smooth paraboloid height field for 3D
  normals in the fill pass), shaded with world-locked upper-right sun light in soft warm-cream to
  cool-slate tone steps (`DESIGN.md`).
- Skipped when `GameRenderer.sprites = true`, so 2D reference mode draws the Original's smoke
  sprites.

## Bean ground splash (`src/game/mud.ts`)

- `MudSplashRenderer` replaces the static 2D `s_bean_mud` sprite with a deterministic, grass-masked
  liquid particle system drawn onto the painted `ground` layer inside `worldTarget` right after
  `ShadowRenderer.render`.
- **Pure and deterministic (`emitMudActor`).** Each `s_bean_mud` actor emits up to 44 ink particles
  in an organic radial spatter (one irregular central pool plus an asymmetric secondary pool,
  mostly-sideways outward streaks, narrow top-blade spatters, varied scattered droplets, and at most
  3 short tapered drips) purely from the frozen actor's `id`, `sprite`, position, `sx`, `sy`,
  `frame`, `alpha` and `color` (hashed via 32-bit integer mixing, never wall-clock time or
  `Math.random()`). Particles launch from the bean's impact zone and spread across frames `0..10`,
  holding their settled stain once the engine stops `frame` at `lastFrame` (`2..10`).
- **Two-pass metaball stain + grass-blade mask.**
  - Pass 1 accumulates each actor's particles with additive blending into a compact grass-band
    `WebGLRenderTarget` (`MUD_BAND_TOP = 360` to `MUD_BAND_BOTTOM = 408`) so touching pools,
    streaks and droplets fuse smoothly with zero internal overlap seams.
  - Pass 2 composites the stain in two passes onto `worldTarget`: a multiplicative body pass
    (`dst * mul`, every channel `<= 1`) that darkens the framebuffer toward Bean ink charcoal so
    overlapping splashes only accumulate darker and painted tuft shading/outlines stay readable
    through the ink, followed by an additive wet-highlight pass for crisp upper-right sun specks.
    Both passes thin/break at dark painted tuft outlines on the hanging lip, select individual
    standing blades on the top fringe via world-locked modulation, mask strictly to `ground.webp`'s
    grass blades and hanging tufts (zero air or soil leaks), and fade uniformly with `actor.alpha`
    (`alphaLoss = 0.005`).
- Skipped when `GameRenderer.sprites = true`, so 2D reference mode draws the Original's `s_bean_mud`
  sprite through `uiBatch`.

## The light system

The Stage, the planks and the Cast share a warm sun, cool sky fill and Glow lights. The only
inputs are the painted layers, their surface data and the current game state. Pausing freezes the
lighting. The Original sprite mode and the fallback before Cast load keep the painted lighting.

### Day and night (`src/game/daylight.ts`)

Change **`DAY_CYCLE.minutes`** to set the length of one full day in minutes of unpaused play.
The default is 16, so one game hour takes 40 seconds. Runs begin in late afternoon with the sun
over the painted disc. The menu holds its pale painted sky and soft flare however long it waits.
On Play the painted sky moves with the sun. Below 20,000 points, afternoon light eases into
the menu palette from 13:30 to 16:00 and stays there through 18:15. It blends into sunset
by 20:15. At `DAY_CYCLE.goldenScore` the softer palette fades out over six seconds, giving
the rest of the run golden afternoons. Local lights work throughout. There is no clock on the HUD.

`SkyClock` uses the elapsed `Game.tickCount` since Play minus `Game.tutorialTicks`.
The sky holds while a lesson or the Nag is visible and resumes between lessons without
catching up. It tracks the player identity across
a reset and uses the previous Scoreboard frame for the return. When the player leaves the board,
the sky moves forward to the menu hour. A short arc gets one extra turn. The sweep accelerates
early, reduces lens glare as the sun crosses the trees and coasts into the menu light. The grey
of the death fade lifts during the first third. Input stays live. Reduced motion skips the sweep.

- The sun rises at 05:00 and sets at 22:00. The moon takes the other seven hours. Both pass
  below the hills while the key fades to zero. At each handoff sky fill keeps faces readable
  and metal reflections, the Wheel shadow and the rim ease through a neutral direction.
- The night sky (`src/game/night-sky.ts`) uses the same Stage material. It draws the moon,
  twinkling stars and a short meteor on a different path about every 18 seconds. The aurora
  fades in over three seconds once the current run passes 100,000 points and shows only in
  the night sky. Fireflies use world cells with parallax in the air pass. Window light follows
  the painted mill and hayloft openings.
- Staged `game:shot` pictures use their absolute tick and score so preceding shots cannot
  change the time or the aurora. The live game uses the clock above.

### Sun and shade (`src/game/light.ts`)

- The sky stretches to the view width. `sunAt` anchors the menu to the painted disc (`SUN` must
  match `LAYOUT.sun` in `scripts/stage-build.ts`). `sunDirection` turns the painted direction
  toward the moving sun or moon. The surface shader uses the same constants.
- The Cast gets this direction per actor for its Fresnel rim and its directional key. The key
  keeps an extra frontal component for readable faces. `glintSlide` moves the reflection bands
  on the Skeleton's gear and the saw wheel as they travel past the sun.
- For a screen point P, sun S and receiver parallax rate r, the ray passes through the Trees at
  `S + (P - S) * (1 - TREES_RATE) / (1 - r)`. The grass and Cast use r = 0, the bushes use
  `BUSHES_RATE`. Only the Trees cast this shade. The more distant buildings would cover most of
  the play plane.
- `treeShade` positions the enlarged Trees for the ground's shadow shader. Four filtered
  samples from a coarse mip soften the wide penumbra. The shadow fades down the soil. `treeShadeUv` supplies the same transform for the bushes and the Cast. In the shade,
  the Cast loses the warm part of its diffuse light, most of its sun rim, specular and glints.
  Sky fill, reflections and nearby lights remain. The Wheel shadow still turns over the tower.

### Surface lighting (`src/game/light-surface.ts`, `src/game/render.ts`)

`Batch.lit` draws every Stage layer and the lit art frames with one material. It binds nine colour
layers (using `wheel.flat.webp` for the turning wheel), the Stage normal atlas, and a colour and
normal pair per lit art page. The shader checks the WebGL 2 limit of 16 samplers. The vertex
shader maps the layer's UVs into its atlas region. The sky grades from deep blue to a warm
horizon. Play replaces the painted sky with the moving sky so only one disc is visible.

- Red and green encode the surface's tilt right and down. The shader reconstructs Z and rotates
  the normal into screen space with UV derivatives, including on mirrored, tumbling planks.
  `STAGE.md` and `ART.md` describe the builds.
- On still layers the shader estimates the existing directional light from the normal and the
  painted direction. It subtracts part of that contribution before blending between cool sky
  fill and golden direct light. The steepest change falls across the round forms. The shader
  reduces contrast below the grass lip so the soil keeps its painted crevices. Blue marks
  thin edges where the sun can shine through, especially around the golden crowns.
- On the Wheel, blue controls gloss. Cloth stays matte, spars have a broad wood sheen, the
  polished cap reflects a small spot of sun. The planks use their own bevel and grain normals.
- `glowLights` chooses up to four sources, sorted by strength then actor ID. Health gives coral
  light, bonus gives amber, shield gives blue. A floating pick-up casts a faint light with
  a 57-pixel radius. Activation brings up a much stronger 116-pixel pool centred on the
  Stickman. The player's two auras contribute to one light,
  fading separately over their final 30 ticks. `glowLightsFor` gives each actor the strongest
  two nearby lights, excluding itself, for a coloured rim and reflected light on the body.
- The Stage uses all selected lights. The shader computes the direction and falloff per surface
  pixel, using a short depth offset for each layer (`response`). Light grazes the sides of
  leaves, wood and rocks, even in shade. The Glow pool is part of the ground draw so contact
  shadows and the Bean's splash still sit over the lit grass.

### Air and lens (`src/game/light-render.ts`)

1. `LightRenderer` draws the Stage silhouettes in front of the sky at 7/16 game resolution.
   White means open sky. The Cast never occludes the sun.
2. On the same grid, 16 samples along each ray measure the opening near the disc and how much
   sky is visible along the path. Quadratic spacing concentrates taps near the sun. Broader
   mip levels soften the distant penumbra. Five soft angular bands give the shafts different
   widths as they fan out from the sun. The opening and path control how much light reaches
   each band. A blurred copy of the mask catches warm spill along silhouettes.
3. The same pass samples the centre and two staggered rings around the disc in the vertex shader.
   That visibility brings up bloom first, then the eight rays and lens ghosts. The mask clips
   the rays while the camera pan turns the star and slides the ghosts.
4. One filtered sample per world pixel screens the result onto the background before the Cast,
   ground, death fade and UI. `bun run stage:widget` previews these passes. `bun run game:shot light` checks the
   Cast and pick-ups in the game.

## Photographing the game: `bun run game:shot`

`scripts/game-shot.ts` photographs the game's own renderer in fixed states and stacks each picture
against its reference. Needs `google-chrome` and ImageMagick (`magick`).

```sh
bun run game:shot [--out DIR] [--all-frames] [view ...]
```

Default output directory is `.cache/shot`. Omitting `view` runs all 64 views. A group name (`scenes`,
`anim`, `light`, `live`, `ui`) expands to every view in that group. `--all-frames` makes an `anim-<sprite>` view
show every frame of its animation, not eight of them.

| View                                                                                                                                                              | Group    | What it shows                                                                                                                                                                                                                                                                                   | `<view>.png`                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `action`, `burst`                                                                                                                                                 | `scenes` | The two gameplay frames (`concept-art/tools/scenes.ts`)                                                                                                                                                                                                                                         | Game above the concept frame (`1376 × 768` each)     |
| `effects`                                                                                                                                                         | `scenes` | Swing trail, the player Immortal and in the bonus (both auras), sheepball, fading corpse; below it, the player's death in the grey death fade                                                                                                                                                   | Game above its 2D picture (`1376 × 768` each)        |
| `powerups`                                                                                                                                                        | `scenes` | All four 3D power-ups (`hp`, `shield`, `bonus`, `wheel`) at four ticks/angles across their rock and spin cycle                                                                                                                                                                                  | Each row of the game above the same row in 2D        |
| `crates`                                                                                                                                                          | `scenes` | All five plain-wood Crate variants side by side at rest (facing right and left), plus falling and rolling Crates                                                                                                                                                                                | Game above its 2D picture (`1376 × 768` each)        |
| `crates-break`                                                                                                                                                    | `scenes` | All five Crate variants breaking via `game.breakBox`, each beside an unbroken Crate of the same variant to compare plank colours                                                                                                                                                                | Game above its 2D picture (`1376 × 768` each)        |
| `faces`                                                                                                                                                           | `scenes` | The stickman's ten expressions, then his gaze (ahead, behind, up), a glare, a blink and a glare facing left                                                                                                                                                                                     | Each row of the game above the same row in 2D        |
| `mud`                                                                                                                                                             | `scenes` | Bean ground splash progression (`frame` 0, 2, 5, 10 and mirrored `sx = -1`) and uniform alpha fade (`1.0, 0.6, 0.3, 0.12`)                                                                                                                                                                      | Each row of the game above the same row in 2D        |
| `anim-<sprite>` (27 views)                                                                                                                                        | `anim`   | Every rigged animation except `s_bean_mud`: up to 8 evenly spaced frames on the ground, then one facing left                                                                                                                                                                                    | Each row of the game above the same row in 2D        |
| `light-dawn`, `light-noon`, `light-sunset`, `light-horizon`, `light-night`, `light-aurora` (6 views) | `light` | Same Cast across the sky cycle including the handoff at 22:00 and the high-score aurora | Game above the 2D reference |
| `light-clear`, `light-peek`, `light-hidden`, `light-glow`, `light-aura`, `light-barn`, `light-wheel` (7 views)                                                    | `light`  | The light system: the sun clear of the trees, peeking past a crown and hidden behind it, with Skeletons across the screen and in the shade; the glow lights; the Stickman's auras (Immortal, bonus, both); the barn's roof crossing the sun at three camera positions; the wheel at four angles | Game above its 2D picture, which has no light system |
| `live-<tick>` (8 default views; any `live-<tick>` accepted on the CLI)                                                                                            | `live`   | Deterministic seeded run (`src/shot.ts`) at ticks 600, 1000, 1200, 1400, 1800, 2000, 2400, 2800 (or any requested tick), with HUD                                                                                                                                                               | Game above its 2D picture                            |
| `ui-menu`, `ui-pause`, `ui-scores`, `ui-hud`, `ui-tutorial-swipe`, `ui-stick`, `ui-tutorial-attack`, `ui-tutorial-keys-move`, `ui-tutorial-keys-attack` (9 views) | `ui`     | Fixed UI screens (title menu, pause screen, scoreboard, main HUD + power-up timers, the touch Thumbstick held down, its reminder and the tutorial run's Nag, touch and keyboard tutorial prompts)                                                                                                                       | Each screen of the game above its 2D picture         |

Each view writes three files: `<view>.3d.png` (current game), `<view>.2d.png` (Original 2D art via
`GameRenderer.sprites = true`), and `<view>.png` (the stacked comparison).

Each run starts and stops its own Vite server (`configFile: false`, `watch: null`, so parallel runs
do not exhaust file watchers) and headless Chrome with SwiftShader (software GL, deterministic
across GPUs) on free ports.

### What must stay true for `game:shot`

- **`GameRenderer.sprites = true`** draws every actor with the Original's 2D art: no 3D models, no
  new-style 2D sprites (`Batch.original = true`), no contact shadows, no light system.
- **`GameRenderer.ready`** resolves only once all 3D models and baked clips are loaded.
- **`window.stickarcadeShot`** (`src/shot.ts`, dev-only, omitted from production builds) exposes
  `stage`, `live`, `ui`, `sprites` and `settle`. `live(tick)` always replays from tick 0 with a fixed seed
  (`seeded(1)`) so a view never depends on prior views' loop counts or RNG state.
- **Do not shoot `crates-break` first.** As the first view of a run its planks are not matched
  to their Crates and are all honey pine. Shoot it after another view
  (`bun run game:shot effects crates-break`), or with every view.
- **Dispatch by sprite name.** A staged actor may carry any `kind`; `CastRenderer` and `Batch`
  decide what to draw from `actor.sprite`, matching the Original's sprite path.

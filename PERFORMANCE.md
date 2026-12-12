# Performance

Read this before a release, before changing how a frame is drawn (`src/game/render.ts`,
`src/game/cast.ts`), and before adding or growing a 3D model or a texture. It holds the performance
gate whose status pull requests show, the budgets, the tools that measure the game against them, how
to read what they print, and the results of each review.

## The gate

`bun run perf:check` measures the game and compares the result with the limits in
`performance.json`. It takes about 6 minutes and needs Chrome, a GPU and the `gh` CLI. It uses no
language model: the same commit gives the same verdict.

```sh
bun run perf:check                 # measure, compare, sign the commit off on GitHub
bun run perf:check --no-sign-off   # measure and compare only
bun run perf:check --sign-off      # post the last result, for a commit pushed after it was checked
bun run perf:check --update        # measure three times and write the limits anew (about 15 min)
```

It prints every metric with its limit and exits with 1 when one fails.

**The sign-off** is the commit status `performance` on a commit. A pull request shows it among its
checks. `perf:check` posts it, as `success` or `failure`, only
when the work tree is clean before and after the run and GitHub has the commit: then the status
says what that commit measures. So commit, push, then run it. A new commit needs a new run, because
the status belongs to one commit.

Nothing on GitHub stops a merge or a push without it: `master` has no branch protection and no
required check, and a commit may go straight to `master` (the user's decision, 2026-12-09). The
deploy does not check it either (the user's decision, 2026-12-11): the check on the pull request is
the gate.

The check does not run on GitHub: it needs a GPU and times that repeat, and GitHub's runners have
neither. What runs there is the `Performance gate` workflow (`.github/workflows/performance.yml`,
`scripts/perf-gate.ts`), which measures nothing. It looks at the files a pull request changes:

- None matches `paths` in `performance.json` (documentation, concept art, sources of the art):
  it posts `performance` = `success` itself. Such a pull request needs no run.
- One matches (the game's code, what it ships, its dependencies, the perf tools): it posts
  nothing, and the pull request shows no `performance` check until `perf:check` signs it off.

The workflow runs on `pull_request` (GitHub blocks `pull_request_target` in public repositories by
default). It checks out the base commit and runs the script and reads `paths` there, so a pull
request cannot change the script or the paths it is judged by. It never runs the pull request's
code, except the workflow file itself, which GitHub reads from the pull request: only people who
can push to the repository open a pull request that runs it, and they could push to `master` too. It speaks only for pull requests into `master`; one into another branch, or one from a fork
(whose token cannot post a status), needs the sign-off of `perf:check`.

### What it measures

| Group in `performance.json`        | Metrics                                                                                                                                                                                                                    | How exact                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `models`                           | each model's triangles and draw calls (`perf:models`)                                                                                                                                                                      | exact                           |
| `download`                         | KB of what the page fetches, from the build: before the first frame (text as gzip), the models, the music                                                                                                                  | exact                           |
| `phone`                            | the fixed fight: frames drawn, draw calls, triangles, 3D actor passes, clears, framebuffer binds, texture uploads, shader programs linked, the busiest frame, the title screen's draw calls; GPU memory; stalls over 50 ms | exact                           |
| `phone`, `phone-cpu4x`, `software` | JS ms and GPU ms per tick, JS ms p95 and the time to the first frame at 4x CPU slowdown                                                                                                                                    | within a few percent, see below |
| `scenario`                         | the frames of the fight in each profile                                                                                                                                                                                    | must be equal                   |

The three profiles play the fixed-step fight of `perf:run` (below): 60 s of it on `phone` and
`phone-cpu4x`, and the first 20 s on `software`, where a tick takes a quarter of a second to draw.
The fight is the same on every run, so every count repeats to the last triangle, and its limit is
the measured value. One more draw call in one frame fails the gate.

Times do not repeat exactly. Their limits are 10% over the median of three runs (15% for the GPU
time on `phone` and for the JS p95). A time over its limit is measured again, up to three runs, and the best counts: a
busy machine only makes a time longer, never shorter. Still, run nothing heavy beside the check.
The time limits hold for the machine in `machine`; on another one `perf:check` says so, and
`--update` on `master` sets them for it.

`scenario` guards the fight itself. If the fight has other frames than the limits were set on (the
bot, the seed or the engine changed), no count can be compared, and the check fails with CHANGED.

### When it fails

- **OVER:** the change made the game slower, heavier or bigger. Fix that. `perf:run` and
  `perf:models` (below) show where.
- **A limit must go up** because the change is worth its cost (a new enemy, a new effect): that is
  the user's decision. Ask, then run `bun run perf:check --update` and commit `performance.json`
  with the change. The diff of that file shows the cost.
- **Under a limit:** the check passes and says which limits can come down. Run `--update` to hold
  the gain; a limit that stays loose lets the next regression through.
- **NO LIMIT / NOT MEASURED:** a model was added or removed. `--update` adds or drops its limits.

`--update` keeps a time limit that still fits (the new median is under it and within 10% of it), so
limits that did not move stay out of the diff.

The limits are where the game is, not where it should be: several are over the budgets below (the
first download, the Stickman's triangles). The gate stops things getting worse; the budgets say
what is left to do.

## Tools

All the scripts write to `.cache/perf/` (git-ignored). None changes the game.

| Command                | What it measures                                                                                                                                                                                                                                                                 | Needs         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `bun run perf:models`  | Every GLB in `blender/models/`: triangles, vertices, draw calls, nodes, download size (raw and gzip), embedded textures, height in game px, triangle density, and which budget it is over. Static, no browser.                                                                   | nothing       |
| `bun run perf:check`   | The gate, above: the models, the download and three profiles of `perf:run` against the limits in `performance.json`.                                                                                                                                                             | Chrome, a GPU |
| `bun run perf:run`     | The production build (`vite build`, served by `vite preview`) played by a bot in headless Chrome under five device profiles: load timings, frame times, the game's JS and GPU time per frame, draw calls, triangles, 3D actor passes, shader compiles, stalls, heap, GPU memory. | Chrome, a GPU |
| `bun run perf:dev`     | Two checks that need the dev build's hooks: redundant redraws (frames that draw the same game tick again) and which parts of the Original's atlas pages the 3D game still draws.                                                                                                 | Chrome, a GPU |
| `bun run perf:profile` | Summarizes the CPU profile that `perf:run --profile` writes: the slowest functions, by their own time and with their callees.                                                                                                                                                    | a profile     |

### `perf:run` in detail

```sh
bun run perf:run                                   # all five profiles, 60 s of the fight each
bun run perf:run --seconds 30 phone phone-cpu4x    # some profiles, shorter
bun run perf:run --no-build ...                    # reuse .cache/perf/dist
bun run perf:run --seed 3 phone-cpu4x              # other enemies (the default seed is 12345)
bun run perf:run --realtime phone                  # in real time, not with the fixed step
bun run perf:run --passes phone software           # GPU time per render target
bun run perf:run --profile phone-cpu4x             # + CPU profile, unminified build
bun run perf:run --cdp http://127.0.0.1:9222 --port 4173   # a real phone, see below
```

**How it measures.** A probe script (`PAGE_PROBE` in `scripts/perf-run.ts`) is injected before the
page loads. It wraps `WebGL2RenderingContext` methods to count, per animation frame: draw calls,
triangles, clears, framebuffer binds, MSAA resolves (`blitFramebuffer`), shader program links and
texture uploads. It wraps `requestAnimationFrame` to time the game's frame callback (the "JS"
column) and brackets the callback with an `EXT_disjoint_timer_query_webgl2` query (the "GPU"
column: GPU time spent on the game's commands, not the vsync wait). It follows the size and format
of every texture and renderbuffer, which gives the GPU memory (an estimate: a driver may pad). Its
own rAF loop cuts frames, so "frame ms" is the time between two displayed frames. Because the game skips rendering on display
frames whose state has not changed, the summary reports the share of animation frames that drew
(`drew %`) and computes the draw-related columns (JS ms, GPU ms, draw calls, triangles and 3D actor
passes) over frames that drew (`draws > 0`) rather than letting skipped frames distort the medians.
The `fight` table is the play phase cut where the picture stops changing, which is where the bot's
Stickman has died. It gives the work of one second of play (`JS ms per s`, `GPU ms per s`,
`draw calls per s`). Use it to compare two builds that draw a different share of the frames: a
per-frame median hides that one of them draws half as often.
With `--passes` it times each render target instead of the whole frame (`fbN WxH`, `msaa` for the
Cast's multisampled target, `resolve` for its MSAA resolve, `canvas` for the screen) and averages
over drawn frames.

**The fixed step: every run plays the same fight.** The bot only presses keys (Enter, then it turns
every 2 s and alternates punch and kick every 0.3 s), so it plays the shipped game without any
hook. Three things make the fight the same one on every run, every machine and every profile of one
screen size:

- _The clock._ From the Enter key on, the probe gives the page a clock that moves 1/60 s per
  animation frame, however long the frame took. The game ticks on every second frame and draws
  each tick once, also at 4x CPU slowdown and on SwiftShader, where it plays in slow motion. The
  probe times the frames with the real clock.
- _The keys._ The probe presses them inside the page on set frames, counted from the first frame
  that draws a 3D actor. That frame is the same moment of the game in every run; React starts the
  game a frame or two after Enter, as it finds the time.
- _The random numbers._ The engine gets a seeded stream (`--seed`) of its own. three.js takes the
  ids of its objects from `Math.random` too, and gets another stream, so a commit that makes other
  three.js objects does not bring other enemies. (The engine keeps the `Math.random` it finds when
  the game is made; three.js looks it up on every call. The probe swaps it in between. If the
  engine stops asking the seeded stream, the run fails and says so.)

The tutorial flag (`stickarcade.tutorial-done.v1`) in `localStorage` skips the tutorial, and a
5000 high score fills the board. With the default seed the bot is alive
after 60 s, with up to 8 actors on screen. A fixed-step run ends before `--seconds` when the
picture has stood still for 5 s of game time (the bot's Stickman has died).

So the counts of a fight (frames, draw calls, triangles, actor passes) are equal from run to run,
and a difference between two commits is the commit's. Times differ by a few percent. The fight
changes only with the bot, the seed, the screen size or the engine.

**`--realtime`** plays as a player's browser does: the page keeps the real clock, and the keys come
from outside. A slow frame then makes the game catch up with two ticks in one frame, which the
fixed step never shows. No two such runs play the same fight, and the bot usually loses within
20 s. The reviews below up to "After recommendations 2–7" were measured this way.

**Profiles.**

| Profile       | Device it stands for                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `desktop`     | GPU, 1280x720 at 1x                                                                               |
| `phone`       | GPU, 844x390 landscape at 3x DPR (the game caps the canvas at 2x: 1386x780 px), touch             |
| `phone-cpu4x` | `phone` with the CPU slowed 4x by DevTools: a mid-range phone's JS speed                          |
| `phone-cpu6x` | `phone` with the CPU slowed 6x: a low-end phone's JS speed                                        |
| `software`    | `phone` on SwiftShader (no GPU). Shader and fill-rate cost, magnified; a worst case, not a device |

The reviews below also list `uncapped` (`desktop` with vsync and the frame-rate limit off). It
showed the headroom as its fps while the game drew on every animation frame. The game now draws
once per tick, so the profile said nothing and is gone. The headroom is the JS plus GPU time of a
drawn frame against the 33.3 ms between two ticks.

CPU throttling slows JS only. **No profile slows the GPU**, so the GPU column is the development
machine's GPU. A phone's GPU must be measured on the phone.

**On a real Android phone.** Chrome on the phone, a USB cable, `adb`:

```sh
adb forward tcp:9222 localabstract:chrome_devtools_remote   # the phone's DevTools on this machine
adb reverse tcp:4173 tcp:4173                               # the phone's localhost:4173 is this machine
bun run perf:run --cdp http://127.0.0.1:9222 --port 4173 --seconds 60
```

It opens a tab in the phone's Chrome and measures it as it is (profile `device`, no emulation). On a
display that is not 60 Hz the fixed step plays the fight faster or slower than a player sees it
(the work of a tick is right, the work of a second is not); add `--realtime` for that. Keep
the phone on the charger and the screen on. The GPU column needs `EXT_disjoint_timer_query_webgl2`,
which many Android GPUs offer; where it is missing the column shows `-` and the frame times still
hold. iPhones cannot be driven this way; use Safari's Web Inspector (Timelines) by hand.

**Reading a run.** `.cache/perf/<profile>.json` holds every frame. Useful checks:

- _Stalls:_ frames with `dt > 50`. If `programs > 0` in that frame or the one before, it was a
  shader compile. If `js` and `gpu` are both small, the stall was outside the game's frame. One such
  stall of 70–170 ms comes in every run on the frame after the game's last drawn frame, when the
  fight is over and the end screen opens over the canvas. The `fight` table leaves it out.
- _GPU per 3D actor:_ fit `gpu` against `blits` (one MSAA resolve per 3D actor drawn); the slope is
  the cost of one actor's pass.

### `perf:dev` in detail

It starts the dev server and Chrome as `game:shot` does. **Redundant redraws:** it wraps WebGL draw
calls before the page loads, presses Enter, then watches `window.stickarcadeSnapshot().tick` and
the frame's draw count on every animation frame for 5 s, printing how many frames drew and how many
of those drawn frames had the same tick as the previous drawn frame. **Atlas use:** it imports
`/src/game/render.ts` inside the page (the same module instance the game uses), wraps
`Batch.prototype.quad` (the only path that samples an Original atlas page) and shows every UI screen
in both tutorial variants plus the scripted run of `src/shot.ts` at ticks 100 to 4000. A sprite drawn
only in a state none of these reach would be missed.

## Budgets

The game must hold **60 fps on a mid-range phone** in a busy fight. Per frame, that is 16.7 ms
for everything. The budgets below leave room for the browser and for slower devices.

| What                                    | Budget                                    | Why                                                     |
| --------------------------------------- | ----------------------------------------- | ------------------------------------------------------- |
| Game JS per frame                       | 4 ms p95 at `phone-cpu4x`                 | a quarter of the frame                                  |
| GPU per frame                           | 8 ms p95 on a mid-range phone             | half the frame; tile GPUs throttle when hot             |
| Stall                                   | none over 50 ms in play                   | a skipped beat in a 30 Hz action game                   |
| Triangles per frame                     | 300k in the busiest scene                 | comfortable for a 2021 mid-range phone                  |
| Character model                         | 10k triangles, 20 draw calls, 250 KB gzip | five enemy kinds, several on screen                     |
| Prop model (pick-ups, crate, saw wheel) | 3k triangles, 6 draw calls, 100 KB gzip   | about 50 game px tall on screen                         |
| Download before the first frame         | 3 MB                                      | about 2.5 s on a 10 Mbit/s mobile link                  |
| GPU memory                              | 256 MB                                    | iOS Safari kills heavy tabs well below the device's RAM |

Model budgets live in `BUDGET` in `scripts/perf-models.ts`.

## Review of 2026-12-09 (commit ac1b0bb)

Machine: Intel i7-14700KF, NVIDIA RTX 4070 Ti (Chrome 157, ANGLE on Vulkan), 60 Hz. Bun 1.4.6. No
phone was available, so the phone results below are emulated (JS only, see Profiles).

### Verdict

The game runs fast on this machine: 60 fps in every GPU profile, 0.5 ms of game JS and 2–3 ms of
GPU per frame. Even at 6x CPU slowdown the median frame is on time (55 fps, 4.6% of frames late).
Two budgets are already missed: about 5.7 MB downloads before the first frame (budget 3 MB), and
textures plus the Cast's render target take about 250 MB of GPU memory (budget 256 MB). What is not known is the GPU
cost on a phone, and three measured things point to it being the risk:

1. **Every frame is drawn twice.** The game ticks at 30 Hz and its picture depends only on the
   tick, yet the canvas is redrawn on every display refresh: half the frames at 60 Hz (measured),
   three quarters at 120 Hz.
2. **Each 3D actor costs a full-screen pass.** `CastRenderer.renderActor` draws each actor alone into
   a full-screen 4x MSAA half-float target, clears it, resolves it and composites it full-screen.
   That is about 0.18 ms of GPU per actor on an RTX 4070 Ti, with up to 17 actors on screen. On
   SwiftShader the actor passes are 60% of the GPU time.
3. **Shaders compile in the middle of play**, the first time an enemy, effect or variant appears. At
   4x CPU slowdown, all four stalls over 50 ms (53–90 ms) were frames that linked a shader.

The models are over the budget on triangles and size (below), but the measurements show the
triangles are not what costs: one actor's pass costs the same whatever the model.

### Measurements

`bun run perf:run` (60 s of play per profile):

| Profile     | fps  | frame ms p50 / p95 / max | JS ms p50 / p95 | GPU ms p50 / p95 | draws p50 / max | triangles p50 / max | 3D actors p50 / max | stalls > 50 ms (shader) |
| ----------- | ---- | ------------------------ | --------------- | ---------------- | --------------- | ------------------- | ------------------- | ----------------------- |
| desktop     | 59.9 | 16.7 / 16.8 / 143        | 0.5 / 0.7       | 2.4 / 3.3        | 47 / 121        | 15k / 52k           | 3 / 5               | 1 (0)                   |
| phone       | 60.0 | 16.7 / 16.8 / 77         | 0.5 / 0.7       | 1.9 / 3.1        | 55 / 105        | 16k / 43k           | 2 / 5               | 1 (0)                   |
| phone-cpu4x | 59.4 | 16.7 / 18.6 / 90         | 2.8 / 4.4       | 2.6 / 5.2        | 104 / 238       | 67k / 176k          | 8 / 17              | 4 (4)                   |
| phone-cpu6x | 55.3 | 16.9 / 25.1 / 54         | 4.0 / 7.9       | 2.7 / 6.2        | 81 / 349        | 48k / 322k          | 7 / 17              | 1 (0)                   |
| uncapped    | 384  | 2.6 / 3.4 / 160          | 0.4 / 0.5       | 0.3 / 0.4        | 74 / 102        | 34k / 43k           | 4 / 5               | 1 (0)                   |
| software    | 3.2  | 326 / 450 / 1040         | 1.2 / 2.4       | 321 / 441        | 63 / 121        | 22k / 52k           | 3 / 7               | 187 (3)                 |

On the title screen (11 draw calls) every GPU profile holds 60 fps with 0.5–1.2 ms of GPU.
SwiftShader needs 80 ms for it, so the full-screen 2D layers are not cheap either.

GPU time against the number of 3D actors on screen (least squares over every play frame):

| Profile     | GPU ms per frame      |
| ----------- | --------------------- |
| desktop     | 1.90 + 0.180 × actors |
| phone       | 1.54 + 0.190 × actors |
| phone-cpu4x | 1.45 + 0.164 × actors |

GPU time by render target (`perf:run --passes`, 30 s, menu and play together):

| Render target                                                                     | phone (RTX), ms/frame | software, ms/frame |
| --------------------------------------------------------------------------------- | --------------------- | ------------------ |
| worldTarget, 1386x780 (stage, sprites, actor composites, ground, shadows, lights) | 1.23                  | 67.8               |
| Cast MSAA resolve                                                                 | 0.41                  | 57.4               |
| Cast MSAA target (the actors' meshes)                                             | 0.30                  | 60.1               |
| canvas (grayscale blit, UI)                                                       | 0.11                  | 6.7                |
| mud band, 1386x78                                                                 | 0.11                  | -                  |
| light-system targets (two small ones)                                             | 0.17                  | 11.7               |

Stalls. On the GPU profiles there was one stall of 77–160 ms per run in which the game's JS
(0.5 ms) and GPU time (2.4 ms) were normal. It was outside the game's frame, probably the browser
or the test harness; confirm it on a phone before acting on it. The shader-compile stalls are the
game's: 8 programs are linked during play in every run. At full CPU speed the worst took 25 ms of
JS, and 26 ms at 4x slowdown.

CPU profile (`perf:run --profile phone-cpu4x`, 30 s, `perf:profile`): the game's frame callback is
11.7% of the run; garbage collection 0.2%. `GameRenderer.render` is 11.3%, and 7.3% of that is
`CastRenderer.renderActor`, mostly three.js scene traversal and `setProgram` for each actor's own
`gl.render`. The game simulation does not show up. JS is not the bottleneck.

`bun run perf:dev`:

- Redundant redraws: **150 of 301** frames in 5 s showed the same tick as the frame before (30.0
  ticks per second).
- The Original's atlases: the 3D game draws **4.8%** of their pixels. Four sprites, all on
  `atlas-1.png`: `s_glow_immortal`, `s_hero_highlight`, `s_pause_fade`, `s_tutorial_fade`. Pages 0, 2,
  3, 4 and 5 are never sampled, yet all six load before the first frame and stay on the GPU.

Download and memory (static, from `.cache/perf/dist`):

| Before the first frame                  | Bytes                               |
| --------------------------------------- | ----------------------------------- |
| JS + CSS                                | 1.57 MB (0.43 MB gzip)              |
| the Original's atlases (6 PNG)          | 2.44 MB, of which `atlas-1` 0.73 MB |
| remade UI, new-style art, logo          | 1.35 MB                             |
| painted stage                           | 0.92 MB                             |
| sound effects                           | 0.48 MB                             |
| **total**                               | **about 5.7 MB (gzip JS)**          |
| after it: 3D models (14 GLB)            | 2.61 MB (1.25 MB gzip)              |
| after it: music (`neon-chainsaw` stems) | 3.60 MB, streamed                   |

`public/music/brazilian-phonk/` (0.93 MB) is deployed but the game does not play it.

Texture memory, RGBA8, with mipmaps where the game makes them: **186 MB**. 96 MB of it is the six
atlases, of which 80 MB are never sampled. The Cast's render target adds about 60 MB at 1386x780:
4x MSAA half-float colour, depth, and the resolve texture.

### Models

`bun run perf:models`:

| Model          | Triangles  | Draws  | Nodes | gzip       | Height px | Over budget                                               |
| -------------- | ---------- | ------ | ----- | ---------- | --------- | --------------------------------------------------------- |
| bean           | 9,132      | 18     | 16    | 81 KB      | 46 (body) | -                                                         |
| crate          | 6,564      | 1      | 1     | 53 KB      | 86        | triangles 2.2x                                            |
| octopus        | 8,336      | 6      | 14    | 72 KB      | 85        | -                                                         |
| powerup-bonus  | 4,036      | 2      | 1     | 56 KB      | 50        | triangles 1.3x                                            |
| powerup-hp     | 5,512      | 3      | 1     | 44 KB      | 60        | triangles 1.8x                                            |
| powerup-shield | 8,108      | 4      | 1     | 90 KB      | 47        | triangles 2.7x                                            |
| powerup-wheel  | 7,328      | 4      | 1     | 167 KB     | 98        | triangles 2.4x, gzip 1.7x (three 512² textures)           |
| sheep          | 10,316     | 17     | 16    | 125 KB     | 46 (body) | triangles 1.03x                                           |
| **skeleton**   | **28,384** | **24** | 21    | **447 KB** | 155       | **triangles 2.8x, draws, gzip 1.8x** (four 512² textures) |
| stickman       | 14,968     | 28     | 28    | 135 KB     | 172       | triangles 1.5x, draws                                     |

102,684 triangles and 1.27 MB gzip for all ten models. No GLB uses mesh compression or quantization
(the only extension is `KHR_materials_clearcoat`). The rigs move rigid parts (only the octopus's tentacle is skinned), so the
node counts are the animation's CPU cost, and that is small.

### Recommendations, in order

1. **Measure on a phone before release** (`perf:run --cdp`, above), at least a mid-range Android and
   an iPhone through Safari's Web Inspector. Everything below is ranked on this machine's evidence.
   The size of the phone GPU numbers decides how much of the rest is needed.
2. **Draw only when the tick changes.** In `Scene`'s `useFrame` (`src/App.tsx`), skip
   `renderer.render` when nothing it reads has changed since the last draw. That means the tick,
   the canvas size, the menu state, `hideUI`, `sprites`, `promptOpen`, `tutorialVariant` and the
   Cast having loaded. A canvas that is not drawn keeps showing its last frame. This halves the GPU
   and render-JS work at 60 Hz, cuts three quarters at 120 Hz, and saves battery. It is rendering
   only: the simulation still advances on every frame.
3. **Compile every shader while loading.** After the Cast loads, compile the scene's programs with
   each model, variant, the bean's ink, the auras, smoke and mud in view, using
   `renderer.compileAsync`. This removes the 8 mid-play program links and the stalls they cause on
   slow CPUs.
4. **Make an actor's pass the size of the actor, not the screen.** In `CastRenderer.renderActor`, set a
   scissor rectangle to the actor's screen bounds (its reach is already known: `OFFSCREEN_REACH`)
   for the clear, the draw, the MSAA resolve and the composite. In WebGL 2 the scissor test
   also limits `blitFramebuffer`; check that three.js leaves it on during its resolve. The picture does not change; the per-actor cost (0.18 ms each here, 60% of the GPU
   time on SwiftShader) shrinks with the screen area an actor covers.
5. **Load only `atlas-1` up front.** The 3D game samples only four overlay sprites, all on page 1. Load
   the other five pages only when the Original's sprites are needed (the Cast failed to load, or
   `GameRenderer.sprites` for `game:shot`). That saves 1.7 MB of the first download and 80 MB of
   GPU memory. Repacking the four overlays into a small page would save more.
6. **Compress the models.** Run the GLBs through mesh quantization and meshopt compression
   (`gltf-transform`, three's `MeshoptDecoder` in `cast-load.ts`) when exporting. Expect the
   1.25 MB (gzip) to shrink to roughly a third, with no visible change.
7. **Bring the Skeleton within budget.** It is the heaviest model: 28k triangles, 24 draw calls,
   447 KB gzip and four 512² textures. Decimate the body (at 155 px tall its triangles are a pixel
   or two across on a 2x screen) and merge parts that share a material. The power-ups (4–8k triangles at about 50 px)
   can come down too, but they are rarely more than one or two on screen.
8. **Drop `public/music/brazilian-phonk/`** from the deploy if it stays unused.

Measure again with `bun run perf:run` after each of 2–4, with the same profiles, and add the new
results below the old ones rather than replacing them.

## After recommendations 2–7 (2026-12-09)

Same machine and tools as the review above. Recommendations 2 to 7 are done; 1 (a real phone) and 8
are open. What each one changed is in `RENDERING.md` (redraws, warm-up, scissor rectangle), `ART.md`
(atlas pages) and `MODELS.md` (compression, the Skeleton).

### What changed, measured

| Recommendation                | Before                                        | After                                                                                                                        |
| ----------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 2. Draw only on a new tick    | 150 of 301 frames drew a tick again           | 0 of 151 drawn frames; 50% of the frames draw at 60 Hz                                                                       |
| 3. Compile shaders at load    | 8 programs linked in play, stalls of 53–90 ms | 0 programs linked in play in every profile, no stall over 50 ms in a fight                                                   |
| 4. Actor pass sized to actor  | full-screen clear, resolve and composite      | GPU per actor 0.52–0.58 → 0.22–0.26 ms on the RTX (0.54 → 0.45 ms at 4x CPU); SwiftShader actor passes 117 → 25 ms per frame |
| 5. Only `atlas-1` up front    | 6 pages, 2.44 MB, 96 MB of texture memory     | 1 page, 0.73 MB, 16 MB; the other five load when the Original's sprites show                                                 |
| 6. Compress the models        | 14 GLB, 2.61 MB (1.25 MB gzip)                | 0.95 MB (0.54 MB gzip) as served, with the Skeleton change                                                                   |
| 7. The Skeleton within budget | 28,384 triangles, 447 KB gzip, 512² textures  | 9,802 triangles, 176 KB gzip (about 120 KB as served), 256² textures, 24 draws                                               |

The picture, in `bun run game:shot` views before and after: recommendations 2 to 5 together gave
the same pixels in 32 views (3D and 2D). Recommendations 6 and 7 change it slightly: single levels
of colour and single edge pixels from the quantized normals and colours, and the Skeleton's new mesh.

### Measurements

The bot's fight is not the review's fight (Tools, "When runs stop repeating"), and it is short: the
bot loses after 10 to 13 s. So the first table is the work of one second of the fight, where the
review's runs and these have a like number of 3D actors (`desktop`, `phone`: 3 at the median, 5 at
most in both). The "before" numbers are the review's frames, cut the same way.

| Profile | JS ms per s | GPU ms per s | draw calls per s | programs linked |
| ------- | ----------- | ------------ | ---------------- | --------------- |
| desktop | 35.4 → 23.5 | 144 → 67     | 4,390 → 2,550    | 8 → 0           |
| phone   | 35.5 → 22.2 | 123 → 82     | 4,170 → 2,560    | 8 → 0           |

`bun run perf:run`, the `fight` table (60 s of play asked for; JS, GPU and actors are over frames
that drew):

| Profile     | fight s | drew % | frame ms p95 / max | JS ms p50 / p95 | GPU ms p50 / p95 | 3D actors p50 / max | stalls > 50 ms (shader) | programs linked |
| ----------- | ------- | ------ | ------------------ | --------------- | ---------------- | ------------------- | ----------------------- | --------------- |
| desktop     | 13.4    | 50.3   | 16.8 / 17.6        | 0.7 / 1.1       | 2.1 / 3.8        | 3 / 5               | 0 (0)                   | 0               |
| phone       | 13.4    | 50.4   | 16.8 / 23.6        | 0.7 / 0.9       | 2.5 / 4.3        | 3 / 5               | 0 (0)                   | 0               |
| phone-cpu4x | 12.3    | 50.5   | 17.3 / 29.8        | 2.3 / 3.3       | 2.6 / 4.6        | 3 / 5               | 0 (0)                   | 0               |
| phone-cpu6x | 9.8     | 50.1   | 18.6 / 33.8        | 3.0 / 4.7       | 2.3 / 4.0        | 3 / 3               | 0 (0)                   | 0               |
| uncapped    | 13.4    | 41.8   | 17.3 / 17.9        | 0.7 / 1.1       | 2.1 / 4.0        | 3 / 5               | 0 (0)                   | 0               |
| software    | 59.7    | 97.5   | 455 / 523          | 1.7 / 3.2       | 227 / 452        | 3 / 11              | 234 (0)                 | 0               |

How to read it against the review:

- **JS per drawn frame is not lower** (0.7 ms against 0.5 ms). The review's median mixed frames
  with a new tick and cheaper frames that drew the old tick again; only the first kind is left.
  The work per second is what fell, by about a third.
- **The scissor rectangle halves an actor's GPU cost at full CPU speed** (17% less at 4x CPU
  slowdown), measured on the same build and the same
  fight with the rectangle switched off by hand (table below). The fit against the review's runs
  does not show it (0.22 to 0.45 ms per actor now, 0.16 to 0.26 ms then): a GPU that works on half
  the frames takes longer for the same commands, so GPU times of a drawn frame cannot be compared
  across the redraw change. A phone's tile GPU is limited by the pixels it fills more than an RTX
  4070 Ti is, so it is expected to gain more, as SwiftShader does, but this is not measured.

  | Profile     | GPU ms per actor, off → on | GPU ms per s of fight, off → on |
  | ----------- | -------------------------- | ------------------------------- |
  | desktop     | 0.52 → 0.22                | 100 → 67                        |
  | phone       | 0.58 → 0.26                | 124 → 82                        |
  | phone-cpu4x | 0.54 → 0.45                | 119 → 86                        |

- **The busy fight was not measured again.** In the review the 4x and 6x runs reached 17 actors
  and 4.4 ms and 7.9 ms of JS at p95. These fights stop at 5 actors (four other seeds at 4x: the
  same). JS per actor on a drawn frame is about as before (0.31 ms against 0.30 ms at 4x, 0.66 ms
  against 0.52 ms at 6x), so the JS budget of 4 ms p95 at `phone-cpu4x` is probably still missed
  with 17 actors on screen, on half as many frames.
- **One stall per run is left**, 70 to 150 ms, on the frame after the fight's last drawn frame (the
  end screen opens over the canvas). The review saw the same stall and could not place it. The game
  is not being played at that moment.
- `software`: 4.0 fps with up to 11 actors against 3.2 fps with up to 7. Its title screen is as
  slow as before (13 fps): at that speed every frame has a new tick to draw.

GPU time by render target (`perf:run --passes`, 30 s, per drawn frame; the share of menu and play
frames is not the same as in the review):

| Render target                         | phone (RTX), ms/frame | software, ms/frame |
| ------------------------------------- | --------------------- | ------------------ |
| worldTarget, 1386x780                 | 1.23 → 1.21           | 67.8 → 64.6        |
| Cast MSAA resolve                     | 0.41 → 0.12           | 57.4 → 1.4         |
| Cast MSAA target (the actors' meshes) | 0.30 → 0.42           | 60.1 → 23.3        |
| canvas (grayscale blit, UI)           | 0.11 → 0.19           | 6.7 → 5.9          |
| mud band, 1386x78                     | 0.11 → 0.06           | - → 1.6            |
| light-system targets (two small ones) | 0.17 → 0.30           | 11.7 → 12.2        |

On the RTX the resolve is what the scissor rectangle saves. The other rows rise a little (the
Cast's MSAA target 0.30 → 0.42 ms): a GPU that works on half the frames takes longer for the same
commands, as said above, so only the software column shows the pixels saved.

`bun run perf:dev`: 0 of 151 drawn frames drew a tick again (301 animation frames in 5 s, 30.2
ticks per second). The Original's atlases are sampled as before: four sprites, all on `atlas-1.png`.

Download and memory (static, from `.cache/perf/dist`):

| Before the first frame             | Bytes                                   |
| ---------------------------------- | --------------------------------------- |
| JS + CSS                           | 1.60 MB (0.44 MB gzip), +8 KB gzip      |
| the Original's atlases (`atlas-1`) | 0.73 MB (was 2.44 MB for six pages)     |
| remade UI, new-style art, logo     | 1.35 MB                                 |
| painted stage                      | 0.92 MB                                 |
| sound effects                      | 0.48 MB                                 |
| **total**                          | **about 4.0 MB (gzip JS), was 5.7 MB**  |
| after it: 3D models (14 GLB)       | 0.95 MB (0.54 MB gzip), was 2.61 (1.25) |

The JS grew by the meshopt decoder. Texture memory is about 100 MB (was 186 MB): the five pages
that are not sampled are 1x1 placeholders, and the Skeleton's four textures are 256². With the
Cast's render target that is about 160 MB of GPU memory against the budget of 256 MB.

Load: the first frame is drawn 350 to 410 ms after navigation on the GPU profiles at full CPU
speed, 1.0 s at 4x and 1.4 s at 6x CPU slowdown (local server, so no download time). The shaders
compile after that, in the background, one step per animation frame.

### Models

`bun run perf:models` reads the source GLBs in `blender/models/`. Only the Skeleton changed:

| Model    | Triangles      | Draws | gzip (source)   | Over budget   |
| -------- | -------------- | ----- | --------------- | ------------- |
| skeleton | 28,384 → 9,802 | 24    | 447 KB → 176 KB | draws 24 > 20 |

84,102 triangles and 999 KB gzip for all ten models as sources; the game downloads them compressed
(0.54 MB gzip). The Skeleton's 24 draw calls stay: its parts are separate meshes because the rig
moves them one by one and the renderer finds materials by name, so merging them would change both.

### Still open

1. **Measure on a phone** (recommendation 1). It also shows how much the scissor rectangle
   gains on a tile GPU.
2. **The first download is 4.0 MB**, 1 MB over the budget. The four overlay sprites on `atlas-1`
   would fit a small page (0.7 MB less); the rest is the remade UI and the stage.
3. **A busy fight at 4x CPU** was not reached by the bot. Measure one before trusting the JS budget.
4. Models over their budgets: the Stickman (14,968 triangles, 28 draws), the Skeleton's draws, the
   sheep by 3%, and the triangles of the crate and the four props.
5. `public/music/brazilian-phonk/` is still deployed and unused (recommendation 8).

## The gate's first limits (2026-12-09)

Same machine. The limits in `performance.json` are the game after recommendations 2 to 7, measured
by `bun run perf:check --update` on the fixed fight (default seed, 60 s, the bot alive at the end).
The fixed fight is busier than the fights above: 4 3D actors at the median and 9 at most.

| Budget                                   | The fixed fight                                                     |
| ---------------------------------------- | ------------------------------------------------------------------- |
| Game JS, 4 ms p95 at `phone-cpu4x`       | **4.9 ms** (3.1 ms per tick): over, with up to 9 actors on screen   |
| Stall, none over 50 ms in play           | none on `phone`                                                     |
| Triangles, 300k in the busiest scene     | 134k in the busiest frame (266 draw calls)                          |
| Download before the first frame, 3 MB    | **3,835 KB**: over                                                  |
| GPU memory, 256 MB                       | 184 MB: 128 MB of textures and 57 MB of renderbuffers, by the probe |
| GPU, 8 ms p95 (on a phone: not measured) | 3.8 ms per tick on the RTX; 195 ms per tick on SwiftShader          |

This answers "Still open", 3: a busy fight at 4x CPU slowdown is over the JS budget by a fifth.

The gate was tried on a build with two of the optimizations taken out by hand. With every animation
frame drawn again (recommendation 2 undone), `phone` failed on frames drawn (3,585 against 1,793),
draw calls, triangles, 3D actor passes, clears, framebuffer binds and texture uploads, each about
twice its limit. With the scissor rectangle off (recommendation 4 undone), `software` failed on GPU
time per tick (280 ms against a limit of 215 ms).

## Review of 2026-12-12 (from commit eb90b0d)

Same machine (`i7-14700KF`, `RTX 4070 Ti`, Chrome, Vulkan ANGLE). Full audit of the rendering
pipeline, 3D Cast & animation solvers, 16-minute daylight/night-sky cycle, app shell, assets,
audio/music and performance harness.

### What changed, measured

| Metric (`bun run perf:check`)            | Before (`eb90b0d`) | After       | Change                                                                        |
| ---------------------------------------- | -----------------: | ----------: | ----------------------------------------------------------------------------- |
| `phone-cpu4x / JS ms p95` (budget 4 ms)  | **5.50 ms** (over) | **2.90 ms** | **-47.3%** (now under budget)                                                 |
| `phone-cpu4x / JS ms per tick`           | 3.41 ms            | 1.96 ms     | -42.5%                                                                        |
| `phone-cpu4x / first frame ms`           | 1,011 ms           | 781 ms      | -22.8% (-230 ms)                                                              |
| `phone / JS ms per tick`                 | 0.99 ms            | 0.61 ms     | -38.6%                                                                        |
| `phone / GPU ms per tick`                | 2.67 ms            | 1.88 ms     | -29.4%                                                                        |
| `phone / draw calls` (busiest frame)     | 217,384 (266)      | 73,376 (95) | **-66.2%** (-64.3% peak)                                                      |
| `phone / triangles` (busiest frame)      | 104.7M (134.2k)    | 90.6M (124.6k) | -13.5% (-7.1% peak)                                                        |
| `phone / clears`                         | 13,142             | 11,349      | -13.6% (-1,793 redundant canvas clears)                                       |
| `phone / texture uploads`                | 1,288              | **8**       | **-99.4%** (Octopus collapsed tentacle + boneTexture dedup + aura pre-sizing) |
| `phone / GPU memory MB` (tracked)        | 185.3 MB           | 168.3 MB    | -17.0 MB tracked (plus ~25–35 MB untracked MSAA canvas backbuffer)            |
| `download / first frame KB`              | 3,922 KB           | 3,202 KB    | -720 KB (0.0% of Original atlases loaded up front; `effects.mp3` unblocked)   |
| `software / GPU ms per tick`             | 172.1 ms           | 159.7 ms    | -7.2%                                                                         |

Key changes:

- **3D Cast & Animation (`cast.ts`, `cast-merge.ts`, `cast-load.ts`, `cast-contour.ts`, `cast-face.ts`, `cast-aura.ts`, `cast-bean-ink.ts`, `anim/clip.ts`, `anim/bean.ts`):**
  - Load-time rigid-part mesh merging by material (`uPartMatrices` + `uPartNormalMatrices`) with per-part edge frustum culling and hidden-part compaction (Stickman, Skeleton, Sheep, Bean).
  - Hide inactive Stickman face marks and zero-scale animated nodes (`visible = false`), deduplicate Octopus `SkinnedMesh` `boneTexture` uploads, strip Bean's 28 unused `ink0..27` nodes/tracks in game builds, and bake `s_skeleton_run` at `steps: 1` for stepped game playback.
  - Deduplicate contour materials, use one shared `ModelInstance` per model (eliminating mid-play `cloneInstance` / `onBeforeCompile` spikes), skip `AnimationMixer.update(0)` on held frames, eliminate double `updateMatrixWorld`, disable MSAA depth resolve/store on `castTarget` (`resolveDepthBuffer: false`), fix the `beanDeathField` melee-flight cache bypass, pre-size `CastAura` targets in `RedFormat` with symmetric Gaussian blur, and add `uCastGlowCount` / shade bounds guards.
- **2D Renderer, Daylight & VFX (`render.ts`, `light.ts`, `light-surface.ts`, `light-render.ts`, `night-sky.ts`, `smoke.ts`, `mud.ts`, `cast-crate.ts`):**
  - Repacked the four `atlas-1.png` gradient overlays into lossless `public/assets/overlays.webp` (14 KB, 0.87 MB VRAM), making all six 2048px Original atlases lazy-loaded (`0.0%` used in 3D).
  - Split `worldFrameKey` from `renderFrameKey` so UI-only changes (touch Thumbstick at 60/120 Hz, `pauseOpaque` fade) re-composite the cached `worldTarget` without re-rendering the 3D world.
  - Eliminated per-quad JS array allocations in `Batch`, right-sized the 4 `Batch` capacities and `SmokeRenderer` VBOs, removed redundant full-screen canvas clear, hoisted smoke lobe centers out of finite differences, fitted `MudSplashRenderer` composite quads to splash X-bounds in `RedFormat`, and added shader fast-paths for title screen (`menu == 1`), full night (`night == 1`), aurora (`p.y < 290`), and precomputed star-ray vectors.
- **App Shell, Startup, Audio & End-Screen Stall (`App.tsx`, `audio.ts`, `music.ts`, `music-director.ts`):**
  - Disabled unused MSAA/depth/stencil on the default 2D composite `<Canvas>`, dynamically imported `cast-load` (52 KB gzip off initial bundle), unblocked first paint from `effects.mp3` and 3D models, reused `wheel.flat.webp` up front, pre-decoded `ui-0.webp` and `Fredoka` after first frame to eliminate the end-screen mount hitch, stopped 20–30 Hz React re-renders on gameplay input, cached `getBoundingClientRect()`, suspended `AudioContext` when muted, and sequenced music stem decoding.

### Still open / further opportunities (reviewed outside the gate)

1. **Real phone GPU measurement** (`perf:run --cdp` on Android / Safari Web Inspector on iOS).
2. **First-frame download budget (3,202 KB vs 3,072 KB, ~130 KB over):**
   - `effects.mp3` (445 KB) no longer blocks first paint, though `perf-check.ts` counts all non-GLB/non-music fetches in `first frame KB`.
   - `ui-0.webp` + `ui-1.webp` (1,138 KB) contain 3 unreachable swipe sprites (`s_text_swipe`, `s_hand_swipe_left`, `s_hand_swipe_right`, 501k px) and 85 unused non-digit glyphs in `font_bigscore` (234k px), and all WebPs use `-quality 92 -define webp:exact=true -define webp:alpha-quality=100` (`method=4`). Cleaning dead UI sprites/glyphs + tuning WebP flags (`q=85, alpha-q=90, method=6`) would save ~550–700 KB (well under 3 MB).
3. **Unused deployed assets in `public/`:** `public/music/brazilian-phonk/` (907 KB) and build-only source WAVs `public/assets/audio/*.wav` (473 KB).
4. **Safari / iOS music compatibility:** `public/music/neon-chainsaw/*.ogg` (Ogg Vorbis, 3.51 MB) is downloaded on iOS/macOS Safari where `decodeAudioData` rejects Vorbis; shipping `.m4a`/AAC alongside or instead fixes iOS music and cuts download size.
5. **Tighter `castTarget` & actor batching:** a compact actor-sized `castTarget` (e.g. `640×640`) would save ~40–45 MB VRAM; tiled batching of non-overlapping actors would cut per-actor FBO binds/resolves by ~60–75% if real phone GPU profiling shows fill-rate pressure.
6. **Perf harness blind spots:** `perf:check` currently covers only daytime `17:37–19:07` (never night/aurora/lanterns/fireflies), keyboard-only input (no touch Thumbstick), no end-screen/scoreboard transition, no network throttling, and `PAGE_PROBE` adds measurable JS wrapper overhead under 4x CPU throttling.

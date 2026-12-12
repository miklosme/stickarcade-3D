# StickArcade 3D

The 3D graphics version of a 2009 arcade fighting game: the same frozen gameplay, drawn with 3D models
in place of the character and prop sprites, in front of a repainted 2D Stage.

## The original game

**Original**:
The 2009 GameMaker game this project reproduces.

**2D port**:
The faithful browser copy of the Original, which this project started from.

**Gameplay**:
The game's rules and numbers: coordinates, timers, collision, animation speeds and frame counts. Frozen.
_Avoid_: game logic, mechanics

**Sprite**:
One 2D animation from the Original, made of Frames.

**Frame**:
One image of a Sprite, and the matching Pose of its Rig.

**Collision mask**:
The area of a Sprite the Gameplay uses to test contact.

**Hitbox**:
The area where an attack lands, active only on its Hit frame.

**Hit frame**:
The Frame of an attack on which its Hitbox is active.

**Facing**:
Which way a character looks; facing left is the mirror image of facing right.

**Game pixel**:
One pixel of the Original's view and its Sprites; also the unit of the 3D Models.
_Avoid_: sprite pixel, unit

## Animation states

**Idle**:
The state in which a character does nothing; may be a single still Frame.
_Avoid_: stand

**Spawn**:
The animation of an Enemy appearing on screen, as the Octopus rises from the ground.
_Avoid_: create

## The cast

**Cast**:
The five characters: the Player and the four Enemies.
_Avoid_: fighters, actors

**Player**:
The character the person controls, the Stickman.

**Stickman**:
The Player's character.

**Enemy**:
A character the Player fights: the Skeleton, the Octopus, the Sheep or the Bean.

**Skeleton**:
The Enemy with a sword and a shield. "Skeleton Warrior" in full. Its id in code is `skeleton`, except
in the frozen engine, which keeps the Original's `warrior`.
_Avoid_: warrior

**Octopus**:
The Enemy with a soft dome body and a single Tentacle.

**Tentacle**:
The Octopus's attacking limb, which comes out of the ground in front of it.

**Sheep**:
The Enemy with a fleece, which jumps.

**Bean**:
The Enemy that is a living splash of ink: two merged spheres (upper and lower) hinged at the mouth, which bites and disintegrates into ink drops when killed.

**Gear**:
An object a character holds, such as the Skeleton's sword and shield.
_Avoid_: weapon (for the shield), equipment

**Shield state**:
The glowing white look the Stickman takes while the shield power-up is active, keeping the dark eyes readable. With the Cast layer it comes with the **Immortal aura**.

**Aura**:
What the Stickman gives off, grown from his own silhouette (`src/game/cast-aura.ts`). The **Immortal aura** is a white-hot body with a cool blue halo; the **Bonus aura** is a translucent red envelope licking upward around him while the bonus power-up is active.
_Avoid_: glow (that is a Glow light or the pick-up glow sprite), fire

**Expression**:
One look of the Stickman's eyes, such as Deadpan, Annoyed or Dead. The game picks it from what is happening to him.
_Avoid_: emotion, mood, face (for one look)

**Gaze**:
Where the Stickman looks: the face ball turned inside the head's shell toward a thing, with the pupils slid the same way.
_Avoid_: eye tracking, look-at

**Mark**:
A shape that stands in for an eye in some Expressions: a cross, a chevron, a spiral, or the wide eye.

**Bonus ghost**:
The Original's bonus look: a translucent red, jittering copy of the Stickman drawn behind the Cast. With the Cast layer the **Bonus aura** takes its place; the ghost is drawn only in the 2D reference.

## The stage

**Stage**:
The painted backdrop the Cast fights in front of, and the ground they stand on. It is 2D.
_Avoid_: environment, scene, background

**Layer**:
One depth band of the Stage, drawn as one flat picture; farther Layers are paler and hazier.

**Parallax**:
Layers scrolling at different speeds as the camera moves, the farther the slower.

**Source art**:
A picture of one Layer on a flat key colour, made by the image model from the Concept frame.

**Key colour**:
The flat backdrop colour of Source art, which the build turns transparent.

**Haze**:
The pale sky colour painted into a Layer to push it back in depth.

**Cypress**:
A tall soft column-shaped tree in the far Layers of the Stage.
_Avoid_: poplar, thuja

**Hedge**:
The Layer across the middle distance of the Stage (`hedge`, from `bg_bigbushes`). It is drawn as low rolling hills with a hedgerow along their crest.
_Avoid_: bushes

**Bush**:
A low mound of a few rounded foliage lumps near the camera. The bushes stand apart, as separate mounds.
_Avoid_: hedge, shrub

**Tree**:
A near tree with a trunk and a crown of a few big rounded lumps.

**Barn**, **Windmill**, **Ground**:
The named pieces of the Stage.

**Tower**:
The standing part of the Windmill: its cap and its body. It is one Layer.
_Avoid_: body, mill

**Wheel**:
The turning part of the Windmill: four spars, four sails and the hub. It is one Layer.
_Avoid_: blades, rotor, sails (a sail is one cloth of the Wheel)

**Wheel shadow**:
The shadow of the Wheel on the Tower. The renderer draws it from the Wheel's silhouette.

**Prop**:
A moving object that is not part of the Cast: Crates, planks, smoke and power-ups.

**Crate**:
A Prop that falls or rolls into the Cast. One Model drawn in five procedural painted-wood surface
variants (**honey**, **cedar**, **walnut**, **driftwood**, **birch**), chosen deterministically from
each Crate's actor id.
_Avoid_: box

## Rigging

**Rig**:
A character's Joints and Bones, and its Poses, one per Frame of each of its Sprites.
_Avoid_: skeleton

**Pose**:
Where each Joint of a Rig sits on one Frame.

**Joint**:
A point of a Rig; **inferred** when it is hidden in the Sprite and placed by judgement.

**Bone**:
The link between two Joints.

**Review**:
The user's check of the Poses against the Sprites; a Rig that passes is **approved**.

## Animation

**Rest pose**:
The pose a Model is built in; a T-pose for the Stickman, the Skeleton and the Bean.
_Avoid_: neutral pose, bind pose

**Pose solver**:
The step that turns a Model's parts to match a Pose.
_Avoid_: retargeting

**Lift**:
Giving a Joint of the flat Pose a depth.

**Fit**:
Turning and stretching a part so it runs from its Joint to the next.

**Clip**:
One animation of a Model, made of Tracks.

**Track**:
The changes of one property of one part across a Clip.

**Socket**:
The point on a Model where Gear or a separate part attaches.

## Art references

**Look**:
The art direction: a smooth, toy-like Cast in front of a hand-painted Stage.

**Concept art**:
An image-model picture that sets the Look of an object or of the whole Stage.
_Avoid_: character sheet

**Concept frame**:
The Concept art of the whole Stage at the game's framing.

**Foliage frame**:
The Concept frame repainted with the chosen trees and bushes (`concept-art/renders/04-scenes/scene-foliage`). For the trees and the bushes it overrides the Concept frame.
_Avoid_: foliage prototype (the prototypes were the candidates it was chosen from)

**Hills frame**:
The Stage repainted with the Hedge as rolling hills and a hedgerow (`concept-art/renders/04-scenes/scene-hills`). The Hedge is cut out of it.

**Character sheet**:
One character in its Rest pose seen from several sides, with close-ups of its parts.
_Avoid_: concept art, model sheet

**Model**:
A 3D object made in Blender that replaces a Sprite of the Cast or of a Prop.

**New-style art**:
2D sprites in the Cast's Look (4× resolution, no black outline) that replace the Original's sprites for Props and effects without Blender Models: the pick-up glow, planks and the swing trail.

**UI art**:
The 2D UI sprites (buttons, sound toggle, fullscreen toggle, HUD panels, HUD icons, score digits, text banners, tutorial gesture hands and the Thumbstick) remade in the wood-graffiti logo's Look at 2× resolution (`src/game/ui.json`, `public/assets/ui-*.webp`), matching each Original sprite's exact size and origin.

**Thumbstick**:
The track and red knob drawn under the thumb while it moves the stickman on a touch screen (`src/game/stick.ts`). It follows the thumb sideways and up and down, and only shows the movement gesture: he runs while the thumb stays down and stops when it lifts. Not in the Original. The touch tutorial's movement lesson shows a hand holding it, under "SLIDE AND HOLD TO MOVE". It hides once the player has run with the thumb held down for a few seconds, and comes back with the Nag.

**Flick**:
A run let go of within half a second of starting: the mistake playtesters made, lifting the thumb as if a swipe kept the stickman running. A Flick does not count toward learning the Thumbstick. It can only bring up a reminder under the same conditions as any other release (see Nag).
_Avoid_: joystick, swipe (the gesture is a slide that is held, not a flick)

**Nag**:
The reminder "HOLD YOUR THUMB DOWN / TO KEEP RUNNING" in an unfinished tutorial below 3,000 points: any running thumb let go of and not back within a second brings it, and it stays until the thumb is down again. It takes the tutorial banner's place, and while it shows the stickman's punches and kicks hit nothing (`Game.harmless`), so the tutorial goes on only with the thumb down. Not in the Original.

**Share**:
The post on X that the score screen's X button opens: the score, a challenge and a link to a Share page (`src/share.ts`).

**Share illustration**:
Key art of the fight that a Share shows as its picture (`concept-art/renders/09-share/`). Not a reference for the Look: it takes liberties the game does not.

**Share page**:
A page that only carries one Share illustration's card tags and sends the visitor on to the game (`public/s/<n>/`). There is one per Share illustration, because X reads one picture per address.

**Scoreboard**:
The top 10 the score screen shows. It is the Local board merged with the Global board (`Scoreboard.shown`, `src/game/scores.ts`).
_Avoid_: leaderboard, high-score table

**Local board**:
This browser's own top 10, saved in `localStorage`, as in the Original. The Global board never changes it. It no longer decides the tutorial: a flag does (`Scoreboard.tutorialDone`).

**Global board**:
The top 10 of all players, approved by hand from the `score_submitted` events and published as a JSON file in a Gist (`SCOREBOARD.md`). The game only shows it.

## Rendering

**Cast layer**:
The 3D rendering pass (`CastRenderer`) that draws the 3D Models (the Cast, Crates, and power-ups) lit by the Stage's sun, interleaved by depth with the 2D sprite batch.

**Contour**:
The thin line around a Model's outer silhouette only, in a darker shade of each part's own colour, never where parts overlap. The smoke has one, and the Skeleton and the Sheep have one at 0.7 game px (`src/game/cast-contour.ts`). Not an *outline* in the ink-drawing sense, which the Look rules out.

**Contact shadow**:
The soft shadow drawn on the grass blades where a grounded character, Crate, sheepball or saw wheel meets the Ground (`ShadowRenderer`).

**Light system**:
Everything the renderer does with the Stage's sun and the things that glow, on top of the painted light: the Flare, the Light shafts, the Tree shade, the moving shine on metal, the Edge light and the Glow lights (`src/game/light.ts`). It is on only with the Cast layer.

**Day cycle**:
One full trip through daylight and moonlight. The Stage clock counts game ticks since Play.
The menu holds the painted sky and the Scoreboard return sweeps back to it.

**Flare**:
What the sun does to the camera's lens when it is in view: a bloom, a star and a row of Ghosts. It fades as the Stage hides the sun.
_Avoid_: lens flare (when the Light shafts are meant too), glare

**Ghost**:
One of the faint discs and rings of the Flare, on the line from the sun through the middle of the picture.

**Light shafts**:
The sun's light where it comes through the gaps of a crown or past the Wheel's sails.
_Avoid_: god rays, sunbeams

**Tree shade**:
The cool shade of the Trees on the bushes, grass and Cast. It softens direct sun and takes the shine off the Cast.
_Avoid_: tree shadow (a shadow has an outline one can name: the Wheel shadow, a Contact shadow)

**Edge light**:
The sun's light on the edges of a Stage layer or spinning plank, drawn by the renderer from the picture's Normal map.
_Avoid_: bump mapping (the technique; say Edge light for what is seen)

**Normal map**:
A picture that holds, for each pixel of another picture, which way its surface faces. `<frame>.n.png` for a sprite, `surfaces.webp` for the Stage.

**Height map**:
A grey picture of how far each pixel of a picture stands toward the camera, made by the image model. The Wheel's Normal map is built from one.

**Glow light**:
A thing that lights what is near it: a floating pick-up, or the Stickman during either aura. It lights nearby Stage surfaces, puts a Glow pool on the grass and a coloured rim on the Cast.

**Glow pool**:
The lighter patch of grass under a Glow light.

## Showing work

**HTML preview**:
The feature of T3 Code that shows a page inline in a thread.

**Widget**:
A small page template an agent fills in to show something through the HTML preview.

**Preview**:
A Widget shown inline in the thread: the model, animation, stage or music preview.
_Avoid_: viewer, render

**Viewer**:
The dev page that shows Models outside a thread.

**Rig review page**:
The dev page for Reviewing Poses.

**Stage render**:
A still picture of the Stage alone, at the size of the Concept frame.

**Game shot**:
A comparison photograph of the game rendered in headless Chrome (`bun run game:shot`) beside the Original's 2D art or a Concept frame.

## Performance

**Budget**:
What a part of the game may cost on a mid-range phone, such as 4 ms of JavaScript per frame. A goal; the game is over some.

**Limit**:
What a Metric measured when its limit was last set, kept in `performance.json`. No pull request may go over it.
_Avoid_: threshold, baseline

**Metric**:
One number the Performance gate measures, such as the draw calls of the Fixed fight.

**Performance gate**:
The check that compares the game with its Limits (`bun run perf:check`). A pull request shows its Sign-off among its checks.
_Avoid_: perf test, benchmark

**Sign-off**:
The commit status `performance` on a commit, posted by the Performance gate from the developer's machine.

**Fixed fight**:
The fight the Performance gate measures: the same seed, the same bot and a clock that moves 1/60 s per frame, so its frames are the same on every run.

## Music

**Background music**:
The music under Gameplay; one piece of it is a **Song**.
_Avoid_: track

**Stem**:
One layer of a Song, such as drums or bass, faded in and out with Gameplay.

**Intensity**:
The number from 0 to 1 that says how much of a Song plays: a **Milestone** plus **Heat**.

**Milestone**:
A step up in Intensity when the player first kills an enemy of a kind with a punch or a kick, such as the first Skeleton. The Bean's waits for the third Bean, or for the first **Combo kill** if that comes first. It never falls during a run.

**Combo kill**:
A kill with a punch or a kick while the combo multiplier is x2 or more.

**Heat**:
The part of Intensity that follows the combo streak up and cools down after it.

**State stem**:
A Stem that is silent until the bonus power-up runs or the Stickman is immortal: a **Variant** plays in place of another Stem, an **Overlay** plays on top.

**Immortal**:
The Stickman while the shield power-up is active. The music drops to a breakdown (no drums, no guitars, no low end) and the Overlay plays; the look is the **Shield state**.

**Music director**:
The code that reads the game each frame and decides the Intensity and the states of the music (`MusicDirector`).

**Flanger sweep**:
The whooshing "jet" sound an effect called a flanger puts on a sound (originally heard on the hi-hats and crash in `neon-chainsaw` before switching to clean industrial-stomp drums).
_Avoid_: sweep, swoosh

**Tom fill**:
A short run down the toms at the end of a phrase, into the next section. When the toms bend down in pitch and echo, it produces the 80s **Syndrum** or **Simmons tom** ("laser") sound.
_Avoid_: laser sound

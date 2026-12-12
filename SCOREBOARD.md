# The Global board

The score screen shows the **Scoreboard**: the player's **Local board** (this browser's top 10, in
`localStorage`, as in the Original) merged with the **Global board** (the top 10 of all players).
There is no backend. Nothing reaches the Global board until the user approves it.

```
player confirms a name ──▶ PostHog event score_submitted ──▶ review in a thread
                                                                 │ user approves
game fetches the Gist ◀── Gist scoreboard.json ◀── bun run scoreboard:publish
```

## In the game

- **The name prompt** says nothing about the Global board (the user's decision, 2026-12-11). When
  the player presses OK, the game sends `score_submitted` with
  `name`, `score`, `kills`, `seconds`, `tutorial` and the run's sky timing (`RunTracker.submitted`,
  `src/game/run-events.ts`). The numbers are the ones `game_over` sent for the same run. An empty
  field keeps the generated name (`Player1234`), which is sent. Escape sends nothing.
- **Time in the day/night cycle** is recorded on `game_started`, `game_over`, `game_left` and
  `score_submitted`. In PostHog, use `game_over` and `game_left` to count each recorded run
  once. `day_cycles` measures full and partial days since Play (1.25 means one day and a
  quarter), `game_hour` is the sky's decimal hour from 0 to under 24, and `day_cycle_seconds`
  is the configured length of a day. The sky excludes pauses, menus and visible tutorial
  prompts. Run duration in `seconds` still includes time spent on lessons.
- **The fetch** (`src/global-scores.ts`): the build reads the Gist's raw address from
  `VITE_SCOREBOARD_URL`; the deploy sets it from the repository variable `SCOREBOARD_URL`. Local
  builds, `bun run dev` and the performance runs have none and fetch nothing. The last copy is
  kept in `localStorage` (`stickarcade.global-scores.v1`) and shown at once; a failed fetch
  changes nothing. GitHub can serve the old file for a few minutes after an edit.
- **The merge** (`Scoreboard.shown`, `src/game/scores.ts`): the best 10 of both boards. An entry on
  both (same name and score: the player's own approved run) is shown once. The run just played
  keeps its highlight. Only the score screen reads it: `Scoreboard.entries` stays the Local board,
  which `game_started` reports as `best_score` and which the big score badge shows. (The tutorial
  is decided by its own flag, `Scoreboard.tutorialDone`.)
- **Checks on what is loaded** (`parseScores`): a list of `{ name, score }`; entries without a
  string name and a whole score above 0 are dropped; names lose control characters and are cut to
  80 characters, the name prompt's limit, so a published name still matches the player's local
  entry; best 10, best first. The high-score font draws printable ASCII; any other
  character is drawn as `?`, and a name too long for its column is clipped.

## The review

The game's PostHog data is in the organization **StickArcade**, project **804857**. The `posthog`
MCP server can start in another organization: switch to it first (`switch-organization`, then
`switch-project`).

1. **Pull the candidates.** All submitted scores since the last publish (or ever), with the checks
   below as columns:

   ```sql
   SELECT
     timestamp,
     properties.name AS name,
     toInt(properties.score) AS score,
     toInt(properties.kills) AS kills,
     toInt(properties.seconds) AS seconds,
     properties.tutorial AS tutorial,
     score % 100 = 0 AS whole_hundreds,
     kills > 0 AND score BETWEEN 100 * kills AND 1000 * kills AS fits_kills,
     round(kills / greatest(seconds, 1), 2) AS kills_per_second,
     distinct_id
   FROM events
   WHERE event = 'score_submitted'
   ORDER BY score DESC
   LIMIT 100
   ```

2. **Flag what does not fit the game's rules.** Every kill scores 100 × the combo (1 to 5), or 200 ×
   the combo during the bonus (`Game.kill`, `src/game/engine.ts`). So a real score is a whole
   number of hundreds (`whole_hundreds`) and lies between 100 and 1000 points per kill
   (`fits_kills`). The first real runs scored 110 to 180 points per kill. Compare `kills_per_second`
   with the other runs: an outlier is suspect. Anyone can send events with the public project
   token, so a forged event can pass these checks; they only catch careless ones.
3. **Check the names.** Drop or rename what should not be shown. By default keep each name's best
   score only.
4. **Show the user the proposed top 10**, the flagged entries and why, and wait for approval.
   Nothing is published without it.
5. **Publish.** Write the approved board as a JSON list, best first:

   ```json
   [
     { "name": "Ada", "score": 12300 },
     { "name": "Player4821", "score": 9800 }
   ]
   ```

   and run `bun run scoreboard:publish <board.json>`. It checks the file with the game's own
   parser and refuses it when the game would show it differently, then replaces `scoreboard.json`
   in the Gist named by `SCOREBOARD_URL` (`gh` needs the `gist` scope). The next publish starts
   from the current Gist, so read it first: the approved board is the old one plus the new runs.

## Setting it up

Once: make the Gist and give its address to the deploy.

```sh
echo '[]' > /tmp/board.json
bun run scoreboard:publish /tmp/board.json --create   # prints the raw address
gh variable set SCOREBOARD_URL --body '<raw address>'
```

The raw address has no commit in it (`https://gist.githubusercontent.com/<user>/<id>/raw/scoreboard.json`),
so it always serves the latest edit. Then deploy (`Deploy to GitHub Pages`).

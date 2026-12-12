// The analytics events of a run, read from the Game state. It only reads: the engine knows
// nothing of analytics (src/analytics.ts sends what this returns).
import { HZ } from './assets';
import { DAY_CYCLE, runHour } from './daylight';
import type { Game } from './engine';

// Keep the existing whole seconds for score review. Use ticks for the sky, so a
// run just short of a full day doesn't round up and midnight doesn't reset it.
function runTime(ticks: number, tutorialTicks = 0) {
  const skyTicks = ticks - tutorialTicks;
  const day_cycle_seconds = DAY_CYCLE.minutes * 60;
  return {
    seconds: Math.round(ticks / HZ),
    game_hour: runHour(skyTicks),
    day_cycles: skyTicks / (HZ * day_cycle_seconds),
    day_cycle_seconds,
  };
}

type RunTime = ReturnType<typeof runTime>;
type Result = RunTime & { score: number; kills: number; tutorial: boolean };

export type RunEvent =
  | { name: 'game_started'; props: RunTime & { tutorial: boolean; best_score: number } }
  | { name: 'game_over'; props: Result & { new_best: boolean } }
  | { name: 'game_left'; props: Result }
  // Score review uses the same snapshot as game_over, even if the player waited to submit.
  | { name: 'score_submitted'; props: Result & { name: string } };

type RunView = Pick<
  Game,
  'started' | 'score' | 'deathScore' | 'deathTicks' | 'killed' | 'tickCount' | 'tutorialTicks' | 'tutorial' | 'board'
> & {
  player: Pick<Game['player'], 'alive'>;
};

/** Watches one Game frame by frame and reports when a run starts, ends in death, or is left. */
export class RunTracker {
  private running = false;
  private dead = false;
  private startTick = 0;
  private tutorial = false;
  private best = 0;
  // Leaving resets the Game before this sees it stopped.
  private last = { score: 0, kills: 0, ticks: 0, tutorialTicks: 0 };
  private over: Result | null = null;

  update(game: RunView): RunEvent | null {
    if (!game.started) {
      // Like SkyClock, count from the last menu frame, including ticks on the first playing frame.
      this.startTick = game.tickCount;
      const left = this.running && !this.dead;
      this.running = false;
      if (!left) return null;
      const { score, kills, ticks, tutorialTicks } = this.last;
      return { name: 'game_left', props: { score, kills, ...runTime(ticks, tutorialTicks), tutorial: this.tutorial } };
    }
    const ticks = game.tickCount - this.startTick;
    this.last = { score: game.score, kills: game.killed, ticks, tutorialTicks: game.tutorialTicks };
    if (!this.running) {
      this.running = true;
      this.dead = false;
      this.over = null;
      this.tutorial = game.tutorial !== null;
      this.best = game.board.entries[0]?.score ?? 0;
      return {
        name: 'game_started',
        props: { tutorial: this.tutorial, best_score: this.best, ...runTime(0) },
      };
    }
    if (!this.dead && !game.player.alive) {
      this.dead = true;
      // One frame can advance several ticks. The death tick itself counts as one.
      const deathTick = ticks - Math.max(0, game.deathTicks - 1);
      this.over = {
        score: game.deathScore,
        kills: game.killed,
        ...runTime(deathTick, game.tutorialTicks),
        tutorial: this.tutorial,
      };
      return { name: 'game_over', props: { ...this.over, new_best: game.deathScore > this.best } };
    }
    return null;
  }

  /** The name the player gave the score of the run that just ended in death, if one did. */
  submitted(name: string): RunEvent | null {
    if (!this.over || this.over.score <= 0) return null;
    const event: RunEvent = { name: 'score_submitted', props: { name, ...this.over } };
    this.over = null;
    return event;
  }
}

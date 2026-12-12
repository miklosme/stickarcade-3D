import { expect, test } from 'bun:test';
import { HZ } from './assets';
import { DAY_CYCLE, runHour, SkyClock } from './daylight';
import { Game } from './engine';
import { RunTracker } from './run-events';
import { Scoreboard } from './scores';

const setup = () => {
  const game = new Game(640, new Scoreboard());
  return { game, runs: new RunTracker() };
};

test('a run is reported once when it starts, and once when the player dies', () => {
  const { game, runs } = setup();
  for (let i = 0; i < 10; i++) game.advance(1 / HZ);
  expect(runs.update(game)).toBeNull();
  game.start();
  expect(runs.update(game)).toEqual({
    name: 'game_started',
    props: {
      tutorial: true,
      best_score: game.board.entries[0]!.score,
      seconds: 0,
      game_hour: DAY_CYCLE.startHour,
      day_cycles: 0,
      day_cycle_seconds: DAY_CYCLE.minutes * 60,
    },
  });
  expect(runs.update(game)).toBeNull();
  for (let i = 0; i < HZ * 3; i++) game.advance(1 / HZ);
  game.score = 250;
  game.die();
  // A hit landing in the same frame adds to the score, not to the one die() saved.
  game.score = 300;
  const over = runs.update(game);
  expect(over?.name).toBe('game_over');
  expect(over?.props).toMatchObject({ score: 250, seconds: 3, tutorial: true });
  expect(runs.update(game)).toBeNull();
  // Back to the menu from the score screen: the run already ended.
  game.reset();
  expect(runs.update(game)).toBeNull();
});

test('leaving reports the last score and unpaused sky time, including complete days', () => {
  const { game, runs } = setup();
  const sky = new SkyClock();
  game.tickCount = 3000;
  runs.update(game);
  sky.update(game);
  game.start();
  // The first playing frame can arrive several ticks after the last menu frame.
  game.tickCount += 3;
  runs.update(game);
  sky.update(game);
  const seconds = DAY_CYCLE.minutes * 60 * 1.25;
  game.tickCount += seconds * HZ - 3;
  game.score = 120;
  game.killed = 3;
  const hour = sky.update(game).hour;
  game.paused = true;
  game.tick();
  runs.update(game);
  game.reset();
  expect(runs.update(game)).toEqual({
    name: 'game_left',
    props: {
      score: 120,
      kills: 3,
      seconds,
      tutorial: true,
      game_hour: hour,
      day_cycles: 1.25,
      day_cycle_seconds: DAY_CYCLE.minutes * 60,
    },
  });
  game.start();
  runs.update(game);
  game.reset();
  expect(runs.update(game)?.props).toMatchObject({ score: 0, seconds: 0, day_cycles: 0 });
});

test('death and score submission use the death tick even when one frame advances several ticks', () => {
  const { game, runs } = setup();
  game.start();
  runs.update(game);
  for (let i = 0; i < HZ * 2 - 1; i++) game.advance(1 / HZ);
  game.score = 700;
  game.killed = 5;
  game.lives = 0;
  game.advance(6 / HZ);
  expect(game.deathTicks).toBe(6);
  // a kill during the death animation does not change the submitted score
  game.score = 900;
  const over = runs.update(game);
  expect(over?.props).toMatchObject({
    game_hour: expect.closeTo(runHour(1)),
    day_cycles: 1 / (HZ * DAY_CYCLE.minutes * 60),
  });
  game.tickCount += 10 * HZ;
  runs.update(game);
  expect(runs.submitted('Ada')).toMatchObject({
    name: 'score_submitted',
    props: {
      name: 'Ada',
      score: 700,
      kills: 5,
      seconds: 2,
      tutorial: true,
      game_hour: over?.props.game_hour,
      day_cycles: over?.props.day_cycles,
    },
  });
  expect(runs.submitted('Ada')).toBeNull();
});

test('no name is reported for a run without a score, or before any run ended', () => {
  const { game, runs } = setup();
  expect(runs.submitted('Ada')).toBeNull();
  game.start();
  runs.update(game);
  game.die();
  runs.update(game);
  expect(runs.submitted('Ada')).toBeNull();
});

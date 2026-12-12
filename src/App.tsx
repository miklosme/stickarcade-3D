import { latchBeanMeleeDeaths } from './anim/bean';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { assets, assetUrl, HEIGHT, layout, TOUCH_THRESHOLD } from './game/assets';
import { menuSound, SoundGame } from './game/sound-game';
import {
  applyMenuEffects,
  deriveMenuState,
  isPromptState,
  shouldAdvanceSimulation,
  snapshotEngine,
  transition,
  type MenuEvent,
  type MenuState,
} from './game/menu';
import { InputDeviceTracker, KEYBOARD_MEDIA_QUERY } from './game/input-device';
import {
  FULLSCREEN_EVENTS,
  fullscreenSupported,
  isFullscreen,
  isSmallTouchScreen,
  toggleFullscreen,
} from './game/fullscreen';
import { Scoreboard } from './game/scores';
import { GameAudio } from './game/audio';
import { GameMusic } from './game/music';
import { MusicDirector } from './game/music-director';
import { song, songName } from './game/music-song';
import { shareIntentUrl } from './share';
import { analyticsEnabled, track } from './analytics';
import { RunTracker } from './game/run-events';
import { loadGlobalScores } from './global-scores';
import { stickFrame, ThumbStick } from './game/stick';
import {
  art,
  buttons,
  EAGER_ORIGINAL_PAGE,
  GameRenderer,
  litColourPages,
  normalPages,
  overlays,
  renderFrameKey,
  ui,
  uiSpriteStyle,
  worldFrameKey,
  type GameButton,
  type OriginalPageLoader,
} from './game/render';
import type { CastLibrary } from './game/cast';
import { stage as paintedStage, stageNames } from './game/stage';
import { GamePrompt } from './ui/GamePrompt';
import type { Shot } from './shot';
import logo from './game/logo.json';

const CANVAS_CAMERA = { position: [0, 0, 10] as [number, number, number] };
const CANVAS_DPR: [number, number] = [1, 2];
// Everything drawn directly to the default canvas is an opaque fullscreen quad (`displayMesh`) plus
// screen-aligned 2D UI (`uiBatch`), both with depthTest/depthWrite disabled. All 3D models render
// into CastRenderer's own 4x MSAA target, so disabling MSAA/depth/stencil on the default backbuffer
// saves ~25-35 MB VRAM and removes a redundant fullscreen MSAA resolve on every drawn frame.
const CANVAS_GL = {
  antialias: false,
  depth: false,
  stencil: false,
  alpha: false,
  powerPreference: 'high-performance' as const,
  toneMapping: THREE.NoToneMapping,
};

function configureOriginalPage(texture: THREE.Texture) {
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

function placeholderTexture() {
  const texture = configureOriginalPage(new THREE.DataTexture(new Uint8Array(4), 1, 1));
  texture.needsUpdate = true;
  return texture;
}

function Scene({
  game,
  textures,
  cast,
  loadOriginalPage,
  audio,
  inputDevice,
  stick,
  update,
  menuStateRef,
  syncMenu,
  runs,
  shot,
  observe,
}: {
  game: SoundGame;
  textures: THREE.Texture[];
  cast: Promise<CastLibrary>;
  loadOriginalPage: OriginalPageLoader;
  audio: GameAudio;
  inputDevice: InputDeviceTracker;
  stick: ThumbStick;
  update: () => void;
  menuStateRef: { current: MenuState };
  syncMenu: () => void;
  /** Reports runs to the analytics; App also asks it for the name given to a score. */
  runs: RunTracker;
  /** While set, the game stands still in the state `bun run game:shot` gave it (dev). */
  shot?: { current: Shot | null };
  /** Dev hook so `shot.live`/`shot.stage` can feed ticks into the renderer's plank tracker. */
  observe?: { current: (() => void) | null };
}) {
  const gl = useThree((s) => s.gl);
  const renderer = useMemo(
    () => new GameRenderer(textures, cast, loadOriginalPage),
    [textures, cast, loadOriginalPage],
  );
  const fingerprint = useRef('');
  const lastFrameKey = useRef<string | null>(null);
  const lastWorldKey = useRef<string | null>(null);
  const drawEpoch = useRef(0);
  const drawSize = useMemo(() => new THREE.Vector2(), []);
  const hintVisible = useRef(false);
  const director = useMemo(() => new MusicDirector(game), [game]);
  useEffect(() => {
    lastFrameKey.current = null;
    lastWorldKey.current = null;
    if (observe) observe.current = () => renderer.observe(game);
    return () => {
      if (observe) observe.current = null;
      director.dispose();
      renderer.dispose();
    };
  }, [renderer, director, game, observe]);
  useEffect(() => {
    const invalidate = () => {
      drawEpoch.current++;
    };
    const onVisibility = () => {
      if (!document.hidden) invalidate();
    };
    const onContextLost = () => {
      if (menuStateRef.current === 'playing' && !game.paused) {
        game.paused = true;
        syncMenu();
      }
    };
    const canvas = gl.domElement;
    canvas.addEventListener('webglcontextrestored', invalidate);
    canvas.addEventListener('webglcontextlost', onContextLost);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      canvas.removeEventListener('webglcontextrestored', invalidate);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [gl, game, menuStateRef, syncMenu]);
  useFrame(({ gl, size, viewport }, delta) => {
    if (gl.getContext().isContextLost()) return;
    const still = shot?.current;
    let stickNow = still
      ? (still.stick ?? null)
      : stickFrame(
          stick,
          performance.now() / 1000,
          // A switch to the keyboard ends the Nag: it would hide the keyboard lesson.
          game.canNag &&
            inputDevice.current === 'touch' &&
            menuStateRef.current === 'playing' &&
            game.player.alive,
          game.player.visible && game.player.alive && !game.paused && game.touchDirection !== 0,
        );
    // While the tutorial run's Nag shows, the stickman's attacks hit nothing (Game.harmless).
    if (!still) game.harmless = !!stickNow?.nag;
    if (!still && !document.hidden && shouldAdvanceSimulation(menuStateRef.current)) {
      game.advanceWithSound(delta, audio.play);
      // A score change during this frame can end the Nag before we draw or cue it.
      if (stickNow?.nag && !game.canNag) {
        stick.clear();
        stickNow = null;
        game.harmless = false;
      }
      const hint = !!stickNow?.hint;
      if (hint && !hintVisible.current) audio.play('lesson');
      hintVisible.current = hint;
    }
    if (analyticsEnabled && !still) {
      const run = runs.update(game);
      if (run) track(run.name, run.props);
    }
    if (audio.music && !still && !document.hidden)
      audio.music.update(director.update(game, delta, audio.music.bar));
    renderer.hideUI = still ? !still.hud : false;
    renderer.promptOpen = isPromptState(menuStateRef.current);
    renderer.sprites = still?.sprites ?? false;
    renderer.tutorialVariant = still?.tutorialVariant ?? inputDevice.current;
    renderer.stick = stickNow;
    if (still) {
      lastFrameKey.current = null;
      lastWorldKey.current = null;
      renderer.render(gl, game, true);
      still.ready = renderer.ready;
      still.drawn++;
    } else {
      gl.getDrawingBufferSize(drawSize);
      const frameInput = {
        game,
        renderer,
        bufferWidth: drawSize.x,
        bufferHeight: drawSize.y,
        canvasWidth: size.width,
        canvasHeight: size.height,
        dpr: viewport.dpr,
        epoch: drawEpoch.current,
      };
      const key = renderFrameKey(frameInput);
      if (key !== lastFrameKey.current) {
        const wKey = worldFrameKey(frameInput);
        const uiOnly = wKey === lastWorldKey.current;
        renderer.render(gl, game, false, uiOnly);
        lastFrameKey.current = key;
        lastWorldKey.current = wKey;
      }
    }
    const next = `${game.mode}:${game.started}:${game.paused}:${game.needsName}:${game.guiVisible}:${game.guiShift}:${game.player.visible}:${game.player.alive}:${game.width}:${game.mobile}`;
    if (next !== fingerprint.current) {
      fingerprint.current = next;
      syncMenu();
      update();
    }
  }, 1);
  return null;
}
export default function App() {
  const [size, setSize] = useState(() => layout(window.innerWidth, window.innerHeight));
  // The fullscreen toggle is offered on phones only, where the browser chrome takes a large share
  // of the screen, and only where the browser can put a page in fullscreen.
  const [fullscreenOffered, setFullscreenOffered] = useState(false);
  const [fullscreen, setFullscreen] = useState(() => isFullscreen(document));
  // Set by the fullscreen button, so the change it asked for is tracked once the browser makes it.
  const fullscreenAsked = useRef(false);
  const game = useMemo(() => {
    let board: Scoreboard;
    try {
      board = new Scoreboard(window.localStorage);
    } catch {
      board = new Scoreboard();
    }
    const game = new SoundGame(size.logicalWidth, board);
    latchBeanMeleeDeaths(game);
    return game;
  }, []);
  const runs = useMemo(() => new RunTracker(), [game]);
  useEffect(() => {
    let storage: Storage | undefined;
    try {
      storage = window.localStorage;
    } catch {
      /* Blocked storage: the global board is fetched every visit. */
    }
    void loadGlobalScores(game.board, { storage });
  }, [game]);
  const audio = useMemo(() => new GameAudio(new GameMusic(song, songName)), []);
  const inputDevice = useMemo(
    () =>
      new InputDeviceTracker({
        matchMedia: window.matchMedia.bind(window),
        maxTouchPoints: navigator.maxTouchPoints,
      }),
    [],
  );
  const [textures, setTextures] = useState<THREE.Texture[] | null>(null);
  const castRef = useRef<Promise<CastLibrary> | null>(null);
  const loadOriginalPageRef = useRef<OriginalPageLoader | null>(null);
  const [, refresh] = useState(0);
  const update = useCallback(() => refresh((n) => n + 1), []);
  const [menuState, setMenuState] = useState<MenuState>(() => deriveMenuState(snapshotEngine(game)));
  const menuStateRef = useRef<MenuState>(menuState);
  const dispatch = useCallback(
    (event: MenuEvent) => {
      const result = transition(menuStateRef.current, event);
      const changed = result.state !== menuStateRef.current;
      if (changed && event.type !== 'BLUR') {
        const { latest, entries } = game.board;
        const record = latest === entries[0] && latest.score > entries[1]!.score;
        const sound = menuSound(menuStateRef.current, result.state, record);
        if (sound) audio.play(sound);
      }
      menuStateRef.current = result.state;
      if (result.effects.length > 0) applyMenuEffects(game, result.effects);
      if (changed) setMenuState(result.state);
      if (changed || result.effects.length > 0) update();
      return result;
    },
    [game, update, audio],
  );
  const syncMenu = useCallback(() => {
    dispatch({ type: 'SYNC', snapshot: snapshotEngine(game) });
  }, [dispatch, game]);
  const stage = useRef<HTMLDivElement>(null);
  const stageRect = useRef<DOMRect | null>(null);
  // Dev builds can hold the game still in a given state for `bun run game:shot` (src/shot.ts).
  const shot = useRef<Shot | null>(null);
  const observe = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (import.meta.env.DEV) {
      const host = window as unknown as { stickarcadeShot?: unknown };
      void import('./shot').then(
        ({ createShot }) => (host.stickarcadeShot = createShot(game, shot, observe)),
      );
      return () => {
        delete host.stickarcadeShot;
      };
    }
  }, [game]);
  const gestures = useRef(new Map<number, { anchor: number; movement: boolean }>());
  const stick = useMemo(() => new ThumbStick(), []);
  useEffect(() => {
    // Read-only diagnostics for checking this port against the GMX source.
    // Vite removes this branch from production builds.
    if (!import.meta.env.DEV) return;
    const host = window as unknown as { stickarcadeSnapshot?: () => unknown };
    host.stickarcadeSnapshot = () => ({
      mode: game.mode,
      menuState: menuStateRef.current,
      tick: game.tickCount,
      width: game.width,
      camera: game.camera,
      score: game.score,
      lives: game.lives,
      killed: game.killed,
      paused: game.paused,
      popIndex: game.popIndex,
      canSpawn: game.canSpawn,
      tutorial: game.tutorial
        ? {
            move: game.tutorial.move,
            left: game.tutorial.left,
            right: game.tutorial.right,
            taught: [...game.tutorial.taught],
            type: game.tutorial.type,
          }
        : null,
      player: {
        x: game.player.x,
        y: game.player.y,
        speed: game.player.speed,
        sx: game.player.sx,
        frame: game.player.frame,
        sprite: game.player.sprite,
        visible: game.player.visible,
      },
      actors: game.actors
        .filter((e) => !['skull', 'mud', 'float', 'plank', 'smoke'].includes(e.kind))
        .map((e) => ({ kind: e.kind, x: e.x, y: e.y, sprite: e.sprite, frame: e.frame })),
    });
    return () => {
      delete host.stickarcadeSnapshot;
    };
  }, [game]);
  useEffect(() => {
    let cancelled = false;
    const loaded = new Set<THREE.Texture>();
    let loadedCast: CastLibrary | null = null;
    const loader = new THREE.TextureLoader();
    const pendingPages = new Map<number, Promise<THREE.Texture>>();
    const wheelStageIndex = assets.pages.length + stageNames.indexOf('wheel');
    loadOriginalPageRef.current = (page: number) => {
      const existing = pendingPages.get(page);
      if (existing) return existing;
      const file = page === wheelStageIndex ? paintedStage.layers.wheel!.file : assets.pages[page]!;
      const p = loader.loadAsync(assetUrl(file)).then((texture) => {
        if (page === wheelStageIndex) {
          texture.colorSpace = THREE.NoColorSpace;
          texture.magFilter = THREE.LinearFilter;
          texture.generateMipmaps = true;
          texture.minFilter = THREE.LinearMipmapLinearFilter;
        } else {
          configureOriginalPage(texture);
        }
        if (cancelled) {
          texture.dispose();
          throw new Error('Disposed');
        }
        loaded.add(texture);
        return texture;
      });
      pendingPages.set(page, p);
      p.catch(() => {
        if (!cancelled) pendingPages.delete(page);
      });
      return p;
    };
    // Dynamically import the 3D Cast loader so GLTFLoader, MeshoptDecoder WASM and rig JSONs stay
    // off the initial entry bundle, and start loading once first-frame textures arrive so they
    // never compete for mobile bandwidth before the first paint.
    let resolveCast!: (library: CastLibrary) => void;
    let rejectCast!: (error: unknown) => void;
    const castPromise = new Promise<CastLibrary>((resolve, reject) => {
      resolveCast = resolve;
      rejectCast = reject;
    });
    castRef.current = castPromise;
    castPromise.catch((error) => console.error('Unable to load the 3D cast models', error));

    // Order matches `render.ts`: Original atlas pages (all lazy-loaded on demand over 1x1
    // placeholders), painted Stage layers (`wheel` shares `wheel.flat.webp`'s texture up front since
    // 3D mode only uses its identical alpha silhouette), logo, new-style 2D art, remade UI, packed
    // 4-overlay gradient sheet, lit colour pages, then normal maps.
    const paths = [
      ...assets.pages,
      ...stageNames.map((name) => paintedStage.layers[name]!.file),
      logo.file,
      ...art.pages.map((p) => p.file),
      ...ui.pages.map((p) => p.file),
      ...overlays.pages.map((p) => p.file),
      ...litColourPages,
      ...normalPages,
    ];
    const artStart = assets.pages.length + stageNames.length + 1;
    const artEnd = artStart + art.pages.length;
    const overlayStart = artEnd + ui.pages.length;
    const litColourStart = overlayStart + overlays.pages.length;
    const normalsAt = paths.length - normalPages.length;
    Promise.all(
      paths.map((path, i) => {
        if (i < assets.pages.length && i !== EAGER_ORIGINAL_PAGE) {
          return Promise.resolve(placeholderTexture());
        }
        // `wheel.webp` and `wheel.flat.webp` have identical alpha; reuse `wheel.flat.webp` up front.
        if (i === wheelStageIndex) return Promise.resolve<THREE.Texture | null>(null);
        return loader.loadAsync(assetUrl(path));
      }),
    )
      .then((rawMaps) => {
        const wheelFlat = rawMaps[litColourStart]!;
        const maps = rawMaps.map((t, i) => (i === wheelStageIndex ? wheelFlat : t!));
        maps.forEach((texture, i) => {
          if (i === wheelStageIndex) return;
          loaded.add(texture);
          if (i < assets.pages.length) {
            configureOriginalPage(texture);
            return;
          }
          texture.colorSpace = THREE.NoColorSpace;
          texture.minFilter = texture.magFilter = THREE.LinearFilter;
          // a Stage layer or the logo is drawn at about half its size on a small screen: mipmaps
          // keep it smooth; new-style 2D sprite art is 4x and adds anisotropy + negative LOD bias
          // in Batch so thin 1-game-px drips never blur outward from coarse mip levels
          texture.generateMipmaps = true;
          texture.minFilter = THREE.LinearMipmapLinearFilter;
          if (i >= artStart && i < artEnd) texture.anisotropy = 4;
          // Overlays (`overlays.webp`) and normal maps are sampled directly without mipmaps.
          if ((i >= overlayStart && i < litColourStart) || i >= normalsAt) {
            texture.generateMipmaps = false;
            texture.minFilter = THREE.LinearFilter;
            texture.anisotropy = 1;
          }
        });
        if (cancelled) {
          loaded.forEach((t) => t.dispose());
          return;
        }
        setTextures(maps);
        // Kick off non-blocking background loads after first-frame textures are ready:
        // 3D models, SFX/music, and pre-decoding the CSS prompt sheet + font to prevent end-screen hitches.
        void import('./game/cast-load')
          .then(({ loadCastLibrary }) => loadCastLibrary())
          .then((library) => {
            if (cancelled) library.dispose();
            else {
              loadedCast = library;
              resolveCast(library);
            }
          }, rejectCast);
        void audio.preload();
        if (typeof Image !== 'undefined' && ui.pages[0]) {
          const img = new Image();
          img.src = assetUrl(ui.pages[0].file);
          void img.decode?.().catch(() => {});
        }
        void document.fonts?.load('700 29px Fredoka').catch(() => {});
      })
      .catch((error) => console.error('Unable to load the original game assets', error));
    return () => {
      cancelled = true;
      loaded.forEach((t) => t.dispose());
      loaded.clear();
      loadedCast?.dispose();
      audio.dispose();
    };
  }, [audio]);
  useEffect(() => {
    const media = window.matchMedia('(pointer: coarse)');
    const fineMedia = window.matchMedia(KEYBOARD_MEDIA_QUERY);
    let resizeRaf = 0;
    const applyResize = () => {
      resizeRaf = 0;
      stageRect.current = null;
      setFullscreenOffered(fullscreenSupported(document) && isSmallTouchScreen(window));
      const next = layout(window.innerWidth, window.innerHeight);
      game.resize(next.logicalWidth);
      game.mobile = media.matches || navigator.maxTouchPoints > 0;
      inputDevice.refresh();
      setSize(next);
      update();
    };
    const resize = () => {
      if (!resizeRaf) resizeRaf = requestAnimationFrame(applyResize);
    };
    applyResize();
    window.addEventListener('resize', resize);
    const fullscreenChange = () => {
      stageRect.current = null;
      setFullscreen(isFullscreen(document));
      if (fullscreenAsked.current) {
        fullscreenAsked.current = false;
        track('fullscreen_toggled', { enabled: isFullscreen(document) });
      }
    };
    for (const type of FULLSCREEN_EVENTS) document.addEventListener(type, fullscreenChange);
    media.addEventListener('change', resize);
    fineMedia.addEventListener('change', resize);
    const handled = (key: string) =>
      ['ArrowLeft', 'ArrowRight', 's', 'S', 'd', 'D', 'Escape', 'Backspace', 'Enter'].includes(key);
    const down = (event: KeyboardEvent) => {
      if (isPromptState(menuStateRef.current)) return;
      if (
        event.target instanceof Element &&
        event.target.closest('dialog, input, textarea, [contenteditable]')
      )
        return;
      if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return;
      if (!handled(event.key)) return;
      inputDevice.onKeyDown();
      event.preventDefault();
      audio.unlock();
      if (event.key === 'Escape' || event.key === 'Backspace') {
        if (!event.repeat) dispatch({ type: 'ESCAPE', canPause: snapshotEngine(game).canPause });
        return;
      }
      if (event.key === 'Enter') {
        if (!event.repeat && menuStateRef.current === 'menu') dispatch({ type: 'PLAY', tutorial: false });
        return;
      }
      if (!event.repeat) game.keyDown(event.key);
    };
    const up = (event: KeyboardEvent) => {
      if (isPromptState(menuStateRef.current)) return;
      if (!handled(event.key)) return;
      event.preventDefault();
      game.keyUp(event.key);
    };
    const blur = () => {
      game.clearInput();
      game.move(0);
      gestures.current.clear();
      stick.clear();
      dispatch({ type: 'BLUR', canPause: snapshotEngine(game).canPause });
      update();
    };
    const visibility = () => {
      if (document.hidden) blur();
      audio.setHidden(document.hidden);
      game.accumulator = 0;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      window.removeEventListener('resize', resize);
      for (const type of FULLSCREEN_EVENTS) document.removeEventListener(type, fullscreenChange);
      media.removeEventListener('change', resize);
      fineMedia.removeEventListener('change', resize);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [game, audio, inputDevice, stick, dispatch, update]);
  const action = (id: string) => {
    audio.unlock();
    if (id === 'sound') {
      audio.setEnabled(!audio.enabled);
      track('sound_toggled', { enabled: audio.enabled });
      update();
      return;
    }
    if (id === 'fullscreen') {
      const orientation = (screen as { orientation?: { lock?: (o: 'landscape') => Promise<void> } })
        .orientation;
      audio.play('click');
      fullscreenAsked.current = true;
      toggleFullscreen(document, orientation).catch((error) => {
        fullscreenAsked.current = false;
        console.warn('Unable to toggle fullscreen', error);
      });
      return;
    }
    if (id === 'play') dispatch({ type: 'PLAY', tutorial: false });
    else if (id === 'tutorial') dispatch({ type: 'PLAY', tutorial: true });
    else if (id === 'scores') dispatch({ type: 'OPEN_SCORES' });
    else if (id === 'pause') dispatch({ type: 'PAUSE', canPause: snapshotEngine(game).canPause });
    else if (id === 'continue') dispatch({ type: 'RESUME' });
    else if (id === 'menu') dispatch({ type: 'BACK_TO_MENU' });
    else if (id === 'back') dispatch({ type: 'REQUEST_LEAVE' });
    else if (id === 'punch' || id === 'kick') {
      game.attack(id);
      update();
    } else if (id === 'x') {
      audio.play('click');
      const score = game.score || game.board.entries[0]!.score;
      track('share_clicked', { score });
      window.open(shareIntentUrl(score), '_blank', 'noopener,noreferrer');
    }
  };
  const point = (event: React.PointerEvent) => {
    const rect = (stageRect.current ??= stage.current!.getBoundingClientRect());
    return {
      x: ((event.clientX - rect.left) * game.width) / rect.width,
      y: ((event.clientY - rect.top) * HEIGHT) / rect.height,
    };
  };
  const startGesture = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || menuStateRef.current !== 'playing') return;
    audio.unlock();
    if (event.pointerType === 'touch') {
      const mobileChanged = !game.mobile;
      game.mobile = true;
      inputDevice.onTouch();
      if (mobileChanged) update();
    }
    const p = point(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    const movement = p.x < game.width / 2;
    gestures.current.set(event.pointerId, { anchor: p.x, movement });
    if (!movement) game.attack(p.y < GROUND_LINE ? 'punch' : 'kick');
    // The Thumbstick teaches thumbs: a mouse drag moves the same way but shows no stick.
    else if (event.pointerType === 'touch') stick.start(event.pointerId, p.x, p.y);
  };
  const moveGesture = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = gestures.current.get(event.pointerId);
    if (!gesture?.movement) return;
    const p = point(event),
      delta = p.x - gesture.anchor;
    if (Math.abs(delta) > TOUCH_THRESHOLD) {
      const direction = Math.sign(delta);
      gesture.anchor = p.x - direction * TOUCH_THRESHOLD;
      game.touchMove(direction);
    }
    // While the stickman is not on screen yet (the opening run-in), a slide moves nothing.
    const running = game.player.visible ? game.touchDirection : 0;
    stick.move(event.pointerId, p.x, p.y, running, performance.now() / 1000);
  };
  const endGesture = (event: React.PointerEvent<HTMLElement>) => {
    const wasMoving = gestures.current.get(event.pointerId)?.movement;
    gestures.current.delete(event.pointerId);
    // A run that ends with the game not being played teaches the Thumbstick nothing.
    stick.end(
      event.pointerId,
      performance.now() / 1000,
      menuStateRef.current === 'playing' && game.player.alive && !game.paused,
      game.canNag,
    );
    if (wasMoving && !Array.from(gestures.current.values()).some((g) => g.movement)) game.touchMove(0);
  };
  const promptOpen = isPromptState(menuState);
  return (
    // Gestures are read on the whole viewport, not just the game: a touch in the black margins
    // around the 16:9 view counts as a touch at that point beyond the view's edge.
    <main
      onPointerDownCapture={(event) => {
        if (event.pointerType === 'touch') inputDevice.onTouch();
      }}
      onPointerDown={startGesture}
      onPointerMove={moveGesture}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onLostPointerCapture={endGesture}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        ref={stage}
        className="game"
        role="application"
        aria-label="StickArcade. Left and right arrows to move, S to punch, D to kick. On touch screens, swipe the left side to move; tap the right side above the ground line to punch or below it to kick."
        style={{ width: size.width, height: size.height }}
      >
        {textures && castRef.current && loadOriginalPageRef.current && (
          <Canvas
            orthographic
            camera={CANVAS_CAMERA}
            dpr={CANVAS_DPR}
            gl={CANVAS_GL}
          >
            <Scene
              game={game}
              textures={textures}
              cast={castRef.current}
              loadOriginalPage={loadOriginalPageRef.current}
              audio={audio}
              inputDevice={inputDevice}
              stick={stick}
              update={update}
              menuStateRef={menuStateRef}
              syncMenu={syncMenu}
              runs={runs}
              shot={shot}
              observe={observe}
            />
          </Canvas>
        )}
        {textures &&
          !promptOpen &&
          buttons(game).map((button) => (
            <OriginalButton key={button.id} button={button} scale={size.scale} action={action} />
          ))}
        {textures &&
          (menuState === 'menu' || menuState === 'paused') &&
          (() => {
            const soundSprite = uiSpriteStyle('s_button_sound', audio.enabled ? 0 : 1, size.scale);
            return (
              <button
                type="button"
                className="sound-button"
                aria-label="Sound"
                aria-pressed={audio.enabled}
                title={audio.enabled ? 'Mute sound' : 'Enable sound'}
                style={{
                  right: 16 * size.scale,
                  bottom: 16 * size.scale,
                  width: 48 * size.scale,
                  height: 48 * size.scale,
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onPointerUp={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  action('sound');
                }}
              >
                {soundSprite && (
                  <span
                    className="sound-button-sprite"
                    aria-hidden="true"
                    style={{
                      width: soundSprite.width,
                      height: soundSprite.height,
                      backgroundImage: `url(${assetUrl(soundSprite.file)})`,
                      backgroundSize: soundSprite.backgroundSize,
                      backgroundPosition: soundSprite.backgroundPosition,
                    }}
                  />
                )}
              </button>
            );
          })()}
        {textures &&
          fullscreenOffered &&
          (menuState === 'menu' || menuState === 'paused') &&
          (() => {
            const sprite = uiSpriteStyle('s_button_fullscreen', fullscreen ? 1 : 0, size.scale);
            return (
              <button
                type="button"
                className="sound-button"
                aria-label="Full screen"
                aria-pressed={fullscreen}
                title={fullscreen ? 'Exit full screen' : 'Full screen'}
                style={{
                  right: (16 + 48 + 12) * size.scale,
                  bottom: 16 * size.scale,
                  width: 48 * size.scale,
                  height: 48 * size.scale,
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onPointerUp={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  action('fullscreen');
                }}
              >
                {sprite && (
                  <span
                    className="sound-button-sprite"
                    aria-hidden="true"
                    style={{
                      width: sprite.width,
                      height: sprite.height,
                      backgroundImage: `url(${assetUrl(sprite.file)})`,
                      backgroundSize: sprite.backgroundSize,
                      backgroundPosition: sprite.backgroundPosition,
                    }}
                  />
                )}
              </button>
            );
          })()}
        {textures && (menuState === 'leave-confirm' || menuState === 'name-entry') && (
          <GamePrompt
            kind={menuState}
            defaultName={game.board.name}
            scale={size.scale}
            onConfirm={(value) => {
              audio.unlock();
              if (menuState === 'name-entry') {
                dispatch({ type: 'SUBMIT_NAME', name: value });
                // The name the board kept: an empty field keeps the generated one.
                const submitted = runs.submitted(game.board.name);
                if (submitted) track(submitted.name, submitted.props);
              }
              else dispatch({ type: 'CONFIRM_LEAVE' });
            }}
            onCancel={() => {
              audio.unlock();
              if (menuState === 'name-entry') dispatch({ type: 'CANCEL_NAME' });
              else dispatch({ type: 'CANCEL_LEAVE' });
            }}
          />
        )}
      </div>
    </main>
  );
}
const GROUND_LINE = 380 - 70;
function OriginalButton({
  button,
  scale,
  action,
}: {
  button: GameButton;
  scale: number;
  action: (id: string) => void;
}) {
  const s = assets.sprites[button.sprite]!,
    factor = button.scale || 1;
  return (
    <button
      className="original-button"
      aria-label={button.label}
      style={{
        left: (button.x - s.originX * factor) * scale,
        top: (button.y - s.originY * factor) * scale,
        width: s.width * factor * scale,
        height: s.height * factor * scale,
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (button.press) {
          event.preventDefault();
          action(button.id);
        }
      }}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (!button.press || event.detail === 0) action(button.id);
      }}
    />
  );
}

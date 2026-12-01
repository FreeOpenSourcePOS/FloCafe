import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';

const frontendRequire = Module.createRequire(path.join(process.cwd(), 'frontend/package.json'));

async function run(): Promise<void> {
  const originalLoad = (Module as any)._load;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

  const listeners = new Map<string, Set<EventListener>>();
  const addCalls: Array<{ type: string; options: unknown }> = [];
  const removeCalls: string[] = [];

  const mockWindow: any = {
    addEventListener: (type: string, listener: EventListener, options?: unknown) => {
      addCalls.push({ type, options });
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      removeCalls.push(type);
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent: (event: Event) => {
      for (const listener of [...(listeners.get(event.type) ?? [])]) {
        listener(event);
      }
      return true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
  };

  let engineReady = false;
  let unlockImpl: () => Promise<boolean> = async () => false;
  let unlockCalls = 0;
  const readyListeners = new Set<(ready: boolean) => void>();

  const mockEngine = {
    isReady: () => engineReady,
    onReadyChange: (listener: (ready: boolean) => void) => {
      readyListeners.add(listener);
      return () => readyListeners.delete(listener);
    },
    unlock: async () => {
      unlockCalls += 1;
      return unlockImpl();
    },
    load: async () => [],
    play: () => 0.1,
  };

  const hookStates: any[] = [];
  const hookSetters: Array<(next: any) => void> = [];
  const hookRefs: Array<{ current: any }> = [];
  const hookMemos: Array<{ value: any; deps: any[] | undefined }> = [];
  const hookCallbacks: Array<{ fn: any; deps: any[] | undefined }> = [];
  const hookEffects: Array<{ cleanup?: (() => void) | void; deps: any[] | undefined }> = [];
  const pendingEffects: Array<() => void> = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let callbackIdx = 0;
  let effectIdx = 0;
  let readyStateSetterCalls = 0;

  const realReact = frontendRequire('react');
  const realJsxRuntime = frontendRequire('react/jsx-runtime');
  const hookReact = {
    ...realReact,
    useState: (initial: any) => {
      const idx = stateIdx++;
      if (idx >= hookStates.length) {
        hookStates.push(typeof initial === 'function' ? initial() : initial);
        hookSetters.push((next: any) => {
          if (idx === 1) readyStateSetterCalls += 1;
          hookStates[idx] = typeof next === 'function' ? next(hookStates[idx]) : next;
        });
      }
      return [hookStates[idx], hookSetters[idx]];
    },
    useRef: (initial: any) => {
      const idx = refIdx++;
      if (idx >= hookRefs.length) hookRefs.push({ current: initial });
      return hookRefs[idx];
    },
    useMemo: (fn: () => any, deps?: any[]) => {
      const idx = memoIdx++;
      const prev = hookMemos[idx];
      const unchanged =
        prev &&
        deps !== undefined &&
        prev.deps !== undefined &&
        deps.length === prev.deps.length &&
        deps.every((d, i) => Object.is(d, prev.deps![i]));
      if (unchanged) return prev.value;
      const value = fn();
      hookMemos[idx] = { value, deps };
      return value;
    },
    useCallback: (fn: any, deps?: any[]) => {
      const idx = callbackIdx++;
      const prev = hookCallbacks[idx];
      const unchanged =
        prev &&
        deps !== undefined &&
        prev.deps !== undefined &&
        deps.length === prev.deps.length &&
        deps.every((d, i) => Object.is(d, prev.deps![i]));
      if (unchanged) return prev.fn;
      hookCallbacks[idx] = { fn, deps };
      return fn;
    },
    useEffect: (effect: () => void | (() => void), deps?: any[]) => {
      const idx = effectIdx++;
      const prev = hookEffects[idx];
      const changed =
        !prev ||
        deps === undefined ||
        prev.deps === undefined ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps![i]));
      if (!prev) hookEffects[idx] = { deps };
      else prev.deps = deps;
      if (changed) {
        pendingEffects.push(() => {
          if (typeof hookEffects[idx].cleanup === 'function') hookEffects[idx].cleanup!();
          hookEffects[idx].cleanup = effect();
        });
      }
    },
  };

  function render(Component: any, props: any) {
    stateIdx = 0;
    refIdx = 0;
    memoIdx = 0;
    callbackIdx = 0;
    effectIdx = 0;
    Component(props);
    while (pendingEffects.length > 0) {
      pendingEffects.shift()!();
    }
  }

  function unmount() {
    for (const entry of hookEffects) {
      if (typeof entry.cleanup === 'function') entry.cleanup();
      entry.cleanup = undefined;
    }
    hookStates.length = 0;
    hookSetters.length = 0;
    hookRefs.length = 0;
    hookMemos.length = 0;
    hookCallbacks.length = 0;
    hookEffects.length = 0;
    pendingEffects.length = 0;
  }

  (Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'react') return hookReact;
    if (request === 'react/jsx-runtime') return realJsxRuntime;
    if (request === 'use-intl') return { useTranslations: () => (key: string) => key };
    if (request === 'lucide-react') return new Proxy({}, { get: () => () => null });
    if (request === '@/lib/sound/engine') return { soundEngine: () => mockEngine };
    return originalLoad.apply(this, arguments as any);
  };

  Object.defineProperty(globalThis, 'window', { configurable: true, value: mockWindow });

  try {
    const { SoundAlertCenter } =
      require('../frontend/src/components/sound/SoundAlertCenter') as typeof import('../frontend/src/components/sound/SoundAlertCenter');
    const { normalizeSoundConfig } =
      require('../shared/sound-alerts') as typeof import('../shared/sound-alerts');

    const transport: any = {
      library: async () => ({
        config: normalizeSoundConfig({}),
        audible: ['order_ready'],
        sounds: [],
      }),
      bytes: async () => new ArrayBuffer(0),
      alerts: async () => ({ latest_seq: 0, alerts: [] }),
    };

    // 1. Listeners remain attached across false/rejected/pending unlocks and detach once on true.
    render(SoundAlertCenter, { transport, surface: 'pos' });
    assert.equal(listeners.get('pointerdown')?.size, 1, 'pointerdown listener is registered');
    assert.equal(listeners.get('keydown')?.size, 1, 'keydown listener is registered');
    assert.ok(
      addCalls.every((call) => call.options === undefined),
      'unlock listeners must not use { once: true }',
    );

    // First attempt resolves false -> listeners must stay attached.
    unlockImpl = async () => false;
    mockWindow.dispatchEvent({ type: 'pointerdown' } as Event);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(unlockCalls, 1);
    assert.equal(listeners.get('pointerdown')?.size, 1, 'pointerdown remains after false unlock');
    assert.equal(listeners.get('keydown')?.size, 1, 'keydown remains after false unlock');
    assert.equal(hookStates[1], false, 'ready state stays false');

    // Second attempt rejects -> listeners must stay attached.
    unlockImpl = async () => {
      throw new Error('Autoplay blocked');
    };
    mockWindow.dispatchEvent({ type: 'keydown' } as Event);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(unlockCalls, 2);
    assert.equal(
      listeners.get('pointerdown')?.size,
      1,
      'pointerdown remains after rejected unlock',
    );
    assert.equal(listeners.get('keydown')?.size, 1, 'keydown remains after rejected unlock');

    // Third attempt stays pending (e.g., non-activating keydown); a subsequent gesture must still retry unlock().
    const pendingResolvers: Array<(ok: boolean) => void> = [];
    unlockImpl = () =>
      new Promise<boolean>((resolve) => {
        pendingResolvers.push(resolve);
      });
    mockWindow.dispatchEvent({ type: 'keydown' } as Event);
    mockWindow.dispatchEvent({ type: 'pointerdown' } as Event);
    assert.equal(
      unlockCalls,
      4,
      'subsequent gesture retries unlock() while prior attempt is pending',
    );
    assert.equal(listeners.get('pointerdown')?.size, 1, 'pointerdown remains while pending');
    assert.equal(listeners.get('keydown')?.size, 1, 'keydown remains while pending');

    // Resolving both pending promises true detaches listeners and sets ready once.
    const removeCountBeforeResolve = removeCalls.length;
    const setterCallsBeforeResolve = readyStateSetterCalls;
    pendingResolvers[1](true);
    pendingResolvers[0](true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(listeners.get('pointerdown')?.size ?? 0, 0, 'pointerdown detached on unlock');
    assert.equal(listeners.get('keydown')?.size ?? 0, 0, 'keydown detached on unlock');
    assert.equal(hookStates[1], true, 'ready state becomes true');
    assert.equal(
      readyStateSetterCalls,
      setterCallsBeforeResolve + 1,
      'setReady(true) runs once across overlapping resolved unlocks',
    );
    assert.deepEqual(
      removeCalls.slice(removeCountBeforeResolve),
      ['pointerdown', 'keydown'],
      'listeners detach once across overlapping resolved unlocks',
    );

    // Re-rendering while ready keeps listeners detached.
    render(SoundAlertCenter, { transport, surface: 'pos' });
    assert.equal(listeners.get('pointerdown')?.size ?? 0, 0);
    assert.equal(listeners.get('keydown')?.size ?? 0, 0);
    unmount();

    // 2. Unmounting while unlock is pending detaches listeners and skips post-unmount setReady.
    engineReady = false;
    unlockCalls = 0;
    readyStateSetterCalls = 0;
    let resolveLateUnlock!: (ok: boolean) => void;
    unlockImpl = () =>
      new Promise<boolean>((resolve) => {
        resolveLateUnlock = resolve;
      });

    render(SoundAlertCenter, { transport, surface: 'pos' });
    assert.equal(listeners.get('pointerdown')?.size, 1);
    assert.equal(listeners.get('keydown')?.size, 1);

    mockWindow.dispatchEvent({ type: 'pointerdown' } as Event);
    assert.equal(unlockCalls, 1);
    unmount();
    assert.equal(listeners.get('pointerdown')?.size ?? 0, 0, 'pointerdown removed on unmount');
    assert.equal(listeners.get('keydown')?.size ?? 0, 0, 'keydown removed on unmount');

    const setterCallsAtUnmount = readyStateSetterCalls;
    resolveLateUnlock(true);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(
      readyStateSetterCalls,
      setterCallsAtUnmount,
      'resolved unlock after unmount must not call setReady',
    );
    unmount();

    // 3. Previously unlocked AudioContext transitioning to 'suspended' re-arms unlock listeners.
    engineReady = true;
    unlockCalls = 0;
    render(SoundAlertCenter, { transport, surface: 'pos' });
    assert.equal(hookStates[1], true, 'initially ready when AudioContext is running');
    assert.equal(listeners.get('pointerdown')?.size ?? 0, 0, 'no unlock listeners when ready');
    assert.equal(listeners.get('keydown')?.size ?? 0, 0);

    // Simulate AudioContext statechange -> suspended.
    engineReady = false;
    for (const listener of readyListeners) listener(false);
    assert.equal(hookStates[1], false, 'ready flips to false when AudioContext suspends');
    render(SoundAlertCenter, { transport, surface: 'pos' });
    assert.equal(listeners.get('pointerdown')?.size, 1, 'pointerdown listener re-armed');
    assert.equal(listeners.get('keydown')?.size, 1, 'keydown listener re-armed');

    // Gesture unlocks again and detaches listeners.
    unlockImpl = async () => {
      engineReady = true;
      return true;
    };
    mockWindow.dispatchEvent({ type: 'pointerdown' } as Event);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(unlockCalls, 1);
    assert.equal(hookStates[1], true);
    assert.equal(listeners.get('pointerdown')?.size ?? 0, 0);
    assert.equal(listeners.get('keydown')?.size ?? 0, 0);
    unmount();

    // 4. SoundEngine.onReadyChange tracks AudioContext 'statechange' events directly.
    const { SoundEngine } =
      require('../frontend/src/lib/sound/engine') as typeof import('../frontend/src/lib/sound/engine');
    const ctxListeners = new Set<() => void>();
    let ctxState = 'suspended';
    mockWindow.AudioContext = class FakeAudioContext {
      get state() {
        return ctxState;
      }
      async resume() {
        ctxState = 'running';
      }
      addEventListener(type: string, fn: () => void) {
        if (type === 'statechange') ctxListeners.add(fn);
      }
      removeEventListener(type: string, fn: () => void) {
        if (type === 'statechange') ctxListeners.delete(fn);
      }
    };
    const realEngine = new SoundEngine();
    const observedReady: boolean[] = [];
    const unsubscribe = realEngine.onReadyChange((next) => observedReady.push(next));
    ctxState = 'running';
    for (const fn of ctxListeners) fn();
    ctxState = 'suspended';
    for (const fn of ctxListeners) fn();
    assert.deepEqual(
      observedReady,
      [true, false],
      'SoundEngine emits AudioContext state transitions',
    );
    unsubscribe();
    assert.equal(ctxListeners.size, 0, 'unsubscribe cleans up AudioContext statechange listener');

    console.log('✓ SoundAlertCenter unlock listener lifecycle tests passed');
  } finally {
    unmount();
    (Module as any)._load = originalLoad;
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      delete (globalThis as any).window;
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

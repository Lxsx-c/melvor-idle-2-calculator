const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { directQueueSkills } = require('./game-bridge.cjs');

function createActionRunner(bridge, targets, { wait = delay, checkEvery = 1500,
  characterTimeout = 90000, now = () => performance.now() } = {}) {
  let controller;
  let queueTask;
  let restartTask;
  let checkpoint;
  let status = { state: 'idle', skills: directQueueSkills };
  const setStatus = (state, detail = {}) => { status = { state, skills: directQueueSkills, ...detail }; };

  async function run(steps, character, characterId, saveHash, repeat, signal, resume) {
    const totalSteps = steps.length;
    let round = (resume?.round ?? 1) - 1;
    setStatus('connecting', { totalSteps });
    await bridge.connect(signal);
    let ranStep;
    do {
      round++;
      ranStep = resume?.ranStep ?? false;
      for (let index = resume?.index ?? 0; index < steps.length; index++) {
        const step = resume?.step ?? steps[index];
        resume = undefined;
        const stepNumber = index + 1;
        const runStep = { step: stepNumber, totalSteps, round, stepKey: step.key, goalType: step.goal?.type };
        const lease = randomUUID();
        let mayOwnAction = false;
        let started = false;
        let characterDeadline;
        let latestProgress;
        function interrupted(state) {
          checkpoint = { id: randomUUID(), steps, character, characterId, saveHash, repeat, index, round, step, ranStep };
          if (latestProgress?.current !== undefined && ['item', 'spent', 'recipes'].includes(step.goal?.type)) {
            const value = Math.max(1, (latestProgress.target ?? step.goal.value) - latestProgress.current);
            checkpoint.step = { ...step, goal: { ...step.goal, value } };
          }
          if (!step.goal && latestProgress?.remaining > 0) {
            checkpoint.step = { ...step, minutes: Math.ceil(latestProgress.remaining / 60000) };
          }
          setStatus(state, { ...runStep, resumeId: checkpoint.id });
        }
        try {
          setStatus('switching', runStep);
          while (true) {
            signal.throwIfAborted();
            if (characterDeadline !== undefined && now() >= characterDeadline) {
              setStatus('character-timeout', { step: stepNumber });
              return;
            }
            mayOwnAction = true;
            const { key, ...command } = step;
            const result = await bridge.send('start', { ...command, character, characterId, lease,
              ...(saveHash && { saveHash }) }, signal);
            if (result === 'started') {
              started = ranStep = true;
              break;
            }
            mayOwnAction = false;
            if (result === 'completed') break;
            setStatus(result, runStep);
            if (!['character-required', 'character-loading', 'character-mismatch', 'paused'].includes(result)) {
              if (['materials', 'locked', 'hunting-trap', 'action-in-use'].includes(result)) interrupted(result);
              return;
            }
            if (result === 'paused') {
              characterDeadline = undefined;
              await wait(2000, undefined, { signal });
            } else {
              characterDeadline ??= now() + characterTimeout;
              const remaining = characterDeadline - now();
              await wait(Math.max(0, Math.min(2000, remaining)), undefined, { signal });
            }
          }
          if (!started) continue;
          const duration = step.minutes * 60000;
          let initial = ['item', 'spent', 'recipes'].includes(step.goal?.type) ? 0 : undefined;
          let lastSample = now();
          let activeElapsed = 0;
          setStatus('running', { ...runStep, duration, remaining: duration || -1 });
          while (true) {
            await wait(checkEvery, undefined, { signal });
            const next = await bridge.send('inspect', { lease }, signal);
            const progress = /^(running|paused):(-?\d+)(?::(\d+):(\d+))?$/.exec(next);
            if (progress) {
              const current = progress[3] == null ? undefined : Number(progress[3]);
              const target = progress[4] == null ? undefined : Number(progress[4]);
              const sampled = now();
              const remaining = Number(progress[2]);
              latestProgress = { current, target, remaining };
              if (initial !== undefined && status.state === 'running' && progress[1] === 'running') {
                activeElapsed += remaining >= 0 && status.remaining >= remaining ?
                  status.remaining - remaining : Math.max(0, sampled - lastSample);
              }
              lastSample = sampled;
              initial ??= current;
              const completed = (current - initial) / (target - initial);
              const estimatedRemaining = completed > 0 && activeElapsed > 0 ?
                Math.max(0, Math.ceil(activeElapsed * (1 / completed - 1))) : undefined;
              setStatus(progress[1], { ...runStep, duration, remaining, initial, current, target,
                ...(estimatedRemaining <= 365 * 86400000 && { estimatedRemaining }) });
              continue;
            }
            if (['completed', 'action-changed', 'goal-timeout', 'goal-product-unavailable'].includes(next)) mayOwnAction = false;
            if (next === 'completed') break;
            if (['action-changed', 'goal-timeout', 'goal-product-unavailable', 'game-error'].includes(next)) interrupted(next);
            else setStatus(next, runStep);
            return;
          }
        } catch (error) {
          if (!signal.aborted && (error.message === 'bridge-unavailable' || started)) {
            interrupted(error.message === 'bridge-unavailable' ? 'bridge-unavailable' : 'failed');
            return;
          }
          throw error;
        } finally {
          if (mayOwnAction) {
            if (signal.aborted) setStatus('cancelling', runStep);
            const result = await bridge.send('stop', { lease }, AbortSignal.timeout(5000), 4500)
              .catch(() => 'bridge-unavailable');
            if (signal.aborted && result !== 'stopped' && result !== 'action-changed') {
              setStatus('cancel-unconfirmed', runStep);
            }
          }
        }
      }
    } while (repeat && ranStep);
    setStatus('completed', { totalSteps, round });
  }

  function launch(steps, character, repeat, characterId, saveHash, resume) {
    checkpoint = undefined;
    controller = new AbortController();
    const { signal } = controller;
    queueTask = run(steps, character, characterId, saveHash, repeat === true, signal, resume).catch(error => {
      const known = ['game-already-open', 'bridge-unavailable', 'bridge-build', 'bridge-package',
        'bridge-override-conflict', 'direct-link-failed'];
      if (status.state !== 'cancel-unconfirmed') {
        if (!signal.aborted && resume) checkpoint = resume;
        setStatus(signal.aborted ? 'cancelled' : known.includes(error.message) ? error.message : 'failed',
          checkpoint ? { step: checkpoint.index + 1, stepKey: checkpoint.step.key, totalSteps: steps.length,
            round: checkpoint.round, resumeId: checkpoint.id } : {});
      }
    }).finally(() => { controller = undefined; queueTask = undefined; });
    return status;
  }

  return {
    status: () => restartTask ? { state: 'restarting', skills: directQueueSkills } : status,
    active: () => Boolean(controller || restartTask),
    restart: typeof bridge.restart === 'function' ? () => {
      if (restartTask) throw new Error('busy');
      checkpoint = undefined;
      controller?.abort();
      restartTask = Promise.resolve(queueTask).then(() => bridge.restart(AbortSignal.timeout(100000)))
        .then(() => setStatus('game-restarted'), () => setStatus('restart-failed'))
        .finally(() => { restartTask = undefined; });
    } : undefined,
    resume(id) {
      if (controller || restartTask) throw new Error('busy');
      if (!checkpoint || checkpoint.id !== id) throw new Error('queue-changed');
      const { steps, character, repeat, characterId, saveHash } = checkpoint;
      return launch(steps, character, repeat, characterId, saveHash, checkpoint);
    },
    start(steps, character, repeat, characterId, saveHash) {
      if (controller || restartTask) throw new Error('busy');
      if (typeof character !== 'string' || !character.trim() || character.length > 120 ||
          !Array.isArray(steps) || !steps.length || steps.length > 200) {
        throw new Error('invalid-queue');
      }
      const actions = steps.map(step => {
        const definition = targets.get(step?.key);
        if (!definition || !Number.isInteger(step.minutes) || step.minutes < 0 || step.minutes > 1440) {
          throw new Error('invalid-queue');
        }
        let goal;
        if (step.goal != null) {
          const { type, value, item } = step.goal;
          const max = type === 'level' ? 120 : 1000000000;
          const items = type === 'item' || type === 'owned' ? definition.items :
            type === 'spent' || type === 'remaining' ? definition.materials : null;
          const itemGoal = ['item', 'owned', 'spent', 'remaining'].includes(type);
          const min = type === 'remaining' ? 0 : 1;
          if (!['level', 'item', 'owned', 'spent', 'remaining', 'recipes'].includes(type) ||
              !Number.isInteger(value) || value < min || value > max ||
              (type === 'recipes' && !definition.crafting) || (itemGoal && !items?.includes(item))) throw new Error('invalid-queue');
          goal = itemGoal ? { type, value, item } : { type, value };
        }
        const { skill, target } = definition;
        return { key: step.key, skill, target, minutes: step.minutes, ...(goal && { goal }) };
      });
      return launch(actions, character, repeat, characterId, saveHash);
    },
    cancel() { controller?.abort(); }
  };
}

module.exports = { createActionRunner };

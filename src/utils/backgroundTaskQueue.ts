type Priority = 'interactive' | 'high' | 'normal' | 'low';

export function createBackgroundTaskQueue({ maxConcurrency = 2 } = {}) {
  if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1) throw new RangeError('Concurrencia inválida');
  const priorities: Priority[] = ['interactive', 'high', 'normal', 'low'];
  const queues = new Map(priorities.map(key => [key, [] as Array<() => Promise<void>>]));
  let active = 0;
  function drain() {
    while (active < maxConcurrency) {
      const task = priorities.map(p => queues.get(p)!).find(queue => queue.length)?.shift();
      if (!task) break;
      active++;
      void task().finally(() => { active--; drain(); });
    }
  }
  function enqueue<T>(priority: Priority, task: () => Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      const queue = queues.get(priority);
      if (!queue) throw new Error('Prioridad inválida');
      queue.push(async () => {
        try { resolve(await task()); } catch (error) { reject(error); }
      });
      queueMicrotask(drain);
    });
  }
  return { enqueue };
}

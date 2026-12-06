import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { createTerminalSession } from '../src/main/terminal-session';

function shell() {
  const events = new EventEmitter();
  return {
    events,
    process: {
      onData(listener: (data: string) => void) { events.on('data', listener); return { dispose: () => events.off('data', listener) }; },
      onExit(listener: () => void) { events.on('exit', listener); return { dispose: () => events.off('exit', listener) }; },
      write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
    },
  };
}

test('parallel terminals route input, dimensions and output independently and can exit separately', async () => {
  const controller = createTerminalSession(), first = shell(), second = shell(), emit = vi.fn();
  await controller.start('first', async () => first.process, emit);
  await controller.start('second', async () => second.process, emit);
  await expect(controller.start('first', async () => second.process, emit)).rejects.toThrow('TERMINAL_ACTIVE');
  controller.write('first', '\x03');
  controller.write('second', 'different input');
  controller.resize('second', 100, 22);
  expect(first.process.write).toHaveBeenCalledWith('\x03');
  expect(second.process.write).toHaveBeenCalledWith('different input');
  expect(second.process.resize).toHaveBeenCalledWith(100, 22);
  expect(first.process.resize).not.toHaveBeenCalled();
  first.events.emit('data', 'first');
  first.events.emit('data', ' output');
  first.events.emit('exit');
  expect(emit.mock.calls).toEqual([[{ id: 'first', type: 'output', data: 'first output' }], [{ id: 'first', type: 'exit' }]]);
  controller.write('first', 'old input');
  controller.stop('first');
  expect(second.process.write).toHaveBeenCalledTimes(1);
  expect(second.process.kill).not.toHaveBeenCalled();
  second.events.emit('data', 'second output');
  await vi.waitFor(() => expect(emit).toHaveBeenLastCalledWith({ id: 'second', type: 'output', data: 'second output' }));
  controller.stopAll();
  controller.stopAll();
  expect(second.process.kill).toHaveBeenCalledTimes(1);
  expect(first.process.kill).not.toHaveBeenCalled();
});

test('closing all terminals also aborts pending startup and disposes a late process once', async () => {
  const controller = createTerminalSession(), { process } = shell(), running = shell(), emit = vi.fn();
  let resolve!: (process: ReturnType<typeof shell>['process']) => void;
  const launch = new Promise<typeof process>(ready => { resolve = ready; });
  const start = controller.start('first', signal => {
    signal.addEventListener('abort', () => expect(signal.aborted).toBe(true));
    return launch;
  }, emit);
  await controller.start('second', async () => running.process, emit);
  controller.stopAll();
  resolve(process);
  await start;
  expect(process.kill).toHaveBeenCalledTimes(1);
  expect(running.process.kill).toHaveBeenCalledTimes(1);
  expect(emit).not.toHaveBeenCalled();
});
test('a starting terminal retains its newest size and rejects input until the shell is ready', async () => {
  const controller = createTerminalSession(), { process } = shell();
  let ready!: (process: ReturnType<typeof shell>['process']) => void;
  const launch = new Promise<typeof process>(resolve => { ready = resolve; });
  const start = controller.start('first', () => launch, vi.fn());
  controller.resize('first', 100, 30);
  controller.resize('first', 120, 40);
  expect(() => controller.write('first', 'too early')).toThrow('TERMINAL_STARTING');
  ready(process);
  await start;
  expect(process.resize.mock.calls).toEqual([[120, 40]]);
  controller.write('first', 'ready');
  expect(process.write.mock.calls).toEqual([['ready']]);
  controller.stopAll();
});

import { describe, expect, test } from 'bun:test';
import { createUserEventChannel } from './user-event-channel';

describe('createUserEventChannel', () => {
  test('delivers an event only to listeners of the same User', () => {
    const channel = createUserEventChannel<string>('test-isolation');
    const alice: string[] = [];
    const bob: string[] = [];
    const offAlice = channel.subscribe('alice', (e) => alice.push(e));
    const offBob = channel.subscribe('bob', (e) => bob.push(e));

    channel.publish('alice', 'one');

    expect(alice).toEqual(['one']);
    expect(bob).toEqual([]);
    offAlice();
    offBob();
  });

  test('delivers to every listener of a User, e.g. several tabs', () => {
    const channel = createUserEventChannel<string>('test-tabs');
    const first: string[] = [];
    const second: string[] = [];
    const offFirst = channel.subscribe('alice', (e) => first.push(e));
    const offSecond = channel.subscribe('alice', (e) => second.push(e));

    channel.publish('alice', 'one');

    expect(first).toEqual(['one']);
    expect(second).toEqual(['one']);
    offFirst();
    offSecond();
  });

  test('stops delivery after unsubscribe without affecting other listeners', () => {
    const channel = createUserEventChannel<string>('test-unsubscribe');
    const first: string[] = [];
    const second: string[] = [];
    const offFirst = channel.subscribe('alice', (e) => first.push(e));
    const offSecond = channel.subscribe('alice', (e) => second.push(e));

    offFirst();
    channel.publish('alice', 'one');

    expect(first).toEqual([]);
    expect(second).toEqual(['one']);
    offSecond();
  });

  test('hasListeners follows subscribe and unsubscribe', () => {
    const channel = createUserEventChannel<string>('test-has');
    expect(channel.hasListeners('alice')).toBe(false);

    const offFirst = channel.subscribe('alice', () => {});
    const offSecond = channel.subscribe('alice', () => {});
    expect(channel.hasListeners('alice')).toBe(true);

    offFirst();
    expect(channel.hasListeners('alice')).toBe(true);
    offSecond();
    expect(channel.hasListeners('alice')).toBe(false);
  });

  test('publishing without listeners is a no-op', () => {
    const channel = createUserEventChannel<string>('test-empty');
    expect(() => channel.publish('nobody', 'one')).not.toThrow();
  });

  test('event families with different names do not see each other', () => {
    const studio = createUserEventChannel<string>('test-family-a');
    const files = createUserEventChannel<string>('test-family-b');
    const seen: string[] = [];
    const off = studio.subscribe('alice', (e) => seen.push(e));

    files.publish('alice', 'files-event');
    expect(seen).toEqual([]);
    expect(files.hasListeners('alice')).toBe(false);

    studio.publish('alice', 'studio-event');
    expect(seen).toEqual(['studio-event']);
    off();
  });

  test('two instances of the module with one name share listeners', () => {
    const a = createUserEventChannel<string>('test-shared');
    const b = createUserEventChannel<string>('test-shared');
    const seen: string[] = [];
    const off = a.subscribe('alice', (e) => seen.push(e));

    b.publish('alice', 'one');

    expect(seen).toEqual(['one']);
    expect(b.hasListeners('alice')).toBe(true);
    off();
  });
});

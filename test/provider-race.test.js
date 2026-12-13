'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { raceProviders } = require('../provider-race');

test('raceProviders returns the first valid provider and cancels the slower one', async () => {
    let slowCancelled = false;
    const winner = await raceProviders([
        {
            name: 'fast',
            run: async () => ({ formats: ['720p'] })
        },
        {
            name: 'slow',
            run: signal => new Promise((resolve, reject) => {
                signal.addEventListener('abort', () => {
                    slowCancelled = true;
                    reject(new Error('cancelled'));
                }, { once: true });
            })
        }
    ]);
    assert.equal(winner.provider, 'fast');
    assert.deepEqual(winner.value, { formats: ['720p'] });
    assert.equal(slowCancelled, true);
});

test('raceProviders ignores invalid results and waits for another provider', async () => {
    const winner = await raceProviders([
        { name: 'invalid', run: async () => null },
        { name: 'valid', run: async () => ({ formats: ['1080p'] }) }
    ]);
    assert.equal(winner.provider, 'valid');
});

test('raceProviders rejects when every provider fails', async () => {
    await assert.rejects(
        raceProviders([
            { name: 'one', run: async () => { throw new Error('one failed'); } },
            { name: 'two', run: async () => false }
        ]),
        error => error instanceof AggregateError && error.errors.length === 2
    );
});

test('raceProviders propagates cancellation from the parent signal', async () => {
    const parent = new AbortController();
    const pending = raceProviders([
        { name: 'one', run: signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) },
        { name: 'two', run: signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) }
    ], parent.signal);
    parent.abort();
    await assert.rejects(pending, error => error.name === 'AbortError');
});

test('raceProviders enforces a global deadline and aborts every provider', async () => {
    let cancelled = 0;
    const run = signal => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
            cancelled++;
            reject(new Error('cancelled'));
        }, { once: true });
    });
    await assert.rejects(
        raceProviders([{ name: 'one', run }, { name: 'two', run }], undefined, { timeoutMs: 1000 }),
        error => error.code === 'PROVIDER_RACE_TIMEOUT'
    );
    assert.equal(cancelled, 2);
});

test('raceProviders rejects invalid provider definitions before starting work', async () => {
    await assert.rejects(raceProviders([{ name: 'missing-run' }, { name: 'valid', run: async () => true }]), TypeError);
    await assert.rejects(raceProviders([{ name: 'one', run: async () => true }, { name: 'two', run: async () => true }], undefined, { timeoutMs: 50 }), RangeError);
});

test('raceProviders publishes actual provider state transitions without synthetic heartbeat ticks', async () => {
    const snapshots = [];
    const winner = await raceProviders([
        { name: 'fast', run: async () => ({ formats: ['720p'] }) },
        { name: 'slow', run: signal => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }) }
    ], undefined, { onTick: snapshot => snapshots.push(snapshot) });
    assert.equal(winner.provider, 'fast');
    assert.ok(snapshots.length >= 2);
    assert.ok(snapshots.some(snapshot => snapshot.fast?.state === 'processing'));
    assert.ok(snapshots.some(snapshot => snapshot.fast?.state === 'success'));
    assert.ok(snapshots.some(snapshot => snapshot.slow?.state === 'processing'));
});


test('raceProviders rejects duplicate provider names before starting either provider', async () => {
    let started = false;
    await assert.rejects(raceProviders([
        { name: 'same', run: async () => { started = true; return true; } },
        { name: 'same', run: async () => { started = true; return true; } }
    ]), TypeError);
    assert.equal(started, false);
});

test('raceProviders never publishes a late provider as a second winner', async () => {
    let releaseLate;
    const snapshots = [];
    const pendingLate = new Promise(resolve => { releaseLate = resolve; });
    const result = await raceProviders([
        { name: 'winner', run: async () => ({ formats: ['720p'] }) },
        { name: 'late', run: async () => pendingLate }
    ], undefined, { onTick: snapshot => snapshots.push(snapshot) });
    releaseLate({ formats: ['1080p'] });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(result.provider, 'winner');
    assert.ok(snapshots.some(snapshot => snapshot.late?.state === 'cancelled'));
    assert.equal(snapshots.at(-1).late?.state, 'cancelled');
});

test('raceProviders exposes safe error codes, never provider exception messages', async () => {
    const snapshots = [];
    await assert.rejects(raceProviders([
        { name: 'one', run: async () => { throw Object.assign(new Error('https://secret.invalid/file?token=abc'), { code: 'E_PRIVATE' }); } },
        { name: 'two', run: async () => false }
    ], undefined, { onTick: snapshot => snapshots.push(snapshot) }));
    const serialized = JSON.stringify(snapshots);
    assert.equal(serialized.includes('secret.invalid'), false);
    assert.equal(serialized.includes('token=abc'), false);
    assert.equal(snapshots.at(-1).one.errorCode, 'E_PRIVATE');
});

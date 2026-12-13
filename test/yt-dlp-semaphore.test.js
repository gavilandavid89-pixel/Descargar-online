'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSemaphore } = require('../yt-dlp-semaphore');

test('semaphore enforces its active limit and transfers slots FIFO', async () => {
    const semaphore = createSemaphore(1);
    const first = await semaphore.acquire();
    const order = [];

    const secondPromise = semaphore.acquire().then(slot => {
        order.push('second');
        return slot;
    });
    const thirdPromise = semaphore.acquire().then(slot => {
        order.push('third');
        return slot;
    });

    assert.deepEqual(semaphore.getStats(), { active: 1, queued: 2, limit: 1 });
    first.release();

    const second = await secondPromise;
    assert.deepEqual(order, ['second']);
    assert.deepEqual(semaphore.getStats(), { active: 1, queued: 1, limit: 1 });

    second.release();
    const third = await thirdPromise;
    assert.deepEqual(order, ['second', 'third']);

    third.release();
    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 1 });
});

test('semaphore supports multiple active slots without exceeding its limit', async () => {
    const semaphore = createSemaphore(2);
    const first = await semaphore.acquire();
    const second = await semaphore.acquire();
    let thirdAcquired = false;

    const thirdPromise = semaphore.acquire().then(slot => {
        thirdAcquired = true;
        return slot;
    });

    assert.deepEqual(semaphore.getStats(), { active: 2, queued: 1, limit: 2 });
    assert.equal(thirdAcquired, false);

    first.release();
    const third = await thirdPromise;
    assert.equal(thirdAcquired, true);
    assert.deepEqual(semaphore.getStats(), { active: 2, queued: 0, limit: 2 });

    second.release();
    third.release();
    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 2 });
});

test('aborting a queued waiter removes it without consuming a slot', async () => {
    const semaphore = createSemaphore(1);
    const first = await semaphore.acquire();
    const controller = new AbortController();
    let queueSnapshot;

    const waiting = semaphore.acquire(controller.signal, snapshot => {
        queueSnapshot = snapshot;
    });

    assert.deepEqual(queueSnapshot, { active: 1, queueDepth: 1, limit: 1 });
    controller.abort();

    await assert.rejects(waiting, error => error.name === 'AbortError' && error.code === 'ABORT_ERR');
    assert.deepEqual(semaphore.getStats(), { active: 1, queued: 0, limit: 1 });

    first.release();
    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 1 });
});

test('pre-aborted requests never enter the semaphore queue', async () => {
    const semaphore = createSemaphore(1);
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
        semaphore.acquire(controller.signal),
        error => error.name === 'AbortError' && error.code === 'ABORT_ERR'
    );
    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 1 });
});

test('slot release is idempotent', async () => {
    const semaphore = createSemaphore(1);
    const slot = await semaphore.acquire();

    slot.release();
    slot.release();

    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 1 });
});

test('a cancelled waiter is skipped when a slot is handed off', async () => {
    const semaphore = createSemaphore(1);
    const first = await semaphore.acquire();
    const controller = new AbortController();
    const waiting = semaphore.acquire(controller.signal);

    controller.abort();
    await assert.rejects(waiting, error => error.name === 'AbortError');

    first.release();
    assert.deepEqual(semaphore.getStats(), { active: 0, queued: 0, limit: 1 });
});

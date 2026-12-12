'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { isFragmentedMp4 } = require('../mp4-container');

function box(type, payload = Buffer.alloc(0)) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + payload.length, 0);
    header.write(type, 4, 4, 'ascii');
    return Buffer.concat([header, payload]);
}

function extendedBox(type, payload = Buffer.alloc(0)) {
    const header = Buffer.alloc(16);
    header.writeUInt32BE(1, 0);
    header.write(type, 4, 4, 'ascii');
    header.writeBigUInt64BE(BigInt(16 + payload.length), 8);
    return Buffer.concat([header, payload]);
}

async function withMp4(t, buffer) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mp4-container-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'sample.mp4');
    await fs.writeFile(file, buffer);
    return file;
}

test('detecta MP4 fragmentado por su caja moof de nivel superior', async t => {
    const file = await withMp4(t, Buffer.concat([
        box('ftyp', Buffer.from('isom0000')),
        box('moov'),
        box('moof'),
        box('mdat', Buffer.from('video-data'))
    ]));
    assert.equal(await isFragmentedMp4(file), true);
});

test('no marca un MP4 convencional como fragmentado', async t => {
    const file = await withMp4(t, Buffer.concat([
        box('ftyp', Buffer.from('isom0000')),
        box('moov'),
        box('mdat', Buffer.from('video-data'))
    ]));
    assert.equal(await isFragmentedMp4(file), false);
});

test('no confunde el texto moof dentro de mdat con una caja real', async t => {
    const file = await withMp4(t, Buffer.concat([
        box('ftyp', Buffer.from('isom0000')),
        box('mdat', Buffer.from('payload-moof-payload'))
    ]));
    assert.equal(await isFragmentedMp4(file), false);
});

test('reconoce cajas extendidas y sigue leyendo cajas posteriores', async t => {
    const file = await withMp4(t, Buffer.concat([
        box('ftyp', Buffer.from('isom0000')),
        extendedBox('free'),
        extendedBox('moof')
    ]));
    assert.equal(await isFragmentedMp4(file), true);
});

test('rechaza estructuras truncadas o que no comienzan con ftyp', async t => {
    const truncated = await withMp4(t, Buffer.concat([
        box('ftyp', Buffer.from('isom0000')),
        Buffer.from([0, 0, 0, 40, 109, 111, 111, 102])
    ]));
    assert.equal(await isFragmentedMp4(truncated), false);

    const invalid = await withMp4(t, box('moof'));
    assert.equal(await isFragmentedMp4(invalid), false);
});

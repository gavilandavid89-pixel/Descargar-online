'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describeProviderPayloadShape } = require('../gendownload-policy');

test('inventories all nested GenDownload keys and types without logging field values', () => {
    const shape = describeProviderPayloadShape({
        title: 'example',
        formats: [{ type: 'video', metadata: { width: null, variants: [1, { codec: 'h264' }] } }]
    });
    assert.deepEqual(shape.find(item => item.path === 'root.formats[0].metadata').keys, ['width', 'variants']);
    assert.equal(shape.find(item => item.path === 'root.formats[0].metadata.width').type, 'null');
    assert.equal(shape.find(item => item.path === 'root.formats[0].metadata.variants').length, 2);
    assert.equal(shape.some(item => Object.hasOwn(item, 'value')), false);
});

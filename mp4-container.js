'use strict';

const fs = require('node:fs/promises');

// Detecta cajas MP4 de nivel superior; no confunde bytes "moof" dentro de mdat
// con una caja real. No lee el archivo completo en memoria.
async function isFragmentedMp4(filePath) {
    const handle = await fs.open(filePath, 'r');
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size < 16) return false;

        let offset = 0;
        let boxIndex = 0;
        const header = Buffer.alloc(16);

        while (offset + 8 <= stat.size && boxIndex < 100000) {
            const first = await handle.read(header, 0, 8, offset);
            if (first.bytesRead !== 8) return false;

            let boxSize = header.readUInt32BE(0);
            const boxType = header.toString('ascii', 4, 8);
            let headerSize = 8;

            if (boxIndex === 0 && boxType !== 'ftyp') return false;
            if (boxType === 'moof') return true;

            if (boxSize === 1) {
                const extended = await handle.read(header, 8, 8, offset + 8);
                if (extended.bytesRead !== 8) return false;
                const largeSize = header.readBigUInt64BE(8);
                if (largeSize > BigInt(Number.MAX_SAFE_INTEGER)) return false;
                boxSize = Number(largeSize);
                headerSize = 16;
            } else if (boxSize === 0) {
                return false;
            }

            if (boxSize < headerSize || offset + boxSize > stat.size) return false;
            offset += boxSize;
            boxIndex++;
        }
        return false;
    } finally {
        await handle.close();
    }
}

module.exports = { isFragmentedMp4 };
